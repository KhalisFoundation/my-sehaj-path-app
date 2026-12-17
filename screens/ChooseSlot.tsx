import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Animated,
  BackHandler,
  Modal,
  PanResponder,
  Platform,
  Pressable,
  ScrollView,
  TouchableOpacity,
  useWindowDimensions,
  View,
} from 'react-native';
import { ModalBackdrop } from '../components/ModalBackdrop';
import DateTimePicker, { type DateTimePickerEvent } from '@react-native-community/datetimepicker';
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import { AppText as Text } from '../components/AppText';
import { ChooseSlotStyles as styles } from '@styles';
import { Constants, ErrorConstants, UIConstants } from '@constants';
import { CalendarIcon, RepeatIcon, RepeatOffIcon, RightChevronIcon } from '@icons';
import { bookSlot, loadPlan, reportUnexpectedGroupRefusal, updateSlot } from '../store/groupApi';
import {
  availabilityForSelectedTime,
  earliestBookableStart,
  ENFORCE_EDIT_BOOKING_LEAD_TIME,
  MINIMUM_BOOKING_LEAD_MINUTES,
  planWindowFor,
} from '../store/slotAvailability';
import { showErrorAlert } from '../utils/Error';
import { trackSharedPathOutcome } from '../utils/sharedPathAnalytics';
import { recordError } from '../utils/crashlytics';
import type { SehajPathSlot } from '@api/generated/types.gen';
import type { RootStackParamList } from '../App';
import { useScreenAnalytics } from '@hooks';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { notifyPlanRefresh } from '../store/planEvents';
import {
  addMinutes,
  asLocalDateTime,
  ceilToLocalMinute,
  combineLocalDayAndTime,
  formatCalendarDate,
  formatTime,
  isAfter,
  isSameLocalDay,
  isValidDateTime,
  startOfLocalDay,
} from '../utils/dateTime';

type Props = NativeStackScreenProps<RootStackParamList, 'ChooseSlot'>;

const DURATIONS = [15, 30, 45, 60, 75, 90, 105, 120] as const;
type RepeatOption = 'none' | 'daily' | 'weekly' | 'monthly' | 'yearly';
type RecurringEditScope = 'OCCURRENCE' | 'THIS_AND_FUTURE';
type ScopeOption = { scope: RecurringEditScope; title: string; description: string };

const WEEKDAY_CODES = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'];

const ordinal = (day: number): string => {
  const remainder = day % 100;
  if (remainder >= 11 && remainder <= 13) {
    return `${day}th`;
  }
  switch (day % 10) {
    case 1:
      return `${day}st`;
    case 2:
      return `${day}nd`;
    case 3:
      return `${day}rd`;
    default:
      return `${day}th`;
  }
};

const repeatRuleFor = (repeat: RepeatOption, startsAt: Date): string | undefined => {
  const start = asLocalDateTime(startsAt);
  switch (repeat) {
    case 'daily':
      return 'FREQ=DAILY';
    case 'weekly':
      return `FREQ=WEEKLY;BYDAY=${WEEKDAY_CODES[start.day()]}`;
    case 'monthly':
      return `FREQ=MONTHLY;BYMONTHDAY=${start.date()}`;
    case 'yearly':
      return `FREQ=YEARLY;BYMONTH=${start.month() + 1};BYMONTHDAY=${start.date()}`;
    default:
      return undefined;
  }
};

/** The day a monthly or yearly series is pinned to. `month` is 0-based. */
type RepeatAnchor = { month: number; date: number };

const anchorOf = (startsAt: Date): RepeatAnchor => {
  const start = asLocalDateTime(startsAt);
  return { month: start.month(), date: start.date() };
};

/**
 * The day a saved monthly or yearly rule names. An occurrence can fall earlier
 * than that day (the 31st series turns on 30 April, a 29 February series on
 * the 28th), so the occurrence's own date is not the series' day.
 */
const ruleAnchorFor = (rule?: string): RepeatAnchor | undefined => {
  const date = Number(/BYMONTHDAY=(\d+)/.exec(rule ?? '')?.[1]);
  if (!date) {
    return undefined;
  }
  const month = Number(/BYMONTH=(\d+)/.exec(rule ?? '')?.[1]);
  return { month: month ? month - 1 : 0, date };
};

const repeatLabelFor = (
  repeat: RepeatOption,
  startsAt: Date,
  anchor: RepeatAnchor = anchorOf(startsAt)
): string => {
  switch (repeat) {
    case 'daily':
      return Constants.EVERY_DAY;
    case 'weekly':
      return `${Constants.EVERY_WEEK} ${asLocalDateTime(startsAt).format('dddd')}`;
    case 'monthly':
      return `${Constants.EVERY_MONTH} ${ordinal(anchor.date)}`;
    case 'yearly':
      // 2000 is a leap year, so 29 February is a real date to format.
      return `${Constants.EVERY_YEAR} ${asLocalDateTime(
        new Date(2000, anchor.month, anchor.date)
      ).format('MMMM D')}`;
    default:
      return Constants.DO_NOT_REPEAT;
  }
};

/**
 * The API moves a date a month or year does not have to its last day (see
 * `clampToMonthEnd` in the API): the 31st falls on the 30th, or on 28/29
 * February, and 29 February falls on the 28th outside leap years. Say so, so
 * the picker does not promise a date some months skip.
 */
const repeatDescriptionFor = (
  repeat: RepeatOption,
  startsAt: Date,
  anchor: RepeatAnchor = anchorOf(startsAt)
): string | undefined => {
  switch (repeat) {
    case 'weekly':
      return Constants.REPEATS_WEEKLY_DESCRIPTION;
    case 'monthly':
      return anchor.date > 28
        ? Constants.REPEATS_MONTHLY_MONTH_END_DESCRIPTION
        : Constants.REPEATS_MONTHLY_DESCRIPTION;
    case 'yearly':
      return anchor.month === 1 && anchor.date === 29
        ? Constants.REPEATS_YEARLY_LEAP_DAY_DESCRIPTION
        : Constants.REPEATS_YEARLY_DESCRIPTION;
    default:
      return undefined;
  }
};

const repeatOptionForRule = (rule?: string): RepeatOption => {
  if (rule?.startsWith('FREQ=DAILY')) {
    return 'daily';
  }
  if (rule?.startsWith('FREQ=WEEKLY')) {
    return 'weekly';
  }
  if (rule?.startsWith('FREQ=MONTHLY')) {
    return 'monthly';
  }
  if (rule?.startsWith('FREQ=YEARLY')) {
    return 'yearly';
  }
  return 'none';
};

const deviceTimeZone = (): string => Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';

const nextSelectableMinute = (now = new Date()): Date => {
  const earliest = addMinutes(now, MINIMUM_BOOKING_LEAD_MINUTES);
  return ceilToLocalMinute(earliest);
};

/**
 * The default start when the calendar had a later day picked: the same clock
 * time as the usual "now + lead time" default, on that day. Undefined when no
 * day was picked or it is not after the default's own day.
 */
const startOnPickedDay = (initialDay: string | undefined, now = new Date()): Date | undefined => {
  if (!initialDay || !isValidDateTime(initialDay)) {
    return undefined;
  }
  const earliest = nextSelectableMinute(now);
  const day = startOfLocalDay(asLocalDateTime(initialDay).toDate());
  return isAfter(day, startOfLocalDay(earliest))
    ? combineLocalDayAndTime(day, earliest)
    : undefined;
};

const initialSelection = (value?: string, initialDay?: string): { day: Date; time: Date } => {
  if (!value) {
    const time = startOnPickedDay(initialDay) ?? nextSelectableMinute();
    return {
      day: startOfLocalDay(time),
      time,
    };
  }
  if (!isValidDateTime(value)) {
    const time = nextSelectableMinute();
    return {
      day: startOfLocalDay(time),
      time,
    };
  }
  const selected = asLocalDateTime(value).toDate();
  return {
    day: startOfLocalDay(selected),
    time: selected,
  };
};

const timeOnDay = (day: Date, time: Date): Date => combineLocalDayAndTime(day, time);

const selectedTimeRangeLabel = (startsAt: Date, endsAt: Date): string => {
  if (isSameLocalDay(startsAt, endsAt)) {
    return `${formatTime(startsAt)} – ${formatTime(endsAt)}`;
  }
  return `${formatCalendarDate(startsAt)}, ${formatTime(startsAt)} – ${formatCalendarDate(
    endsAt
  )}, ${formatTime(endsAt)}`;
};

const unavailableMessage = (reason: 'past' | 'too-soon' | 'overlap' | 'invalid-duration') => {
  switch (reason) {
    case 'past':
      return Constants.SELECTED_TIME_PAST;
    case 'too-soon':
      return Constants.SELECTED_TIME_TOO_SOON.replace(
        '{minutes}',
        String(MINIMUM_BOOKING_LEAD_MINUTES)
      );
    case 'overlap':
      return Constants.SELECTED_TIME_OVERLAP;
    default:
      return Constants.SELECT_START_TIME;
  }
};

/** Bottom sheet for booking an exact future shared-path turn. */
export const ChooseSlot = ({ route, navigation }: Props) => {
  const { sehajPathId } = route.params;
  const editingSlotId = route.params.slotId;
  const isEditing = editingSlotId !== undefined;
  const isRecurringEdit = isEditing && route.params.isRecurring === true;
  const initialRepeat = useMemo(
    () => (isRecurringEdit ? repeatOptionForRule(route.params.initialRecurrenceRule) : 'none'),
    [isRecurringEdit, route.params.initialRecurrenceRule]
  );
  const initial = useMemo(
    () => initialSelection(route.params.initialStartsAt),
    [route.params.initialStartsAt]
  );
  const originalStartsAt = useMemo(
    () => timeOnDay(initial.day, initial.time),
    [initial.day, initial.time]
  );
  const originalDurationMinutes = route.params.initialDurationMinutes ?? 15;
  const routeSelectionKey = `${editingSlotId ?? 'new'}:${
    route.params.initialStartsAt ?? route.params.initialDay ?? 'default'
  }:${route.params.initialDurationMinutes ?? 15}:${route.params.initialRecurrenceRule ?? 'none'}:${
    route.params.isRecurring === true
  }`;
  useScreenAnalytics('ChooseSlot', 'ChooseSlot');
  const [day, setDay] = useState(initial.day);
  const [time, setTime] = useState(initial.time);
  const [minutes, setMinutes] = useState<number>(route.params.initialDurationMinutes ?? 15);
  const [repeat, setRepeat] = useState<RepeatOption>(initialRepeat);
  const [repeatPickerOpen, setRepeatPickerOpen] = useState(false);
  const [recurringEditScopeOpen, setRecurringEditScopeOpen] = useState(false);
  // Which turns the edit applies to, chosen in the sheet before saving.
  const [editScopeChoice, setEditScopeChoice] = useState<RecurringEditScope>('OCCURRENCE');
  const [slots, setSlots] = useState<SehajPathSlot[] | null>(null);
  const [booking, setBooking] = useState(false);
  const [timePickerOpen, setTimePickerOpen] = useState(false);
  const [datePickerOpen, setDatePickerOpen] = useState(false);
  const [draftDay, setDraftDay] = useState(day);
  const draftDayRef = useRef(day);
  const [draftTime, setDraftTime] = useState(time);
  const [now, setNow] = useState(() => new Date());
  const [sheetHeight, setSheetHeight] = useState(0);
  const sheetHeightRef = useRef(0);
  const automaticStartSelectionRef = useRef<string | null>(null);
  const lastRouteSelectionKeyRef = useRef(routeSelectionKey);
  // True while this sheet is on screen. A request can finish after the sheet was
  // dismissed (Android back, the iOS back gesture), and `navigation.goBack()` is
  // not tied to this sheet: it pops whatever is on top by then, which is the
  // path's Continue screen, and sends the person to Home.
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);
  // Mirrors `booking` for the swipe handler, which is built once.
  const bookingRef = useRef(false);
  // The newest `load`. If the date changes while one is in flight, the older
  // answer is for the wrong day and must not replace the newer one.
  const loadSequenceRef = useRef(0);
  const { height: windowHeight } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  // The Repeat and "Update recurring turn" sheets sit at the very bottom of a
  // Modal, which Android draws under the system navigation bar. Without the
  // inset their last option and button were covered by it.
  const sheetBottomPadding = useMemo(
    () => ({ paddingBottom: UIConstants.PADDING * 2 + insets.bottom }),
    [insets.bottom]
  );
  const sheetTranslateY = useRef(new Animated.Value(windowHeight)).current;
  const backdropOpacity = useRef(new Animated.Value(0)).current;
  const sheetAnimationRef = useRef<Animated.CompositeAnimation | null>(null);
  const sheetClosingRef = useRef(false);

  const animateSheetToRest = useCallback(() => {
    sheetAnimationRef.current?.stop();
    const animation = Animated.parallel([
      Animated.spring(sheetTranslateY, {
        toValue: 0,
        useNativeDriver: true,
        bounciness: 0,
      }),
      Animated.timing(backdropOpacity, {
        toValue: 1,
        duration: 160,
        useNativeDriver: true,
      }),
    ]);
    sheetAnimationRef.current = animation;
    animation.start();
  }, [backdropOpacity, sheetTranslateY]);

  const dismissSheet = useCallback(
    (allowWhileBooking = false) => {
      if (sheetClosingRef.current || (bookingRef.current && !allowWhileBooking)) {
        return;
      }
      sheetClosingRef.current = true;
      sheetAnimationRef.current?.stop();
      const animation = Animated.parallel([
        Animated.timing(sheetTranslateY, {
          toValue: windowHeight,
          duration: 240,
          useNativeDriver: true,
        }),
        Animated.timing(backdropOpacity, {
          toValue: 0,
          duration: 180,
          useNativeDriver: true,
        }),
      ]);
      sheetAnimationRef.current = animation;
      // Leave even if something stopped the animation part-way: the close was
      // already decided. Only an unmounted sheet must not call it, since
      // `goBack` would then pop whatever screen is on top.
      animation.start(() => {
        sheetClosingRef.current = false;
        if (mountedRef.current) {
          navigation.goBack();
        }
      });
    },
    [backdropOpacity, navigation, sheetTranslateY, windowHeight]
  );

  // Android back slides the sheet down like a tap outside, instead of the
  // screen vanishing at once (it has no native transition). The picker and
  // scope sheets are Modals, so their own back handling runs first.
  useEffect(() => {
    const subscription = BackHandler.addEventListener('hardwareBackPress', () => {
      if (!bookingRef.current) {
        dismissSheet();
      }
      return true;
    });
    return () => subscription.remove();
  }, [dismissSheet]);

  useEffect(() => {
    animateSheetToRest();
    return () => sheetAnimationRef.current?.stop();
  }, [animateSheetToRest]);

  // `navigate(ChooseSlot, …)` may reuse an existing sheet in the stack. Keep
  // the displayed local calendar day in sync with the route in that case — in
  // particular, a turn created just after midnight must not be edited as if it
  // belonged to the previous day.
  useEffect(() => {
    if (lastRouteSelectionKeyRef.current === routeSelectionKey) {
      return;
    }
    lastRouteSelectionKeyRef.current = routeSelectionKey;
    const selection = initialSelection(route.params.initialStartsAt, route.params.initialDay);
    setDay(selection.day);
    setTime(selection.time);
    draftDayRef.current = selection.day;
    setDraftDay(selection.day);
    setDraftTime(selection.time);
    setMinutes(route.params.initialDurationMinutes ?? 15);
    setRepeat(
      route.params.isRecurring === true
        ? repeatOptionForRule(route.params.initialRecurrenceRule)
        : 'none'
    );
  }, [
    editingSlotId,
    route.params.initialDay,
    route.params.initialDurationMinutes,
    route.params.initialRecurrenceRule,
    route.params.initialStartsAt,
    route.params.isRecurring,
    routeSelectionKey,
  ]);

  const automaticSelectionKey = `${editingSlotId ?? 'new'}:${
    route.params.initialStartsAt ?? route.params.initialDay ?? 'default'
  }`;

  useEffect(() => {
    automaticStartSelectionRef.current = null;
  }, [automaticSelectionKey]);

  const load = useCallback(async () => {
    const sequence = ++loadSequenceRef.current;
    const isCurrent = () => mountedRef.current && sequence === loadSequenceRef.current;
    setSlots(null);
    const { from, to } = planWindowFor(day);
    try {
      const result = await loadPlan(sehajPathId, from, to);
      if (!isCurrent()) {
        return;
      }
      if (!result.ok) {
        setSlots([]);
        showErrorAlert(result.message, () => {
          load().catch(() => undefined);
        });
        return;
      }
      setSlots(result.data.slots);
    } catch (error) {
      if (!isCurrent()) {
        return;
      }
      setSlots([]);
      recordError(error, 'ChooseSlot: failed to load schedule');
      showErrorAlert(
        ErrorConstants.FAILED_TO_LOAD_TURNS,
        () => {
          load().catch(() => undefined);
        },
        Constants.RETRY
      );
    }
  }, [day, sehajPathId]);

  useEffect(() => {
    load().catch(() => undefined);
  }, [load]);

  // A generic Add Turn entry point has no user-selected time yet. Once its
  // plan arrives, replace the provisional "now + lead time" default with the
  // earliest gap that fits the default duration. Do not override an edit or a
  // time chosen by tapping the calendar.
  useEffect(() => {
    const canChooseAutomatically =
      !isEditing && route.params.initialStartsAt === undefined && slots !== null;
    if (!canChooseAutomatically || automaticStartSelectionRef.current === automaticSelectionKey) {
      return;
    }

    automaticStartSelectionRef.current = automaticSelectionKey;
    const nextStart = earliestBookableStart({
      slots,
      durationMinutes: minutes,
      now,
      // A day picked in the Turns calendar: look for the earliest gap on it.
      notBefore: startOnPickedDay(route.params.initialDay, now),
    });
    const nextDay = startOfLocalDay(nextStart);
    // Keep the existing Date reference when the automatic suggestion remains
    // on the same calendar day. Replacing it with an equivalent Date rebuilds
    // `load`, clears the plan, and causes a visible loading → available →
    // loading → available flicker even though the requested day did not change.
    setDay((currentDay) => (currentDay.getTime() === nextDay.getTime() ? currentDay : nextDay));
    setTime(nextStart);
    setDraftDay(nextDay);
    setDraftTime(nextStart);
  }, [
    automaticSelectionKey,
    isEditing,
    minutes,
    now,
    route.params.initialDay,
    route.params.initialStartsAt,
    slots,
  ]);

  useEffect(() => {
    const timer = setInterval(() => setNow(new Date()), 30 * 1000);
    return () => clearInterval(timer);
  }, []);

  const startsAt = useMemo(() => timeOnDay(day, time), [day, time]);
  const recurrenceRule = useMemo(() => repeatRuleFor(repeat, startsAt), [repeat, startsAt]);
  const recurrenceChanged = isRecurringEdit && repeat !== initialRepeat;
  // The 15-minute booking lead is for choosing a start time. An edit that keeps
  // the turn's own start is not choosing one: that time is already booked, so a
  // turn starting in 10 minutes can still change its length or repeat. Moving
  // the start (earlier or later) is a new choice and must respect the lead.
  const enforceLeadTime =
    !isEditing ||
    (ENFORCE_EDIT_BOOKING_LEAD_TIME && startsAt.getTime() !== originalStartsAt.getTime());
  // Editing a series turn that stays on its day keeps the series' rule, so the
  // repeat reads from that rule: "Every month on the 31st" on the 30 April
  // turn, not "the 30th". Only for the series' own repeat option; any other
  // option, or a move to another day, builds a new rule from the new date.
  const seriesAnchor = useMemo(
    () =>
      isRecurringEdit && asLocalDateTime(startsAt).isSame(asLocalDateTime(originalStartsAt), 'day')
        ? ruleAnchorFor(route.params.initialRecurrenceRule)
        : undefined,
    [isRecurringEdit, originalStartsAt, route.params.initialRecurrenceRule, startsAt]
  );
  const anchorForOption = (option: RepeatOption) =>
    option === initialRepeat ? seriesAnchor : undefined;
  const availability = useMemo(() => {
    if (slots === null) {
      return null;
    }
    return availabilityForSelectedTime({
      startsAt,
      durationMinutes: minutes,
      slots,
      excludeSlotId: editingSlotId,
      now,
      enforceLeadTime,
    });
  }, [editingSlotId, enforceLeadTime, minutes, now, slots, startsAt]);
  const durationAvailability = useMemo(
    () =>
      DURATIONS.map((option) => ({
        option,
        available:
          slots !== null &&
          availabilityForSelectedTime({
            startsAt,
            durationMinutes: option,
            slots,
            excludeSlotId: editingSlotId,
            now,
            enforceLeadTime,
          }).available,
      })),
    [editingSlotId, enforceLeadTime, now, slots, startsAt]
  );

  const chooseTime = useCallback(
    (event: DateTimePickerEvent, selected?: Date) => {
      if (event.type === 'set' && selected) {
        automaticStartSelectionRef.current = automaticSelectionKey;
        setDraftTime(selected);
        if (Platform.OS === 'android') {
          setTime(selected);
        }
      }
      if (Platform.OS === 'android') {
        setTimePickerOpen(false);
      }
    },
    [automaticSelectionKey]
  );

  const chooseDate = useCallback(
    (event: DateTimePickerEvent, selected?: Date) => {
      if (event.type === 'set' && selected) {
        const nextDay = startOfLocalDay(selected);
        automaticStartSelectionRef.current = automaticSelectionKey;
        draftDayRef.current = nextDay;
        setDraftDay(nextDay);
        if (Platform.OS === 'android') {
          setDay(nextDay);
        }
      }
      if (Platform.OS === 'android') {
        setDatePickerOpen(false);
      }
    },
    [automaticSelectionKey]
  );

  const openDatePicker = useCallback(() => {
    draftDayRef.current = day;
    setDraftDay(day);
    setDatePickerOpen(true);
  }, [day]);

  const openTimePicker = useCallback(() => {
    setDraftTime(time);
    setTimePickerOpen(true);
  }, [time]);

  const selectRepeat = useCallback((option: RepeatOption) => {
    setRepeat(option);
    setRepeatPickerOpen(false);
  }, []);

  // The date, time or length moved (as opposed to only the repeat option).
  const timingChanged =
    isEditing &&
    (startsAt.getTime() !== originalStartsAt.getTime() || minutes !== originalDurationMinutes);
  const hasChanges = !isEditing || timingChanged || recurrenceChanged;
  // A new repeat option can only apply from this turn onward. On its own it
  // saves straight away; with a date, time or length move as well, the sheet
  // still opens so the user sees that the move applies to the following turns.
  const needsScopeSheet = isRecurringEdit && (!recurrenceChanged || timingChanged);

  const book = useCallback(
    async (chosenScope?: RecurringEditScope) => {
      if (!availability?.available || booking || (isEditing && !hasChanges)) {
        return;
      }
      let editScope = chosenScope;
      if (isRecurringEdit && editScope === undefined) {
        if (!needsScopeSheet) {
          // Only the repeat option changed ("Every day", "Every week on …",
          // "Does not repeat"). It can only apply from this turn onward, and
          // the option itself already says what happens, so save straight away.
          editScope = 'THIS_AND_FUTURE';
        } else {
          // A date, time or length change could mean this turn or the whole
          // series, so that is the user's call. Start on the narrower choice,
          // unless the repeat also changed: then "this and following" is the
          // only choice, and the sheet confirms the move applies to them too.
          setEditScopeChoice(recurrenceChanged ? 'THIS_AND_FUTURE' : 'OCCURRENCE');
          setRecurringEditScopeOpen(true);
          return;
        }
      }
      setBooking(true);
      bookingRef.current = true;
      // Set once the server has the turn. The sheet is then closing, so it
      // stays busy: re-enabling "Add turn" during the close animation let a
      // second tap book the same time again.
      let saved = false;
      const analyticsEvent = isEditing ? 'TURN_EDIT' : 'TURN_ADD';
      try {
        let result;
        if (isEditing) {
          // Send the rule only when it can differ from the series' own: the
          // repeat changed, or the turn moved to another day (a weekly or
          // monthly rule follows the day). A time or length change keeps the
          // stored rule and timezone, which the API rebuilds the series from.
          // Sending them anyway carried this device's timezone into someone
          // else's series.
          const dayChanged = !asLocalDateTime(availability.slot.startsAt).isSame(
            asLocalDateTime(originalStartsAt),
            'day'
          );
          let updatedRecurrence: { recurrenceRule: string; recurrenceTimezone: string } | undefined;
          if (
            editScope === 'THIS_AND_FUTURE' &&
            recurrenceRule &&
            (recurrenceChanged || dayChanged)
          ) {
            updatedRecurrence = {
              recurrenceRule,
              recurrenceTimezone: deviceTimeZone(),
            };
          }
          // "Does not repeat" on a repeating turn: from this turn on it is a
          // one-time turn. Only meaningful for "this and following".
          const stopRepeating = editScope === 'THIS_AND_FUTURE' && repeat === 'none';
          result = await updateSlot(
            sehajPathId,
            editingSlotId,
            availability.slot.startsAt,
            availability.slot.endsAt,
            editScope,
            updatedRecurrence,
            stopRepeating
          );
        } else {
          let recurrence;
          if (recurrenceRule) {
            recurrence = {
              recurrenceRule,
              recurrenceTimezone: deviceTimeZone(),
            };
          }
          result = await bookSlot(
            sehajPathId,
            availability.slot.startsAt,
            availability.slot.endsAt,
            recurrence
          );
        }

        if (result.ok) {
          trackSharedPathOutcome(analyticsEvent, 'success');
          // The turn exists whether or not the sheet is still here, so the plan
          // is always refreshed. Only leaving is conditional: a late
          // `goBack()` would pop whatever is on top by then.
          notifyPlanRefresh(
            sehajPathId,
            availability.slot.startsAt,
            isEditing ? undefined : { slot: result.data, recurring: Boolean(recurrenceRule) }
          );
          saved = true;
          if (mountedRef.current) {
            dismissSheet(true);
          }
          return;
        }

        if (mountedRef.current) {
          showErrorAlert(result.message || ErrorConstants.FAILED_TO_BOOK_TURN);
        }
        reportUnexpectedGroupRefusal('turn mutation', result, [400, 409]);
        // The database is the final authority if another member books this range
        // while the sheet is open. Refresh so the exact selection becomes disabled.
        if (mountedRef.current) {
          await load();
        }
      } catch (error) {
        recordError(error, 'ChooseSlot: booking threw');
        if (mountedRef.current) {
          showErrorAlert(ErrorConstants.FAILED_TO_BOOK_TURN);
        }
      } finally {
        if (!saved) {
          bookingRef.current = false;
          if (mountedRef.current) {
            setBooking(false);
          }
        }
      }
    },
    [
      availability,
      booking,
      editingSlotId,
      hasChanges,
      isEditing,
      isRecurringEdit,
      load,
      dismissSheet,
      needsScopeSheet,
      originalStartsAt,
      recurrenceChanged,
      recurrenceRule,
      repeat,
      sehajPathId,
    ]
  );

  const addDisabled = availability?.available !== true || booking || (isEditing && !hasChanges);
  // A recurring date, time or length edit opens the scope sheet before anything
  // is saved, so "Continue" describes that step; the sheet's own button is the
  // update confirmation.
  let actionLabel = isEditing ? Constants.UPDATE_TURN : Constants.ADD_TURN;
  // Only a recurring edit that still opens the scope sheet continues to it; a
  // repeat-option change on its own saves straight away.
  if (needsScopeSheet) {
    actionLabel = Constants.CONTINUE;
  }
  if (booking) {
    actionLabel = isEditing ? Constants.EDITING : Constants.BOOKING;
  }
  // What the edit sheet offers. It opens only for a date, time or length
  // change on a repeating turn. With a new repeat option as well, only "this
  // and following" applies, so it is the one option shown.
  const thisTurnOnly: ScopeOption = {
    scope: 'OCCURRENCE',
    title: Constants.UPDATE_THIS_TURN,
    description: Constants.UPDATE_THIS_TURN_DESCRIPTION,
  };
  const thisAndFollowing: ScopeOption = {
    scope: 'THIS_AND_FUTURE',
    title: Constants.UPDATE_THIS_AND_FOLLOWING_TURNS,
    description: Constants.UPDATE_FOLLOWING_DESCRIPTION,
  };
  const scopeOptions = recurrenceChanged ? [thisAndFollowing] : [thisTurnOnly, thisAndFollowing];
  const panResponder = useMemo(
    () =>
      PanResponder.create({
        // No drag once the sheet is closing or saving. Grabbing it mid-close
        // stopped the close animation, so `goBack` never ran and the sheet
        // sprang back open over a turn that was already saved.
        onStartShouldSetPanResponder: () => !sheetClosingRef.current && !bookingRef.current,
        onStartShouldSetPanResponderCapture: () => !sheetClosingRef.current && !bookingRef.current,
        onMoveShouldSetPanResponder: (_, gesture) =>
          !sheetClosingRef.current &&
          !bookingRef.current &&
          gesture.dy > 4 &&
          Math.abs(gesture.dy) > Math.abs(gesture.dx),
        onMoveShouldSetPanResponderCapture: (_, gesture) =>
          !sheetClosingRef.current &&
          !bookingRef.current &&
          gesture.dy > 4 &&
          Math.abs(gesture.dy) > Math.abs(gesture.dx),
        onPanResponderGrant: () => {
          sheetAnimationRef.current?.stop();
        },
        onPanResponderMove: (_, gesture) => {
          const distance = Math.max(0, gesture.dy);
          sheetTranslateY.setValue(distance);
          backdropOpacity.setValue(Math.max(0, 1 - distance / Math.max(1, windowHeight * 0.55)));
        },
        onPanResponderRelease: (_, gesture) => {
          const shouldDismiss = gesture.dy > windowHeight * 0.18 || gesture.vy > 0.8;
          if (shouldDismiss && !bookingRef.current) {
            dismissSheet();
            return;
          }
          animateSheetToRest();
        },
        onPanResponderTerminate: animateSheetToRest,
      }),
    [animateSheetToRest, backdropOpacity, dismissSheet, sheetTranslateY, windowHeight]
  );

  return (
    <View style={styles.overlay}>
      <Animated.View
        pointerEvents="none"
        style={[styles.backdropFill, { opacity: backdropOpacity }]}
      >
        <ModalBackdrop />
      </Animated.View>
      <Pressable
        style={styles.backdrop}
        onPress={() => {
          if (!booking) {
            dismissSheet();
          }
        }}
      />
      <Animated.View
        style={[
          styles.sheet,
          sheetHeight > 0 && { height: sheetHeight },
          { transform: [{ translateY: sheetTranslateY }] },
        ]}
        onLayout={({ nativeEvent }) => {
          if (sheetHeight === 0) {
            sheetHeightRef.current = nativeEvent.layout.height;
            setSheetHeight(nativeEvent.layout.height);
          }
        }}
      >
        <View style={styles.grabberHitArea} {...panResponder.panHandlers}>
          <View style={styles.grabber} />
        </View>
        <ScrollView
          style={styles.scroll}
          contentContainerStyle={styles.content}
          showsVerticalScrollIndicator={false}
          keyboardShouldPersistTaps="handled"
        >
          <Text style={styles.title}>
            {isEditing ? Constants.EDIT_TURN_TITLE : Constants.ADD_TURN_TITLE}
          </Text>
          <Text style={styles.sectionLabel}>{Constants.DATE}</Text>
          <TouchableOpacity
            style={styles.field}
            onPress={openDatePicker}
            accessibilityRole="button"
            accessibilityLabel="Date picker"
          >
            <CalendarIcon width={24} height={24} />
            <Text style={styles.fieldText}>{formatCalendarDate(day)}</Text>
          </TouchableOpacity>
          {datePickerOpen && Platform.OS === 'android' ? (
            <DateTimePicker
              value={draftDay}
              mode="date"
              display="default"
              onChange={chooseDate}
              themeVariant="light"
            />
          ) : null}
          {datePickerOpen && Platform.OS !== 'android' && (
            <Modal
              transparent
              animationType="fade"
              visible
              onRequestClose={() => setDatePickerOpen(false)}
            >
              <Pressable style={styles.pickerOverlay} onPress={() => setDatePickerOpen(false)}>
                <ModalBackdrop />
                <Pressable style={styles.pickerCard} onPress={() => {}}>
                  <DateTimePicker
                    value={draftDay}
                    mode="date"
                    display="spinner"
                    onChange={chooseDate}
                    style={styles.nativePicker}
                    themeVariant="light"
                    textColor={UIConstants.PRIMARY_COLOR}
                  />
                  <View style={styles.pickerActions}>
                    <TouchableOpacity onPress={() => setDatePickerOpen(false)}>
                      <Text style={styles.pickerCancel}>{Constants.CANCEL}</Text>
                    </TouchableOpacity>
                    <TouchableOpacity
                      onPress={() => {
                        setDay(draftDayRef.current);
                        setDatePickerOpen(false);
                      }}
                    >
                      <Text style={styles.pickerConfirm}>{Constants.OK}</Text>
                    </TouchableOpacity>
                  </View>
                </Pressable>
              </Pressable>
            </Modal>
          )}

          <Text style={styles.sectionLabel}>{Constants.START_TIME}</Text>
          <TouchableOpacity
            style={[styles.field, styles.timePickerField]}
            onPress={openTimePicker}
            accessibilityRole="button"
            accessibilityLabel="Start time picker"
          >
            <CalendarIcon width={24} height={24} />
            <Text style={styles.fieldText}>{formatTime(startsAt)}</Text>
          </TouchableOpacity>
          {timePickerOpen && Platform.OS === 'android' ? (
            <DateTimePicker
              value={draftTime}
              mode="time"
              display="default"
              onChange={chooseTime}
              themeVariant="light"
            />
          ) : null}
          {timePickerOpen && Platform.OS !== 'android' && (
            <Modal
              transparent
              animationType="fade"
              visible
              onRequestClose={() => setTimePickerOpen(false)}
            >
              <Pressable style={styles.pickerOverlay} onPress={() => setTimePickerOpen(false)}>
                <ModalBackdrop />
                <Pressable style={styles.pickerCard} onPress={() => {}}>
                  <DateTimePicker
                    value={draftTime}
                    mode="time"
                    display="spinner"
                    onChange={chooseTime}
                    style={styles.nativePicker}
                    themeVariant="light"
                    textColor={UIConstants.PRIMARY_COLOR}
                  />
                  <View style={styles.pickerActions}>
                    <TouchableOpacity onPress={() => setTimePickerOpen(false)}>
                      <Text style={styles.pickerCancel}>{Constants.CANCEL}</Text>
                    </TouchableOpacity>
                    <TouchableOpacity
                      onPress={() => {
                        setTime(draftTime);
                        setTimePickerOpen(false);
                      }}
                    >
                      <Text style={styles.pickerConfirm}>{Constants.OK}</Text>
                    </TouchableOpacity>
                  </View>
                </Pressable>
              </Pressable>
            </Modal>
          )}

          {slots === null ? (
            <ActivityIndicator testID="turn-plan-loading" style={styles.loading} />
          ) : availability?.available ? (
            <Text style={styles.available}>
              {`${Constants.SELECTED_TIME_AVAILABLE}: ${selectedTimeRangeLabel(
                availability.slot.startsAt,
                availability.slot.endsAt
              )}`}
            </Text>
          ) : availability ? (
            <Text style={styles.unavailable}>{unavailableMessage(availability.reason)}</Text>
          ) : null}

          <Text style={styles.sectionLabel}>{Constants.DURATION}</Text>
          <View style={styles.durationGrid}>
            {DURATIONS.map((option) => {
              const selected = option === minutes;
              const available = durationAvailability.find(
                (item) => item.option === option
              )?.available;
              const disabled = available !== true;
              return (
                <TouchableOpacity
                  key={option}
                  onPress={() => setMinutes(option)}
                  disabled={disabled}
                  style={[
                    styles.duration,
                    selected && styles.durationSelected,
                    disabled && styles.durationDisabled,
                  ]}
                  accessibilityRole="button"
                  accessibilityState={{ selected, disabled }}
                >
                  <Text
                    style={[
                      styles.durationText,
                      selected && styles.durationTextSelected,
                      disabled && styles.durationTextDisabled,
                    ]}
                  >
                    {`${option} mins`}
                  </Text>
                </TouchableOpacity>
              );
            })}
          </View>

          {!isEditing || isRecurringEdit ? (
            <>
              <Text style={styles.sectionLabel}>{Constants.REPEAT}</Text>
              <TouchableOpacity
                style={styles.field}
                onPress={() => setRepeatPickerOpen(true)}
                accessibilityRole="button"
                accessibilityLabel={Constants.REPEAT_OPTIONS}
              >
                <View style={styles.repeatFieldIcon}>
                  {repeat === 'none' ? <RepeatOffIcon /> : <RepeatIcon />}
                </View>
                <Text style={[styles.fieldText, styles.repeatFieldText]}>
                  {repeatLabelFor(repeat, startsAt, anchorForOption(repeat))}
                </Text>
                <View style={styles.repeatFieldChevron}>
                  <RightChevronIcon />
                </View>
              </TouchableOpacity>
            </>
          ) : null}
        </ScrollView>

        <Modal
          transparent
          animationType="fade"
          visible={repeatPickerOpen}
          onRequestClose={() => setRepeatPickerOpen(false)}
        >
          <Pressable style={styles.repeatOverlay} onPress={() => setRepeatPickerOpen(false)}>
            <ModalBackdrop />
            <Pressable style={[styles.repeatSheet, sheetBottomPadding]} onPress={() => {}}>
              <View style={styles.repeatGrabber} />
              <Text style={styles.repeatTitle}>{Constants.REPEAT}</Text>
              {(['none', 'daily', 'weekly', 'monthly', 'yearly'] as RepeatOption[]).map(
                (option) => {
                  const description = repeatDescriptionFor(
                    option,
                    startsAt,
                    anchorForOption(option)
                  );
                  const selected = repeat === option;
                  return (
                    <TouchableOpacity
                      key={option}
                      style={styles.repeatOption}
                      onPress={() => selectRepeat(option)}
                      accessibilityRole="radio"
                      accessibilityState={{ selected }}
                    >
                      {option === 'none' ? <RepeatOffIcon /> : <RepeatIcon />}
                      <View style={styles.repeatOptionCopy}>
                        <Text style={styles.repeatOptionText}>
                          {repeatLabelFor(option, startsAt, anchorForOption(option))}
                        </Text>
                        {description ? (
                          <Text style={styles.repeatOptionDescription}>{description}</Text>
                        ) : null}
                      </View>
                      <View style={[styles.repeatRadio, selected && styles.repeatRadioSelected]}>
                        {selected ? <View style={styles.repeatRadioDot} /> : null}
                      </View>
                    </TouchableOpacity>
                  );
                }
              )}
            </Pressable>
          </Pressable>
        </Modal>

        <Modal
          transparent
          animationType="fade"
          visible={recurringEditScopeOpen}
          onRequestClose={() => setRecurringEditScopeOpen(false)}
        >
          <Pressable style={styles.repeatOverlay} onPress={() => setRecurringEditScopeOpen(false)}>
            <ModalBackdrop />
            <Pressable style={[styles.repeatSheet, sheetBottomPadding]} onPress={() => {}}>
              <View style={styles.repeatGrabber} />
              <Text style={styles.repeatTitle}>{Constants.UPDATE_RECURRING_TURN}</Text>
              {scopeOptions.map((option) => {
                const selected = editScopeChoice === option.scope;
                return (
                  <TouchableOpacity
                    key={option.scope}
                    style={styles.repeatOption}
                    onPress={() => setEditScopeChoice(option.scope)}
                    accessibilityRole="radio"
                    accessibilityState={{ selected }}
                  >
                    <View style={styles.repeatOptionCopy}>
                      <Text style={styles.repeatOptionText}>{option.title}</Text>
                      <Text style={styles.repeatOptionDescription}>{option.description}</Text>
                    </View>
                    <View style={[styles.repeatRadio, selected && styles.repeatRadioSelected]}>
                      {selected ? <View style={styles.repeatRadioDot} /> : null}
                    </View>
                  </TouchableOpacity>
                );
              })}
              <TouchableOpacity
                style={styles.scopeConfirm}
                onPress={() => {
                  setRecurringEditScopeOpen(false);
                  book(editScopeChoice).catch(() => undefined);
                }}
                accessibilityRole="button"
                accessibilityLabel={Constants.CONFIRM_UPDATE}
              >
                <Text style={styles.bookText}>{Constants.UPDATE_TURN}</Text>
              </TouchableOpacity>
            </Pressable>
          </Pressable>
        </Modal>

        <TouchableOpacity
          // Keep the action above the home indicator without lifting the sheet
          // itself off the bottom edge. The sheet should read as one continuous
          // full-width surface, not as a floating card.
          style={[
            styles.book,
            { marginBottom: Math.max(insets.bottom, UIConstants.RHYTHM) },
            addDisabled && styles.disabled,
          ]}
          onPress={() => {
            book().catch(() => undefined);
          }}
          disabled={addDisabled}
          accessibilityRole="button"
          accessibilityState={{ disabled: addDisabled }}
        >
          <Text style={styles.bookText}>{actionLabel}</Text>
        </TouchableOpacity>
      </Animated.View>
    </View>
  );
};
