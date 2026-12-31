/*
 * Copyright OpenSearch Contributors
 * SPDX-License-Identifier: Apache-2.0
 */

import React from 'react';
import { i18n } from '@osd/i18n';
import './chart_legend.scss';

/**
 * Legend spec (shared by the APM time-series charts):
 * - Every series name is listed in full, wrapping inside its entry (no pager, no cut-off names;
 *   the full name is also the entry's tooltip).
 * - The legend is a block under the plot with a fixed maximum height; beyond it, it scrolls
 *   inside that height. It is rendered outside the chart canvas, so it never reduces the plot
 *   height (the plot keeps the height the chart was given).
 * - Hover highlights the series; click isolates it, click again restores; shift-click adds or
 *   removes a series from the isolated set.
 */
export const LEGEND_MAX_HEIGHT = 112;
/** Charts shorter than this (e.g. the 160px infrastructure cards) get the compact legend height. */
export const COMPACT_CHART_HEIGHT = 220;
export const LEGEND_COMPACT_MAX_HEIGHT = 56;

export const legendMaxHeightFor = (chartHeight: number): number =>
  chartHeight < COMPACT_CHART_HEIGHT ? LEGEND_COMPACT_MAX_HEIGHT : LEGEND_MAX_HEIGHT;

export interface ChartLegendItem {
  name: string;
  color: string;
  /** A reference line (e.g. the overall series): drawn dashed, like on the chart. */
  dashed?: boolean;
}

/**
 * Next set of visible series after a legend click. `current` is null when every series is
 * visible. Returns null when everything should be visible again.
 */
export const nextVisibleSeries = (
  current: ReadonlySet<string> | null,
  allNames: readonly string[],
  clicked: string,
  additive: boolean
): Set<string> | null => {
  if (additive && current) {
    const next = new Set(current);
    if (next.has(clicked)) next.delete(clicked);
    else next.add(clicked);
    return next.size === 0 || next.size === allNames.length ? null : next;
  }
  // Click on the only isolated series restores all.
  if (current && current.size === 1 && current.has(clicked)) return null;
  return new Set([clicked]);
};

/** Name with a line-break opportunity after path / word separators (text content unchanged). */
const withBreakPoints = (name: string): React.ReactNode =>
  (name.match(/[^/._:-]*[/._:-]|[^/._:-]+$/g) ?? [name]).map((part, i) => (
    <React.Fragment key={i}>
      {i > 0 && <wbr />}
      {part}
    </React.Fragment>
  ));

export interface ChartLegendProps {
  items: ChartLegendItem[];
  /** Series currently shown; null means all. */
  visible: ReadonlySet<string> | null;
  /** Entry clicked; `additive` is true for shift-click. */
  onSelect?: (name: string, additive: boolean) => void;
  /** Entry hovered / focused (name) or left (null). */
  onHover?: (name: string | null) => void;
  /** Max height before the legend scrolls inside itself (default LEGEND_MAX_HEIGHT). */
  maxHeight?: number;
  'data-test-subj'?: string;
}

export const ChartLegend: React.FC<ChartLegendProps> = ({
  items,
  visible,
  onSelect,
  onHover,
  maxHeight = LEGEND_MAX_HEIGHT,
  'data-test-subj': dataTestSubj = 'chartLegend',
}) => (
  <div
    className="apmChartLegend"
    style={{ maxHeight }}
    role="group"
    aria-label={i18n.translate('observability.apm.chartLegend.ariaLabel', {
      defaultMessage: 'Chart legend',
    })}
    data-test-subj={dataTestSubj}
  >
    {items.map((item) => {
      const hidden = visible !== null && !visible.has(item.name);
      const content = (
        <>
          <span
            className={`apmChartLegend__swatch${item.dashed ? ' apmChartLegend__swatch--dashed' : ''}`}
            style={item.dashed ? { color: item.color } : { backgroundColor: item.color }}
          />
          <span className="apmChartLegend__name">{withBreakPoints(item.name)}</span>
        </>
      );
      // Nothing to toggle (a single series): plain text, not a button that does nothing.
      if (!onSelect) {
        return (
          <span
            key={item.name}
            className="apmChartLegend__item apmChartLegend__item--static"
            title={item.name}
            data-test-subj="chartLegendItem"
          >
            {content}
          </span>
        );
      }
      return (
        <button
          key={item.name}
          type="button"
          className={`apmChartLegend__item${hidden ? ' apmChartLegend__item--hidden' : ''}`}
          title={item.name}
          aria-pressed={!hidden}
          data-test-subj="chartLegendItem"
          onClick={(e) => onSelect(item.name, e.shiftKey)}
          onMouseEnter={() => onHover?.(item.name)}
          onMouseLeave={() => onHover?.(null)}
          onFocus={() => onHover?.(item.name)}
          onBlur={() => onHover?.(null)}
        >
          {content}
        </button>
      );
    })}
  </div>
);
