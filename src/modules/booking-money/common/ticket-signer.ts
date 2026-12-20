import {
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  sign,
  verify,
  type KeyObject,
} from 'node:crypto';
import { Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

export interface TicketPayload {
  v: 1;
  /** Ticket number. */
  tn: string;
  /** Booking item id. */
  bi: number;
  /** Trip id. */
  tr: number;
  /** Trip unit id. */
  un: number;
  /** Booking reference. */
  bk: string;
}

/**
 * Signs ticket QR payloads with ES256 (ECDSA P-256 + SHA-256). Gates can verify
 * offline with the public key. In production both keys come from
 * `TICKET_SIGNING_PRIVATE_KEY` / `TICKET_SIGNING_PUBLIC_KEY` (PEM, `\n` allowed
 * for line breaks); elsewhere a throw-away pair is generated per process.
 */
@Injectable()
export class TicketSigner implements OnModuleInit {
  private readonly logger = new Logger(TicketSigner.name);
  private privateKey!: KeyObject;
  private publicKey!: KeyObject;

  constructor(private readonly config: ConfigService) {}

  onModuleInit(): void {
    const pem = (name: string) =>
      this.config.get<string>(name)?.replace(/\\n/g, '\n').trim() || undefined;
    const priv = pem('TICKET_SIGNING_PRIVATE_KEY');
    const pub = pem('TICKET_SIGNING_PUBLIC_KEY');
    if (priv) {
      this.privateKey = createPrivateKey(priv);
      this.publicKey = pub
        ? createPublicKey(pub)
        : createPublicKey(this.privateKey);
      return;
    }
    if (this.config.get<string>('NODE_ENV') === 'production') {
      throw new Error('TICKET_SIGNING_PRIVATE_KEY is required in production');
    }
    this.logger.warn(
      'TICKET_SIGNING_PRIVATE_KEY is not set; using a temporary key (tickets will not verify after a restart)',
    );
    const pair = generateKeyPairSync('ec', { namedCurve: 'P-256' });
    this.privateKey = pair.privateKey;
    this.publicKey = pair.publicKey;
  }

  /** The base64url payload and its base64url signature. */
  sign(payload: TicketPayload): { payload: string; signature: string } {
    const encoded = Buffer.from(JSON.stringify(payload)).toString('base64url');
    const signature = sign('sha256', Buffer.from(encoded), {
      key: this.privateKey,
      dsaEncoding: 'ieee-p1363',
    }).toString('base64url');
    return { payload: encoded, signature };
  }

  verify(payload: string, signature: string): boolean {
    try {
      return verify(
        'sha256',
        Buffer.from(payload),
        { key: this.publicKey, dsaEncoding: 'ieee-p1363' },
        Buffer.from(signature, 'base64url'),
      );
    } catch {
      return false;
    }
  }

  /** Reads a verified payload back; null when the signature or JSON is bad. */
  open(payload: string, signature: string): TicketPayload | null {
    if (!this.verify(payload, signature)) {
      return null;
    }
    try {
      return JSON.parse(
        Buffer.from(payload, 'base64url').toString('utf8'),
      ) as TicketPayload;
    } catch {
      return null;
    }
  }
}
