import type { SehajPathSlot } from '@api/generated/types.gen';
import { SEHAJ_PATH_ENFORCE_EDIT_BOOKING_LEAD_TIME } from '@env';
import {
  addLocalDays,
  addMinutes,
  asLocalDateTime,
  ceilToLocalMinute,
  endOfLocalDayExclusive,
  isAfter,
  isBefore,
  isSameOrBeforeDateTime,
  MINUTE_MS,
  startOfLocalDay,
} from '../utils/dateTime';

/** Calendar availability rules shared by slot booking and live reading. */

/** A time somebody could take, as the picker shows it. */
export interface OpenSlot {
  startsAt: Date;
  endsAt: Date;
  /** The requested length, in minutes. Always exactly `durationMinutes`. */
  minutes: number;
}

export type SelectedSlotAvailability =
  | { available: true; slot: OpenSlot }
  | {
      available: false;
      reason: 'past' | 'too-soon' | 'overlap' | 'invalid-duration';
    };

/** A spontaneous turn may only be booked when this much time remains before any scheduled turn. */
export const MINIMUM_TURN_GAP_MINUTES = 15;

/** A newly booked turn must begin at least this far in the future. */
export const MINIMUM_BOOKING_LEAD_MINUTES = 15;
/** Transport tolerance for a booking request reaching the server. */
export const BOOKING_LEAD_TOLERANCE_MINUTES = 1;
/** New builds enforce the lead rule for edits unless QA explicitly disables it. */
export const ENFORCE_EDIT_BOOKING_LEAD_TIME =
  SEHAJ_PATH_ENFORCE_EDIT_BOOKING_LEAD_TIME?.toLowerCase() !== 'false';

/** How far ahead Progress searches for the first scheduled turn. */
export const UPCOMING_TURN_LOOKAHEAD_DAYS = 30;

/** A slot the exclusion constraint would still refuse. */
const BLOCKING = new Set(['SCHEDULED', 'ACTIVE']);

/** Allows the current minute and small device/network clock drift. */
export const SLOT_PAST_TOLERANCE_MINUTES = 2;

/**
 * The first start time a new turn can use without overlapping the currently
 * loaded plan. Slots are walked in chronological order, jumping directly to a
 * conflicting slot's end rather than advancing one minute at a time.
 *
 * This is an initial picker suggestion only; `availabilityForSelectedTime`
 * remains the authoritative validation for every later user change and the
 * server still enforces the exclusion constraint.
 */
export const earliestBookableStart = ({
  slots,
  durationMinutes,
  now = new Date(),
  notBefore,
}: {
  slots: SehajPathSlot[];
  durationMinutes: number;
  now?: Date;
  /** Start looking here instead, when it is later than the booking lead time. */
  notBefore?: Date;
}): Date => {
  let candidate = ceilToLocalMinute(addMinutes(now, MINIMUM_BOOKING_LEAD_MINUTES));
  if (notBefore && isAfter(notBefore, candidate)) {
    candidate = ceilToLocalMinute(notBefore);
  }
  const blockingSlots = slots
    .filter((slot) => BLOCKING.has(slot.status))
    .sort((left, right) => asLocalDateTime(left.startsAt).diff(right.startsAt));

  for (const slot of blockingSlots) {
    const candidateEndsAt = addMinutes(candidate, durationMinutes);
    const overlaps = isBefore(candidate, slot.endsAt) && isAfter(candidateEndsAt, slot.startsAt);
    if (overlaps) {
      candidate = ceilToLocalMinute(asLocalDateTime(slot.endsAt).toDate());
    }
  }

  return candidate;
};

/** Validate the exact time selected by the user, including its full duration. */
export const availabilityForSelectedTime = ({
  startsAt,
  durationMinutes,
  slots,
  excludeSlotId,
  now = new Date(),
  enforceLeadTime = true,
}: {
  startsAt: Date;
  durationMinutes: number;
  slots: SehajPathSlot[];
  /** Existing slot being edited; it must not conflict with itself. */
  excludeSlotId?: string;
  now?: Date;
  /** Edits retain the existing near-term booking and therefore skip this check. */
  enforceLeadTime?: boolean;
}): SelectedSlotAvailability => {
  if (durationMinutes <= 0) {
    return { available: false, reason: 'invalid-duration' };
  }

  if (isBefore(startsAt, addMinutes(now, -SLOT_PAST_TOLERANCE_MINUTES))) {
    return { available: false, reason: 'past' };
  }

  if (enforceLeadTime) {
    const earliestStart = addMinutes(
      now,
      MINIMUM_BOOKING_LEAD_MINUTES - BOOKING_LEAD_TOLERANCE_MINUTES
    );
    if (isBefore(startsAt, earliestStart)) {
      return { available: false, reason: 'too-soon' };
    }
  }

  // A turn is one continuous interval, even when it crosses local midnight.
  // The API stores absolute start/end timestamps, so no second booking is
  // needed for the next calendar day.
  const endsAt = addMinutes(startsAt, durationMinutes);

  const overlaps = slots.some(
    (slot) =>
      slot.id !== excludeSlotId &&
      BLOCKING.has(slot.status) &&
      isBefore(startsAt, slot.endsAt) &&
      isAfter(endsAt, slot.startsAt)
  );

  if (overlaps) {
    return { available: false, reason: 'overlap' };
  }

  return {
    available: true,
    slot: { startsAt, endsAt, minutes: durationMinutes },
  };
};

/** The scheduled turn that owns this exact moment, if there is one. */
export const turnAt = (slots: SehajPathSlot[], at = new Date()): SehajPathSlot | null => {
  return (
    slots.find(
      (slot) =>
        BLOCKING.has(slot.status) &&
        isSameOrBeforeDateTime(slot.startsAt, at) &&
        isAfter(slot.endsAt, at)
    ) ?? null
  );
};

/** The earliest scheduled turn starting after this exact moment, regardless of its reader. */
export const nextTurnAfter = (slots: SehajPathSlot[], at = new Date()): SehajPathSlot | null => {
  return (
    slots
      .filter((slot) => BLOCKING.has(slot.status) && isAfter(slot.startsAt, at))
      .sort((left, right) => asLocalDateTime(left.startsAt).diff(right.startsAt))[0] ?? null
  );
};

/** Whether an unscheduled reader has enough uninterrupted time before the next group's turn. */
export const hasMinimumGapBeforeNextTurn = (slots: SehajPathSlot[], at = new Date()): boolean => {
  const next = nextTurnAfter(slots, at);
  return (
    next === null || asLocalDateTime(next.startsAt).diff(at) >= MINIMUM_TURN_GAP_MINUTES * MINUTE_MS
  );
};

/**
 * The window `GET /plan` should be asked for to render one day.
 *
 * A day either side of the one shown, because the query filters on slots
 * falling ENTIRELY inside the range: a turn running 11:30pm to 12:30am belongs
 * to the day on screen but starts and ends on different ones, and asking for
 * exactly midnight-to-midnight would drop it and offer its time as free.
 */
export const planWindowFor = (day: Date): { from: Date; to: Date } => ({
  from: addLocalDays(startOfLocalDay(day), -1),
  to: addLocalDays(endOfLocalDayExclusive(day), 1),
});
