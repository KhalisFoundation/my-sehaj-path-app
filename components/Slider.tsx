import React, { useMemo, useRef, useState } from 'react';
import { View, Animated, StyleProp, ViewStyle, useWindowDimensions } from 'react-native';
import { AppText as Text } from './AppText';
import { SliderStyles } from '@styles';

interface Props {
  arrayOfCards: React.ReactNode[];
  widthOfCard: number;
  dotsIndicator: boolean;
  sliderContainerStyle?: StyleProp<ViewStyle>;
  dotsContainerStyle?: StyleProp<ViewStyle>;
  dotStyle?: StyleProp<ViewStyle>;
  contentContainerStyle?: StyleProp<ViewStyle>;
}

/**
 * Where each page sits in the scroll. The list stops once its last card reaches
 * the right edge, which is short of `page * pageWidth` for the last page, so
 * that page sits at the end of the scroll instead. Without this the moving dot
 * stopped part of the way to the last dot and the last page never activated.
 */
export const getSliderPageOffsets = (
  totalPages: number,
  pageWidth: number,
  maxOffset?: number
): number[] =>
  Array.from({ length: totalPages }, (_, page) => {
    const nominal = page * pageWidth;
    return maxOffset === undefined || page === 0 ? nominal : Math.min(nominal, maxOffset);
  });

/** Pages the scroll can actually reach once its end is known. */
export const getReachableSliderPages = (
  totalPages: number,
  pageWidth: number,
  maxOffset?: number
): number => {
  if (maxOffset === undefined || pageWidth <= 0) {
    return totalPages;
  }
  if (maxOffset <= 0) {
    return Math.min(totalPages, 1);
  }
  return Math.min(totalPages, 1 + Math.ceil(maxOffset / pageWidth));
};

const VISIBLE_PAGE_INDICATORS = 6;
export const indicatorWindowStart = (page: number, pages: number): number =>
  Math.max(0, Math.min(page - 2, pages - VISIBLE_PAGE_INDICATORS));

export const Slider = ({
  arrayOfCards,
  widthOfCard,
  dotsIndicator,
  sliderContainerStyle,
  dotStyle,
  dotsContainerStyle,
  contentContainerStyle,
}: Props) => {
  const { width } = useWindowDimensions();
  const scrollX = useRef(new Animated.Value(0)).current;
  const [viewportWidth, setViewportWidth] = useState<number | null>(null);
  // Tagged with the card count it was measured for. Coming back to Home with a
  // new path re-renders with one more card before the list re-measures; using
  // the old width then cut the dots short and moved them until it caught up.
  const [content, setContent] = useState<{ width: number; cards: number } | null>(null);
  const cardwidthOfCard = widthOfCard;
  const gap = 16;
  const scrollInterval = cardwidthOfCard + gap;
  const viewPortCards = Math.max(1, Math.floor((viewportWidth ?? width) / scrollInterval));
  const pageWidth = viewPortCards * scrollInterval;
  const maxOffset =
    viewportWidth !== null && content !== null && content.cards === arrayOfCards.length
      ? Math.max(0, content.width - viewportWidth)
      : undefined;
  const totalPages = getReachableSliderPages(
    Math.ceil(arrayOfCards.length / viewPortCards),
    pageWidth,
    maxOffset
  );
  const pageOffsets = useMemo(
    () => getSliderPageOffsets(totalPages, pageWidth, maxOffset),
    [totalPages, pageWidth, maxOffset]
  );
  const visibleCount = Math.min(totalPages, VISIBLE_PAGE_INDICATORS);
  const stride = 20; // 12-point dot slot plus the 8-point gap
  const overflow = totalPages > visibleCount;
  const motion = useMemo(() => {
    if (pageOffsets.length < 2) {
      return { dot: 0, track: 0, left: 0, right: 0 };
    }
    const interpolate = (values: number[]) =>
      scrollX.interpolate({ inputRange: pageOffsets, outputRange: values, extrapolate: 'clamp' });
    const maxStart = totalPages - visibleCount;
    const starts = pageOffsets.map((_, i) => indicatorWindowStart(i, totalPages));
    return {
      dot: interpolate(pageOffsets.map((_, i) => i * stride)),
      track: interpolate(starts.map((start) => -start * stride)),
      left: interpolate(starts.map((start) => Number(start > 0))),
      right: interpolate(starts.map((start) => Number(start < maxStart))),
    };
  }, [pageOffsets, scrollX, totalPages, visibleCount]);

  return (
    <>
      <Animated.FlatList
        data={arrayOfCards}
        horizontal
        showsHorizontalScrollIndicator={false}
        onScroll={Animated.event([{ nativeEvent: { contentOffset: { x: scrollX } } }], {
          useNativeDriver: true,
        })}
        scrollEventThrottle={16}
        snapToInterval={pageWidth}
        snapToAlignment="start"
        decelerationRate="fast"
        onLayout={(event) => setViewportWidth(event.nativeEvent.layout.width)}
        onContentSizeChange={(contentW) =>
          setContent({ width: contentW, cards: arrayOfCards.length })
        }
        style={[SliderStyles.sliderContainer, sliderContainerStyle]}
        contentContainerStyle={[SliderStyles.sliderContentContainer, contentContainerStyle]}
        renderItem={({ item }) => <View>{item}</View>}
      />

      <View style={[SliderStyles.indicatorContainer, dotsContainerStyle]}>
        {dotsIndicator && totalPages > 0 && (
          <>
            {overflow && (
              <Animated.View style={{ opacity: motion.left }}>
                <Text style={SliderStyles.ellipsis}>…</Text>
              </Animated.View>
            )}
            <View style={[SliderStyles.indicatorWindow, { width: visibleCount * stride - 8 }]}>
              <Animated.View
                style={[
                  SliderStyles.indicatorTrack,
                  { width: totalPages * stride - 8, transform: [{ translateX: motion.track }] },
                ]}
              >
                {pageOffsets.map((_, page) => (
                  // One dot per page, so the page number is its key.
                  <View key={page} style={SliderStyles.dotSlot}>
                    <View style={[SliderStyles.dots, dotStyle, SliderStyles.inactiveDot]} />
                  </View>
                ))}
                <Animated.View
                  style={[
                    SliderStyles.activeDot,
                    SliderStyles.movingDot,
                    { transform: [{ translateX: motion.dot }] },
                  ]}
                />
              </Animated.View>
            </View>
            {overflow && (
              <Animated.View style={{ opacity: motion.right }}>
                <Text style={SliderStyles.ellipsis}>…</Text>
              </Animated.View>
            )}
          </>
        )}
      </View>
    </>
  );
};
