import React, { useRef, useState } from 'react';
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

export const getActiveSliderPage = (
  offsetX: number,
  pageWidth: number,
  totalPages: number,
  maxOffset?: number
): number => {
  if (totalPages <= 1 || pageWidth <= 0) {
    return 0;
  }
  // At the end of the scroll the last page is showing, however far that is.
  if (maxOffset !== undefined && offsetX >= maxOffset - 1) {
    return totalPages - 1;
  }
  return Math.max(0, Math.min(totalPages - 1, Math.round(offsetX / pageWidth)));
};

export type SliderIndicator = number | 'ellipsis';
export const getSliderDotPositions = (indicators: SliderIndicator[]) => {
  let offset = 0;
  return indicators.flatMap((indicator) => {
    const position = offset;
    offset += (indicator === 'ellipsis' ? 8 : 12) + 8;
    return typeof indicator === 'number' ? [{ page: indicator, position }] : [];
  });
};
const VISIBLE_PAGE_INDICATORS = 6; // active dot + up to five inactive dots

/** Keep a large carousel indicator readable without losing its position cue. */
export const getSliderIndicators = (activeIndex: number, totalPages: number): SliderIndicator[] => {
  if (totalPages <= VISIBLE_PAGE_INDICATORS) {
    return Array.from({ length: totalPages }, (_, index) => index);
  }

  const lastIndex = totalPages - 1;
  const maxStart = totalPages - VISIBLE_PAGE_INDICATORS;
  const windowStart = Math.max(0, Math.min(activeIndex - 2, maxStart));
  const windowEnd = windowStart + VISIBLE_PAGE_INDICATORS - 1;
  const pages = Array.from({ length: VISIBLE_PAGE_INDICATORS }, (_, index) => windowStart + index);

  return [
    ...(windowStart > 0 ? (['ellipsis'] as const) : []),
    ...pages,
    ...(windowEnd < lastIndex ? (['ellipsis'] as const) : []),
  ];
};

export const Slider = ({
  arrayOfCards,
  widthOfCard,
  dotsIndicator,
  sliderContainerStyle,
  dotStyle,
  dotsContainerStyle,
  contentContainerStyle,
}: Props) => {
  const [activeIndex, setActiveIndex] = useState(0);
  const activeIndexRef = useRef(0);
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
  const viewPortCards = Math.max(1, Math.floor(width / scrollInterval));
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
  const pageOffsets = getSliderPageOffsets(totalPages, pageWidth, maxOffset);
  const indicators = getSliderIndicators(activeIndex, totalPages);
  const pagePositions = getSliderDotPositions(indicators);
  let activeDotPosition: number | Animated.AnimatedInterpolation<number> = 0;
  if (pagePositions.length > 1) {
    activeDotPosition = scrollX.interpolate({
      inputRange: pagePositions.map(({ page }) => pageOffsets[page]),
      outputRange: pagePositions.map(({ position }) => position),
      extrapolate: 'clamp',
    });
  }

  const updateActivePage = (offsetX: number) => {
    const nextIndex = getActiveSliderPage(offsetX, pageWidth, totalPages, maxOffset);
    if (nextIndex === activeIndexRef.current) {
      return;
    }
    activeIndexRef.current = nextIndex;
    setActiveIndex(nextIndex);
  };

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
        onMomentumScrollEnd={(event) => updateActivePage(event.nativeEvent.contentOffset.x)}
        onLayout={(event) => setViewportWidth(event.nativeEvent.layout.width)}
        onContentSizeChange={(contentW) =>
          setContent({ width: contentW, cards: arrayOfCards.length })
        }
        style={[SliderStyles.sliderContainer, sliderContainerStyle]}
        contentContainerStyle={[SliderStyles.sliderContentContainer, contentContainerStyle]}
        renderItem={({ item }) => <View>{item}</View>}
      />

      <View style={[SliderStyles.indicatorContainer, dotsContainerStyle]}>
        <View style={SliderStyles.indicatorTrack}>
          {dotsIndicator &&
            indicators.map((indicator, index) => {
              if (indicator === 'ellipsis') {
                return (
                  <Text key={`ellipsis-${index}`} style={SliderStyles.ellipsis}>
                    …
                  </Text>
                );
              }
              return (
                <View key={indicator} style={SliderStyles.dotSlot}>
                  <View style={[SliderStyles.dots, dotStyle, SliderStyles.inactiveDot]} />
                </View>
              );
            })}
          {dotsIndicator && totalPages > 0 ? (
            <Animated.View
              style={[
                SliderStyles.activeDot,
                SliderStyles.movingDot,
                { transform: [{ translateX: activeDotPosition }] },
              ]}
            />
          ) : null}
        </View>
      </View>
    </>
  );
};
