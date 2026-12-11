import {
  getActiveSliderPage,
  getReachableSliderPages,
  getSliderPageOffsets,
  getSliderIndicators,
  getSliderDotPositions,
} from '../../components/Slider';

describe('Slider page indicator', () => {
  it('accounts for the narrower leading ellipsis', () => {
    expect(getSliderDotPositions(['ellipsis', 3, 4, 5])).toEqual([
      { page: 3, position: 16 },
      { page: 4, position: 36 },
      { page: 5, position: 56 },
    ]);
  });
  it('activates the final dot when the final partial page reaches the end', () => {
    // Six cards, two per page. At the end, the actual offset can be a little
    // beyond two nominal page widths because of the remaining partial content.
    expect(getActiveSliderPage(844, 430, 3)).toBe(2);
  });

  it('changes to the nearest page after crossing its halfway point', () => {
    expect(getActiveSliderPage(214, 430, 3)).toBe(0);
    expect(getActiveSliderPage(216, 430, 3)).toBe(1);
    expect(getActiveSliderPage(431, 430, 3)).toBe(1);
  });

  it('handles a narrow viewport without division by zero', () => {
    expect(getActiveSliderPage(0, 0, 3)).toBe(0);
  });
});

describe('getSliderIndicators', () => {
  it('shows every dot for six pages or fewer', () => {
    expect(getSliderIndicators(2, 5)).toEqual([0, 1, 2, 3, 4]);
    expect(getSliderIndicators(2, 6)).toEqual([0, 1, 2, 3, 4, 5]);
  });

  it('compresses the beginning, middle, and end of a large carousel', () => {
    expect(getSliderIndicators(0, 24)).toEqual([0, 1, 2, 3, 4, 5, 'ellipsis']);
    expect(getSliderIndicators(1, 24)).toEqual([0, 1, 2, 3, 4, 5, 'ellipsis']);
    expect(getSliderIndicators(11, 24)).toEqual(['ellipsis', 9, 10, 11, 12, 13, 14, 'ellipsis']);
    expect(getSliderIndicators(22, 24)).toEqual(['ellipsis', 18, 19, 20, 21, 22, 23]);
    expect(getSliderIndicators(23, 24)).toEqual(['ellipsis', 18, 19, 20, 21, 22, 23]);
  });

  it('keeps the actual page number in each window so pages after five activate', () => {
    const indicators = getSliderIndicators(11, 24);
    expect(indicators).toContain(11);
    expect(indicators.indexOf(11)).not.toBe(11);
  });
});

describe('Slider scroll end', () => {
  // Home: 199-wide cards with a 16 gap (page 215), four cards in a 350-wide
  // view. The list stops at 4 * 199 + 3 * 16 - 350 = 494, short of 3 * 215.
  const pageWidth = 215;
  const maxOffset = 494;

  it('puts the last page at the end of the scroll', () => {
    expect(getSliderPageOffsets(4, pageWidth, maxOffset)).toEqual([0, 215, 430, 494]);
  });

  it('activates the last page at the end of the scroll', () => {
    expect(getActiveSliderPage(494, pageWidth, 4, maxOffset)).toBe(3);
    expect(getActiveSliderPage(430, pageWidth, 4, maxOffset)).toBe(2);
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
