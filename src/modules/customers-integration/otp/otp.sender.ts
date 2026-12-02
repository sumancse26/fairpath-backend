import { Injectable } from '@nestjs/common';
import { Mailer } from '@nestjs/mail';
import { renderOtpEmail } from './otp-email.template.js';

/** Delivers a one-time code to the person who asked for it. */
export abstract class OtpSender {
  /** `senderName` is the operator the customer is signing in to (white-label). */
  abstract send(
    email: string,
    code: string,
    ttlSeconds: number,
    senderName?: string,
  ): Promise<void>;
}

/** Sends the code by email through the app's configured mail transport. */
@Injectable()
export class EmailOtpSender extends OtpSender {
  constructor(private readonly mailer: Mailer) {
    super();
  }

  async send(
    email: string,
    code: string,
    ttlSeconds: number,
    senderName?: string,
  ): Promise<void> {
    const { subject, html, text } = renderOtpEmail(code, ttlSeconds, senderName);
    await this.mailer.send({ to: email, subject, html, text });
  }
}
