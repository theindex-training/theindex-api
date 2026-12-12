import {
  createDecipheriv,
  createECDH,
  ECDH,
  hkdfSync,
  randomBytes,
} from 'crypto';
import { generateVAPIDKeys } from 'web-push';
import {
  PUSH_CONFIG,
  PUSH_SEND_INTERVAL_MS,
  PUSH_TRANSPORT,
  PushConfig,
  PushRequest,
  PushTransport,
} from '../../src/push/push-config';
import type { ProviderOverride } from './test-app';

/** A browser's subscription to a push service: its endpoint and the keys it decrypts with. */
export class FakeDevice {
  private readonly ecdh: ECDH = createECDH('prime256v1');
  private readonly authSecret = randomBytes(16);

  constructor(
    readonly endpoint = `https://fcm.googleapis.com/fcm/send/${randomBytes(8).toString('hex')}`,
  ) {
    this.ecdh.generateKeys();
  }

  get keys() {
    return {
      p256dh: this.ecdh.getPublicKey().toString('base64url'),
      auth: this.authSecret.toString('base64url'),
    };
  }

  /** Decrypts a push body as the browser does (RFC 8291, aes128gcm). */
  decrypt(body: Buffer): unknown {
    const salt = body.subarray(0, 16);
    const keyIdLength = body.readUInt8(20);
    const serverKey = body.subarray(21, 21 + keyIdLength);
    const content = body.subarray(21 + keyIdLength);

    const shared = this.ecdh.computeSecret(serverKey);
    const keyInfo = Buffer.concat([
      Buffer.from('WebPush: info\0'),
      this.ecdh.getPublicKey(),
      serverKey,
    ]);
    const ikm = Buffer.from(
      hkdfSync('sha256', shared, this.authSecret, keyInfo, 32),
    );
    const cek = Buffer.from(
      hkdfSync('sha256', ikm, salt, 'Content-Encoding: aes128gcm\0', 16),
    );
    const nonce = Buffer.from(
      hkdfSync('sha256', ikm, salt, 'Content-Encoding: nonce\0', 12),
    );
    const decipher = createDecipheriv('aes-128-gcm', cek, nonce);
    decipher.setAuthTag(content.subarray(content.length - 16));
    const padded = Buffer.concat([
      decipher.update(content.subarray(0, content.length - 16)),
      decipher.final(),
    ]);
    // The last record ends with a 2 delimiter, then zero padding.
    const end = padded.lastIndexOf(2);
    return JSON.parse(padded.subarray(0, end).toString('utf8'));
  }
}

/**
 * Stands in for the push services, an external boundary: records every request the API makes and
 * answers the status a test chooses for an endpoint (201 by default).
 */
export class FakePushServices implements PushTransport {
  readonly config: PushConfig = {
    ...generateVAPIDKeys(),
    subject: 'mailto:push-test@example.com',
  };
  readonly requests: PushRequest[] = [];
  private readonly statuses = new Map<string, number>();

  send(request: PushRequest): Promise<number> {
    this.requests.push(request);
    return Promise.resolve(this.statuses.get(request.endpoint) ?? 201);
  }

  answer(endpoint: string, status: number): void {
    this.statuses.set(endpoint, status);
  }

  reset(): void {
    this.requests.length = 0;
    this.statuses.clear();
  }

  /** What one device received, decrypted, oldest first. */
  received(device: FakeDevice): unknown[] {
    return this.requests
      .filter((r) => r.endpoint === device.endpoint)
      .map((r) => device.decrypt(r.body!));
  }

  /** The suite's overrides: these keys, this transport, and no timer (tests send by hand). */
  get overrides(): ProviderOverride[] {
    return [
      { provide: PUSH_CONFIG, useValue: this.config },
      { provide: PUSH_TRANSPORT, useValue: this },
      { provide: PUSH_SEND_INTERVAL_MS, useValue: 0 },
    ];
  }
}
