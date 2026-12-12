import { generateRequestDetails } from 'web-push';

/**
 * The VAPID keys the API signs its pushes with (`npx web-push generate-vapid-keys`) and a contact
 * for the push services (`mailto:` or `https:`). Without them push is off: the settings page says
 * so and nothing is sent.
 */
export interface PushConfig {
  publicKey: string;
  privateKey: string;
  subject: string;
}

export const PUSH_CONFIG = Symbol('PUSH_CONFIG');

export function pushConfigFromEnv(
  env: NodeJS.ProcessEnv = process.env,
): PushConfig | null {
  const publicKey = env.VAPID_PUBLIC_KEY?.trim();
  const privateKey = env.VAPID_PRIVATE_KEY?.trim();
  const subject = env.VAPID_SUBJECT?.trim();
  if (!publicKey || !privateKey || !subject) return null;
  return { publicKey, privateKey, subject };
}

export const PUSH_CONFIG_PROVIDER = {
  provide: PUSH_CONFIG,
  useFactory: () => pushConfigFromEnv(),
};

/** One encrypted message for one device, as web-push builds it. */
export interface PushRequest {
  endpoint: string;
  headers: Record<string, string | number>;
  body: Buffer | null;
}

/**
 * Hands a message to the device's push service and answers its HTTP status (0 when it couldn't be
 * reached). The boundary tests replace.
 */
export interface PushTransport {
  send(request: PushRequest): Promise<number>;
}

export const PUSH_TRANSPORT = Symbol('PUSH_TRANSPORT');

const SEND_TIMEOUT_MS = 10_000;

export const PUSH_TRANSPORT_PROVIDER = {
  provide: PUSH_TRANSPORT,
  useValue: {
    async send(request: PushRequest): Promise<number> {
      const headers: Record<string, string> = {};
      for (const [name, value] of Object.entries(request.headers)) {
        // fetch works out the length of the body itself.
        if (name.toLowerCase() !== 'content-length') {
          headers[name] = String(value);
        }
      }
      try {
        const response = await fetch(request.endpoint, {
          method: 'POST',
          headers,
          body: request.body ? new Uint8Array(request.body) : undefined,
          signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
        });
        return response.status;
      } catch {
        return 0;
      }
    },
  } satisfies PushTransport,
};

/** How often the sender looks for notifications to push; 0 stops it (tests run it by hand). */
export const PUSH_SEND_INTERVAL_MS = Symbol('PUSH_SEND_INTERVAL_MS');
export const PUSH_SEND_INTERVAL_PROVIDER = {
  provide: PUSH_SEND_INTERVAL_MS,
  useValue: 15_000,
};

/** A day: what is still undelivered then (a phone off) is dropped by its push service. */
export const PUSH_TTL_SECONDS = 24 * 60 * 60;

/** Builds the encrypted request for one device (`web-push`, aes128gcm, VAPID-signed). */
export function buildPushRequest(
  config: PushConfig,
  subscription: { endpoint: string; p256dh: string; auth: string },
  payload: string,
  topic?: string,
): PushRequest {
  const details = generateRequestDetails(
    {
      endpoint: subscription.endpoint,
      keys: { p256dh: subscription.p256dh, auth: subscription.auth },
    },
    payload,
    {
      vapidDetails: {
        subject: config.subject,
        publicKey: config.publicKey,
        privateKey: config.privateKey,
      },
      TTL: PUSH_TTL_SECONDS,
      ...(topic ? { topic } : {}),
    },
  );
  return {
    endpoint: details.endpoint,
    headers: details.headers,
    body: details.body ?? null,
  };
}
