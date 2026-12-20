import {
  createCipheriv,
  createDecipheriv,
  createHash,
  hkdfSync,
  randomBytes,
} from 'node:crypto';

/**
 * AES-256-GCM for sensitive identifiers (licence and ID numbers). Stored as
 * `enc:v1:<iv>:<tag>:<ciphertext>` (base64url), so the key can be rotated by
 * bumping the version.
 */
const PREFIX = 'enc:v1:';

/**
 * Derives the 32-byte key. `DATA_ENCRYPTION_KEY` is used when set (any string
 * of 32+ characters); otherwise the key is derived from `JWT_SECRET`, which is
 * required to be 32+ characters anyway.
 */
export function deriveKey(
  dataKey: string | undefined,
  jwtSecret: string,
): Buffer {
  const secret = dataKey && dataKey.length >= 32 ? dataKey : jwtSecret;
  if (!secret || secret.length < 32) {
    throw new Error(
      'DATA_ENCRYPTION_KEY or JWT_SECRET (32+ chars) is required',
    );
  }
  const salt = createHash('sha256').update('fairpath:field-crypto:v1').digest();
  return Buffer.from(
    hkdfSync('sha256', secret, salt, 'crew-document-number', 32),
  );
}

export function encryptField(plain: string, key: Buffer): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const body = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${PREFIX}${[iv, tag, body].map((b) => b.toString('base64url')).join(':')}`;
}

export function decryptField(stored: string, key: Buffer): string {
  if (!stored.startsWith(PREFIX)) {
    throw new Error('Not an encrypted value');
  }
  const [iv, tag, body] = stored
    .slice(PREFIX.length)
    .split(':')
    .map((p) => Buffer.from(p, 'base64url'));
  const decipher = createDecipheriv('aes-256-gcm', key, iv!);
  decipher.setAuthTag(tag!);
  return Buffer.concat([decipher.update(body!), decipher.final()]).toString(
    'utf8',
  );
}
