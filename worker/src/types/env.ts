/**
 * Environment variable bindings for Cloudflare Worker
 * Typed interface for all env vars used across routes.
 */
export interface Env {
  // One explicitly reviewed storefront per pilot deployment; required in production.
  PILOT_TENANT_ID?: string;
  // D1 Database
  AURA_DB: import('@cloudflare/workers-types').D1Database;

 // Durable Objects — Realtime order broadcast
 ORDER_BROADCASTER: import('@cloudflare/workers-types').DurableObjectNamespace;
  // KV Namespace
  AUTH_KV: import('@cloudflare/workers-types').KVNamespace;

  // R2 Media Storage (optional — configure [[r2_buckets]] in wrangler.toml when provisioned)
  MEDIA_BUCKET?: import('@cloudflare/workers-types').R2Bucket;
  MEDIA_PUBLIC_BASE_URL?: string;

  // Auth
  JWT_SECRET: string;
  JWT_EXPIRY_SECONDS?: string;
  RESET_KEY?: string;
  CORS_ORIGIN?: string;
  JWT_AUDIENCE?: string;
  JWT_ISSUER?: string;

  // PayOS (Legacy single-store / platform fallback for 'default' tenant only)
  PAYOS_CLIENT_ID?: string;
  PAYOS_API_KEY?: string;
  PAYOS_CHECKSUM_KEY?: string;

  // SaaS Platform PayOS (subscription fees collected by platform)
  SAAS_PAYOS_CLIENT_ID?: string;
  SAAS_PAYOS_API_KEY?: string;
  SAAS_PAYOS_CHECKSUM_KEY?: string;

  // AES-256-GCM master key (32 bytes base64/hex) for encrypting per-tenant merchant secrets
  TENANT_SECRETS_KEY?: string;

  // SaaS root domain for subdomain routing (e.g., auracafe.vn)
  SAAS_PLATFORM_DOMAIN?: string;

  // Frontend base URL (for payment return URLs)
  FE_BASE_URL?: string;

  // Telegram
  TELEGRAM_BOT_TOKEN?: string;
  TELEGRAM_CHAT_ID?: string;

  // SLA
  SLA_THRESHOLD_MINUTES?: string;

  // Mixpost
  MIXPOST_API_URL?: string;
  MIXPOST_API_TOKEN?: string;
  MIXPOST_ACCOUNTS?: string;
  MIXPOST_TENANT_ACCOUNTS_JSON?: string;

  // pretix
  PRETIX_API_URL?: string;
  PRETIX_API_TOKEN?: string;
  PRETIX_ORGANIZER?: string;
  PRETIX_WEBHOOK_SECRET?: string;

  // ERPNext
  ERPNEXT_URL?: string;
  ERPNEXT_API_KEY?: string;
  ERPNEXT_API_SECRET?: string;
  ERPNEXT_SYNC_ENABLED?: string;

  // Email (Resend primary, SendGrid fallback)
  RESEND_API_KEY?: string;
  SENDGRID_API_KEY?: string;

  // SpeedSMS / SMS Webhook
  SPEEDSMS_API_KEY?: string;
  SPEEDSMS_API_SECRET?: string;
  SMS_WEBHOOK_URL?: string;
  SMS_WEBHOOK_SECRET?: string;

  // Web Push
  VAPID_PUBLIC_KEY?: string;
  VAPID_PRIVATE_KEY?: string;
  VAPID_EMAIL?: string; // mailto: contact for VAPID

  // Zalo
  ZALO_APP_ID?: string;
  ZALO_APP_SECRET?: string;
  ZALO_ACCESS_TOKEN?: string;
  ZALO_OA_ACCESS_TOKEN?: string;
  ZALO_REFRESH_TOKEN?: string;
  ZALO_OA_TOKEN?: string;
  ZALO_OTP_TEMPLATE_ID?: string;
  ZALO_ZNS_TEMPLATE_OTP?: string;
  ZALO_ZNS_TEMPLATE_GENERAL_PROMOTION?: string;

  // Mautic
  MAUTIC_API_URL?: string;
  MAUTIC_API_USER?: string;
  MAUTIC_API_PASSWORD?: string;

  // Cal.com
  CAL_WEBHOOK_SECRET?: string;

  // Xibo (Signage)
  XIBO_API_URL?: string;
  XIBO_API_KEY?: string;

  // Cron
  CRON_SECRET?: string;

  // QR Table Ordering
  QR_SIGNING_SECRET?: string;

  // Home Assistant
  HA_URL?: string;
  HA_TOKEN?: string;
  HA_MOCK?: string;
  HA_WEBHOOK_SECRET?: string;

  // TastyIgniter (POS/Order sync)
  TASTYIGNITER_URL?: string;
  TASTYIGNITER_API_KEY?: string;
  TASTYIGNITER_SYNC_ENABLED?: string;
  TASTYIGNITER_WEBHOOK_SECRET?: string;

  // Frigate (NVR/camera events)
  FRIGATE_URL?: string;
  FRIGATE_API_KEY?: string;
  FRIGATE_SYNC_ENABLED?: string;

  // General
  ENVIRONMENT?: string;
  CASH_RECONCILIATION_ENABLED?: string;
  AURA_KV?: import('@cloudflare/workers-types').KVNamespace;
  KV_CACHE?: import('@cloudflare/workers-types').KVNamespace;
  GIT_COMMIT_SHA?: string;

  // Cloudflare Workers AI
  AI?: unknown;

  // Dynamic access for legacy patterns
  [key: string]: unknown;
}

export type { MixpostEnv } from '../tree/mixpost/types';
