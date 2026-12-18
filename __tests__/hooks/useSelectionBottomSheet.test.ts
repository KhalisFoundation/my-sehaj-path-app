import { Animated } from 'react-native';
import { act, renderHook } from '@testing-library/react-native';
import { useSelectionBottomSheet } from '../../hooks/useSelectionBottomSheet';

describe('useSelectionBottomSheet', () => {
  afterEach(() => jest.restoreAllMocks());

  it('slides the sheet on the JS driver so Android taps land on the first try', () => {
    const spring = jest.spyOn(Animated, 'spring');
    const timing = jest.spyOn(Animated, 'timing');
    const { result } = renderHook(() => useSelectionBottomSheet());

    act(() => result.current.open());
    act(() => result.current.close());

    const slides = [...spring.mock.calls, ...timing.mock.calls].filter(
      ([value]) => value === result.current.translateY
    );
    expect(slides.length).toBeGreaterThanOrEqual(2);
    for (const [, config] of slides) {
      expect(config.useNativeDriver).toBe(false);
    }
  });
});
