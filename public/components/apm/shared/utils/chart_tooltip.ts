/*
 * Copyright OpenSearch Contributors
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * Helpers for the shared ECharts time-series tooltip: legible with many series, long
 * names, and near the edges of the chart.
 */

/** Series shown in the tooltip before the rest are folded into "N more". */
export const MAX_TOOLTIP_SERIES = 8;
/** Widest the tooltip may grow; longer series names wrap instead of widening it. */
export const TOOLTIP_MAX_WIDTH = 360;
/** Gap between the pointer and the tooltip so it never sits on the hovered point. */
export const TOOLTIP_CURSOR_GAP = 16;
/** Wrapped names are clamped to this many lines so one name can't fill the chart. */
export const MAX_NAME_LINES = 3;
/** Rough characters per wrapped line of a name at TOOLTIP_MAX_WIDTH. */
const NAME_CHARS_PER_LINE = 36;
const NAME_LINE_HEIGHT = 16;
const ROW_MARGIN = 8;
/** Title (time + date), vertical padding and border. */
const TOOLTIP_CHROME_HEIGHT = 72;
const MORE_ROW_HEIGHT = 24;

export interface TooltipSeriesRow {
  name: string;
  color: string;
  /** Raw numeric value, used only for ordering. */
  value: number | null;
  /** Value already formatted with its unit. */
  formattedValue: string;
  /**
   * The hovered series: always shown, first, and emphasised. `approximate` marks a value that was
   * interpolated because the series has no sample at the hovered time (see interpolateAt).
   */
  pinned?: boolean;
  approximate?: boolean;
}

/**
 * Value of a series at time `t`, for a series with no sample exactly there. A line is drawn
 * between its neighbouring samples, so the value is interpolated between them. Returns null
 * outside the series' own time span (no line is drawn there).
 */
export const interpolateAt = (
  points: ReadonlyArray<{ timestamp: number; value: number }>,
  t: number
): { value: number; exact: boolean } | null => {
  if (points.length === 0 || t < points[0].timestamp || t > points[points.length - 1].timestamp) {
    return null;
  }
  let lo = 0;
  let hi = points.length - 1;
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2);
    if (points[mid].timestamp < t) lo = mid + 1;
    else hi = mid;
  }
  const after = points[lo];
  if (after.timestamp === t || lo === 0)
    return { value: after.value, exact: after.timestamp === t };
  const before = points[lo - 1];
  const ratio = (t - before.timestamp) / (after.timestamp - before.timestamp);
  return { value: before.value + (after.value - before.value) * ratio, exact: false };
};

export const escapeHtml = (text: unknown): string =>
  String(text)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');

/** Escape, then allow a line break after path/word separators so names wrap at sensible spots. */
export const formatSeriesName = (name: unknown): string =>
  escapeHtml(name).replace(/([/._:-])/g, '$1<wbr>');

/** Estimated rendered height of one row, from how many lines its name wraps to. */
export const estimateRowHeight = (name: string): number =>
  ROW_MARGIN +
  NAME_LINE_HEIGHT *
    Math.min(MAX_NAME_LINES, Math.max(1, Math.ceil(name.length / NAME_CHARS_PER_LINE)));

/**
 * Highest values first (missing values last). Rows beyond `max`, or beyond what fits in
 * `availableHeight` (the chart's height), are folded into a count so the tooltip is never
 * taller than the chart it describes. At least one row is always shown.
 */
export const selectTooltipRows = (
  rows: TooltipSeriesRow[],
  max: number = MAX_TOOLTIP_SERIES,
  availableHeight: number = Infinity
): { shown: TooltipSeriesRow[]; hiddenCount: number } => {
  const sorted = rows
    .map((row, index) => ({ row, index }))
    .sort((a, b) => {
      // The hovered series always leads, whatever its value.
      if (a.row.pinned !== b.row.pinned) return a.row.pinned ? -1 : 1;
      const av = typeof a.row.value === 'number' && !isNaN(a.row.value) ? a.row.value : -Infinity;
      const bv = typeof b.row.value === 'number' && !isNaN(b.row.value) ? b.row.value : -Infinity;
      return bv - av || a.index - b.index;
    })
    .map(({ row }) => row);

  const budget = availableHeight - TOOLTIP_CHROME_HEIGHT;
  const shown: TooltipSeriesRow[] = [];
  let used = 0;
  for (let i = 0; i < sorted.length && shown.length < max; i++) {
    const height = estimateRowHeight(sorted[i].name);
    const reserveMore = i < sorted.length - 1 ? MORE_ROW_HEIGHT : 0;
    if (shown.length > 0 && !sorted[i].pinned && used + height + reserveMore > budget) break;
    shown.push(sorted[i]);
    used += height;
  }
  return { shown, hiddenCount: sorted.length - shown.length };
};

/**
 * Tooltip body. Names wrap (full name stays readable); values are right aligned, never
 * wrap, and use tabular figures so units line up.
 */
export const buildTooltipHtml = (
  title: string,
  rows: TooltipSeriesRow[],
  moreLabel: (count: number) => string,
  availableHeight?: number,
  approximateNote?: string
): string => {
  const { shown, hiddenCount } = selectTooltipRows(rows, MAX_TOOLTIP_SERIES, availableHeight);
  const rowsHtml = shown
    .map(
      (row) => `
      <div style="display:flex;align-items:flex-start;justify-content:space-between;gap:16px;margin:4px 0;">
        <span style="display:flex;align-items:flex-start;min-width:0;">
          <span style="flex:none;width:10px;height:10px;margin:3px 8px 0 0;border-radius:2px;background-color:${escapeHtml(
            row.color
          )};"></span>
          <span style="color:${row.pinned ? 'inherit' : '#69707d'};font-weight:${row.pinned ? 600 : 400};min-width:0;white-space:normal;overflow-wrap:anywhere;display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:${MAX_NAME_LINES};overflow:hidden;">${formatSeriesName(
            row.name
          )}</span>
        </span>
        <span style="flex:none;font-weight:600;text-align:right;white-space:nowrap;font-variant-numeric:tabular-nums;">${row.approximate ? '≈&nbsp;' : ''}${escapeHtml(
          row.formattedValue
        )}</span>
      </div>`
    )
    .join('');
  const moreHtml =
    hiddenCount > 0
      ? `<div style="margin-top:6px;color:#69707d;font-style:italic;">${escapeHtml(
          moreLabel(hiddenCount)
        )}</div>`
      : '';
  const noteHtml =
    approximateNote && shown.some((row) => row.approximate)
      ? `<div style="margin-top:6px;color:#69707d;font-size:11px;">${escapeHtml(
          approximateNote
        )}</div>`
      : '';
  return `<div style="font-weight:600;margin-bottom:8px;">${title}</div>${rowsHtml}${moreHtml}${noteHtml}`;
};

const clamp = (value: number, min: number, max: number): number =>
  Math.max(min, Math.min(value, max));

/**
 * Place the tooltip beside the pointer on whichever side has room (preferring right),
 * centred vertically on it, and always inside the chart. Never overlaps the pointer.
 */
export const positionTooltip = (
  point: number[],
  contentSize: number[],
  viewSize: number[]
): [number, number] => {
  const [px, py] = point;
  const [width, height] = contentSize;
  const [viewWidth, viewHeight] = viewSize;
  const fitsRight = px + TOOLTIP_CURSOR_GAP + width <= viewWidth;
  const fitsLeft = px - TOOLTIP_CURSOR_GAP - width >= 0;
  // Neither side has room (very narrow chart): take the roomier side and let the clamp pull it in.
  const preferRight = fitsRight || (!fitsLeft && px <= viewWidth / 2);
  const x = preferRight ? px + TOOLTIP_CURSOR_GAP : px - TOOLTIP_CURSOR_GAP - width;
  return [
    clamp(x, 0, Math.max(0, viewWidth - width)),
    clamp(py - height / 2, 0, Math.max(0, viewHeight - height)),
  ];
};

/**
 * Options every APM time-series tooltip shares: stays inside the chart, flips beside the cursor,
 * and wraps instead of widening past TOOLTIP_MAX_WIDTH. Spread into an ECharts `tooltip`.
 */
export const confinedTooltipOptions = () => ({
  confine: true,
  extraCssText: `max-width:${TOOLTIP_MAX_WIDTH}px;white-space:normal;overflow-wrap:anywhere;`,
  position: (
    point: number[],
    _params: unknown,
    _dom: unknown,
    _rect: unknown,
    size: { contentSize: number[]; viewSize: number[] }
  ): [number, number] => positionTooltip(point, size.contentSize, size.viewSize),
});
