import React from 'react';
import { Animated, StyleSheet, View } from 'react-native';
import * as ReactNative from 'react-native';
import { act, render } from '@testing-library/react-native';
import { Slider } from '../../components/Slider';

it('keeps the moving dot interpolation when the list reports the same layout again', () => {
  const dimensions = jest.spyOn(ReactNative, 'useWindowDimensions').mockReturnValue({
    width: 350,
    height: 700,
    scale: 1,
    fontScale: 1,
  });
  try {
    const view = render(
      <Slider arrayOfCards={[<View key="a" />, <View key="b" />]} widthOfCard={199} dotsIndicator />
    );
    const list = view.UNSAFE_getByType(Animated.FlatList);
    act(() => {
      list.props.onLayout({ nativeEvent: { layout: { width: 350 } } });
      list.props.onContentSizeChange(414);
    });
    const movingDotPosition = () =>
      view
        .UNSAFE_getAllByType(Animated.View)
        .map((node) => StyleSheet.flatten(node.props.style)?.transform)
        .find(
          (transform) => Array.isArray(transform) && transform[0]?.translateX !== undefined
        )?.[0].translateX;
    const positionBeforeSettling = movingDotPosition();
    expect(positionBeforeSettling).toBeDefined();
    act(() => {
      list.props.onContentSizeChange(414);
    });
    expect(movingDotPosition()).toBe(positionBeforeSettling);
    view.unmount();
  } finally {
    dimensions.mockRestore();
  }
});
