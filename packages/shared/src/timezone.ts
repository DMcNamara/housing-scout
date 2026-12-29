export const DEFAULT_TIMEZONE = 'America/New_York';
export const DEFAULT_DIGEST_TIME_LOCAL = '08:00';
export const DEFAULT_DIGEST_WINDOW_MINUTES = 120;

const LOCAL_TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
const DATE_ONLY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

function toInstantDate(instant: Date | string): Date {
  const date = typeof instant === 'string' ? new Date(instant) : instant;
  if (Number.isNaN(date.getTime())) {
    throw new Error(`Invalid instant: ${String(instant)}`);
  }
  return date;
}

function parsePlainDate(value: string): { year: number; month: number; day: number } {
  const match = DATE_ONLY_RE.exec(value);
  if (!match) {
    throw new Error(`Invalid YYYY-MM-DD date string: ${value}`);
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  // Verify calendar date validity (e.g. reject 2026-02-30)
  const probe = new Date(Date.UTC(year, month - 1, day));
  if (
    probe.getUTCFullYear() !== year ||
    probe.getUTCMonth() + 1 !== month ||
    probe.getUTCDate() !== day
  ) {
    throw new Error(`Invalid calendar date: ${value}`);
  }
  return { year, month, day };
}

export function isValidIanaTimezone(tz: string): boolean {
  if (!tz || typeof tz !== 'string') return false;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

export function isValidLocalTimeHHMM(value: string): boolean {
  return LOCAL_TIME_RE.test(value);
}

/**
 * Returns the calendar date (`YYYY-MM-DD`) for `instant` in IANA timezone `tz`.
 * Uses Node 26 native `Temporal` when available, with an `Intl.DateTimeFormat` fallback
 * for older browser runtimes.
 */
export function getLocalDateString(instant: Date | string, tz: string): string {
  const date = toInstantDate(instant);
  const temporal = (globalThis as { Temporal?: typeof Temporal }).Temporal;
  if (temporal) {
    return temporal.Instant.fromEpochMilliseconds(date.getTime())
      .toZonedDateTimeISO(tz)
      .toPlainDate()
      .toString();
  }
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: tz,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(date);
  const year = parts.find((p) => p.type === 'year')?.value;
  const month = parts.find((p) => p.type === 'month')?.value;
  const day = parts.find((p) => p.type === 'day')?.value;
  return `${year}-${month}-${day}`;
}

/**
 * Returns the 24-hour local wall clock time (`HH:mm`) for `instant` in IANA timezone `tz`.
 */
export function getLocalTimeString(instant: Date | string, tz: string): string {
  const date = toInstantDate(instant);
  const temporal = (globalThis as { Temporal?: typeof Temporal }).Temporal;
  if (temporal) {
    const t = temporal.Instant.fromEpochMilliseconds(date.getTime())
      .toZonedDateTimeISO(tz)
      .toPlainTime();
    return `${String(t.hour).padStart(2, '0')}:${String(t.minute).padStart(2, '0')}`;
  }
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: tz,
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(date);
  const hour = parts.find((p) => p.type === 'hour')?.value ?? '00';
  const minute = parts.find((p) => p.type === 'minute')?.value ?? '00';
  return `${hour}:${minute}`;
}

/**
 * Returns `true` strictly after `23:59:59` local time on `deadlineDateYYYYMMDD` in `tz`.
 * Protects NY/MA housing lotteries from being prematurely marked closed at UTC midnight.
 */
export function isDeadlinePassed(
  deadlineDateYYYYMMDD: string,
  tz: string,
  now: Date = new Date(),
): boolean {
  const { year, month, day } = parsePlainDate(deadlineDateYYYYMMDD);
  const temporal = (globalThis as { Temporal?: typeof Temporal }).Temporal;
  if (temporal) {
    const cutoff = temporal.PlainDateTime.from({
      year,
      month,
      day,
      hour: 23,
      minute: 59,
      second: 59,
      millisecond: 999,
    }).toZonedDateTime(tz, { disambiguation: 'later' });
    return now.getTime() > cutoff.epochMilliseconds;
  }
  const localToday = getLocalDateString(now, tz);
  return localToday > deadlineDateYYYYMMDD;
}

export interface IsDigestDueParams {
  digestTimeLocal: string;
  lastDigestSentLocalDate: string | null;
  timezone: string;
  windowMinutes?: number;
  now?: Date;
}

function hhmmToMinutes(value: string): number {
  const [hours, minutes] = value.split(':').map(Number);
  return (hours ?? 0) * 60 + (minutes ?? 0);
}

/**
 * Evaluates DST-safe daily digest eligibility in the hunt's local IANA timezone.
 * Bounds delivery to `[digestTimeLocal, digestTimeLocal + windowMinutes)` so late-night
 * hourly sweeps wait for the next morning rather than sending at e.g. 11:00 PM.
 */
export function isDigestDue(params: IsDigestDueParams): boolean {
  const {
    digestTimeLocal,
    lastDigestSentLocalDate,
    timezone,
    windowMinutes = DEFAULT_DIGEST_WINDOW_MINUTES,
    now = new Date(),
  } = params;
  if (!isValidIanaTimezone(timezone)) {
    throw new Error(`Invalid IANA timezone: ${timezone}`);
  }
  if (!isValidLocalTimeHHMM(digestTimeLocal)) {
    throw new Error(`Invalid local digest time (expected HH:mm): ${digestTimeLocal}`);
  }
  const localDate = getLocalDateString(now, timezone);
  const localTime = getLocalTimeString(now, timezone);
  const localMinutes = hhmmToMinutes(localTime);
  const targetMinutes = hhmmToMinutes(digestTimeLocal);
  const windowEndMinutes = Math.min(1440, targetMinutes + windowMinutes);

  if (localMinutes < targetMinutes || localMinutes >= windowEndMinutes) {
    return false;
  }
  if (lastDigestSentLocalDate === null) {
    return true;
  }
  return lastDigestSentLocalDate < localDate;
}

/**
 * Formats a `YYYY-MM-DD` lottery/waitlist deadline for senior-readable display
 * strictly in `tz` with timezone abbreviation (e.g., `Friday, Jan 15, 2027 — Apply by 11:59 PM EST`).
 */
export function formatLocalDeadline(deadlineDateYYYYMMDD: string, tz: string): string {
  const { year, month, day } = parsePlainDate(deadlineDateYYYYMMDD);
  const temporal = (globalThis as { Temporal?: typeof Temporal }).Temporal;
  let instantMs: number;
  if (temporal) {
    instantMs = temporal.PlainDateTime.from({
      year,
      month,
      day,
      hour: 23,
      minute: 59,
      second: 0,
    }).toZonedDateTime(tz, { disambiguation: 'later' }).epochMilliseconds;
  } else {
    instantMs = Date.UTC(year, month - 1, day, 17, 0, 0);
  }
  const datePart = new Intl.DateTimeFormat('en-US', {
    timeZone: tz,
    weekday: 'long',
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  }).format(new Date(instantMs));
  const tzAbbr =
    new Intl.DateTimeFormat('en-US', {
      timeZone: tz,
      timeZoneName: 'short',
    })
      .formatToParts(new Date(instantMs))
      .find((p) => p.type === 'timeZoneName')?.value ?? tz;
  return `${datePart} — Apply by 11:59 PM ${tzAbbr}`;
}
