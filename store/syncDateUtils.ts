import { asLocalDateTime, asUtcDateTime } from '../utils/dateTime';

/**
 * Legacy dates are written as `` `${d.getDate()}-${MonthConstant[d.getMonth()]}-${d.getFullYear()}` ``
 * → e.g. "2-July-2026": no zero-padding, FULL month name (see store/commands.ts).
 * The server speaks ISO "YYYY-MM-DD". These converters are the single bridge and
 * never throw — a malformed value returns null so the caller can skip it.
 */
/** `"2-July-2026"` → `"2026-07-02"`, or null when malformed/impossible. */
export const legacyToIso = (legacy: string): string | null => {
  const parsed = asUtcDateTime(legacy.trim(), 'D-MMMM-YYYY', true);
  return parsed.isValid() ? parsed.format('YYYY-MM-DD') : null;
};

/** `"2026-07-02"` → `"2-July-2026"`, or null when malformed/impossible. */
export const isoToLegacy = (iso: string): string | null => {
  const parsed = asUtcDateTime(iso, 'YYYY-MM-DD', true);
  return parsed.isValid() ? parsed.format('D-MMMM-YYYY') : null;
};

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Epoch ms → legacy `"2-July-2026"`, for refreshing a display string from a
 * server clock.
 *
 * The server holds two kinds of value here:
 *  - a calendar day, sent by `/sync` as UTC midnight (`legacyToMs`). Read in
 *    UTC, or a device west of UTC shows the day before.
 *  - the moment it happened, set by the server itself (`Date.now()` when a
 *    path is completed through the API or a shared turn). Read in the
 *    device's own time zone: in UTC, completing at 4 AM in India (22:30 UTC
 *    the day before) showed yesterday's date.
 * A real moment that lands exactly on UTC midnight to the millisecond is the
 * one case read as a day, and it is off by at most that one day.
 */
export const msToLegacy = (ms: number): string => {
  const parsed = ms % DAY_MS === 0 ? asUtcDateTime(ms) : asLocalDateTime(ms);
  return parsed.isValid() ? parsed.format('D-MMMM-YYYY') : '';
};

/** Legacy `"2-July-2026"` → epoch ms (UTC midnight), or null when malformed. */
export const legacyToMs = (legacy: string): number | null => {
  const iso = legacyToIso(legacy);
  return iso === null ? null : asUtcDateTime(iso, 'YYYY-MM-DD', true).valueOf();
};
