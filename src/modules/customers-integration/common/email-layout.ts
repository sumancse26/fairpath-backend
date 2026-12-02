import { html, type SafeHtml } from '@nestjs/mail';

/** Brand look shared by every email the platform sends. */
export const BRAND = {
  name: 'FairPath',
  color: '#0e6b73',
  colorDark: '#0a5057',
  ink: '#1c2430',
  muted: '#5b6675',
  line: '#dfe3e8',
  page: '#f3f5f7',
  font: "-apple-system,'Segoe UI',Roboto,Helvetica,Arial,sans-serif",
} as const;

export interface EmailLayoutOptions {
  /** Short summary shown next to the subject in the inbox list; hidden in the body. */
  preheader: string;
  /** Main heading of the message. */
  title: string;
  /** Message content; build it with `html` so interpolated values are escaped. */
  body: SafeHtml;
  /** Name in the header and copyright: the operator for white-label mail. Default FairPath. */
  senderName?: string;
  /** Small print under the card, e.g. why the recipient got this email. */
  footerNote?: string;
}

/**
 * Wraps content in the branded email frame.
 *
 * Email clients ignore most modern CSS, so this is a centred 600px table with
 * inline styles only: it renders the same in Gmail, Outlook and Apple Mail, and
 * collapses to the screen width on phones.
 */
export function renderEmail(options: EmailLayoutOptions): SafeHtml {
  const year = new Date().getUTCFullYear();
  const sender = options.senderName?.trim() || BRAND.name;
  // Shown only when the operator is not FairPath itself.
  const poweredBy = sender === BRAND.name ? null : html`<div style="margin-top:4px;">Powered by ${BRAND.name}</div>`;
  return html`<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="x-apple-disable-message-reformatting">
  <title>${options.title}</title>
</head>
<body style="margin:0;padding:0;background:${BRAND.page};">
  <div style="display:none;max-height:0;overflow:hidden;opacity:0;color:${BRAND.page};">${options.preheader}</div>
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:${BRAND.page};">
    <tr>
      <td align="center" style="padding:32px 16px;">
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:600px;">
          <tr>
            <td style="padding:0 4px 16px 4px;font-family:${BRAND.font};font-size:22px;font-weight:700;color:${BRAND.color};letter-spacing:0.5px;">${sender}</td>
          </tr>
          <tr>
            <td style="background:#ffffff;border:1px solid ${BRAND.line};border-top:4px solid ${BRAND.color};border-radius:8px;padding:36px 32px;font-family:${BRAND.font};color:${BRAND.ink};font-size:16px;line-height:1.6;">
              <h1 style="margin:0 0 16px 0;font-size:22px;line-height:1.3;color:${BRAND.ink};">${options.title}</h1>
              ${options.body}
            </td>
          </tr>
          <tr>
            <td style="padding:20px 8px 0 8px;font-family:${BRAND.font};font-size:12px;line-height:1.6;color:${BRAND.muted};text-align:center;">
              ${options.footerNote ?? ''}
              <div style="margin-top:8px;">&copy; ${year} ${sender}. All rights reserved.</div>
              ${poweredBy}
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;
}
