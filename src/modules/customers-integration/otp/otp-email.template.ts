import { html, type SafeHtml } from '@nestjs/mail';
import { BRAND, renderEmail } from '../common/email-layout.js';

export interface OtpEmail {
  subject: string;
  html: SafeHtml;
  text: string;
}

/** "5 minutes", "1 minute", "1 hour": what a person expects to read. */
function describeDuration(seconds: number): string {
  if (seconds >= 3600 && seconds % 3600 === 0) {
    const hours = seconds / 3600;
    return `${hours} hour${hours === 1 ? '' : 's'}`;
  }
  const minutes = Math.max(1, Math.floor(seconds / 60));
  return `${minutes} minute${minutes === 1 ? '' : 's'}`;
}

/** The sign-in code email: subject, branded HTML and a plain-text twin. */
export function renderOtpEmail(
  code: string,
  ttlSeconds: number,
  senderName: string = BRAND.name,
): OtpEmail {
  const validFor = describeDuration(ttlSeconds);
  const sender = senderName.trim() || BRAND.name;

  const body = html`
    <p style="margin:0 0 20px 0;">Use this code to finish signing in to ${sender}:</p>
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
      <tr>
        <td align="center" style="background:#eef6f7;border:1px solid #cfe5e8;border-radius:8px;padding:20px 12px;">
          <span style="font-family:'SFMono-Regular',Consolas,'Liberation Mono',Menlo,monospace;font-size:36px;font-weight:700;letter-spacing:10px;color:${BRAND.colorDark};">${code}</span>
        </td>
      </tr>
    </table>
    <p style="margin:20px 0 0 0;">This code expires in <strong>${validFor}</strong> and works only once.</p>
    <hr style="border:none;border-top:1px solid ${BRAND.line};margin:28px 0 20px 0;">
    <p style="margin:0;font-size:14px;color:${BRAND.muted};"><strong style="color:${BRAND.ink};">Didn't request this?</strong> You can safely ignore this email. Nobody can sign in without the code, so never share it with anyone, including ${sender} staff.</p>`;

  return {
    subject: `${code} is your ${sender} verification code`,
    html: renderEmail({
      preheader: `Your verification code is ${code}. It expires in ${validFor}.`,
      title: 'Your verification code',
      body,
      senderName: sender,
      footerNote: `You received this email because someone entered this address to sign in to ${sender}.`,
    }),
    text: [
      `Your ${sender} verification code`,
      '',
      `Code: ${code}`,
      '',
      `It expires in ${validFor} and works only once.`,
      '',
      "Didn't request this? Ignore this email. Never share the code with anyone.",
      '',
      `-- ${sender}`,
    ].join('\n'),
  };
}
