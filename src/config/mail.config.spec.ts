import { describe, expect, it } from 'vitest';
import { FileMailTransport, SmtpTransport } from '@nestjs/mail';
import { buildMailOptions } from './mail.config.js';

const cfg = (values: Record<string, string>) =>
  ({ get: (k: string) => values[k] }) as any;

describe('buildMailOptions', () => {
  it('sends through Gmail with CONTACT_EMAIL credentials', () => {
    const o = buildMailOptions(
      cfg({ CONTACT_EMAIL: 'me@gmail.com', CONTACT_EMAIL_PASSWORD: 'abcd efgh' }),
    );
    expect(o.transport).toBeInstanceOf(SmtpTransport);
    expect(o.from).toBe('FairPath <me@gmail.com>');
  });

  it('lets SMTP_URL win over the contact mailbox', () => {
    const o = buildMailOptions(
      cfg({
        SMTP_URL: 'smtp://u:p@smtp.example.com:587',
        CONTACT_EMAIL: 'me@gmail.com',
        CONTACT_EMAIL_PASSWORD: 'x',
        MAIL_FROM: 'Ops <ops@example.com>',
      }),
    );
    expect(o.transport).toBeInstanceOf(SmtpTransport);
    expect(o.from).toBe('Ops <ops@example.com>');
  });

  it('writes files in development when nothing is configured', () => {
    expect(buildMailOptions(cfg({})).transport).toBeInstanceOf(FileMailTransport);
  });

  it('refuses half a mailbox config', () => {
    expect(() => buildMailOptions(cfg({ CONTACT_EMAIL: 'me@gmail.com' }))).toThrow(
      /both be set/,
    );
  });

  it('refuses to start in production without credentials', () => {
    expect(() => buildMailOptions(cfg({ NODE_ENV: 'production' }))).toThrow(
      /production/,
    );
  });
});
