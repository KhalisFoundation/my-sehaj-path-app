jest.mock('../../store', () => ({ store: { dispatch: jest.fn() } }));
jest.mock('../../store/groupApi', () => ({ listSharedReadingDays: jest.fn() }));

import { sharedDayToLegacy } from '../../components/Calender';

describe('sharedDayToLegacy', () => {
  it('shows every day the API sends, by its UTC date', () => {
    // A path read on 1, 9 and 10 Dec, as the reading-days endpoint sends it:
    // noon UTC for older days, and the row's own time for live reading days.
    // 19:00 UTC on the 9th is 00:30 on the 10th in India, which used to show
    // as the 10th and drop the 9th.
    const fromApi = [
      '2026-12-01T12:00:00.000Z',
      '2026-12-09T19:00:00.000Z',
      '2026-12-10T05:00:00.000Z',
    ];
    expect(fromApi.map(sharedDayToLegacy)).toEqual([
      '1-December-2026',
      '9-December-2026',
      '10-December-2026',
    ]);
  });

  it('reads a date-only day as that day', () => {
    expect(sharedDayToLegacy('2026-12-09')).toBe('9-December-2026');
  });

  it('skips a value that is not a date', () => {
    expect(sharedDayToLegacy('not a date')).toBeNull();
  });
});
