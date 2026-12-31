/*
 * Copyright OpenSearch Contributors
 * SPDX-License-Identifier: Apache-2.0
 */

import { computeTrend, formatWindowLength, TREND_PERCENT_CAP } from '../trend_utils';

const points = (values: number[], stepMs = 60000) =>
  values.map((value, i) => ({ timestamp: i * stepMs, value }));

describe('computeTrend', () => {
  it('returns null without a baseline: fewer than 4 points', () => {
    expect(computeTrend(points([1, 2, 3]))).toBeNull();
  });

  it('returns null when both windows are 0', () => {
    expect(computeTrend(points([0, 0, 0, 0]))).toBeNull();
  });

  it('compares the recent half with the half before it', () => {
    const trend = computeTrend(points([10, 10, 15, 15]));
    expect(trend).toMatchObject({ direction: 'up', percent: 50, fromZero: false, capped: false });
  });

  it('measures the length of one compared window (half the range)', () => {
    // 5 points, 1 minute apart: a 4 minute range, so 2 minute windows.
    expect(computeTrend(points([1, 2, 3, 4, 5]))?.windowSeconds).toBe(120);
  });

  it('marks a change from 0 as fromZero with no percent', () => {
    expect(computeTrend(points([0, 0, 3, 3]))).toMatchObject({
      direction: 'up',
      fromZero: true,
      percent: 0,
    });
  });

  it('caps huge percentages', () => {
    const trend = computeTrend(points([0.001, 0.001, 50, 50]));
    expect(trend).toMatchObject({ capped: true, percent: TREND_PERCENT_CAP });
  });

  it('is neutral inside the threshold', () => {
    expect(computeTrend(points([100, 100, 100, 100]))?.direction).toBe('neutral');
  });

  it('says whether the change is an improvement for the metric', () => {
    expect(computeTrend(points([1, 1, 2, 2]), false)?.isImprovement).toBe(true); // availability up
    expect(computeTrend(points([1, 1, 2, 2]), true)?.isImprovement).toBe(false); // latency up
    expect(computeTrend(points([2, 2, 1, 1]), true)?.isImprovement).toBe(true); // latency down
    expect(computeTrend(points([2, 2, 2, 2]), true)?.isImprovement).toBeNull();
  });
});

describe('formatWindowLength', () => {
  it.each([
    [45, '45 sec'],
    [90, '1.5 min'],
    [450, '7.5 min'],
    [900, '15 min'],
    [7200, '2 h'],
    [172800, '2 d'],
  ])('%s s -> %s', (seconds, label) => {
    expect(formatWindowLength(seconds)).toBe(label);
  });
});
