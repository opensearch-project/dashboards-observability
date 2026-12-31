/*
 * Copyright OpenSearch Contributors
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useRef, useEffect, useMemo, useState, useCallback } from 'react';
import { EuiButtonIcon, EuiIcon, EuiText, EuiToolTip } from '@elastic/eui';
import { i18n } from '@osd/i18n';
import * as echarts from 'echarts';
import { euiThemeVars } from '@osd/ui-shared-deps/theme';
import { usePromQLChartData } from '../hooks/use_promql_chart_data';
import { TimeRange, ChartSeriesData } from '../../common/types/service_details_types';
import { SERVICE_DETAILS_CONSTANTS, CHART_COLORS } from '../../common/constants';
import { parseTimeRange, getTimeAxisConfig } from '../utils/time_utils';
import { isResolutionExceededError } from '../hooks/use_promql_chart_data';
import { useApmCursorBus } from '../hooks/apm_cursor_context';
import { navigateToExploreMetrics } from '../utils/navigation_utils';
import {
  buildTooltipHtml,
  confinedTooltipOptions,
  interpolateAt,
  TooltipSeriesRow,
} from '../utils/chart_tooltip';
import { ChartLegend, legendMaxHeightFor, nextVisibleSeries } from './chart_legend';
import './promql_line_chart.scss';
import { formatCount } from '../../common/format_utils';
import { LoadingPanel } from './loading_states';

/** Brushes narrower than this are ignored (plain clicks, sub-second slivers). */
const MIN_BRUSH_MS = 1000;

/** Payload of the ECharts `brushEnd` event (only the fields we read). */
interface BrushEndParams {
  areas?: Array<{ coordRange?: number[] }>;
}

/** zrender mouse event carrying canvas-relative offsets. */
interface ZRenderMouseEvent {
  offsetX: number;
  offsetY: number;
}

export interface PromQLLineChartProps {
  title?: string;
  promqlQuery: string;
  timeRange: TimeRange;
  prometheusConnectionId: string;
  chartType?: 'line' | 'area';
  height?: number;
  refreshTrigger?: number;
  showLegend?: boolean;
  formatValue?: (value: number) => string;
  formatTooltipValue?: (value: number, seriesName: string) => string;
  /** Label field to extract from Prometheus labels (e.g., 'remoteService', 'operation') */
  labelField?: string;
  /** Override color for single-series charts */
  color?: string;
  /** Override series name for single-series charts (e.g., to replace empty `{}` labels) */
  seriesLabel?: string;
  /** Number of data points for the chart resolution (default: RESOLUTION_MEDIUM) */
  resolution?: number;
  /**
   * When provided, enables drag-to-select (brush) on the x-axis. The selected
   * window is reported as ISO-8601 start/end strings. Wire this to the page's
   * time-range setter so brushing zooms the whole page.
   */
  onTimeRangeChange?: (from: string, to: string) => void;
  /**
   * Show the "Open in Metrics" button (top-right) that deep-links to
   * the Explore metrics query view with this chart's PromQL, data source, and
   * time range pre-loaded. Default true.
   */
  showOpenInMetrics?: boolean;
  /** Colour by series name (e.g. fault vs error), so a measure has one colour everywhere. */
  seriesColorByName?: Record<string, string>;
  /**
   * Whole-number Y ticks, for counts (a tick of 2.5 requests rounds to the same label as 3). Defaults
   * to on when `formatValue` is `formatCount`.
   */
  integerAxis?: boolean;
  /**
   * How the `overall` series (the total across the others) is labelled. It is drawn as a dashed
   * grey reference line instead of looking like one more series.
   */
  overallLabel?: string;
  /** Why the chart is empty, shown when the query returns no series (default: no data in range). */
  emptyMessage?: string;
  /**
   * Custom header row content (e.g. a title with a help tip and a percentile
   * toggle). Rendered left of the "Open in Metrics" button so the
   * chart's actions sit on the title line. Takes precedence over `title` for
   * the visible header; `height` then covers the chart area only.
   */
  header?: React.ReactNode;
}

/**
 * PromQLLineChart - Multi-series time-series chart for PromQL data
 *
 * Features:
 * - Multi-series line/area chart with ECharts
 * - Interactive tooltip with timestamp and all series values
 * - Synced crosshair across sibling charts (via ApmCursorContext)
 * - Drag-to-select time brushing (when onTimeRangeChange is provided)
 * - Legend click to isolate a single series (multi-series only)
 * - "Open in Metrics" deep link
 *
 * @param title - Optional chart title
 * @param promqlQuery - PromQL query to execute
 * @param timeRange - Time range for the query
 * @param prometheusConnectionId - Prometheus data source connection ID
 * @param chartType - 'line' or 'area' (default: 'line')
 * @param height - Chart height in pixels (default: 300)
 * @param refreshTrigger - Increment to trigger data refresh
 * @param showLegend - Show legend (default: true)
 * @param formatValue - Custom Y-axis value formatter
 * @param formatTooltipValue - Custom tooltip value formatter
 */
/** The series the PromQL queries add for the total across the others. */
const OVERALL_SERIES = 'overall';
/** Reference line colour: neutral, so it does not read as one more peer series. */
const OVERALL_COLOR = euiThemeVars.euiColorDarkShade;

export const PromQLLineChart: React.FC<PromQLLineChartProps> = ({
  title,
  promqlQuery,
  timeRange,
  prometheusConnectionId,
  chartType = 'line',
  height = SERVICE_DETAILS_CONSTANTS.LINE_CHART_HEIGHT,
  refreshTrigger,
  showLegend = true,
  formatValue,
  formatTooltipValue,
  labelField,
  color,
  seriesLabel,
  resolution,
  onTimeRangeChange,
  showOpenInMetrics = true,
  seriesColorByName,
  integerAxis,
  overallLabel = 'Overall',
  emptyMessage,
  header,
}) => {
  const chartRef = useRef<HTMLDivElement>(null);
  const chartInstance = useRef<echarts.ECharts | null>(null);
  const [showChart, setShowChart] = useState(false);

  // Cross-chart cursor sync bus (null when this chart is not inside a provider).
  const cursorBus = useApmCursorBus();
  // True while THIS chart is the one being hovered — so its own bus-subscribe
  // callback ignores the broadcast (the native tooltip/axisPointer handles it).
  const isLocalHoverRef = useRef(false);

  // Calculate time axis configuration based on time range
  const timeAxisConfig = useMemo(() => {
    try {
      const { startTime, endTime } = parseTimeRange(timeRange);
      return getTimeAxisConfig(startTime, endTime);
    } catch {
      // Fallback config for invalid time ranges
      return {
        minInterval: 30 * 60 * 1000, // 30 minutes
        labelFormat: '{HH}:{mm}',
      };
    }
  }, [timeRange]);

  // Fetch chart data
  // Retry from the slow-loading / timeout notice refetches without touching the page's refresh.
  const [retryCount, setRetryCount] = useState(0);
  const {
    series: rawSeries,
    isLoading,
    error,
  } = usePromQLChartData({
    promqlQuery,
    timeRange,
    prometheusConnectionId,
    refreshTrigger: (refreshTrigger ?? 0) + retryCount,
    labelField,
    resolution,
  });

  // With a colour-by-name map the series follow the map's order (e.g. fault before error), so the
  // legend and tooltip read the same on every chart that shows them.
  const series = useMemo(() => {
    if (!seriesColorByName) return rawSeries;
    const order = Object.keys(seriesColorByName);
    const rank = (name: string) => {
      const i = order.indexOf(name);
      return i < 0 ? order.length : i;
    };
    return [...rawSeries].sort((a, b) => rank(a.name) - rank(b.name));
  }, [rawSeries, seriesColorByName]);

  const isResolutionExceeded = isResolutionExceededError(error);

  // Resolve one stable display name per series, used BOTH for the ECharts series
  // config and the legend's series selection. ECharts auto-generates names like
  // `series0` for unnamed series, which would never match a `series-${i}` guess —
  // so we assign these names explicitly on setOption to keep the two in lockstep.
  const useIntegerAxis = integerAxis ?? formatValue === formatCount;

  const seriesNames = useMemo(
    () =>
      series.map((s, i) =>
        seriesLabel && series.length === 1
          ? seriesLabel
          : s.name === OVERALL_SERIES
            ? overallLabel
            : s.name || `series-${i}`
      ),
    [series, seriesLabel, overallLabel]
  );

  // Legend selection: which series are shown (null = all). Tied to the current series names so
  // new data (a refresh, a Top-N change) starts with everything visible.
  const seriesKey = seriesNames.join('\u0000');
  const [visibleState, setVisibleState] = useState<{ key: string; set: Set<string> | null }>({
    key: '',
    set: null,
  });
  const visibleSeries = visibleState.key === seriesKey ? visibleState.set : null;
  const handleLegendSelect = useCallback(
    (name: string, additive: boolean) =>
      setVisibleState((prev) => ({
        key: seriesKey,
        set: nextVisibleSeries(
          prev.key === seriesKey ? prev.set : null,
          seriesNames,
          name,
          additive
        ),
      })),
    [seriesKey, seriesNames]
  );
  // Series the pointer is on in the plot (not the legend); pinned in the tooltip.
  const hoveredSeriesRef = useRef<string | null>(null);
  const hoveredLegendRef = useRef<string | null>(null);
  // Applies the legend's selection to an ECharts instance (hides / shows series). A fresh
  // setOption resets ECharts' own selection, so the build effect re-applies it afterwards.
  const visibleSeriesRef = useRef(visibleSeries);
  visibleSeriesRef.current = visibleSeries;
  const seriesNamesRef = useRef(seriesNames);
  seriesNamesRef.current = seriesNames;
  const selectionAppliedRef = useRef(false);
  const applyLegendSelection = useCallback((inst: echarts.ECharts) => {
    const visible = visibleSeriesRef.current;
    if (visible === null && !selectionAppliedRef.current) return;
    seriesNamesRef.current.forEach((n) =>
      inst.dispatchAction({
        type: visible === null || visible.has(n) ? 'legendSelect' : 'legendUnSelect',
        name: n,
      })
    );
    selectionAppliedRef.current = visible !== null;
  }, []);
  const handleLegendHover = useCallback((name: string | null) => {
    const inst = chartInstance.current;
    if (!inst) return;
    if (hoveredLegendRef.current) {
      inst.dispatchAction({ type: 'downplay', seriesName: hoveredLegendRef.current });
    }
    if (name) inst.dispatchAction({ type: 'highlight', seriesName: name });
    hoveredLegendRef.current = name;
  }, []);
  const seriesColors = useMemo(
    () =>
      series.map(
        (s, i) =>
          (s.name === OVERALL_SERIES && series.length > 1 ? OVERALL_COLOR : undefined) ||
          color ||
          seriesColorByName?.[seriesNames[i]] ||
          s.color ||
          CHART_COLORS[i % CHART_COLORS.length]
      ),
    [series, seriesNames, color, seriesColorByName]
  );

  // Default value formatter
  const defaultFormatValue = (value: number): string => {
    if (value >= 1000000) return `${(value / 1000000).toFixed(1)}M`;
    if (value >= 1000) return `${(value / 1000).toFixed(1)}K`;
    if (value < 1 && value > 0) return `${(value * 100).toFixed(1)}%`;
    if (value === 0) return '0';
    return value.toFixed(2);
  };

  // Pin the time axis to the page time range so every chart shares one x extent
  // (keeps brush and synced crosshair aligned). Without this, a chart with a single
  // point gets ECharts' ~1 day auto-padding and a brush lands hours away. Union with
  // the data extent so points just past a relative `now` are never clipped.
  // Re-derived on each fetch (`series` dep) so relative ranges track `now`.
  const xExtent = useMemo(() => {
    let min = Infinity;
    let max = -Infinity;
    try {
      const { startTime, endTime } = parseTimeRange(timeRange);
      min = startTime.getTime();
      max = endTime.getTime();
    } catch {
      // Invalid range: fall back to the data extent below.
    }
    series.forEach((s) => {
      if (s.data && s.data.length > 0) {
        min = Math.min(min, s.data[0].timestamp);
        max = Math.max(max, s.data[s.data.length - 1].timestamp);
      }
    });
    return isFinite(min) && isFinite(max) && min < max ? { min, max } : undefined;
  }, [timeRange, series]);

  // A built-in `title` shares the fixed `height`; a custom `header` sits on top of it.
  const chartHeight = title && !header ? height - 24 : height;

  // Initialize chart and handle loading/data updates
  // The chartRef div is always in the DOM to avoid React/ECharts DOM reconciliation conflicts
  useEffect(() => {
    if (!chartRef.current) {
      return;
    }

    // When error or empty: dispose chart and hide
    if (error || (!isLoading && series.length === 0)) {
      if (chartInstance.current) {
        chartInstance.current.dispose();
        chartInstance.current = null;
      }
      setShowChart(false);
      return;
    }

    // Initialize chart if not already created. Only once the container is shown: an
    // ECharts instance created on a `display: none` div gets a 100px canvas, and a later
    // resize() doesn't always recover it (data already cached, e.g. the topology side panel).
    // Showing the container re-runs this effect (showChart is a dependency).
    if (!chartInstance.current) {
      if (!showChart) {
        setShowChart(true);
        return;
      }
      chartInstance.current = echarts.init(chartRef.current);
    }

    // Show loading state using ECharts built-in loading
    if (isLoading) {
      setShowChart(true);
      chartInstance.current.showLoading({
        text: '',
        spinnerRadius: 10,
        color: euiThemeVars.euiColorPrimary,
        maskColor: 'rgba(255, 255, 255, 0.1)',
      });
      return;
    }

    // Hide loading
    chartInstance.current.hideLoading();

    // Don't set options if no data
    if (series.length === 0) {
      setShowChart(false);
      return;
    }

    setShowChart(true);

    const option: echarts.EChartsOption = {
      grid: {
        left: 10,
        right: 20,
        top: 20,
        bottom: 30,
        containLabel: true,
      },
      // The visible legend is HTML (ChartLegend, under the plot). This hidden component only
      // keeps ECharts' series selection state, which the legend click drives via dispatchAction.
      legend: showLegend ? { show: false } : undefined,
      tooltip: {
        trigger: 'axis',
        // Keep the tooltip inside the chart; long names wrap rather than widen it.
        ...confinedTooltipOptions(),
        backgroundColor: euiThemeVars.euiColorEmptyShade,
        borderColor: euiThemeVars.euiColorLightShade,
        borderWidth: 1,
        textStyle: {
          fontSize: 12,
          color: euiThemeVars.euiTextColor,
        },
        formatter: (params: any) => {
          if (!Array.isArray(params) || params.length === 0) return '';

          // For time axis, axisValue is the timestamp
          const timestamp = params[0].axisValue;
          const date = new Date(timestamp);
          const timeStr = date.toLocaleTimeString('en-US', {
            hour: '2-digit',
            minute: '2-digit',
            second: '2-digit',
          });
          const dateStr = date.toLocaleDateString('en-US', {
            month: 'short',
            day: 'numeric',
            year: 'numeric',
          });

          const hovered = hoveredSeriesRef.current;
          const fmt = (value: number, name: string) =>
            formatTooltipValue
              ? formatTooltipValue(value, name)
              : formatValue
                ? formatValue(value)
                : defaultFormatValue(value);
          const rows: TooltipSeriesRow[] = params.map((param: any) => {
            // For time axis, value is [timestamp, actualValue]
            const value = Array.isArray(param.value) ? param.value[1] : param.value;
            return {
              name: param.seriesName,
              color: param.color,
              value: typeof value === 'number' ? value : null,
              formattedValue: fmt(value, param.seriesName),
              pinned: param.seriesName === hovered,
            };
          });
          // A top-N chart (topk per step) has no sample for a series at the steps where it was
          // not in the top N, yet draws its line across them. If the pointer is on such a line,
          // show it anyway, with the value interpolated between its neighbouring samples.
          if (hovered && !rows.some((r) => r.name === hovered)) {
            const idx = seriesNames.indexOf(hovered);
            const pts = idx >= 0 ? series[idx]?.data : undefined;
            const at = pts ? interpolateAt(pts, Number(timestamp)) : null;
            if (at) {
              rows.push({
                name: hovered,
                color: seriesColors[idx],
                value: at.value,
                formattedValue: fmt(at.value, hovered),
                pinned: true,
                approximate: !at.exact,
              });
            }
          }

          return buildTooltipHtml(
            `${timeStr}<br/>${dateStr}`,
            rows,
            (count) =>
              i18n.translate('observability.apm.promqlLineChart.tooltipMoreSeries', {
                defaultMessage: '+{count} more',
                values: { count },
              }),
            // Never taller than the chart, so the tooltip fits inside it.
            chartInstance.current?.getHeight(),
            i18n.translate('observability.apm.promqlLineChart.tooltipApproximate', {
              defaultMessage: '≈ no sample at this time; interpolated between neighbouring samples',
            })
          );
        },
        axisPointer: {
          type: 'cross',
          label: {
            show: false,
          },
          lineStyle: {
            color: euiThemeVars.euiColorMediumShade,
            type: 'dashed',
          },
          crossStyle: {
            color: euiThemeVars.euiColorMediumShade,
          },
        },
      },
      xAxis: {
        type: 'time',
        min: xExtent?.min,
        max: xExtent?.max,
        minInterval: timeAxisConfig.minInterval,
        axisLine: {
          lineStyle: {
            color: euiThemeVars.euiColorLightShade,
          },
        },
        axisTick: {
          lineStyle: {
            color: euiThemeVars.euiColorLightShade,
          },
        },
        axisLabel: {
          color: euiThemeVars.euiColorDarkShade,
          fontSize: 11,
          formatter: timeAxisConfig.labelFormat,
          // Drop colliding labels on long ranges instead of overprinting them.
          hideOverlap: true,
        },
        splitLine: {
          show: false,
        },
      },
      yAxis: {
        type: 'value',
        ...(useIntegerAxis ? { minInterval: 1 } : {}),
        axisLine: {
          show: false,
        },
        axisTick: {
          show: false,
        },
        axisLabel: {
          color: euiThemeVars.euiColorDarkShade,
          fontSize: 11,
          formatter: formatValue || defaultFormatValue,
        },
        splitLine: {
          lineStyle: {
            color: euiThemeVars.euiColorLightestShade,
            type: 'dashed',
          },
        },
      },
      // Drag-to-select time brushing. `lineX` = a vertical band across the x-axis.
      ...(onTimeRangeChange
        ? {
            brush: { toolbox: ['lineX'], xAxisIndex: 0 },
            toolbox: { show: false },
          }
        : {}),
      series: series.map((s, index) =>
        createSeriesConfig(
          { ...s, name: seriesNames[index] },
          index,
          chartType,
          seriesColors[index],
          s.name === OVERALL_SERIES && series.length > 1
        )
      ),
    };

    chartInstance.current.setOption(option, true);
    // A rebuilt chart starts with every series selected and nothing hovered.
    selectionAppliedRef.current = false;
    hoveredLegendRef.current = null;
    applyLegendSelection(chartInstance.current);

    // Put the chart into brush mode immediately so a drag selects without a toolbar.
    if (onTimeRangeChange) {
      chartInstance.current.dispatchAction({
        type: 'takeGlobalCursor',
        key: 'brush',
        brushOption: { brushType: 'lineX', brushMode: 'single' },
      });
    }
  }, [
    showChart,
    series,
    isLoading,
    error,
    chartType,
    showLegend,
    formatValue,
    useIntegerAxis,
    overallLabel,
    formatTooltipValue,
    timeAxisConfig,
    color,
    seriesNames,
    seriesColors,
    applyLegendSelection,
    onTimeRangeChange,
    xExtent,
  ]);

  // Interaction wiring: brush → onTimeRangeChange and synced
  // crosshair. Re-binds whenever the chart is (re)built. The zrender overlay
  // shapes survive setOption but not dispose, so they are recreated here.
  useEffect(() => {
    const inst = chartInstance.current;
    if (!inst || !showChart || isLoading || error || series.length === 0) {
      return;
    }
    const zr = inst.getZr();

    // ---- Brush → time range (#2) ----
    const onBrushEnd = (params: BrushEndParams) => {
      const range = params?.areas?.[0]?.coordRange;
      if (
        range &&
        range.length === 2 &&
        range[0] != null &&
        range[1] != null &&
        // A plain click (no drag) yields a zero-width [t, t] range; applying it
        // would collapse the page's time range to an instant with no data.
        range[0] !== range[1] &&
        onTimeRangeChange
      ) {
        // ECharts reports coordRange in drag order, so a right-to-left drag yields
        // range[0] > range[1]. Sort before converting so `from` is always <= `to`.
        let [start, end] = range[0] <= range[1] ? range : [range[1], range[0]];
        // Clamp to the axis extent so a brush can never escape the visible window.
        if (xExtent) {
          start = Math.max(start, xExtent.min);
          end = Math.min(end, xExtent.max);
        }
        if (end - start < MIN_BRUSH_MS) return;
        onTimeRangeChange(new Date(start).toISOString(), new Date(end).toISOString());
      }
    };
    if (onTimeRangeChange) {
      inst.on('brushEnd', onBrushEnd);
    }

    // ---- Which series the pointer is on (pinned in the tooltip) ----
    const onSeriesOver = (params: { seriesName?: string }) => {
      hoveredSeriesRef.current = params?.seriesName ?? null;
    };
    const onSeriesOut = () => {
      hoveredSeriesRef.current = null;
    };
    inst.on('mouseover', onSeriesOver);
    inst.on('mouseout', onSeriesOut);

    // ---- Synced crosshair (#3) ----
    let unsubscribe: (() => void) | undefined;
    let onZrMouseMove: ((e: ZRenderMouseEvent) => void) | undefined;
    let onGlobalOut: (() => void) | undefined;
    let vLine: any;
    let hLine: any;
    let dots: any[] = [];

    if (cursorBus) {
      const lineColor = euiThemeVars.euiColorMediumShade;
      vLine = new echarts.graphic.Line({
        z: 100,
        silent: true,
        invisible: true,
        style: { stroke: lineColor, lineWidth: 1, lineDash: [3, 3] },
      });
      hLine = new echarts.graphic.Line({
        z: 100,
        silent: true,
        invisible: true,
        style: { stroke: lineColor, lineWidth: 1, lineDash: [3, 3] },
      });
      zr.add(vLine);
      zr.add(hLine);
      dots = series.map((s, i) => {
        const dot = new echarts.graphic.Circle({
          z: 101,
          silent: true,
          invisible: true,
          shape: { r: 3 },
          style: {
            fill: color || s.color || CHART_COLORS[i % CHART_COLORS.length],
            stroke: euiThemeVars.euiColorEmptyShade,
            lineWidth: 1,
          },
        });
        zr.add(dot);
        return dot;
      });

      const getGridRect = () => {
        try {
          // Grid coordinate rect handles containLabel:true automatically.
          return (inst.getModel() as any).getComponent('grid', 0)?.coordinateSystem?.getRect();
        } catch {
          return undefined;
        }
      };

      const hideOverlay = () => {
        vLine.attr({ invisible: true });
        hLine.attr({ invisible: true });
        dots.forEach((d) => d.attr({ invisible: true }));
      };

      const showOverlay = (time: number, yRatio: number) => {
        const rect = getGridRect();
        if (!rect) return;
        const x = inst.convertToPixel({ xAxisIndex: 0 }, time) as number;
        // Each chart's axis is pinned to the page range, but a sibling's hovered time
        // can still fall outside it (e.g. relative `now` parsed at a different
        // instant). Hide rather than draw into the axis gutter.
        if (
          x == null ||
          isNaN(x) ||
          (xExtent && (time < xExtent.min || time > xExtent.max)) ||
          x < rect.x ||
          x > rect.x + rect.width
        ) {
          hideOverlay();
          return;
        }
        vLine.attr({
          invisible: false,
          shape: { x1: x, y1: rect.y, x2: x, y2: rect.y + rect.height },
        });
        const hy = rect.y + Math.max(0, Math.min(1, yRatio)) * rect.height;
        hLine.attr({
          invisible: false,
          shape: { x1: rect.x, y1: hy, x2: rect.x + rect.width, y2: hy },
        });
        // Place each series' dot at its nearest data point to `time`, skipping
        // series hidden via the legend and points too far from the guide line.
        const selected: Record<string, boolean> =
          (inst.getOption() as any)?.legend?.[0]?.selected ?? {};
        series.forEach((s, i) => {
          const pts = s.data;
          if (!pts || pts.length === 0 || selected[seriesNames[i]] === false) {
            dots[i].attr({ invisible: true });
            return;
          }
          const nearest = findNearestPoint(pts, time);
          // Tolerance of one average step: a series with a gap (or one that starts
          // late / ends early) shouldn't snap a dot away from the guide line.
          const stepMs =
            pts.length > 1
              ? (pts[pts.length - 1].timestamp - pts[0].timestamp) / (pts.length - 1)
              : 0;
          if (pts.length > 1 && Math.abs(nearest.timestamp - time) > stepMs) {
            dots[i].attr({ invisible: true });
            return;
          }
          const px = inst.convertToPixel({ gridIndex: 0 }, [nearest.timestamp, nearest.value]) as
            number[] | null;
          if (px && !isNaN(px[0]) && !isNaN(px[1])) {
            dots[i].attr({ invisible: false, shape: { cx: px[0], cy: px[1], r: 3 } });
          } else {
            dots[i].attr({ invisible: true });
          }
        });
      };

      // Publish this chart's hovered position; the native tooltip/axisPointer
      // renders locally, so remote charts get only the overlay.
      onZrMouseMove = (e: ZRenderMouseEvent) => {
        const rect = getGridRect();
        if (!rect) return;
        const x = e.offsetX;
        const y = e.offsetY;
        if (x < rect.x || x > rect.x + rect.width || y < rect.y || y > rect.y + rect.height) {
          // Pointer is on the canvas but outside the plot rect (legend/axis gutter).
          // Clear our own hover so sibling broadcasts can drive this chart again, and
          // tell siblings to drop their stale crosshair.
          if (isLocalHoverRef.current) {
            isLocalHoverRef.current = false;
            cursorBus.publish(null);
          }
          return;
        }
        const time = inst.convertFromPixel({ xAxisIndex: 0 }, x) as number;
        const yRatio = (y - rect.y) / rect.height;
        isLocalHoverRef.current = true;
        cursorBus.publish({ time, yRatio });
      };
      onGlobalOut = () => {
        isLocalHoverRef.current = false;
        cursorBus.publish(null);
      };
      zr.on('mousemove', onZrMouseMove);
      zr.on('globalout', onGlobalOut);

      unsubscribe = cursorBus.subscribe((state) => {
        if (isLocalHoverRef.current) return; // hovered chart: native tooltip handles it
        if (!state) {
          hideOverlay();
          if (!inst.isDisposed()) inst.dispatchAction({ type: 'hideTip' });
          return;
        }
        if (!inst.isDisposed()) inst.dispatchAction({ type: 'hideTip' });
        showOverlay(state.time, state.yRatio);
      });
    }

    return () => {
      if (inst.isDisposed()) return;
      // Always pass the handler to off(): a bare off(event) removes EVERY listener
      // for that event — including ECharts' own zrender mouse dispatch, which is
      // bound once at init and never re-added on setOption, killing the native
      // tooltip/axisPointer after the first refresh.
      if (onTimeRangeChange) inst.off('brushEnd', onBrushEnd);
      inst.off('mouseover', onSeriesOver);
      inst.off('mouseout', onSeriesOut);
      if (cursorBus) {
        unsubscribe?.();
        if (onZrMouseMove) zr.off('mousemove', onZrMouseMove);
        if (onGlobalOut) zr.off('globalout', onGlobalOut);
        if (vLine) zr.remove(vLine);
        if (hLine) zr.remove(hLine);
        dots.forEach((d) => zr.remove(d));
      }
    };
  }, [
    series,
    showChart,
    isLoading,
    error,
    cursorBus,
    onTimeRangeChange,
    showLegend,
    seriesNames,
    color,
    xExtent,
  ]);

  // Resize chart after it becomes visible (display: none → block transition)
  // ECharts needs the container to have dimensions when rendering
  useEffect(() => {
    if (showChart && chartInstance.current) {
      requestAnimationFrame(() => {
        chartInstance.current?.resize();
      });
    }
  }, [showChart]);

  // Push the legend's selection to ECharts when it changes.
  useEffect(() => {
    const inst = chartInstance.current;
    if (!inst || !showChart || isLoading || error || series.length === 0) return;
    applyLegendSelection(inst);
  }, [visibleSeries, showChart, isLoading, error, series.length, applyLegendSelection]);

  // Cleanup on unmount
  useEffect(() => {
    return () => {
      chartInstance.current?.dispose();
      chartInstance.current = null;
    };
  }, []);

  // Handle resize
  useEffect(() => {
    // One resize per frame: a window resize also triggers the observer below.
    let frame = 0;
    const handleResize = () => {
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        chartInstance.current?.resize();
      });
    };
    window.addEventListener('resize', handleResize);
    // The container can change width without a window resize (a grid / rows layout switch,
    // a collapsing side panel), so watch the element itself too.
    const observer =
      typeof ResizeObserver !== 'undefined' && chartRef.current
        ? new ResizeObserver(handleResize)
        : null;
    if (observer && chartRef.current) observer.observe(chartRef.current);
    return () => {
      window.removeEventListener('resize', handleResize);
      observer?.disconnect();
      if (frame) cancelAnimationFrame(frame);
    };
  }, []);

  const hasData = showChart && !isLoading && !error && series.length > 0;
  const hasOpenInMetrics =
    showOpenInMetrics && Boolean(promqlQuery) && Boolean(prometheusConnectionId);
  const openInMetricsLabel = i18n.translate('observability.apm.promqlLineChart.openInMetrics', {
    defaultMessage: 'Open in Metrics',
  });
  const testSubjSuffix = title?.replace(/\s+/g, '-').toLowerCase() || 'unnamed';
  const headerContent =
    header ?? (title ? <h4 className="promql-line-chart__title">{title}</h4> : null);

  const renderOpenInMetricsButton = (isDisabled: boolean) => (
    <EuiToolTip content={openInMetricsLabel} position="top">
      <EuiButtonIcon
        iconType="visAreaStacked"
        size="xs"
        aria-label={openInMetricsLabel}
        isDisabled={isDisabled}
        data-test-subj={`openInMetrics-${testSubjSuffix}`}
        onClick={() => navigateToExploreMetrics(promqlQuery, prometheusConnectionId, timeRange)}
      />
    </EuiToolTip>
  );

  // Always render the same DOM structure to avoid React/ECharts DOM reconciliation conflicts
  return (
    <div
      className="promql-line-chart"
      style={{
        // The legend sits under the plot, so a fixed-height chart grows by the legend's height
        // (the plot itself never shrinks).
        height: header || (showLegend && hasData) ? undefined : height,
        minHeight: header ? undefined : height,
        position: 'relative',
      }}
      data-test-subj={`lineChart-${testSubjSuffix}`}
    >
      {headerContent && (
        // Chart actions live on the title line. The button is disabled (not hidden)
        // until data loads so sibling header controls don't shift when it appears.
        <div className="promql-line-chart__header">
          <div className="promql-line-chart__header-content">{headerContent}</div>
          {hasOpenInMetrics && (
            <div className="promql-line-chart__header-actions">
              {renderOpenInMetricsButton(!hasData)}
            </div>
          )}
        </div>
      )}
      {!headerContent && hasOpenInMetrics && hasData && (
        // No header row: overlay top-right, shown only with data so it never covers
        // the error/empty placeholder. Position the wrapper (not the button) so
        // EuiToolTip's anchor span stays co-located with the icon.
        <div className="promql-line-chart__open-metrics">{renderOpenInMetricsButton(false)}</div>
      )}
      <div className="promql-line-chart__plot">
        <div
          ref={chartRef}
          className="promql-line-chart__chart"
          style={{ display: showChart ? 'block' : 'none', height: chartHeight }}
        />
        {isLoading && !error && series.length === 0 && (
          // First load: a chart-shaped skeleton (then a still-loading notice and a timeout).
          <div className="promql-line-chart__loading" style={{ minHeight: chartHeight }}>
            <LoadingPanel
              variant="chart"
              height={chartHeight}
              compact
              timeoutTitle={i18n.translate('observability.apm.promqlLineChart.timeoutTitle', {
                defaultMessage: 'Couldn’t load this chart',
              })}
              onRetry={() => setRetryCount((c) => c + 1)}
              data-test-subj="chartLoading"
            />
          </div>
        )}
      </div>
      {hasData && showLegend && (
        <ChartLegend
          items={seriesNames.map((name, i) => ({
            name,
            color: seriesColors[i],
            dashed: series[i]?.name === OVERALL_SERIES && series.length > 1,
          }))}
          visible={visibleSeries}
          maxHeight={legendMaxHeightFor(chartHeight)}
          onSelect={series.length > 1 ? handleLegendSelect : undefined}
          onHover={series.length > 1 ? handleLegendHover : undefined}
          data-test-subj={`chartLegend-${testSubjSuffix}`}
        />
      )}
      {error && (
        <div
          className="promql-line-chart__error"
          style={header ? { height: chartHeight } : undefined}
        >
          <EuiIcon
            type={isResolutionExceeded ? 'iInCircle' : 'alert'}
            size="l"
            color={isResolutionExceeded ? 'primary' : 'danger'}
            className="promql-line-chart__error-icon"
          />
          <EuiText
            size="s"
            color={isResolutionExceeded ? 'default' : undefined}
            className="promql-line-chart__error-message"
          >
            {isResolutionExceeded
              ? i18n.translate('observability.apm.promqlLineChart.resolutionExceededMessage', {
                  defaultMessage:
                    'Too many data points for the selected time range. Try selecting a shorter time range.',
                })
              : i18n.translate('observability.apm.promqlLineChart.errorMessage', {
                  defaultMessage: 'Failed to load chart data',
                })}
          </EuiText>
        </div>
      )}
      {!isLoading && !error && series.length === 0 && (
        <div
          className="promql-line-chart__empty"
          style={header ? { height: chartHeight } : undefined}
        >
          <EuiIcon
            type="visLine"
            size="l"
            color="subdued"
            className="promql-line-chart__empty-icon"
          />
          <EuiText size="s" color="subdued" className="promql-line-chart__empty-message">
            {emptyMessage ??
              i18n.translate('observability.apm.promqlLineChart.noDataMessage', {
                defaultMessage: 'No data in this time range',
              })}
          </EuiText>
        </div>
      )}
    </div>
  );
};

/**
 * Create ECharts series configuration for a data series
 */
function createSeriesConfig(
  seriesData: ChartSeriesData,
  index: number,
  chartType: 'line' | 'area',
  overrideColor?: string,
  isReference = false
): echarts.SeriesOption {
  const color = overrideColor || seriesData.color || CHART_COLORS[index % CHART_COLORS.length];
  const rgb = hexToRgb(color) || { r: 84, g: 179, b: 153 };

  return {
    name: seriesData.name,
    type: 'line',
    data: seriesData.data.map((d) => [d.timestamp, d.value]),
    smooth: false,
    symbol: 'none',
    // Lets mouseover fire for the line itself, to know which series the pointer is on.
    triggerLineEvent: true,
    // Set itemStyle.color for legend to use the same color as the line
    itemStyle: {
      color,
    },
    lineStyle: {
      color,
      width: isReference ? 1.5 : 2,
      ...(isReference ? { type: 'dashed' as const } : {}),
    },
    areaStyle:
      chartType === 'area' && !isReference
        ? {
            color: new echarts.graphic.LinearGradient(0, 0, 0, 1, [
              { offset: 0, color: `rgba(${rgb.r}, ${rgb.g}, ${rgb.b}, 0.25)` },
              { offset: 1, color: `rgba(${rgb.r}, ${rgb.g}, ${rgb.b}, 0)` },
            ]),
          }
        : undefined,
    emphasis: {
      focus: 'series',
      lineStyle: {
        width: 3,
      },
    },
  };
}

/**
 * Binary-search the point nearest to `time`. Prometheus range results are sorted
 * by timestamp, so this keeps the per-mousemove crosshair cost at O(log n).
 */
export function findNearestPoint<T extends { timestamp: number }>(pts: T[], time: number): T {
  let lo = 0;
  let hi = pts.length - 1;
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2);
    if (pts[mid].timestamp < time) {
      lo = mid + 1;
    } else {
      hi = mid;
    }
  }
  // `lo` is the first point at/after `time`; its predecessor may be closer.
  if (lo > 0 && Math.abs(pts[lo - 1].timestamp - time) <= Math.abs(pts[lo].timestamp - time)) {
    return pts[lo - 1];
  }
  return pts[lo];
}

/**
 * Helper to convert hex color to RGB components
 */
function hexToRgb(hex: string): { r: number; g: number; b: number } | null {
  const result = /^#?([a-f\d]{2})([a-f\d]{2})([a-f\d]{2})$/i.exec(hex);
  return result
    ? {
        r: parseInt(result[1], 16),
        g: parseInt(result[2], 16),
        b: parseInt(result[3], 16),
      }
    : null;
}
