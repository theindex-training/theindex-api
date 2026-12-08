/**
 * Quiet hours (pure): a window of the gym's clock (Europe/Sofia) in which nothing is pushed; what
 * comes in it waits until it ends. 22:00 – 07:00 until the person changes it.
 */
export interface QuietHours {
  enabled: boolean;
  /** "HH:mm", the gym's clock. */
  start: string;
  end: string;
}

export const DEFAULT_QUIET_HOURS: QuietHours = {
  enabled: true,
  start: '22:00',
  end: '07:00',
};

/** "HH:mm" from 00:00 to 23:59. */
export const CLOCK_PATTERN = /^([01]\d|2[0-3]):[0-5]\d$/;

const sofiaClock = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Europe/Sofia',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});

const minutesOf = (clock: string): number => {
  const [h, m] = clock.split(':').map(Number);
  return h * 60 + m;
};

/** Minutes since midnight on the gym's clock. */
export function sofiaMinutes(now: Date): number {
  return minutesOf(sofiaClock.format(now));
}

/**
 * Whether `now` falls in the quiet hours: from `start` (included) to `end` (excluded), across
 * midnight when `start` is later. The same start and end mean no quiet hours.
 */
export function inQuietHours(now: Date, quiet: QuietHours): boolean {
  if (!quiet.enabled) return false;
  const start = minutesOf(quiet.start);
  const end = minutesOf(quiet.end);
  if (start === end) return false;
  const minute = sofiaMinutes(now);
  return start < end
    ? minute >= start && minute < end
    : minute >= start || minute < end;
}
