import React from 'react';
import Svg, { Path } from 'react-native-svg';
import type { SvgProps } from 'react-native-svg';
import { UIConstants } from '@constants/UIConstants';
import { scaledIconSize, useAppIconScale } from './useAppIconScale';

/** Repeat control glyph for a one-time turn. */
export const RepeatOffIcon = (props: SvgProps) => {
  const scale = useAppIconScale();
  return (
    <Svg
      width={props.width ?? scaledIconSize(25, scale)}
      height={props.height ?? scaledIconSize(25, scale)}
      viewBox="0 0 24 24"
      fill="none"
      {...props}
    >
      <Path
        d="m17 2 4 4-4 4M3 12V9a3 3 0 0 1 3-3h8m-7 16-4-4 4-4m14-2v3a3 3 0 0 1-3 3H10M3 3l18 18"
        stroke={UIConstants.PRIMARY_COLOR}
        strokeWidth={1.8}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </Svg>
  );
};
