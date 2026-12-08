/**
 * The push services a browser's subscription may point at (pure). The API sends to the endpoint a
 * browser gives it, so only these hosts are accepted: Google's (Chrome, Edge on Android, Samsung
 * Internet), Apple's (Safari, the iPhone's home screen apps), Mozilla's (Firefox) and Microsoft's
 * (Edge on Windows).
 */
const PUSH_SERVICE_HOSTS = [
  'fcm.googleapis.com',
  'push.apple.com',
  'push.services.mozilla.com',
  'notify.windows.com',
];

/** An https address on a push service's host (or one of its subdomains). */
export function isPushServiceEndpoint(endpoint: string): boolean {
  let url: URL;
  try {
    url = new URL(endpoint);
  } catch {
    return false;
  }
  if (url.protocol !== 'https:' || url.username || url.password) return false;
  const host = url.hostname.toLowerCase();
  return PUSH_SERVICE_HOSTS.some(
    (allowed) => host === allowed || host.endsWith(`.${allowed}`),
  );
}
