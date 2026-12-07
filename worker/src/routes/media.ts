/**
 * Media Upload & Management Routes — /api/media
 * Tenant-scoped R2 object storage for menu items, loyalty rewards, banners, and logos.
 */

import { Hono } from 'hono';
import type { Env } from '../types/env';
import { requireAuth } from '../middleware/auth';
import { getTenantId, isHQSuperAdmin } from '../middleware/tenant';
import { createLogger } from '../middleware/logger';

const log = createLogger({ route: 'media' });

const MAX_UPLOAD_BYTES = 5 * 1024 * 1024; // 5 MB

interface DetectedImageType {
  mime: 'image/jpeg' | 'image/png' | 'image/webp' | 'image/gif';
  ext: 'jpg' | 'png' | 'webp' | 'gif';
}

export function detectImageMagicBytes(bytes: Uint8Array): DetectedImageType | null {
  if (bytes.length < 12) return null;

  // JPEG: FF D8 FF
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return { mime: 'image/jpeg', ext: 'jpg' };
  }

  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return { mime: 'image/png', ext: 'png' };
  }

  // GIF: 47 49 46 38 ("GIF8")
  if (bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x38) {
    return { mime: 'image/gif', ext: 'gif' };
  }

  // WebP: RIFF....WEBP
  if (
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return { mime: 'image/webp', ext: 'webp' };
  }

  return null;
}

function sanitizeTenantPrefix(rawTenant: string): string {
  const cleaned = rawTenant.trim().replace(/[^a-zA-Z0-9_-]/g, '');
  if (!cleaned || cleaned.toLowerCase() === 'hq') return 'default';
  return cleaned;
}

export const mediaRouter = new Hono<{ Bindings: Env }>();

// POST /api/media/upload — staff-authenticated image upload (max 5MB, magic-bytes validated)
mediaRouter.post(
  '/upload',
  requireAuth(['owner', 'admin', 'manager', 'supervisor', 'staff']),
  async (c) => {
    const bucket = c.env.MEDIA_BUCKET;
    if (!bucket) {
      return c.json(
        { success: false, error: 'Media storage bucket (MEDIA_BUCKET) is not configured' },
        503
      );
    }

    const user = c.get('user' as never) as
      | { id?: string; role?: string; tenantId?: string; tenant_id?: string }
      | undefined;
    const rawUserTenant = String(user?.tenantId || user?.tenant_id || '').trim();
    const isWildcardTenant = !rawUserTenant || rawUserTenant === '*' || rawUserTenant.toLowerCase() === 'hq';
    const rawTenant =
      (!isWildcardTenant ? rawUserTenant : '') ||
      getTenantId(c as Parameters<typeof getTenantId>[0]) ||
      'default';
    const tenantId = sanitizeTenantPrefix(rawTenant);

    // Pre-check Content-Length to fail fast on oversized payloads
    const contentLength = Number(c.req.header('Content-Length') || '');
    if (Number.isFinite(contentLength) && contentLength > MAX_UPLOAD_BYTES + 65536) {
      return c.json({ success: false, error: 'Upload payload exceeds maximum allowed size' }, 413);
    }

    let formData: FormData;
    try {
      formData = await c.req.formData();
    } catch {
      return c.json({ success: false, error: 'Expected multipart/form-data payload' }, 400);
    }

    const fileEntry = formData.get('file');
    if (!fileEntry || typeof fileEntry === 'string') {
      return c.json({ success: false, error: 'Missing file field in form data' }, 400);
    }

    const blob = fileEntry as unknown as Blob;
    if (blob.size <= 0) {
      return c.json({ success: false, error: 'Uploaded file is empty' }, 400);
    }
    if (blob.size > MAX_UPLOAD_BYTES) {
      return c.json({ success: false, error: 'File exceeds maximum allowed size of 5MB' }, 413);
    }

    const buffer = await blob.arrayBuffer();
    const bytes = new Uint8Array(buffer);
    const detected = detectImageMagicBytes(bytes);
    if (!detected) {
      return c.json(
        { success: false, error: 'Unsupported file format. Only JPEG, PNG, WebP, and GIF images are allowed.' },
        415
      );
    }

    const key = `${tenantId}/${crypto.randomUUID()}.${detected.ext}`;

    try {
      await bucket.put(key, buffer, {
        httpMetadata: { contentType: detected.mime },
        customMetadata: {
          tenantId,
          uploadedBy: String(user?.id || 'unknown'),
        },
      });
    } catch (err) {
      log.error('R2 upload failed:', { message: String((err as Error)?.message ?? err) });
      return c.json({ success: false, error: 'Failed to store uploaded media' }, 500);
    }

    const baseUrl = (c.env.MEDIA_PUBLIC_BASE_URL || '').replace(/\/+$/, '');
    const url = baseUrl ? `${baseUrl}/${key}` : `/api/media/${key}`;

    return c.json(
      {
        success: true,
        data: {
          key,
          url,
          contentType: detected.mime,
          size: bytes.byteLength,
        },
      },
      201
    );
  }
);

// GET /api/media/:key{.+} — serve stored media object
mediaRouter.get('/:key{.+}', async (c) => {
  const bucket = c.env.MEDIA_BUCKET;
  if (!bucket) {
    return c.json({ success: false, error: 'Media storage is not configured' }, 503);
  }

  let key: string;
  try {
    key = decodeURIComponent(c.req.param('key') || '').replace(/^\/+/, '');
  } catch {
    return c.json({ success: false, error: 'Invalid media key' }, 400);
  }
  if (!key || key.includes('..') || !/^[a-zA-Z0-9_-]+\/[a-zA-Z0-9._-]+$/.test(key)) {
    return c.json({ success: false, error: 'Invalid media key' }, 400);
  }

  const obj = await bucket.get(key);
  if (!obj) {
    return c.json({ success: false, error: 'Media not found' }, 404);
  }

  const headers = new Headers();
  headers.set('Content-Type', obj.httpMetadata?.contentType || 'application/octet-stream');
  headers.set('Cache-Control', 'public, max-age=31536000, immutable');
  headers.set('X-Content-Type-Options', 'nosniff');
  return new Response(obj.body as unknown as BodyInit, { status: 200, headers });
});

// DELETE /api/media/:key{.+} — tenant-scoped deletion
mediaRouter.delete(
  '/:key{.+}',
  requireAuth(['owner', 'admin', 'manager', 'supervisor']),
  async (c) => {
    const bucket = c.env.MEDIA_BUCKET;
    if (!bucket) {
      return c.json(
        { success: false, error: 'Media storage bucket (MEDIA_BUCKET) is not configured' },
        503
      );
    }

    const rawKey = c.req.param('key') || '';
    let key: string;
    try {
      key = decodeURIComponent(rawKey).replace(/^\/+/, '');
    } catch {
      return c.json({ success: false, error: 'Invalid media key' }, 400);
    }
    if (!key || key.includes('..') || !/^[a-zA-Z0-9_-]+\/[a-zA-Z0-9._-]+$/.test(key)) {
      return c.json({ success: false, error: 'Invalid media key' }, 400);
    }

    const user = c.get('user' as never) as
      | { id?: string; role?: string; tenantId?: string; tenant_id?: string }
      | undefined;
    const rawUserTenant = String(user?.tenantId || user?.tenant_id || '').trim();
    const isWildcardTenant = !rawUserTenant || rawUserTenant === '*' || rawUserTenant.toLowerCase() === 'hq';
    const rawTenant =
      (!isWildcardTenant ? rawUserTenant : '') ||
      getTenantId(c as Parameters<typeof getTenantId>[0]) ||
      'default';
    const tenantId = sanitizeTenantPrefix(rawTenant);

    if (!isHQSuperAdmin(user) && !key.startsWith(`${tenantId}/`)) {
      return c.json({ success: false, error: 'Forbidden: cannot delete media owned by another tenant' }, 403);
    }

    try {
      await bucket.delete(key);
      return c.json({ success: true, data: { key, deleted: true } });
    } catch (err) {
      log.error('R2 delete failed:', { message: String((err as Error)?.message ?? err) });
      return c.json({ success: false, error: 'Failed to delete media' }, 500);
    }
  }
);

export default mediaRouter;
