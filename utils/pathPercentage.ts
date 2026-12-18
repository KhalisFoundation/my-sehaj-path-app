import { PATH_DATA } from '@constants/PathData';

/** Path completion as a percentage, to two decimals, for the Continue progress summary. */
export const pathPercentage = (angNumber: number): number =>
  Number(((angNumber / PATH_DATA.LAST_ANG_NUMBER) * 100).toFixed(2));
