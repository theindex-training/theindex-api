/**
 * A registration's source: the front's `?from=` (a gym's QR poster, Instagram), kept with the
 * registration to see which links bring people. Lower case letters, digits and hyphens, up to 60.
 */
const SOURCE_PATTERN = /^[a-z0-9](?:[a-z0-9-]{0,58}[a-z0-9])?$/;

/**
 * The source as stored: trimmed and lower-cased, or undefined for anything else (missing, not
 * text, or not a source's shape). Never a reason to refuse a registration.
 */
export function registrationSource(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const source = value.trim().toLowerCase();
  return SOURCE_PATTERN.test(source) ? source : undefined;
}
