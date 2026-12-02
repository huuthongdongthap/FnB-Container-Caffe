/**
 * ERPNext integration request validators
 */

import { z } from 'zod';

export const erpnextLeadSchema = z.object({
  id: z.string().optional(),
  name: z.string().optional(),
  full_name: z.string().optional(),
  email: z.string().optional(),
  phone: z.string().optional(),
  phone_number: z.string().optional(),
  consent_marketing: z.boolean().optional(),
  consent_erpnext_sync: z.boolean().optional()
});

export const erpnextTagSchema = z.object({
  tag: z.string().min(1, 'tag là bắt buộc')
});

export const erpnextProductSyncSchema = z.object({
  product_ids: z.array(z.string()).max(200).optional()
});

export const erpnextProductsBatchSyncSchema = z.object({
  products: z.array(
    z.object({
      name: z.string().min(1).max(128),
      item_code: z.string().min(1).max(128),
      item_name: z.string().max(256).optional().default(''),
      modified: z.string().nullable().optional().default(null)
    })
  ).min(1, 'Phải có ít nhất 1 sản phẩm').max(200, 'Tối đa 200 sản phẩm mỗi batch')
});

export const erpnextSalesOrderSchema = z.object({
  customer_name: z.string().optional(),
  customer_phone: z.string().optional(),
  items: z.array(
    z.object({
      item_code: z.string().min(1),
      item_name: z.string().optional(),
      qty: z.number().positive(),
      rate: z.number().positive(),
      amount: z.number().optional()
    })
  ).min(1, 'Phải có ít nhất 1 sản phẩm').max(100, 'Tối đa 100 sản phẩm mỗi đơn'),
  table_id: z.string().optional(),
  notes: z.string().optional()
});

export const erpnextPosWebhookSchema = z.object({
  doctype: z.string().optional(),
  docname: z.string().optional(),
  action: z.string().optional()
}).passthrough();

export function isSafePublicHttpsUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:') {
      return false;
    }
    const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
    if (
      !host ||
      host.includes(':') ||
      host === 'localhost' ||
      host === '0.0.0.0' ||
      host.endsWith('.localhost') ||
      host.endsWith('.local') ||
      host.endsWith('.internal')
    ) {
      return false;
    }
    const ipv4Match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
    if (ipv4Match) {
      const a = Number(ipv4Match[1]);
      const b = Number(ipv4Match[2]);
      const c = Number(ipv4Match[3]);
      const d = Number(ipv4Match[4]);
      if (
        a > 255 || b > 255 || c > 255 || d > 255 ||
        a === 0 ||
        a === 10 ||
        a === 127 ||
        (a === 100 && b >= 64 && b <= 127) ||
        (a === 169 && b === 254) ||
        (a === 172 && b >= 16 && b <= 31) ||
        (a === 192 && b === 168) ||
        a >= 224
      ) {
        return false;
      }
    }
    return true;
  } catch {
    return false;
  }
}

export const erpnextConfigureSchema = z.object({
  url: z.string().url('URL không hợp lệ').refine(isSafePublicHttpsUrl, 'ERPNext URL phải dùng HTTPS và host công khai'),
  api_key: z.string().min(1, 'api_key là bắt buộc'),
  api_secret: z.string().min(1, 'api_secret là bắt buộc')
});

// Schema for PUT /api/erpnext/customer/:id (strict whitelist — no mass assignment)
export const erpnextUpdateCustomerSchema = z.object({
  customer_name: z.string().optional(),
  phone: z.string().optional(),
  email: z.string().email().optional().or(z.literal('')),
  customer_primary_address: z.string().optional(),
  custom_notes: z.string().optional()
});

// ══════════════════════════════════════════════
// ERPNext VAT invoice update
// ══════════════════════════════════════════════

export const erpnextVatUpdateSchema = z.object({
  success: z.boolean(),
  invoice_number: z.string().optional()
});

// Shared body types for routes file
export type ErpnextConfigureBody = z.infer<typeof erpnextConfigureSchema>;
export type ErpnextVatUpdateBody = z.infer<typeof erpnextVatUpdateSchema>;
