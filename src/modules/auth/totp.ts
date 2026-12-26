import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import {
  decryptField,
  deriveKey,
  encryptField,
} from '../crew-management/common/field-crypto.js';

/** RFC 6238 TOTP (SHA-1, 6 digits, 30 s), as authenticator apps expect. */
const STEP_SECONDS = 30;
const DIGITS = 6;
/** Steps accepted on either side, for clock drift. */
const WINDOW = 1;
const BASE32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

export function base32Encode(data: Buffer): string {
  let bits = 0;
  let value = 0;
  let out = '';
  for (const byte of data) {
    value = ((value << 8) | byte) & 0xffff;
    bits += 8;
    while (bits >= 5) {
      out += BASE32[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  return bits > 0 ? out + BASE32[(value << (5 - bits)) & 31] : out;
}

export function base32Decode(text: string): Buffer {
  let bits = 0;
  let value = 0;
  const out: number[] = [];
  for (const char of text) {
    const index = BASE32.indexOf(char);
    if (index < 0) throw new Error('Not a base32 value');
    value = ((value << 5) | index) & 0xffff;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

export function totpCode(secret: Buffer, step: number): string {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const mac = createHmac('sha1', secret).update(counter).digest();
  const offset = mac[mac.length - 1]! & 0x0f;
  const number = mac.readUInt32BE(offset) & 0x7fffffff;
  return String(number % 10 ** DIGITS).padStart(DIGITS, '0');
}

/** The time step `code` belongs to, or `null` when it is wrong. */
export function matchTotp(
  secretBase32: string,
  code: string,
  now = Date.now(),
): number | null {
  if (!/^\d{6}$/.test(code)) return null;
  const secret = base32Decode(secretBase32);
  const current = Math.floor(now / 1000 / STEP_SECONDS);
  for (let step = current - WINDOW; step <= current + WINDOW; step++) {
    if (
      timingSafeEqual(Buffer.from(totpCode(secret, step)), Buffer.from(code))
    ) {
      return step;
    }
  }
  return null;
}

export function newTotpSecret(): string {
  return base32Encode(randomBytes(20));
}

export function otpauthUrl(secret: string, email: string): string {
  return `otpauth://totp/FairPath:${encodeURIComponent(email)}?secret=${secret}&issuer=FairPath`;
}

function secretKey(): Buffer {
  return deriveKey(
    process.env.DATA_ENCRYPTION_KEY,
    process.env.JWT_SECRET ?? '',
  );
}

export const sealTotpSecret = (secret: string) =>
  encryptField(secret, secretKey());
export const openTotpSecret = (stored: string) =>
  decryptField(stored, secretKey());
