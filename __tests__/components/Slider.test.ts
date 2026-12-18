import {
  indicatorWindowStart,
  getSliderPageOffsets,
  getReachableSliderPages,
} from '../../components/Slider';

it('tracks the middle pages and stops moving the window at either edge', () => {
  expect(Array.from({ length: 9 }, (_, page) => indicatorWindowStart(page, 9))).toEqual([
    0, 0, 0, 1, 2, 3, 3, 3, 3,
  ]);
  expect(indicatorWindowStart(1, 2)).toBe(0);
});

describe('Slider scroll end', () => {
  // Home: 199-wide cards with a 16 gap (page 215), four cards in a 350-wide
  // view. The list stops at 4 * 199 + 3 * 16 - 350 = 494, short of 3 * 215.
  const pageWidth = 215;
  const maxOffset = 494;

  it('puts the last page at the end of the scroll', () => {
    expect(getSliderPageOffsets(4, pageWidth, maxOffset)).toEqual([0, 215, 430, 494]);
  });

  it('keeps every page while the end is still unmeasured', () => {
    expect(getSliderPageOffsets(4, pageWidth)).toEqual([0, 215, 430, 645]);
    expect(getReachableSliderPages(4, pageWidth)).toBe(4);
  });

  it('drops pages the scroll can never reach', () => {
    expect(getReachableSliderPages(4, pageWidth, maxOffset)).toBe(4);
    expect(getReachableSliderPages(4, pageWidth, 200)).toBe(2);
    expect(getReachableSliderPages(3, pageWidth, 0)).toBe(1);
  });
});
