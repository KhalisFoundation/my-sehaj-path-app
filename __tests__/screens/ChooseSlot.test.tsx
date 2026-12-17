import React from 'react';
import { Provider } from 'react-redux';
import { Alert } from 'react-native';
import { act, fireEvent, render, waitFor } from '@testing-library/react-native';
import { ChooseSlot } from '../../screens/ChooseSlot';
import { store } from '../../store';
import { bookSlot, loadPlan, updateSlot } from '../../store/groupApi';
import { pinClock, unpinClock } from '../fixtures/pinClock';
import { subscribePlanRefresh } from '../../store/planEvents';
import { formatCalendarDate } from '../../utils/dateTime';

jest.mock('@notifee/react-native', () => ({
  __esModule: true,
  default: {
    createChannel: jest.fn(),
    displayNotification: jest.fn(),
  },
  AndroidImportance: { HIGH: 4 },
}));

jest.mock('../../store/groupApi', () => ({
  loadPlan: jest.fn(),
  bookSlot: jest.fn(),
  updateSlot: jest.fn(),
}));
jest.mock('@react-native-community/datetimepicker', () => {
  const { Pressable, Text } = require('react-native');
  return {
    __esModule: true,
    default: ({ value, onChange, accessibilityLabel, mode }: any) => (
      <Pressable
        accessibilityLabel={accessibilityLabel || `Native ${mode} picker`}
        onPress={() => {
          const selected = new Date(value);
          if (mode === 'date') {
            selected.setDate(selected.getDate() + 1);
          } else {
            selected.setHours(7, 7, 0, 0);
          }
          onChange({ type: 'set' }, selected);
        }}
      >
        <Text>Time picker</Text>
      </Pressable>
    ),
  };
});

const loadPlanMock = loadPlan as jest.MockedFunction<typeof loadPlan>;
const bookSlotMock = bookSlot as jest.MockedFunction<typeof bookSlot>;
const updateSlotMock = updateSlot as jest.MockedFunction<typeof updateSlot>;
const goBack = jest.fn();
const navigation = { goBack } as never;
const route = { key: 'ChooseSlot', name: 'ChooseSlot', params: { sehajPathId: 'p1' } } as never;

const renderScreen = () =>
  render(
    <Provider store={store}>
      <ChooseSlot navigation={navigation} route={route} />
    </Provider>
  );

const plan = (slots: unknown[] = []) =>
  loadPlanMock.mockResolvedValue({ ok: true, data: { stateVersion: 1, slots } } as never);

const selectTomorrowAtSevenOhSeven = async (
  findByLabelText: ReturnType<typeof renderScreen>['findByLabelText'],
  findByText: ReturnType<typeof renderScreen>['findByText']
) => {
  fireEvent.press(await findByLabelText('Date picker'));
  fireEvent.press(await findByLabelText('Native date picker'));
  fireEvent.press(await findByText('OK'));
  fireEvent.press(await findByLabelText('Start time picker'));
  fireEvent.press(await findByLabelText('Native time picker'));
  fireEvent.press(await findByText('OK'));
};

beforeEach(() => {
  // The mocked date picker moves the screen's day forward by one, so what
  // "tomorrow" means must not depend on the hour the suite happens to run.
  pinClock();
  jest.clearAllMocks();
  plan();
});

afterEach(() => {
  unpinClock();
});

describe('ChooseSlot when it leaves while a request is in flight', () => {
  // Pinned to a fixed morning so "tomorrow" and the default start do not depend
  // on the hour the suite runs; real timers keep `waitFor` working.
  beforeEach(() => {
    jest.useFakeTimers({
      now: new Date(2030, 0, 15, 10, 0, 0),
      doNotFake: [
        'hrtime',
        'nextTick',
        'performance',
        'queueMicrotask',
        'requestAnimationFrame',
        'cancelAnimationFrame',
        'requestIdleCallback',
        'cancelIdleCallback',
        'setImmediate',
        'clearImmediate',
        'setInterval',
        'clearInterval',
        'setTimeout',
        'clearTimeout',
      ],
    });
  });
  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  /** A booking request that finishes only when the test says so. */
  const pendingBooking = () => {
    let finish: (value: unknown) => void = () => undefined;
    bookSlotMock.mockImplementation(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }) as never
    );
    return (value: unknown) => finish(value);
  };

  /** The dimmed area behind the sheet: the outermost pressable. */
  const tapDimmedArea = (view: ReturnType<typeof renderScreen>) =>
    view.UNSAFE_root.findAll((node) => typeof node.props.onPress === 'function')[0].props.onPress();

  it('does not pop the screen underneath when a booking finishes after the sheet is gone', async () => {
    // Without this the late `goBack()` is not tied to the sheet: it pops whatever
    // is on top by then, the path's Continue screen, and lands on Home.
    const finish = pendingBooking();
    const view = renderScreen();
    fireEvent.press(await view.findByText('Add turn'));
    await waitFor(() => expect(bookSlotMock).toHaveBeenCalledTimes(1));

    view.unmount(); // the sheet is dismissed (Android back, the iOS back gesture)
    await act(async () => {
      finish({ ok: true, data: {} });
    });

    expect(goBack).not.toHaveBeenCalled();
  });

  it('still refreshes the plan for a turn booked after the sheet was dismissed', async () => {
    const refreshed = jest.fn();
    const unsubscribe = subscribePlanRefresh(refreshed);
    const finish = pendingBooking();
    const view = renderScreen();
    fireEvent.press(await view.findByText('Add turn'));
    await waitFor(() => expect(bookSlotMock).toHaveBeenCalledTimes(1));

    view.unmount();
    await act(async () => {
      finish({ ok: true, data: {} });
    });
    unsubscribe();

    // The turn exists, so the Turns tab must show it even though nobody saw the sheet close.
    expect(refreshed).toHaveBeenCalledWith('p1', expect.any(Date), { slot: {}, recurring: false });
  });

  it('does not raise an alert on a sheet that is gone', async () => {
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
    const finish = pendingBooking();
    const view = renderScreen();
    fireEvent.press(await view.findByText('Add turn'));
    await waitFor(() => expect(bookSlotMock).toHaveBeenCalledTimes(1));

    view.unmount();
    await act(async () => {
      finish({ ok: false, kind: 'refused', status: 409, message: 'That time is taken' });
    });

    expect(alert).not.toHaveBeenCalled();
    expect(goBack).not.toHaveBeenCalled();
  });

  it('cannot book the same turn twice while the sheet closes after saving', async () => {
    // "Add turn" came back during the close animation, and a second tap sent a
    // second booking that the server refused as an overlap.
    const finish = pendingBooking();
    const view = renderScreen();
    fireEvent.press(await view.findByText('Add turn'));
    await waitFor(() => expect(bookSlotMock).toHaveBeenCalledTimes(1));
    await act(async () => {
      finish({ ok: true, data: {} });
    });

    expect(view.queryByText('Add turn')).toBeNull();
    fireEvent.press(view.getByText('Booking…'));

    await waitFor(() => expect(goBack).toHaveBeenCalledTimes(1));
    expect(bookSlotMock).toHaveBeenCalledTimes(1);
  });

  it('ignores a tap on the dimmed area while the booking is in flight', async () => {
    // Leaving would abandon a request whose result the person has not seen.
    const finish = pendingBooking();
    const view = renderScreen();
    fireEvent.press(await view.findByText('Add turn'));
    await waitFor(() => expect(bookSlotMock).toHaveBeenCalledTimes(1));

    tapDimmedArea(view);
    expect(goBack).not.toHaveBeenCalled();

    await act(async () => {
      finish({ ok: true, data: {} });
    });
    // The request finished while the sheet was open, so it closes itself, once.
    await waitFor(() => expect(goBack).toHaveBeenCalledTimes(1));
  });

  it('still closes on a tap on the dimmed area when nothing is in flight', async () => {
    const view = renderScreen();
    await view.findByText('Add turn');

    tapDimmedArea(view);

    await waitFor(() => expect(goBack).toHaveBeenCalledTimes(1));
  });
});

describe('ChooseSlot when the date changes while the schedule is loading', () => {
  beforeEach(() => {
    jest.useFakeTimers({
      now: new Date(2030, 0, 15, 10, 0, 0),
      doNotFake: [
        'hrtime',
        'nextTick',
        'performance',
        'queueMicrotask',
        'requestAnimationFrame',
        'cancelAnimationFrame',
        'requestIdleCallback',
        'cancelIdleCallback',
        'setImmediate',
        'clearImmediate',
        'setInterval',
        'clearInterval',
        'setTimeout',
        'clearTimeout',
      ],
    });
  });
  afterEach(() => {
    jest.useRealTimers();
  });

  it('keeps the answer for the selected date when an older, slower answer arrives last', async () => {
    let answerForOldDate: (value: unknown) => void = () => undefined;
    const tomorrow = new Date(2030, 0, 16);
    const busyAllDay = {
      id: 'busy',
      status: 'SCHEDULED',
      startsAt: new Date(
        tomorrow.getFullYear(),
        tomorrow.getMonth(),
        tomorrow.getDate()
      ).toISOString(),
      endsAt: new Date(
        tomorrow.getFullYear(),
        tomorrow.getMonth(),
        tomorrow.getDate() + 1
      ).toISOString(),
    };
    // The first load (the date the sheet opened on) is slow; the next one is fast.
    loadPlanMock.mockReset();
    loadPlanMock.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          answerForOldDate = resolve;
        }) as never
    );
    loadPlanMock.mockResolvedValue({
      ok: true,
      data: { stateVersion: 1, slots: [busyAllDay] },
    } as never);

    const { findByLabelText, findByText, queryByText } = renderScreen();
    await selectTomorrowAtSevenOhSeven(findByLabelText, findByText);
    expect(await findByText('This time overlaps another turn.')).toBeTruthy();

    // The old date's answer knows nothing of that busy day. Arriving last, it
    // used to wipe the warning and show a taken time as free.
    await act(async () => {
      answerForOldDate({ ok: true, data: { stateVersion: 1, slots: [] } });
    });

    expect(queryByText('This time overlaps another turn.')).toBeTruthy();
  });
});

describe('ChooseSlot editing a turn that starts in 10 minutes', () => {
  // Inside the 15-minute booking lead. The mocked time picker always picks
  // 7:07, which from here is a NEW start only 12 minutes away.
  const turnAt = new Date(2030, 0, 15, 7, 5, 0);
  beforeEach(() => {
    pinClock(new Date(2030, 0, 15, 6, 55, 0));
    updateSlotMock.mockResolvedValue({ ok: true, data: {} } as never);
  });

  const editRoute = (params: Record<string, unknown> = {}) =>
    ({
      key: `ChooseSlot-soon-${Object.keys(params).join('-') || 'one-time'}`,
      name: 'ChooseSlot',
      params: {
        sehajPathId: 'p1',
        slotId: '11111111-1111-5111-8111-111111111111',
        initialStartsAt: turnAt.toISOString(),
        initialDurationMinutes: 15,
        ...params,
      },
    } as never);

  const renderEdit = (params?: Record<string, unknown>) =>
    render(
      <Provider store={store}>
        <ChooseSlot navigation={navigation} route={editRoute(params)} />
      </Provider>
    );

  it('can still change its length, because the start is already booked', async () => {
    const { findByText, queryByText } = renderEdit();

    fireEvent.press(await findByText('30 mins'));
    expect(queryByText('Choose a time at least 15 minutes from now.')).toBeNull();
    fireEvent.press(await findByText('Update turn'));

    await waitFor(() => expect(updateSlotMock).toHaveBeenCalledTimes(1));
    const [, , startsAt, endsAt] = updateSlotMock.mock.calls[0];
    expect((startsAt as Date).getTime()).toBe(turnAt.getTime());
    expect((endsAt as Date).getTime() - turnAt.getTime()).toBe(30 * 60 * 1000);
  });

  it('can still change its repeat', async () => {
    const { findAllByText, findByLabelText, findByText } = renderEdit({
      isRecurring: true,
      initialRecurrenceRule: 'FREQ=DAILY',
    });

    fireEvent.press(await findByLabelText('Repeat options'));
    fireEvent.press((await findAllByText(/^Every week on /))[0]);
    fireEvent.press(await findByText('Update turn'));

    await waitFor(() => expect(updateSlotMock).toHaveBeenCalledTimes(1));
    expect(updateSlotMock.mock.calls[0][4]).toBe('THIS_AND_FUTURE');
  });

  it('still refuses moving the start to another time under 15 minutes away', async () => {
    const { findByLabelText, findByText } = renderEdit();

    fireEvent.press(await findByLabelText('Start time picker'));
    fireEvent.press(await findByLabelText('Native time picker'));
    fireEvent.press(await findByText('OK'));

    expect(await findByText('Choose a time at least 15 minutes from now.')).toBeTruthy();
    fireEvent.press(await findByText('Update turn'));
    expect(updateSlotMock).not.toHaveBeenCalled();
  });
});

describe('ChooseSlot', () => {
  it('uses the full design duration range', async () => {
    const { findByText, queryByTestId } = renderScreen();
    expect(await findByText('15 mins')).toBeTruthy();
    expect(await findByText('120 mins')).toBeTruthy();
    await waitFor(() => expect(queryByTestId('turn-plan-loading')).toBeNull());
    expect(loadPlanMock).toHaveBeenCalledTimes(1);
  });

  it('books the exact time selected by the user', async () => {
    bookSlotMock.mockResolvedValue({ ok: true, data: {} } as never);
    const { findByLabelText, findByText } = renderScreen();
    await selectTomorrowAtSevenOhSeven(findByLabelText, findByText);
    fireEvent.press(await findByText('Add turn'));

    await waitFor(() => expect(bookSlotMock).toHaveBeenCalledTimes(1));
    const [pathId, startsAt, endsAt] = bookSlotMock.mock.calls[0];
    expect(pathId).toBe('p1');
    expect((startsAt as Date).getHours()).toBe(7);
    expect((startsAt as Date).getMinutes()).toBe(7);
    expect((endsAt as Date).getTime() - (startsAt as Date).getTime()).toBe(15 * 60 * 1000);
    await waitFor(() => expect(goBack).toHaveBeenCalled());
  });

  it('sends an unbounded daily recurrence when the reader selects repeat', async () => {
    bookSlotMock.mockResolvedValue({ ok: true, data: {} } as never);
    const { findByLabelText, findByText, getAllByText } = renderScreen();
    await selectTomorrowAtSevenOhSeven(findByLabelText, findByText);

    fireEvent.press(await findByLabelText('Repeat options'));
    fireEvent.press(getAllByText('Every day')[0]);
    fireEvent.press(await findByText('Add turn'));

    await waitFor(() => expect(bookSlotMock).toHaveBeenCalledTimes(1));
    const recurrence = bookSlotMock.mock.calls[0][3];
    expect(recurrence).toMatchObject({
      recurrenceRule: 'FREQ=DAILY',
      recurrenceTimezone: expect.any(String),
    });
  });

  it.each([
    {
      option: /^Every week on /,
      expectedRule: (startsAt: Date) =>
        `FREQ=WEEKLY;BYDAY=${['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'][startsAt.getDay()]}`,
    },
    {
      option: /^Every month on the /,
      expectedRule: (startsAt: Date) => `FREQ=MONTHLY;BYMONTHDAY=${startsAt.getDate()}`,
    },
    {
      option: /^Every year on /,
      expectedRule: (startsAt: Date) =>
        `FREQ=YEARLY;BYMONTH=${startsAt.getMonth() + 1};BYMONTHDAY=${startsAt.getDate()}`,
    },
  ])('sends the selected $option recurrence rule', async ({ option, expectedRule }) => {
    bookSlotMock.mockResolvedValue({ ok: true, data: {} } as never);
    const { findAllByText, findByLabelText, findByText } = renderScreen();
    await selectTomorrowAtSevenOhSeven(findByLabelText, findByText);

    fireEvent.press(await findByLabelText('Repeat options'));
    fireEvent.press((await findAllByText(option))[0]);
    fireEvent.press(await findByText('Add turn'));

    await waitFor(() => expect(bookSlotMock).toHaveBeenCalledTimes(1));
    const [, startsAt, , recurrence] = bookSlotMock.mock.calls[0];
    expect(recurrence?.recurrenceRule).toBe(expectedRule(startsAt as Date));
  });

  it.each([
    {
      day: new Date(2031, 0, 31, 7, 0),
      option: /^Every month on the /,
      hint: 'Repeats monthly on the selected date, or the last day of shorter months',
    },
    {
      day: new Date(2032, 1, 29, 7, 0),
      option: /^Every year on /,
      hint: 'Repeats yearly on 29 February, or 28 February when it is not a leap year',
    },
  ])('says where a turn lands when a month has no such date: $hint', async ({ day, hint }) => {
    // The API moves the 31st to the last day of shorter months and 29 February
    // to the 28th; the picker must not promise the exact date every time.
    plan();
    const editRoute = {
      key: 'ChooseSlot-month-end',
      name: 'ChooseSlot',
      params: {
        sehajPathId: 'p1',
        slotId: 'slot-1',
        isRecurring: true,
        initialRecurrenceRule: 'FREQ=DAILY',
        initialStartsAt: day.toISOString(),
        initialDurationMinutes: 15,
      },
    } as never;

    const { findByLabelText, findByText } = render(
      <Provider store={store}>
        <ChooseSlot navigation={navigation} route={editRoute} />
      </Provider>
    );
    fireEvent.press(await findByLabelText('Repeat options'));

    expect(await findByText(hint)).toBeTruthy();
  });

  it.each([
    {
      day: new Date(2031, 3, 30, 7, 0),
      rule: 'FREQ=MONTHLY;BYMONTHDAY=31',
      label: 'Every month on the 31st',
    },
    {
      day: new Date(2031, 1, 28, 7, 0),
      rule: 'FREQ=YEARLY;BYMONTH=2;BYMONTHDAY=29',
      label: 'Every year on February 29',
    },
  ])(
    'names the series day, not the moved-up date, when editing $day: $label',
    async ({ day, rule, label }) => {
      // The 31st series turns on 30 April; the occurrence's date is not the
      // series' day, and showing "the 30th" says the series moved.
      plan();
      const editRoute = {
        key: 'ChooseSlot-moved-up',
        name: 'ChooseSlot',
        params: {
          sehajPathId: 'p1',
          slotId: 'slot-1',
          isRecurring: true,
          initialRecurrenceRule: rule,
          initialStartsAt: day.toISOString(),
          initialDurationMinutes: 15,
        },
      } as never;

      const { findAllByText } = render(
        <Provider store={store}>
          <ChooseSlot navigation={navigation} route={editRoute} />
        </Provider>
      );

      expect((await findAllByText(label)).length).toBeGreaterThan(0);
    }
  );

  it('disables the selected time when its duration overlaps a turn', async () => {
    const now = new Date();
    const tomorrow = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
    const midnight = new Date(
      tomorrow.getFullYear(),
      tomorrow.getMonth(),
      tomorrow.getDate()
    ).toISOString();
    const nextMidnight = new Date(
      tomorrow.getFullYear(),
      tomorrow.getMonth(),
      tomorrow.getDate() + 1
    ).toISOString();
    plan([{ id: 'all-day', status: 'SCHEDULED', startsAt: midnight, endsAt: nextMidnight }]);

    const { findByLabelText, findByText } = renderScreen();
    await selectTomorrowAtSevenOhSeven(findByLabelText, findByText);
    expect(await findByText('This time overlaps another turn.')).toBeTruthy();

    fireEvent.press(await findByText('Add turn'));
    expect(bookSlotMock).not.toHaveBeenCalled();
  });

  it('disables durations that do not fit after the selected time', async () => {
    const now = new Date();
    const tomorrow = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
    const startsAt = new Date(
      tomorrow.getFullYear(),
      tomorrow.getMonth(),
      tomorrow.getDate(),
      7,
      22
    ).toISOString();
    const endsAt = new Date(
      tomorrow.getFullYear(),
      tomorrow.getMonth(),
      tomorrow.getDate(),
      8
    ).toISOString();
    plan([{ id: 'next-turn', status: 'SCHEDULED', startsAt, endsAt }]);

    const { findByLabelText, findByRole, findByText } = renderScreen();
    await selectTomorrowAtSevenOhSeven(findByLabelText, findByText);

    expect(
      (await findByRole('button', { name: '15 mins' })).props.accessibilityState
    ).toMatchObject({
      disabled: false,
    });
    expect(
      (await findByRole('button', { name: '30 mins' })).props.accessibilityState
    ).toMatchObject({
      disabled: true,
    });
    expect(
      (await findByRole('button', { name: '120 mins' })).props.accessibilityState
    ).toMatchObject({
      disabled: true,
    });
  });

  it("uses an edited overnight turn's actual local calendar date", async () => {
    const now = new Date();
    const tomorrow = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 0, 10);
    const editRoute = {
      key: 'ChooseSlot-edit',
      name: 'ChooseSlot',
      params: {
        sehajPathId: 'p1',
        slotId: 'slot-1',
        initialStartsAt: tomorrow.toISOString(),
        initialDurationMinutes: 15,
      },
    } as never;
    updateSlotMock.mockResolvedValue({ ok: true, data: {} } as never);

    const { findByText } = render(
      <Provider store={store}>
        <ChooseSlot navigation={navigation} route={editRoute} />
      </Provider>
    );

    expect(
      await findByText(
        tomorrow.toLocaleDateString([], {
          weekday: 'short',
          day: 'numeric',
          month: 'short',
          year: 'numeric',
        })
      )
    ).toBeTruthy();
  });

  it.each([
    ['Update this turn', 'OCCURRENCE'],
    ['Update this and following turns', 'THIS_AND_FUTURE'],
  ] as const)('sends %s with the selected recurrence scope', async (choice, scope) => {
    const now = new Date();
    const tomorrow = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 6, 0);
    const editRoute = {
      key: 'ChooseSlot-recurring-edit',
      name: 'ChooseSlot',
      params: {
        sehajPathId: 'p1',
        slotId: '11111111-1111-5111-8111-111111111111',
        initialStartsAt: tomorrow.toISOString(),
        initialDurationMinutes: 15,
        isRecurring: true,
      },
    } as never;
    updateSlotMock.mockResolvedValue({ ok: true, data: {} } as never);
    const { findByLabelText, findByText } = render(
      <Provider store={store}>
        <ChooseSlot navigation={navigation} route={editRoute} />
      </Provider>
    );

    fireEvent.press(await findByLabelText('Start time picker'));
    fireEvent.press(await findByLabelText('Native time picker'));
    fireEvent.press(await findByText('OK'));
    fireEvent.press(await findByText('Continue'));
    fireEvent.press(await findByText(choice));
    // Choosing only selects; nothing is saved until the sheet's button.
    expect(updateSlotMock).not.toHaveBeenCalled();
    fireEvent.press(await findByLabelText('Confirm update'));

    await waitFor(() => expect(updateSlotMock).toHaveBeenCalledTimes(1));
    expect(updateSlotMock.mock.calls[0][4]).toBe(scope);
  });

  it('starts on the narrower choice, so confirming without picking changes only this turn', async () => {
    const now = new Date();
    const tomorrow = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 6, 0);
    const editRoute = {
      key: 'ChooseSlot-recurring-default',
      name: 'ChooseSlot',
      params: {
        sehajPathId: 'p1',
        slotId: '11111111-1111-5111-8111-111111111111',
        initialStartsAt: tomorrow.toISOString(),
        initialDurationMinutes: 15,
        isRecurring: true,
      },
    } as never;
    updateSlotMock.mockResolvedValue({ ok: true, data: {} } as never);
    const { findByLabelText, findByText } = render(
      <Provider store={store}>
        <ChooseSlot navigation={navigation} route={editRoute} />
      </Provider>
    );

    fireEvent.press(await findByLabelText('Start time picker'));
    fireEvent.press(await findByLabelText('Native time picker'));
    fireEvent.press(await findByText('OK'));
    fireEvent.press(await findByText('Continue'));
    fireEvent.press(await findByLabelText('Confirm update'));

    await waitFor(() => expect(updateSlotMock).toHaveBeenCalledTimes(1));
    expect(updateSlotMock.mock.calls[0][4]).toBe('OCCURRENCE');
  });

  it('saves a new repeat rule for this and following turns without asking', async () => {
    const tomorrow = new Date(Date.now() + 24 * 60 * 60 * 1000);
    const editRoute = {
      key: 'ChooseSlot-recurring-rule-edit',
      name: 'ChooseSlot',
      params: {
        sehajPathId: 'p1',
        slotId: '11111111-1111-5111-8111-111111111111',
        initialStartsAt: tomorrow.toISOString(),
        initialDurationMinutes: 15,
        isRecurring: true,
        initialRecurrenceRule: 'FREQ=DAILY',
      },
    } as never;
    updateSlotMock.mockResolvedValue({ ok: true, data: {} } as never);
    const { findAllByText, findByLabelText, findByText, queryByText } = render(
      <Provider store={store}>
        <ChooseSlot navigation={navigation} route={editRoute} />
      </Provider>
    );

    fireEvent.press(await findByLabelText('Repeat options'));
    fireEvent.press((await findAllByText(/^Every week on /))[0]);
    // The option itself says what happens, and a new rule can only apply from
    // this turn onward, so the button saves straight away: no scope sheet.
    fireEvent.press(await findByText('Update turn'));
    expect(queryByText('Update this turn')).toBeNull();

    await waitFor(() => expect(updateSlotMock).toHaveBeenCalledTimes(1));
    expect(updateSlotMock.mock.calls[0][4]).toBe('THIS_AND_FUTURE');
    expect(updateSlotMock.mock.calls[0][5]).toMatchObject({
      recurrenceRule: expect.stringMatching(/^FREQ=WEEKLY;BYDAY=/),
      recurrenceTimezone: expect.any(String),
    });
  });

  it('asks before a new repeat plus a time move changes the following turns', async () => {
    const tomorrow = new Date(Date.now() + 24 * 60 * 60 * 1000);
    const editRoute = {
      key: 'ChooseSlot-recurring-rule-and-time',
      name: 'ChooseSlot',
      params: {
        sehajPathId: 'p1',
        slotId: '11111111-1111-5111-8111-111111111111',
        initialStartsAt: tomorrow.toISOString(),
        initialDurationMinutes: 15,
        isRecurring: true,
        initialRecurrenceRule: 'FREQ=DAILY',
      },
    } as never;
    updateSlotMock.mockResolvedValue({ ok: true, data: {} } as never);
    const { findAllByText, findByLabelText, findByText, queryByText } = render(
      <Provider store={store}>
        <ChooseSlot navigation={navigation} route={editRoute} />
      </Provider>
    );

    fireEvent.press(await findByLabelText('Repeat options'));
    fireEvent.press((await findAllByText(/^Every week on /))[0]);
    fireEvent.press(await findByLabelText('Start time picker'));
    fireEvent.press(await findByLabelText('Native time picker'));
    fireEvent.press(await findByText('OK'));
    // The move would also apply to the following turns, so the sheet opens
    // first, offering only "this and following".
    fireEvent.press(await findByText('Continue'));
    expect(await findByText('Update this and following turns')).toBeTruthy();
    expect(queryByText('Update this turn')).toBeNull();
    expect(updateSlotMock).not.toHaveBeenCalled();
    fireEvent.press(await findByLabelText('Confirm update'));

    await waitFor(() => expect(updateSlotMock).toHaveBeenCalledTimes(1));
    expect(updateSlotMock.mock.calls[0][4]).toBe('THIS_AND_FUTURE');
  });

  it('stops a repeating turn from this turn on when "Do not repeat" is chosen', async () => {
    const tomorrow = new Date(Date.now() + 24 * 60 * 60 * 1000);
    const editRoute = {
      key: 'ChooseSlot-recurring-stop',
      name: 'ChooseSlot',
      params: {
        sehajPathId: 'p1',
        slotId: '11111111-1111-5111-8111-111111111111',
        initialStartsAt: tomorrow.toISOString(),
        initialDurationMinutes: 15,
        isRecurring: true,
        initialRecurrenceRule: 'FREQ=DAILY',
      },
    } as never;
    updateSlotMock.mockResolvedValue({ ok: true, data: {} } as never);
    const { findAllByText, findByLabelText, findByText, queryByText } = render(
      <Provider store={store}>
        <ChooseSlot navigation={navigation} route={editRoute} />
      </Provider>
    );

    // The option is offered for a repeating turn too.
    fireEvent.press(await findByLabelText('Repeat options'));
    fireEvent.press((await findAllByText('Do not repeat'))[0]);
    // Stopping only makes sense from this turn on, so it saves without asking.
    fireEvent.press(await findByText('Update turn'));
    expect(queryByText('Update this turn')).toBeNull();

    await waitFor(() => expect(updateSlotMock).toHaveBeenCalledTimes(1));
    const [, , , , editScope, recurrence, stopRepeating] = updateSlotMock.mock.calls[0];
    expect(editScope).toBe('THIS_AND_FUTURE');
    // No new rule is sent; the series is stopped instead.
    expect(recurrence).toBeUndefined();
    expect(stopRepeating).toBe(true);
  });

  it('does not stop the series for an ordinary edit of a repeating turn', async () => {
    const tomorrow = new Date(Date.now() + 24 * 60 * 60 * 1000);
    const editRoute = {
      key: 'ChooseSlot-recurring-keep',
      name: 'ChooseSlot',
      params: {
        sehajPathId: 'p1',
        slotId: '11111111-1111-5111-8111-111111111111',
        initialStartsAt: tomorrow.toISOString(),
        initialDurationMinutes: 15,
        isRecurring: true,
        initialRecurrenceRule: 'FREQ=DAILY',
      },
    } as never;
    updateSlotMock.mockResolvedValue({ ok: true, data: {} } as never);
    const { findByLabelText, findByText } = render(
      <Provider store={store}>
        <ChooseSlot navigation={navigation} route={editRoute} />
      </Provider>
    );

    fireEvent.press(await findByText('30 mins'));
    fireEvent.press(await findByText('Continue'));
    fireEvent.press(await findByText('Update this and following turns'));
    fireEvent.press(await findByLabelText('Confirm update'));

    await waitFor(() => expect(updateSlotMock).toHaveBeenCalledTimes(1));
    expect(updateSlotMock.mock.calls[0][6]).toBe(false);
  });

  it('sends no rule or timezone for a time-only this-and-following edit', async () => {
    const tomorrow = new Date(Date.now() + 24 * 60 * 60 * 1000);
    const editRoute = {
      key: 'ChooseSlot-time-only-series',
      name: 'ChooseSlot',
      params: {
        sehajPathId: 'p1',
        slotId: '11111111-1111-5111-8111-111111111111',
        initialStartsAt: tomorrow.toISOString(),
        initialDurationMinutes: 15,
        isRecurring: true,
        initialRecurrenceRule: 'FREQ=DAILY',
      },
    } as never;
    updateSlotMock.mockResolvedValue({ ok: true, data: {} } as never);
    const { findByLabelText, findByText } = render(
      <Provider store={store}>
        <ChooseSlot navigation={navigation} route={editRoute} />
      </Provider>
    );

    fireEvent.press(await findByLabelText('Start time picker'));
    fireEvent.press(await findByLabelText('Native time picker'));
    fireEvent.press(await findByText('OK'));
    fireEvent.press(await findByText('Continue'));
    fireEvent.press(await findByText('Update this and following turns'));
    fireEvent.press(await findByLabelText('Confirm update'));

    await waitFor(() => expect(updateSlotMock).toHaveBeenCalledTimes(1));
    expect(updateSlotMock.mock.calls[0][4]).toBe('THIS_AND_FUTURE');
    // The series keeps its own rule and timezone. Sending this device's would
    // move someone else's series into the editor's timezone.
    expect(updateSlotMock.mock.calls[0][5]).toBeUndefined();
  });

  it('sends the rule when a this-and-following edit moves the turn to another day', async () => {
    const tomorrow = new Date(Date.now() + 24 * 60 * 60 * 1000);
    const editRoute = {
      key: 'ChooseSlot-moved-series',
      name: 'ChooseSlot',
      params: {
        sehajPathId: 'p1',
        slotId: '11111111-1111-5111-8111-111111111111',
        initialStartsAt: tomorrow.toISOString(),
        initialDurationMinutes: 15,
        isRecurring: true,
        initialRecurrenceRule: 'FREQ=WEEKLY;BYDAY=MO',
      },
    } as never;
    updateSlotMock.mockResolvedValue({ ok: true, data: {} } as never);
    const { findByLabelText, findByText } = render(
      <Provider store={store}>
        <ChooseSlot navigation={navigation} route={editRoute} />
      </Provider>
    );

    fireEvent.press(await findByLabelText('Date picker'));
    fireEvent.press(await findByLabelText('Native date picker'));
    fireEvent.press(await findByText('OK'));
    fireEvent.press(await findByText('Continue'));
    fireEvent.press(await findByText('Update this and following turns'));
    fireEvent.press(await findByLabelText('Confirm update'));

    await waitFor(() => expect(updateSlotMock).toHaveBeenCalledTimes(1));
    const [, , startsAt, , , recurrence] = updateSlotMock.mock.calls[0];
    expect((startsAt as Date).toDateString()).not.toBe(tomorrow.toDateString());
    expect(recurrence).toMatchObject({
      recurrenceRule: expect.stringMatching(/^FREQ=WEEKLY;BYDAY=/),
      recurrenceTimezone: expect.any(String),
    });
  });

  it('suggests a time on the day picked in the Turns calendar, not today', async () => {
    plan();
    const picked = new Date();
    picked.setDate(picked.getDate() + 3);
    picked.setHours(0, 0, 0, 0);
    const pickedRoute = {
      key: 'ChooseSlot-picked-day',
      name: 'ChooseSlot',
      params: { sehajPathId: 'p1', initialDay: picked.toISOString() },
    } as never;
    const { findByText } = render(
      <Provider store={store}>
        <ChooseSlot navigation={navigation} route={pickedRoute} />
      </Provider>
    );
    expect(await findByText(formatCalendarDate(picked))).toBeTruthy();
  });
});
