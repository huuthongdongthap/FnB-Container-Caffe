/**
 * Email Utility — Resend (primary) / SendGrid (fallback) HTTP API wrapper for Cloudflare Workers
 */

import { createLogger } from '../middleware/logger';

const log = createLogger({ route: 'email.send' });

const RESEND_API = 'https://api.resend.com/emails';
const SENDGRID_API = 'https://api.sendgrid.com/v3/mail/send';

export interface SendEmailOpts {
  to: string;
  subject: string;
  html: string;
  text?: string;
}

export interface EmailEnv {
  RESEND_API_KEY?: string;
  SENDGRID_API_KEY?: string;
  EMAIL_FROM?: string;
  EMAIL_FROM_NAME?: string;
}

function maskRecipient(email: string): string {
  const atIndex = email.indexOf('@');
  if (atIndex <= 0) return '***';
  const local = email.slice(0, atIndex);
  const domain = email.slice(atIndex + 1);
  return `${local[0]}***@${domain}`;
}

export async function sendEmail(env: EmailEnv, opts: SendEmailOpts): Promise<boolean> {
  const { to, subject, html, text } = opts;
  const maskedTo = to ? maskRecipient(to) : '';

  if (!env.RESEND_API_KEY && !env.SENDGRID_API_KEY) {
    log.warn('No email provider configured (RESEND_API_KEY / SENDGRID_API_KEY missing) — skipping email', { to: maskedTo });
    return false;
  }

  if (!to || !subject || !html) {
    log.warn('Missing required email fields', { hasTo: !!to, hasSubject: !!subject, hasHtml: !!html });
    return false;
  }

  const fromEmail = env.EMAIL_FROM || 'aura@fnb-caffe-container.pages.dev';
  const fromName = env.EMAIL_FROM_NAME || 'AURA CAFE';

  if (env.RESEND_API_KEY) {
    const resendPayload: Record<string, unknown> = {
      from: `${fromName} <${fromEmail}>`,
      to: [to],
      subject,
      html,
    };
    if (text) {
      resendPayload.text = text;
    }

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 10000);
    try {
      const response = await fetch(RESEND_API, {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${env.RESEND_API_KEY}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(resendPayload),
        signal: controller.signal,
      });

      if (response.ok) {
        log.info('email_sent', { provider: 'resend', to: maskedTo });
        return true;
      }

      const body = await response.text();
      log.error('resend_error', { status: response.status, body: body.slice(0, 200), to: maskedTo });
      return false;
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      log.error('resend_network_error', { message, to: maskedTo });
      return false;
    } finally {
      clearTimeout(timeout);
    }
  }

  const payload: Record<string, unknown> = {
    personalizations: [{ to: [{ email: to }] }],
    from: { email: fromEmail, name: fromName },
    subject,
    content: [{ type: 'text/html', value: html }]
  };

  if (text) {
    (payload.content as Array<Record<string, string>>).push({ type: 'text/plain', value: text });
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 10000);
  try {
    const response = await fetch(SENDGRID_API, {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${env.SENDGRID_API_KEY}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify(payload),
      signal: controller.signal
    });

    if (response.ok) {
      log.info('email_sent', { provider: 'sendgrid', to: maskedTo });
      return true;
    }

    const body = await response.text();
    log.error('sendgrid_error', { status: response.status, body: body.slice(0, 200), to: maskedTo });
    return false;
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    log.error('sendgrid_network_error', { message, to: maskedTo });
    return false;
  } finally {
    clearTimeout(timeout);
  }
}
