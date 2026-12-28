/*
 * Copyright OpenSearch Contributors
 * SPDX-License-Identifier: Apache-2.0
 */

import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';

// Mock echarts at the module level so the EchartsRender children render
// without needing a real canvas. We capture the last setOption payload to
// assert on chart specs.
const mockSetOption = jest.fn();
jest.mock('echarts', () => ({
  init: jest.fn(() => ({
    setOption: mockSetOption,
    resize: jest.fn(),
    dispose: jest.fn(),
  })),
}));

global.ResizeObserver = jest.fn().mockImplementation(() => ({
  observe: jest.fn(),
  disconnect: jest.fn(),
  unobserve: jest.fn(),
}));

import { AlertTimeline, AlertTimelineLegend, countAlertsStartedInWindow } from '../alerts_charts';
import { SEVERITY_HEX } from '../alert_colors';
import type { UnifiedAlertSummary } from '../../../../common/types/alerting';

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

const makeAlert = (overrides: Partial<UnifiedAlertSummary>): UnifiedAlertSummary => ({
  id: 'alert-1',
  datasourceId: 'ds-1',
  datasourceType: 'prometheus',
  name: 'HighCpuUsage',
  state: 'active',
  severity: 'critical',
  startTime: new Date().toISOString(),
  lastUpdated: new Date().toISOString(),
  labels: {},
  annotations: {},
  ...overrides,
});

// Pinned end time for deterministic label formatting across time zones.
// (We read labels off the spec; they're derived from `Date(ts).getHours()`
// which is TZ-sensitive. Tests compare format shape, not exact hour/date.)
const END = new Date('2026-05-08T12:00:00Z').getTime();

describe('alerts_charts', () => {
  beforeEach(() => {
    mockSetOption.mockClear();
  });

  it('AlertTimeline renders one stacked bar series per severity', () => {
    const alerts = [
      makeAlert({
        id: '1',
        severity: 'critical',
        startTime: new Date(END - 10 * 60 * 1000).toISOString(),
      }),
      makeAlert({
        id: '2',
        severity: 'high',
        startTime: new Date(END - 20 * 60 * 1000).toISOString(),
      }),
    ];
    render(<AlertTimeline alerts={alerts} startMs={END - HOUR_MS} endMs={END} />);

    const option = mockSetOption.mock.calls[0][0] as {
      series: Array<{ name: string; type: string; stack: string }>;
    };
    expect(option.series.map((s) => s.name)).toEqual(['Critical', 'High', 'Medium', 'Low', 'Info']);
    expect(option.series.every((s) => s.type === 'bar' && s.stack === 'severity')).toBe(true);
  });

  it('AlertTimeline draws no legend of its own; series use the severity palette', () => {
    const now = Date.now();
    // startTime is pinned inside the window: makeAlert's default `new Date()` can land 1ms
    // after `now`, outside the window, which renders the empty state instead of the chart.
    const alerts = [makeAlert({ startTime: new Date(now - 10 * 60 * 1000).toISOString() })];
    render(<AlertTimeline alerts={alerts} startMs={now - HOUR_MS} endMs={now} />);
    const opts = mockSetOption.mock.calls[mockSetOption.mock.calls.length - 1][0];
    expect(opts.legend).toEqual({ show: false });
    expect(opts.series.map((s: { itemStyle: { color: string } }) => s.itemStyle.color)).toEqual([
      SEVERITY_HEX.critical,
      SEVERITY_HEX.high,
      SEVERITY_HEX.medium,
      SEVERITY_HEX.low,
      SEVERITY_HEX.info,
    ]);
  });

  it('AlertTimelineLegend shows each severity with its badge-palette swatch', () => {
    const { getByTestId, getByText } = render(<AlertTimelineLegend />);
    (['critical', 'high', 'medium', 'low', 'info'] as const).forEach((key) => {
      expect(getByTestId(`alertTimelineLegend-swatch-${key}`)).toHaveStyle({
        backgroundColor: SEVERITY_HEX[key],
      });
    });
    expect(getByText('Critical')).toBeInTheDocument();
    expect(getByText('Info')).toBeInTheDocument();
  });

  it('AlertTimeline shows an empty-state message when there are no alerts', () => {
    const { getByText } = render(<AlertTimeline alerts={[]} startMs={END - HOUR_MS} endMs={END} />);
    expect(getByText('No timeline data')).toBeInTheDocument();
    expect(mockSetOption).not.toHaveBeenCalled();
  });

  it('AlertTimeline: 1h range produces 12 buckets (5-minute target width)', () => {
    const alerts = [makeAlert({ startTime: new Date(END - 30 * 60 * 1000).toISOString() })];
    render(<AlertTimeline alerts={alerts} startMs={END - HOUR_MS} endMs={END} />);

    const option = mockSetOption.mock.calls[0][0] as {
      xAxis: { data: string[] };
      series: Array<{ data: number[] }>;
    };
    expect(option.xAxis.data).toHaveLength(12);
    // Every series shares the same bucket count.
    expect(option.series[0].data).toHaveLength(12);
  });

  it('AlertTimeline: label format is HH:mm for ranges ≤ 24h', () => {
    const alerts = [makeAlert({ startTime: new Date(END - 30 * 60 * 1000).toISOString() })];
    render(<AlertTimeline alerts={alerts} startMs={END - HOUR_MS} endMs={END} />);

    const option = mockSetOption.mock.calls[0][0] as { xAxis: { data: string[] } };
    // All labels match "HH:mm" — no date component.
    for (const label of option.xAxis.data) {
      expect(label).toMatch(/^\d{2}:\d{2}$/);
    }
  });

  it('AlertTimeline: label format switches to MM-DD HH:mm for 7d ranges', () => {
    const start = END - 7 * DAY_MS;
    const alerts = [makeAlert({ startTime: new Date(END - DAY_MS).toISOString() })];
    render(<AlertTimeline alerts={alerts} startMs={start} endMs={END} />);

    const option = mockSetOption.mock.calls[0][0] as { xAxis: { data: string[] } };
    for (const label of option.xAxis.data) {
      expect(label).toMatch(/^\d{2}-\d{2} \d{2}:\d{2}$/);
    }
  });

  it('AlertTimeline: label format is MM-DD for ranges > 7d', () => {
    const start = END - 30 * DAY_MS;
    const alerts = [makeAlert({ startTime: new Date(END - 5 * DAY_MS).toISOString() })];
    render(<AlertTimeline alerts={alerts} startMs={start} endMs={END} />);

    const option = mockSetOption.mock.calls[0][0] as { xAxis: { data: string[] } };
    for (const label of option.xAxis.data) {
      expect(label).toMatch(/^\d{2}-\d{2}$/);
    }
  });

  it('AlertTimeline: bucket count stays clamped to [12, 24] for extreme ranges', () => {
    // 5-minute range — should clamp UP to the minimum of 12 buckets.
    const shortStart = END - 5 * 60 * 1000;
    const shortAlerts = [makeAlert({ startTime: new Date(END - 60 * 1000).toISOString() })];
    render(<AlertTimeline alerts={shortAlerts} startMs={shortStart} endMs={END} />);
    const shortOpt = mockSetOption.mock.calls[0][0] as { xAxis: { data: string[] } };
    expect(shortOpt.xAxis.data).toHaveLength(12);

    mockSetOption.mockClear();

    // 30-day range — should clamp DOWN to the maximum of 24 buckets.
    const longStart = END - 30 * DAY_MS;
    const longAlerts = [makeAlert({ startTime: new Date(END - 15 * DAY_MS).toISOString() })];
    render(<AlertTimeline alerts={longAlerts} startMs={longStart} endMs={END} />);
    const longOpt = mockSetOption.mock.calls[0][0] as { xAxis: { data: string[] } };
    expect(longOpt.xAxis.data).toHaveLength(24);
  });

  it('AlertTimeline: post-window alerts are excluded from all buckets', () => {
    const start = END - HOUR_MS;
    const alerts = [
      // In-window — counted.
      makeAlert({
        id: '1',
        severity: 'critical',
        startTime: new Date(END - 30 * 60 * 1000).toISOString(),
      }),
      // After window — dropped (startTime >= endMs, so no bucket matches).
      makeAlert({
        id: '3',
        severity: 'critical',
        startTime: new Date(END + 60 * 1000).toISOString(),
      }),
    ];
    render(<AlertTimeline alerts={alerts} startMs={start} endMs={END} />);

    const option = mockSetOption.mock.calls[0][0] as {
      series: Array<{ name: string; data: number[] }>;
    };
    const critical = option.series.find((s) => s.name === 'Critical');
    expect(critical).toBeDefined();
    const total = (critical!.data as number[]).reduce((a, b) => a + b, 0);
    expect(total).toBe(1);
  });

  it('AlertTimeline: pre-window alerts do NOT inflate bucket 0 (DVZ-AT1)', () => {
    // The OS backend's interval-overlap filter returns alerts that started
    // before the picked window but are still firing / recently resolved inside
    // it. This histogram counts alert *starts* per bucket, so an alert that
    // started before the window has no start-bucket here — the old
    // Math.max(startMs, ...) clamp forced it into bucket 0 and painted a false
    // spike at the left edge. The fix excludes it from the bars entirely.
    const start = END - HOUR_MS;
    const alerts = [
      // In-window — counted in some bucket.
      makeAlert({
        id: 'in',
        severity: 'critical',
        startTime: new Date(END - 30 * 60 * 1000).toISOString(),
      }),
      // Started 2h before the window — must NOT be credited to bucket 0.
      makeAlert({
        id: 'pre',
        severity: 'critical',
        startTime: new Date(END - 2 * HOUR_MS).toISOString(),
      }),
    ];
    render(<AlertTimeline alerts={alerts} startMs={start} endMs={END} />);

    const option = mockSetOption.mock.calls[0][0] as {
      series: Array<{ name: string; data: number[] }>;
    };
    const critical = option.series.find((s) => s.name === 'Critical');
    expect(critical).toBeDefined();
    // Bucket 0 must not be inflated by the pre-window alert. The in-window
    // alert started at END-30m, which lands in a later bucket, so bucket 0 is 0.
    expect(critical!.data[0]).toBe(0);
    // Only the in-window alert is counted across all buckets.
    const total = (critical!.data as number[]).reduce((a, b) => a + b, 0);
    expect(total).toBe(1);
  });

  it('AlertTimeline: excluded pre-window count is surfaced in a note above the chart (DVZ-AT1)', () => {
    const start = END - HOUR_MS;
    const alerts = [
      makeAlert({ id: 'pre1', startTime: new Date(END - 2 * HOUR_MS).toISOString() }),
      makeAlert({ id: 'pre2', startTime: new Date(END - 3 * HOUR_MS).toISOString() }),
      makeAlert({ id: 'in', startTime: new Date(END - 10 * 60 * 1000).toISOString() }),
    ];
    render(<AlertTimeline alerts={alerts} startMs={start} endMs={END} />);

    // Two alerts started before the window: explained by a note, not a title
    // floating over the chart.
    const option = mockSetOption.mock.calls[0][0] as { title?: unknown };
    expect(option.title).toBeUndefined();
    expect(screen.getByTestId('alertTimelineNote')).toHaveTextContent(
      '2 alerts started before this window'
    );
  });

  it('AlertTimeline: no alert started in the window shows a compact empty state with an extend action', () => {
    const start = END - HOUR_MS;
    const alerts = [
      makeAlert({ id: 'pre1', startTime: new Date(END - 2 * HOUR_MS).toISOString() }),
      makeAlert({ id: 'pre2', startTime: new Date(END - 3 * HOUR_MS).toISOString() }),
    ];
    const onShowLast30Days = jest.fn();
    render(
      <AlertTimeline
        alerts={alerts}
        startMs={start}
        endMs={END}
        onShowLast30Days={onShowLast30Days}
      />
    );
    // No empty axes.
    expect(mockSetOption).not.toHaveBeenCalled();
    expect(screen.getByTestId('alertTimelineEmpty')).toHaveTextContent(
      'No alerts started in the selected time range. 2 alerts started earlier. Show last 30 days'
    );
    fireEvent.click(screen.getByTestId('alertTimelineExtendRange'));
    expect(onShowLast30Days).toHaveBeenCalledTimes(1);
  });

  it('AlertTimeline: the extend action is not offered for ranges of 30 days or more', () => {
    const start = END - 31 * 24 * HOUR_MS;
    const alerts = [makeAlert({ id: 'pre', startTime: new Date(start - HOUR_MS).toISOString() })];
    render(
      <AlertTimeline alerts={alerts} startMs={start} endMs={END} onShowLast30Days={jest.fn()} />
    );
    expect(screen.getByTestId('alertTimelineEmpty')).toBeInTheDocument();
    expect(screen.queryByTestId('alertTimelineExtendRange')).not.toBeInTheDocument();
  });

  it('AlertTimeline: the empty state keeps the unknown-start note', () => {
    const start = END - HOUR_MS;
    const alerts = [
      makeAlert({ id: 'pre', startTime: new Date(END - 2 * HOUR_MS).toISOString() }),
      makeAlert({ id: 'bad', startTime: 'not a date' }),
    ];
    render(
      <AlertTimeline alerts={alerts} startMs={start} endMs={END} onShowLast30Days={jest.fn()} />
    );
    expect(screen.getByTestId('alertTimelineEmpty')).toHaveTextContent(
      '1 alert started earlier. 1 alert has an unknown start time.'
    );
  });

  it("AlertTimeline: doesn't offer the last 30 days when no alert would land in them", () => {
    const start = END - 24 * HOUR_MS;
    const alerts = [
      makeAlert({ id: 'old', startTime: new Date(END - 40 * 24 * HOUR_MS).toISOString() }),
    ];
    render(
      <AlertTimeline alerts={alerts} startMs={start} endMs={END} onShowLast30Days={jest.fn()} />
    );
    expect(screen.getByTestId('alertTimelineEmpty')).toHaveTextContent('1 alert started earlier.');
    expect(screen.queryByTestId('alertTimelineExtendRange')).not.toBeInTheDocument();
  });

  it('countAlertsStartedInWindow counts only alerts that start inside the range', () => {
    const start = END - HOUR_MS;
    const alerts = [
      makeAlert({ id: 'pre', startTime: new Date(END - 2 * HOUR_MS).toISOString() }),
      makeAlert({ id: 'in', startTime: new Date(END - 10 * 60 * 1000).toISOString() }),
      makeAlert({ id: 'bad', startTime: 'not a date' }),
    ];
    expect(countAlertsStartedInWindow(alerts, start, END)).toBe(1);
  });

  it('AlertTimeline: no title is rendered when nothing was excluded', () => {
    const start = END - HOUR_MS;
    const alerts = [
      makeAlert({ id: 'in', startTime: new Date(END - 10 * 60 * 1000).toISOString() }),
    ];
    render(<AlertTimeline alerts={alerts} startMs={start} endMs={END} />);

    const option = mockSetOption.mock.calls[0][0] as { title?: unknown };
    expect(option.title).toBeUndefined();
  });

  it('AlertTimeline: an unparseable start time is surfaced as an "unknown start time" note, not dropped', () => {
    const start = END - HOUR_MS;
    const alerts = [
      makeAlert({ id: 'in', startTime: new Date(END - 10 * 60 * 1000).toISOString() }),
      // Malformed startTime → NaN. Must not vanish from both bars and notes.
      makeAlert({ id: 'bad', startTime: 'not a date' }),
    ];
    render(<AlertTimeline alerts={alerts} startMs={start} endMs={END} />);

    const option = mockSetOption.mock.calls[0][0] as {
      title?: { text: string };
      series: Array<{ name: string; data: number[] }>;
    };
    // Only the in-window alert is on the bars.
    const critical = option.series.find((s) => s.name === 'Critical');
    const total = (critical!.data as number[]).reduce((a, b) => a + b, 0);
    expect(total).toBe(1);
    // The bad one is reconcilable via the note above the chart.
    expect(screen.getByTestId('alertTimelineNote')).toHaveTextContent('unknown start time');
  });

  it('AlertTimeline: an alert starting exactly at endMs lands in the last bucket (not dropped)', () => {
    const start = END - HOUR_MS;
    const alerts = [
      makeAlert({ id: 'edge', severity: 'critical', startTime: new Date(END).toISOString() }),
    ];
    render(<AlertTimeline alerts={alerts} startMs={start} endMs={END} />);

    const option = mockSetOption.mock.calls[0][0] as {
      series: Array<{ name: string; data: number[] }>;
    };
    const critical = option.series.find((s) => s.name === 'Critical');
    const data = critical!.data as number[];
    // Counted, and specifically in the final bucket.
    expect(data.reduce((a, b) => a + b, 0)).toBe(1);
    expect(data[data.length - 1]).toBe(1);
  });

  it('AlertTimeline: y-axis has an "Alerts" title (DVZ-AT2)', () => {
    const alerts = [makeAlert({ startTime: new Date(END - 30 * 60 * 1000).toISOString() })];
    render(<AlertTimeline alerts={alerts} startMs={END - HOUR_MS} endMs={END} />);

    const option = mockSetOption.mock.calls[0][0] as { yAxis: { name: string } };
    expect(option.yAxis.name).toBe('Alerts');
  });
});
