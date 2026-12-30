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

/** Returns `true` for a real `YYYY-MM-DD` calendar date (rejects e.g. `2027-02-30`). */
export function isValidCalendarDate(value: string): boolean {
  try {
    parsePlainDate(value);
    return true;
  } catch {
    return false;
  }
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

export interface DigestWindowParams {
  digestTimeLocal: string;
  timezone: string;
  windowMinutes?: number;
  now?: Date;
}

export interface IsDigestDueParams extends DigestWindowParams {
  lastDigestSentLocalDate: string | null;
}

function hhmmToMinutes(value: string): number {
  const [hours, minutes] = value.split(':').map(Number);
  return (hours ?? 0) * 60 + (minutes ?? 0);
}

function subtractDays(dateYYYYMMDD: string, days: number): string {
  const { year, month, day } = parsePlainDate(dateYYYYMMDD);
  const d = new Date(Date.UTC(year, month - 1, day - days));
  const y = String(d.getUTCFullYear()).padStart(4, '0');
  const m = String(d.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(d.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${dd}`;
}

function resolveLocalInstantMsFallback(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
  tz: string,
): number {
  const targetUtc = Date.UTC(year, month - 1, day, hour, minute, 0);
  const formatter = new Intl.DateTimeFormat('en-US', {
    timeZone: tz,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  });
  let guess = targetUtc;
  for (let i = 0; i < 2; i += 1) {
    const parts = formatter.formatToParts(new Date(guess));
    const get = (type: Intl.DateTimeFormatPartTypes) =>
      Number(parts.find((p) => p.type === type)?.value ?? 0);
    const localAsUtc = Date.UTC(
      get('year'),
      get('month') - 1,
      get('day'),
      get('hour'),
      get('minute'),
      get('second'),
    );
    const diff = targetUtc - localAsUtc;
    if (diff === 0) break;
    guess += diff;
  }
  return guess;
}

/**
 * Returns the local calendar date (`YYYY-MM-DD`) on which the active digest delivery
 * window started when `now` falls inside `[digestTimeLocal, digestTimeLocal + windowMinutes)`,
 * wrapping cleanly past midnight for late-night digest times. Returns `null` outside the window.
 */
export function getDigestWindowStartDate(params: DigestWindowParams): string | null {
  const {
    digestTimeLocal,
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
  if (!Number.isFinite(windowMinutes) || windowMinutes <= 0 || windowMinutes >= 1440) {
    throw new Error(`Invalid windowMinutes (expected 1..1439): ${String(windowMinutes)}`);
  }
  const localDate = getLocalDateString(now, timezone);
  const localTime = getLocalTimeString(now, timezone);
  const localMinutes = hhmmToMinutes(localTime);
  const targetMinutes = hhmmToMinutes(digestTimeLocal);
  const rawEnd = targetMinutes + windowMinutes;

  if (rawEnd <= 1440) {
    if (localMinutes >= targetMinutes && localMinutes < rawEnd) {
      return localDate;
    }
    return null;
  }

  const overflowMinutes = rawEnd - 1440;
  if (localMinutes >= targetMinutes) {
    return localDate;
  }
  if (localMinutes < overflowMinutes) {
    return subtractDays(localDate, 1);
  }
  return null;
}

/**
 * Evaluates DST-safe daily digest eligibility in the hunt's local IANA timezone.
 * Bounds delivery to `[digestTimeLocal, digestTimeLocal + windowMinutes)` (wrapping past
 * midnight for late digest times) and compares `lastDigestSentLocalDate` against the date
 * the window started so wrapped digests never double-send or skip the next day.
 */
export function isDigestDue(params: IsDigestDueParams): boolean {
  const { lastDigestSentLocalDate } = params;
  if (lastDigestSentLocalDate !== null) {
    parsePlainDate(lastDigestSentLocalDate);
  }
  const windowStartDate = getDigestWindowStartDate(params);
  if (windowStartDate === null) {
    return false;
  }
  if (lastDigestSentLocalDate === null) {
    return true;
  }
  return lastDigestSentLocalDate < windowStartDate;
}

/**
 * Converts a `YYYY-MM-DD` lottery/waitlist deadline into the UTC `Date` corresponding to
 * `23:59:59` local wall-clock time in `tz` (using `Temporal` with `Intl` fallback).
 */
export function localDeadlineToUtcDate(deadlineDateYYYYMMDD: string, tz: string): Date {
  const { year, month, day } = parsePlainDate(deadlineDateYYYYMMDD);
  if (!isValidIanaTimezone(tz)) {
    throw new Error(`Invalid IANA timezone: ${tz}`);
  }
  const temporal = (globalThis as { Temporal?: typeof Temporal }).Temporal;
  if (temporal) {
    const zoned = temporal.PlainDateTime.from({
      year,
      month,
      day,
      hour: 23,
      minute: 59,
      second: 59,
      millisecond: 0,
    }).toZonedDateTime(tz, { disambiguation: 'later' });
    return new Date(zoned.epochMilliseconds);
  }
  return new Date(resolveLocalInstantMsFallback(year, month, day, 23, 59, tz) + 59_000);
}

/**
 * Returns the instant at which the last `days` local calendar days began in `tz`, counting the
 * local day containing `now` as the first (so `days = 1` is local midnight today).
 */
export function startOfRecentLocalDays(days: number, tz: string, now: Date = new Date()): Date {
  if (!Number.isInteger(days) || days < 1) {
    throw new Error(`Invalid day count: ${String(days)}`);
  }
  if (!isValidIanaTimezone(tz)) {
    throw new Error(`Invalid IANA timezone: ${tz}`);
  }
  const startDate = subtractDays(getLocalDateString(now, tz), days - 1);
  const temporal = (globalThis as { Temporal?: typeof Temporal }).Temporal;
  if (temporal) {
    return new Date(
      temporal.PlainDate.from(startDate).toZonedDateTime(tz).startOfDay().epochMilliseconds,
    );
  }
  const { year, month, day } = parsePlainDate(startDate);
  return new Date(resolveLocalInstantMsFallback(year, month, day, 0, 0, tz));
}

/**
 * Formats a `YYYY-MM-DD` lottery/waitlist deadline for senior-readable display
 * strictly in `tz` with timezone abbreviation (e.g., `Friday, Jan 15, 2027 — Apply by 11:59 PM EST`).
 */
export function formatLocalDeadline(deadlineDateYYYYMMDD: string, tz: string): string {
  const { year, month, day } = parsePlainDate(deadlineDateYYYYMMDD);
  if (!isValidIanaTimezone(tz)) {
    throw new Error(`Invalid IANA timezone: ${tz}`);
  }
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
    instantMs = resolveLocalInstantMsFallback(year, month, day, 23, 59, tz);
  }
  // Format calendar date independently of tz so UTC+7..UTC+14 zones never roll to the next day.
  const datePart = new Intl.DateTimeFormat('en-US', {
    timeZone: 'UTC',
    weekday: 'long',
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  }).format(new Date(Date.UTC(year, month - 1, day, 12, 0, 0)));
  const tzAbbr =
    new Intl.DateTimeFormat('en-US', {
      timeZone: tz,
      timeZoneName: 'short',
    })
      .formatToParts(new Date(instantMs))
      .find((p) => p.type === 'timeZoneName')?.value ?? tz;
  return `${datePart} — Apply by 11:59 PM ${tzAbbr}`;
}

/**
 * Formats an instant for senior-readable display strictly in `tz` with timezone abbreviation
 * (e.g., `Dec 30, 2026, 2:55 PM EST`).
 */
export function formatLocalDateTime(instant: Date | string, tz: string): string {
  const date = toInstantDate(instant);
  if (!isValidIanaTimezone(tz)) {
    throw new Error(`Invalid IANA timezone: ${tz}`);
  }
  return new Intl.DateTimeFormat('en-US', {
    timeZone: tz,
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    timeZoneName: 'short',
  }).format(date);
}
