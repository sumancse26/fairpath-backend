import { describe, expect, it } from 'vitest';
import { renderOtpEmail } from './otp-email.template.js';
import { renderEmail } from '../common/email-layout.js';
import { html } from '@nestjs/mail';

describe('renderOtpEmail', () => {
  const mail = renderOtpEmail('491823', 300);

  it('puts the code in the subject, preheader, HTML and text', () => {
    expect(mail.subject).toBe('491823 is your FairPath verification code');
    expect(mail.html.value).toContain('491823');
    expect(mail.html.value).toContain('Your verification code is 491823. It expires in 5 minutes.');
    expect(mail.text).toContain('Code: 491823');
  });

  it('states the lifetime in plain words', () => {
    expect(mail.html.value).toContain('<strong>5 minutes</strong>');
    expect(renderOtpEmail('111111', 60).text).toContain('1 minute and');
    expect(renderOtpEmail('111111', 3600).text).toContain('1 hour and');
    expect(renderOtpEmail('111111', 7200).text).toContain('2 hours and');
  });

  it('is a complete, table-based, inline-styled document', () => {
    expect(mail.html.value.startsWith('<!DOCTYPE html>')).toBe(true);
    expect(mail.html.value).toContain('role="presentation"');
    expect(mail.html.value).toContain('max-width:600px');
    expect(mail.html.value).not.toContain('<style');
    expect(mail.html.value).not.toContain('<script');
  });

  it('warns not to share the code', () => {
    expect(mail.text).toMatch(/never share/i);
    expect(mail.html.value).toMatch(/never share/i);
  });
});

describe('renderEmail', () => {
  it('escapes untrusted text in the title, preheader and footer', () => {
    const out = renderEmail({
      preheader: '<img src=x onerror=1>',
      title: '<script>alert(1)</script>',
      body: html`<p>${'<b>x</b>'}</p>`,
      footerNote: '"><svg onload=1>',
    }).value;
    expect(out).not.toContain('<script>');
    expect(out).not.toContain('<img');
    expect(out).not.toContain('<svg');
    expect(out).not.toContain('<b>x</b>');
    expect(out).toContain('&lt;script&gt;');
  });
});

describe('white-label OTP email', () => {
  const mail = renderOtpEmail('491823', 300, 'Greenline Paribahan');

  it('speaks in the operator name', () => {
    expect(mail.subject).toBe('491823 is your Greenline Paribahan verification code');
    expect(mail.html.value).toContain('signing in to Greenline Paribahan');
    expect(mail.html.value).toContain('Greenline Paribahan. All rights reserved.');
    expect(mail.text).toContain('-- Greenline Paribahan');
  });

  it('credits the platform only when the operator is someone else', () => {
    expect(mail.html.value).toContain('Powered by FairPath');
    expect(renderOtpEmail('491823', 300).html.value).not.toContain('Powered by');
  });

  it('escapes an operator name containing markup', () => {
    const out = renderOtpEmail('491823', 300, '<b>Evil</b> Bus').html.value;
    expect(out).not.toContain('<b>Evil</b>');
    expect(out).toContain('&lt;b&gt;Evil&lt;/b&gt; Bus');
  });
});
