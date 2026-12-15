/*
 * Copyright OpenSearch Contributors
 * SPDX-License-Identifier: Apache-2.0
 */

import {
  buildTooltipHtml,
  escapeHtml,
  estimateRowHeight,
  confinedTooltipOptions,
  formatSeriesName,
  interpolateAt,
  positionTooltip,
  selectTooltipRows,
  MAX_TOOLTIP_SERIES,
  TOOLTIP_CURSOR_GAP,
  TooltipSeriesRow,
} from '../chart_tooltip';

const row = (i: number, value: number | null = i, name = `series-${i}`): TooltipSeriesRow => ({
  name,
  color: '#123456',
  value,
  formattedValue: value === null ? '-' : `${value}%`,
});
const more = (n: number) => `+${n} more`;

describe('selectTooltipRows', () => {
  it('keeps every row when at or under the limit, ordered by value desc', () => {
    const { shown, hiddenCount } = selectTooltipRows([row(1), row(3), row(2)]);
    expect(shown.map((r) => r.value)).toEqual([3, 2, 1]);
    expect(hiddenCount).toBe(0);
  });

  it('shows the top series by value and counts the rest for 20+ series', () => {
    const rows = Array.from({ length: 25 }, (_, i) => row(i));
    const { shown, hiddenCount } = selectTooltipRows(rows);
    expect(shown).toHaveLength(MAX_TOOLTIP_SERIES);
    expect(shown[0].value).toBe(24);
    expect(hiddenCount).toBe(25 - MAX_TOOLTIP_SERIES);
  });

  it('sorts missing values last and is stable for ties', () => {
    const { shown } = selectTooltipRows([row(1, null), row(2, 5, 'a'), row(3, 5, 'b')]);
    expect(shown.map((r) => r.name)).toEqual(['a', 'b', 'series-1']);
  });
});

describe('selectTooltipRows height budget', () => {
  const longName = 'x'.repeat(100);

  it('folds rows that would make the tooltip taller than the chart', () => {
    const rows = Array.from({ length: 10 }, (_, i) => row(i, i, longName));
    const { shown, hiddenCount } = selectTooltipRows(rows, 8, 300);
    const used = shown.reduce((sum, r) => sum + estimateRowHeight(r.name), 0);
    expect(used + 72 + 24).toBeLessThanOrEqual(300);
    expect(shown.length + hiddenCount).toBe(10);
    expect(hiddenCount).toBeGreaterThan(0);
  });

  it('always shows at least one row, even in a tiny chart', () => {
    expect(selectTooltipRows([row(1, 1, longName), row(2, 2, longName)], 8, 10).shown).toHaveLength(
      1
    );
  });

  it('shows more rows when names are short', () => {
    const short = Array.from({ length: 10 }, (_, i) => row(i));
    expect(selectTooltipRows(short, 8, 300).shown).toHaveLength(8);
  });
});

describe('buildTooltipHtml', () => {
  it('renders the full long name (wrapping, not truncated) and a right-aligned value', () => {
    const name = 'POST /donauservice/v2_0/IDonauService/' + 'VeryLongOperationName'.repeat(5);
    expect(name.length).toBeGreaterThan(60);
    const html = buildTooltipHtml('title', [row(1, 7, name)], more);
    expect(html.replace(/<wbr>/g, '')).toContain(name);
    expect(html).toContain('overflow-wrap:anywhere');
    expect(html).toContain('text-align:right');
    expect(html).toContain('white-space:nowrap');
  });

  it('adds an "N more" line only when series were folded', () => {
    expect(buildTooltipHtml('t', [row(1)], more)).not.toContain('more');
    const many = Array.from({ length: 20 }, (_, i) => row(i));
    expect(buildTooltipHtml('t', many, more)).toContain('+12 more');
  });

  it('escapes series names', () => {
    const html = buildTooltipHtml('t', [row(1, 1, '<img src=x onerror=alert(1)>')], more);
    expect(html).not.toContain('<img');
    expect(html).toContain('&lt;img');
    expect(escapeHtml(`a&b"c'`)).toBe('a&amp;b&quot;c&#39;');
  });
});

describe('positionTooltip', () => {
  const view = [600, 400];
  const size = [300, 150];

  it('sits to the right of the pointer when there is room', () => {
    const [x] = positionTooltip([100, 200], size, view);
    expect(x).toBe(100 + TOOLTIP_CURSOR_GAP);
  });

  it('flips to the left of the pointer near the right edge, without covering it', () => {
    const [x] = positionTooltip([560, 200], size, view);
    expect(x).toBe(560 - TOOLTIP_CURSOR_GAP - 300);
    expect(x + 300).toBeLessThan(560);
  });

  it('stays inside the chart at the first and last point', () => {
    for (const px of [0, 5, 595, 600]) {
      const [x, y] = positionTooltip([px, 10], size, view);
      expect(x).toBeGreaterThanOrEqual(0);
      expect(x + 300).toBeLessThanOrEqual(600);
      expect(y).toBeGreaterThanOrEqual(0);
      expect(y + 150).toBeLessThanOrEqual(400);
    }
  });

  it('clamps vertically to the chart', () => {
    expect(positionTooltip([100, 5], size, view)[1]).toBe(0);
    expect(positionTooltip([100, 395], size, view)[1]).toBe(400 - 150);
  });

  it('never returns a negative position when the tooltip is wider than the chart', () => {
    const [x, y] = positionTooltip([50, 50], [700, 500], view);
    expect(x).toBe(0);
    expect(y).toBe(0);
  });
});

describe('formatSeriesName', () => {
  it('escapes and adds break opportunities after separators', () => {
    expect(formatSeriesName('a/b<c>')).toBe('a/<wbr>b&lt;c&gt;');
  });
});

describe('confinedTooltipOptions', () => {
  it('confines, caps the width and positions through positionTooltip', () => {
    const opts = confinedTooltipOptions();
    expect(opts.confine).toBe(true);
    expect(opts.extraCssText).toContain('max-width:360px');
    const [x] = opts.position([590, 100], null, null, null, {
      contentSize: [300, 100],
      viewSize: [600, 400],
    });
    expect(x + 300).toBeLessThanOrEqual(590);
  });
});

describe('interpolateAt', () => {
  const pts = [
    { timestamp: 1000, value: 10 },
    { timestamp: 2000, value: 30 },
    { timestamp: 5000, value: 60 },
  ];

  it('returns an exact sample as exact', () => {
    expect(interpolateAt(pts, 2000)).toEqual({ value: 30, exact: true });
  });

  it('interpolates between the neighbouring samples', () => {
    expect(interpolateAt(pts, 1500)).toEqual({ value: 20, exact: false });
    expect(interpolateAt(pts, 3500)?.value).toBeCloseTo(45);
  });

  it('is null outside the series span, or for no points', () => {
    expect(interpolateAt(pts, 500)).toBeNull();
    expect(interpolateAt(pts, 6000)).toBeNull();
    expect(interpolateAt([], 1)).toBeNull();
  });
});

describe('pinned (hovered) series', () => {
  const rows = [row(1, 90, 'top'), row(2, 80, 'second'), { ...row(3, 5, 'hovered'), pinned: true }];

  it('leads the tooltip whatever its value, and survives folding', () => {
    const { shown, hiddenCount } = selectTooltipRows(rows, 2);
    expect(shown.map((r) => r.name)).toEqual(['hovered', 'top']);
    expect(hiddenCount).toBe(1);
  });

  it('is emphasised and marks approximate values with a footnote', () => {
    const html = buildTooltipHtml(
      't',
      [{ ...row(3, 5, 'hovered'), pinned: true, approximate: true }],
      more,
      undefined,
      'interpolated'
    );
    expect(html).toContain('font-weight:600');
    expect(html).toContain('≈&nbsp;');
    expect(html).toContain('interpolated');
  });

  it('shows no footnote when nothing is approximate', () => {
    expect(buildTooltipHtml('t', [row(1)], more, undefined, 'interpolated')).not.toContain(
      'interpolated'
    );
  });
});
