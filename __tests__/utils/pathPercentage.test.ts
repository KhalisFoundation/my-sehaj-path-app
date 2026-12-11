import { pathPercentage } from '../../utils/pathPercentage';

describe('Home progress-card percentage matches Continue', () => {
  it.each([
    [0, 0],
    [715, 50],
    [1429, 99.93],
    [1430, 100],
  ])('Ang %s displays %s percent', (ang, expected) => {
    expect(pathPercentage(ang)).toBe(expected);
  });
});
