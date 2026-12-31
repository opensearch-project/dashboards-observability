/*
 * Copyright OpenSearch Contributors
 * SPDX-License-Identifier: Apache-2.0
 */

import { MetricDataPoint } from '../../common/types/service_details_types';
import { SERVICE_DETAILS_CONSTANTS } from '../../common/constants';

/** Percent changes above this are shown as "999%+" instead of a huge, misleading number. */
export const TREND_PERCENT_CAP = 999;

export type TrendDirection = 'up' | 'down' | 'neutral';

export interface Trend {
  direction: TrendDirection;
  /** Absolute relative change in percent, 0 when the previous value was 0. */
  percent: number;
  /** The previous value was 0, so a relative change is undefined ("new" instead of a percent). */
  fromZero: boolean;
  /** The change is larger than TREND_PERCENT_CAP; `percent` is capped. */
  capped: boolean;
  /** Length of each compared window in seconds (the range is split into two equal halves). */
  windowSeconds: number;
  /** True when the direction is good for the metric (a latency decrease, an availability increase). */
  isImprovement: boolean | null;
}

/**
 * Compares the recent half of the series with the earlier half: two consecutive windows of equal
 * length, each half of the selected range. Returns null when there is no baseline to compare to
 * (fewer than 4 points, or both halves are 0).
 *
 * @param invertColor true when an increase is bad (errors, latency)
 */
export const computeTrend = (points: MetricDataPoint[], invertColor = false): Trend | null => {
  if (points.length < 4) return null;

  const midpoint = Math.floor(points.length / 2);
  const average = (part: MetricDataPoint[]) =>
    part.reduce((sum, p) => sum + p.value, 0) / part.length;
  const earlierAvg = average(points.slice(0, midpoint));
  const recentAvg = average(points.slice(midpoint));

  const first = points[0].timestamp;
  const last = points[points.length - 1].timestamp;
  // Timestamps are epoch milliseconds; the window length is only used for the label.
  const windowSeconds = Math.max(1, Math.round((last - first) / 2000));

  const threshold = SERVICE_DETAILS_CONSTANTS.TREND_THRESHOLD_PERCENT;
  const build = (direction: TrendDirection, percent: number, fromZero: boolean): Trend => ({
    direction,
    percent: Math.min(percent, TREND_PERCENT_CAP),
    fromZero,
    capped: percent > TREND_PERCENT_CAP,
    windowSeconds,
    isImprovement: direction === 'neutral' ? null : (direction === 'up') !== invertColor,
  });

  if (earlierAvg === 0) {
    if (recentAvg === 0) return null;
    return build(recentAvg > 0 ? 'up' : 'down', 0, true);
  }

  const percentChange = ((recentAvg - earlierAvg) / Math.abs(earlierAvg)) * 100;
  const direction: TrendDirection =
    percentChange > threshold ? 'up' : percentChange < -threshold ? 'down' : 'neutral';
  return build(direction, Math.abs(percentChange), false);
};

/** "45 sec", "7.5 min", "2 h", "3 d": the length of one compared window, for the baseline label. */
export const formatWindowLength = (seconds: number): string => {
  const trim = (n: number) => String(Math.round(n * 10) / 10);
  if (seconds < 90) return `${Math.round(seconds)} sec`;
  if (seconds < 90 * 60) return `${trim(seconds / 60)} min`;
  if (seconds < 48 * 3600) return `${trim(seconds / 3600)} h`;
  return `${trim(seconds / 86400)} d`;
};
