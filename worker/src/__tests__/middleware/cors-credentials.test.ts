import { describe, it, expect } from 'vitest';
import { corsHeaders, getCorsOrigin, jsonResponse, errorResponse } from '../../middleware/cors';

describe('CORS — Credential Reflection & Error Handling', () => {
  describe('getCorsOrigin', () => {
    it('reflects exact allowed production origins', () => {
      expect(getCorsOrigin('https://auracafe.vn')).toBe('https://auracafe.vn');
      expect(getCorsOrigin('https://staging.auracafe.vn')).toBe('https://staging.auracafe.vn');
    });

    it('reflects localhost ports for local development and rejects in production', () => {
      expect(getCorsOrigin('http://localhost:5173', 'development')).toBe('http://localhost:5173');
      expect(getCorsOrigin('http://localhost:3000', 'development')).toBe('http://localhost:3000');
      expect(getCorsOrigin('http://localhost:8787', 'development')).toBe('http://localhost:8787');
      expect(getCorsOrigin('http://localhost:5173', 'production')).toBe(false);
    });

    it('reflects subdomains of auracafe.vn', () => {
      expect(getCorsOrigin('https://admin.auracafe.vn')).toBe('https://admin.auracafe.vn');
      expect(getCorsOrigin('https://pos.auracafe.vn')).toBe('https://pos.auracafe.vn');
    });

    it('rejects untrusted origins by returning false so no ACAO is emitted', () => {
      expect(getCorsOrigin('https://malicious-site.com')).toBe(false);
      expect(getCorsOrigin(null)).toBe(false);
      expect(getCorsOrigin(undefined)).toBe(false);
      expect(getCorsOrigin('https://auracafe.vn.evil.com')).toBe(false);
    });
  });

  describe('corsHeaders', () => {
    it('sets Access-Control-Allow-Credentials: true when withCredentials is true', () => {
      const headers = corsHeaders('https://auracafe.vn', true);
      expect(headers['Access-Control-Allow-Origin']).toBe('https://auracafe.vn');
      expect(headers['Access-Control-Allow-Credentials']).toBe('true');
      expect(headers.Vary).toBe('Origin');
    });

    it('replaces wildcard * with no ACAO when withCredentials is true (spec-invalid to echo * with credentials)', () => {
      const headers = corsHeaders('*', true);
      expect(headers['Access-Control-Allow-Origin']).toBeUndefined();
      expect(headers['Access-Control-Allow-Credentials']).toBeUndefined();
    });

    it('omits ACAO and credentials entirely for a rejected origin', () => {
      const headers = corsHeaders(false, true);
      expect(headers['Access-Control-Allow-Origin']).toBeUndefined();
      expect(headers['Access-Control-Allow-Credentials']).toBeUndefined();
      expect(headers['Access-Control-Allow-Methods']).toBeDefined();
    });

    it('reflects the real production frontend origin', () => {
      const headers = corsHeaders('https://fnb-caffe-container.pages.dev', true);
      expect(headers['Access-Control-Allow-Origin']).toBe('https://fnb-caffe-container.pages.dev');
    });
  });

  describe('errorResponse', () => {
    it('emits no ACAO when the caller origin is not allowlisted', () => {
      const res = errorResponse('Forbidden', 403, {}, 'https://malicious-site.com');
      expect(res.status).toBe(403);
      expect(res.headers.get('Access-Control-Allow-Origin')).toBeNull();
      expect(res.headers.get('Access-Control-Allow-Credentials')).toBeNull();
    });

    it('never emits wildcard * origin when returning error responses', () => {
      const res = errorResponse('Bad Request', 400);
      expect(res.status).toBe(400);
      expect(res.headers.get('Access-Control-Allow-Origin')).toBeNull();
      expect(res.headers.get('Access-Control-Allow-Credentials')).toBeNull();
    });

    it('dynamically reflects caller origin when valid', () => {
      const res = errorResponse('Unauthorized', 401, {}, 'https://auracafe.vn');
      expect(res.status).toBe(401);
      expect(res.headers.get('Access-Control-Allow-Origin')).toBe('https://auracafe.vn');
      expect(res.headers.get('Access-Control-Allow-Credentials')).toBe('true');
    });

    it('includes mutation headers in allowed headers', () => {
      const res = errorResponse('Internal Error', 500);
      expect(res.headers.get('Access-Control-Allow-Headers')).toContain('Idempotency-Key');
      expect(res.headers.get('Access-Control-Allow-Headers')).toContain('If-Match');
    });
  });
});
