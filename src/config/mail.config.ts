import type { ConfigService } from '@nestjs/config';
import {
  FileMailTransport,
  SmtpTransport,
  type MailModuleOptions,
} from '@nestjs/mail';

const DEFAULT_SMTP_HOST = 'smtp.gmail.com';
const DEFAULT_SMTP_PORT = 465;

/**
 * Mail settings, read once at startup. First match wins:
 *
 * 1. `SMTP_URL`  e.g. `smtp://user:password@smtp.example.com:587`.
 * 2. `CONTACT_EMAIL` + `CONTACT_EMAIL_PASSWORD`  the mailbox the app sends from.
 *    For Gmail the password must be an app password (Google account >
 *    Security > 2-Step Verification > App passwords), not the login password.
 *    Host and port default to Gmail over TLS (`smtp.gmail.com:465`);
 *    override with `SMTP_HOST` / `SMTP_PORT` for another provider.
 * 3. Neither, outside production: messages are written as `.eml` files to
 *    `MAIL_DIR` (default `var/mail`) instead of being sent.
 *
 * Production with no credentials stops the app, so OTP emails are never
 * silently dropped. `MAIL_FROM` overrides the sender; by default it is
 * `FairPath <CONTACT_EMAIL>`.
 */
export function buildMailOptions(config: ConfigService): MailModuleOptions {
  const smtpUrl = config.get<string>('SMTP_URL')?.trim();
  const user = config.get<string>('CONTACT_EMAIL')?.trim();
  const pass = config.get<string>('CONTACT_EMAIL_PASSWORD');
  const from =
    config.get<string>('MAIL_FROM')?.trim() ||
    (user ? `FairPath <${user}>` : 'FairPath <no-reply@fairpath.local>');

  if (smtpUrl) {
    return { transport: new SmtpTransport({ url: smtpUrl, pool: true }), from };
  }

  if (user && pass) {
    const port = Number(config.get('SMTP_PORT')) || DEFAULT_SMTP_PORT;
    return {
      transport: new SmtpTransport({
        host: config.get<string>('SMTP_HOST')?.trim() || DEFAULT_SMTP_HOST,
        port,
        // 465 is TLS from the first byte; other ports upgrade with STARTTLS.
        secure: port === 465,
        auth: { user, pass },
        pool: true,
      }),
      from,
    };
  }

  if (user || pass) {
    throw new Error(
      'CONTACT_EMAIL and CONTACT_EMAIL_PASSWORD must both be set to send email',
    );
  }
  if (config.get<string>('NODE_ENV') === 'production') {
    throw new Error(
      'Set SMTP_URL, or CONTACT_EMAIL and CONTACT_EMAIL_PASSWORD, to send email in production',
    );
  }
  return {
    transport: new FileMailTransport({
      directory: config.get<string>('MAIL_DIR')?.trim() || 'var/mail',
    }),
    from,
  };
}
