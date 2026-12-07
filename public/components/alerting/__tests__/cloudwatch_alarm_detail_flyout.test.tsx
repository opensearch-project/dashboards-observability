/*
 * Copyright OpenSearch Contributors
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * Tests for the CloudWatch alarm detail flyout, focused on the three data
 * states the hook can hand it: loading, error (classified vs generic, with
 * Retry), and loaded detail (summary + header state chips).
 */

import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { I18nProvider } from '@osd/i18n/react';
import type { CloudWatchAlarmDetail } from '../../../../common/types/alerting';
import type { ClassifiedError } from '../../../../common/error';
import {
  buildTimelineSegments,
  CloudWatchAlarmDetailFlyout,
  CloudWatchAlarmFlyoutRow,
} from '../cloudwatch_alarm_detail_flyout';
import { useCloudWatchAlarmDetail } from '../hooks/use_cloudwatch_alarm_detail';
import type { AlarmTimeWindow } from '../alarm_time_window';

jest.mock('../hooks/use_cloudwatch_alarm_detail', () => ({
  useCloudWatchAlarmDetail: jest.fn(),
}));
// Chart rendering is out of scope; keep jsdom light. The specs handed to the chart are kept so
// tests can check the options (label placement) without a canvas.
interface MockChartSpec {
  legend?: unknown;
  grid: { top: number };
  series: Array<{
    markArea?: { data: Array<Array<{ label?: Record<string, unknown> }>> };
    markLine?: { z?: number; data: Array<{ label: { formatter: string } }> };
  }>;
}
const mockChartSpecs: MockChartSpec[] = [];
jest.mock('../echarts_render', () => ({
  EchartsRender: ({ spec }: { spec: MockChartSpec }) => {
    mockChartSpecs.push(spec);
    return <div data-test-subj="mockEcharts" />;
  },
}));

const useDetailMock = useCloudWatchAlarmDetail as jest.MockedFunction<
  typeof useCloudWatchAlarmDetail
>;

const row: CloudWatchAlarmFlyoutRow = {
  id: 'checkout-errors-high',
  name: 'checkout-errors-high',
  datasourceId: 'cloudwatch',
  severity: 'medium',
  monitorType: 'metric',
  cloudWatch: { state: 'ALARM', alarmType: 'metric' },
};

const detailFixture = (): CloudWatchAlarmDetail => ({
  alarm: {
    alarmName: 'checkout-errors-high',
    alarmType: 'metric',
    stateValue: 'ALARM',
    stateReason: 'Threshold Crossed',
    stateUpdatedTimestamp: '2026-09-08T10:00:00.000Z',
    namespace: 'AWS/ApplicationELB',
    metricName: 'HTTPCode_Target_5XX_Count',
    comparisonOperator: 'GreaterThanThreshold',
    threshold: 10,
    period: 60,
    region: 'us-east-1',
  },
  summary: 'checkout-errors-high is in ALARM. Threshold Crossed',
  history: [],
  historyAccessDenied: false,
});

const classifiedFixture = (): ClassifiedError => ({
  category: 'PERMISSION_DENIED',
  code: 'CLOUDWATCH_AUTH_EXPIRED',
  title: 'AWS session expired',
  message: 'The AWS credentials have expired, so CloudWatch rejected the request.',
  remediation: 'Refresh the AWS session, then retry.',
  retryable: false,
  httpStatus: 403,
  correlationId: 'cid-1',
});

function renderFlyout() {
  return render(
    <I18nProvider>
      <CloudWatchAlarmDetailFlyout rule={row} onClose={jest.fn()} />
    </I18nProvider>
  );
}

function mockHook(overrides: Partial<ReturnType<typeof useCloudWatchAlarmDetail>>) {
  useDetailMock.mockReturnValue({
    detail: null,
    isLoading: false,
    error: null,
    classifiedError: null,
    retry: jest.fn(),
    windowRejected: false,
    ...overrides,
  });
}

describe('CloudWatchAlarmDetailFlyout', () => {
  beforeEach(() => jest.clearAllMocks());

  it('renders the loaded detail summary', () => {
    mockHook({ detail: detailFixture() });
    renderFlyout();
    expect(screen.getByTestId('cwAlarmDetailSummary')).toHaveTextContent(
      'checkout-errors-high is in ALARM. Threshold Crossed'
    );
  });

  it('shows the ALARM state word in the summary bold and in the danger color', () => {
    mockHook({ detail: detailFixture() });
    renderFlyout();
    const stateWord = screen.getByTestId('cwAlarmSummaryState');
    expect(stateWord).toHaveTextContent(/^ALARM$/);
    expect(stateWord).toHaveClass('euiTextColor--danger');
    expect(stateWord.querySelector('strong')).toHaveTextContent('ALARM');
  });

  it('keeps an OK summary in plain text', () => {
    mockHook({
      detail: {
        ...detailFixture(),
        alarm: { ...detailFixture().alarm, stateValue: 'OK' },
        summary: 'checkout-errors-high is OK.',
      },
    });
    renderFlyout();
    expect(screen.getByTestId('cwAlarmDetailSummary')).toHaveTextContent(
      'checkout-errors-high is OK.'
    );
    expect(screen.queryByTestId('cwAlarmSummaryState')).toBeNull();
  });

  it("names a composite's causing child as a link instead of the raw ARN", () => {
    mockHook({
      detail: {
        ...detailFixture(),
        alarm: { alarmName: 'checkout-composite', alarmType: 'composite', stateValue: 'ALARM' },
        summary: 'checkout-composite is in ALARM.',
        causedBy: {
          alarmName: 'checkout-service-degraded',
          alarmType: 'metric',
          stateValue: 'ALARM',
        },
      },
    });
    renderFlyout();
    expect(screen.getByTestId('cwAlarmDetailCausedBy')).toHaveTextContent(
      'Caused by: checkout-service-degraded'
    );
    expect(screen.queryByText(/arn:aws/)).toBeNull();
    // The link opens the child in the same flyout.
    fireEvent.click(screen.getByTestId('cwAlarmDetailCausedByLink'));
    expect(useDetailMock).toHaveBeenLastCalledWith(
      expect.objectContaining({ alarmName: 'checkout-service-degraded' })
    );
  });

  it('notes a rejected time range instead of failing', () => {
    mockHook({ detail: detailFixture(), windowRejected: true });
    renderFlyout();
    expect(screen.getByTestId('cwAlarmDetailWindowRejected')).toBeInTheDocument();
    expect(screen.queryByTestId('cwAlarmDetailRetry')).toBeNull();
  });

  it('shows no cause line without one', () => {
    mockHook({ detail: detailFixture() });
    renderFlyout();
    expect(screen.queryByTestId('cwAlarmDetailCausedBy')).toBeNull();
  });

  it('renders the classified error callout with Retry when the failure is classified', () => {
    const retry = jest.fn();
    mockHook({ error: new Error('403'), classifiedError: classifiedFixture(), retry });
    renderFlyout();
    // Named failure class + remediation from the classification.
    expect(screen.getByTestId('cwAlarmDetailClassifiedError')).toBeInTheDocument();
    expect(screen.getByText('AWS session expired')).toBeInTheDocument();
    // No generic fallback callout alongside.
    expect(
      screen.queryByText('Could not load alarm detail from CloudWatch')
    ).not.toBeInTheDocument();

    fireEvent.click(screen.getByTestId('cwAlarmDetailRetry'));
    expect(retry).toHaveBeenCalledTimes(1);
  });

  it('falls back to the generic callout (still with Retry) for unclassified errors', () => {
    const retry = jest.fn();
    mockHook({ error: new Error('socket hang up'), retry });
    renderFlyout();
    expect(screen.getByText('Could not load alarm detail from CloudWatch')).toBeInTheDocument();
    expect(screen.getByText('socket hang up')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('cwAlarmDetailRetry'));
    expect(retry).toHaveBeenCalledTimes(1);
  });

  it('shows the loading skeleton while fetching', () => {
    mockHook({ isLoading: true });
    renderFlyout();
    // The flyout renders via a portal, so query the document; OSD aliases EUI
    // to OUI, so match the class name prefix-agnostically.
    expect(document.body.querySelector('[class*="LoadingContent"]')).toBeTruthy();
    expect(screen.queryByTestId('cwAlarmDetailRetry')).not.toBeInTheDocument();
  });
});

describe('CloudWatchAlarmDetailFlyout header', () => {
  beforeEach(() => jest.clearAllMocks());

  it('shows "In alarm" with the red dot, the severity tag and the data source tag', () => {
    mockHook({
      detail: {
        ...detailFixture(),
        alarm: { ...detailFixture().alarm, accountId: '123456789012' },
      },
    });
    render(
      <I18nProvider>
        <CloudWatchAlarmDetailFlyout
          rule={row}
          datasource={{
            id: 'cloudwatch',
            name: 'prod-account',
            type: 'cloudwatch',
            url: '',
            enabled: true,
          }}
          onClose={jest.fn()}
        />
      </I18nProvider>
    );
    const status = screen.getByTestId('cwAlarmStatus');
    expect(status).toHaveTextContent('In alarm');
    expect(status).toHaveAttribute('data-breached', 'true');
    expect(screen.getByTestId('cwAlarmSeverity')).toHaveAttribute('data-severity');
    // The Data source filter's words for the connection's own account.
    expect(screen.getByTestId('cwAlarmDatasource')).toHaveTextContent('This account');
    expect(screen.getByTestId('cwAlarmDatasource-detail')).toHaveTextContent('us-east-1');
    // No salmon "CloudWatch state" badge, no "Source: CloudWatch" and no alarm-type chip.
    expect(screen.queryByText('CloudWatch state')).toBeNull();
    expect(screen.queryByText('Source')).toBeNull();
    expect(screen.getByTestId('cwAlarmHeaderTags')).not.toHaveTextContent('Metric');
    // The region is on the tag's second line only, not repeated under it. The tag text
    // ("This account") doesn't show the account id, so the Account line stays.
    expect(screen.queryByText('Region')).toBeNull();
    expect(screen.getAllByText('us-east-1')).toHaveLength(1);
    expect(screen.getByTestId('cwAlarmHeaderAccount')).toHaveTextContent('Account 123456789012');
  });

  it('drops the Account line when the tag already shows the account id', () => {
    mockHook({
      detail: {
        ...detailFixture(),
        alarm: { ...detailFixture().alarm, accountId: '123456789012' },
      },
    });
    render(
      <I18nProvider>
        <CloudWatchAlarmDetailFlyout
          rule={row}
          datasource={{
            id: 'cloudwatch',
            name: 'prod-account',
            type: 'cloudwatch',
            url: '',
            enabled: true,
            accountId: '123456789012',
          }}
          onClose={jest.fn()}
        />
      </I18nProvider>
    );
    expect(screen.getByTestId('cwAlarmDatasource')).toHaveTextContent(
      'This account (123456789012)'
    );
    expect(screen.queryByTestId('cwAlarmHeaderAccount')).toBeNull();
    expect(screen.queryByText('Region')).toBeNull();
  });

  it('shows OK as a dot, not a breach', () => {
    mockHook({
      detail: { ...detailFixture(), alarm: { ...detailFixture().alarm, stateValue: 'OK' } },
    });
    renderFlyout();
    const status = screen.getByTestId('cwAlarmStatus');
    expect(status).toHaveTextContent('OK');
    expect(status).not.toHaveAttribute('data-breached');
  });
});

describe('CloudWatchAlarmDetailFlyout time window', () => {
  // Midday timestamps so the M/D in the copy doesn't depend on the test machine's timezone.
  const timeWindow: AlarmTimeWindow = {
    startMs: Date.parse('2026-10-01T12:00:00.000Z'),
    endMs: Date.parse('2026-10-02T12:00:00.000Z'),
    label: 'last 24h',
  };
  const stateUpdate = (timestamp: string, oldState: string, newState: string) => ({
    timestamp,
    historyItemType: 'StateUpdate' as const,
    oldState: oldState as 'OK',
    newState: newState as 'ALARM',
    summary: `Alarm updated from ${oldState} to ${newState}`,
  });
  function renderWithWindow() {
    return render(
      <I18nProvider>
        <CloudWatchAlarmDetailFlyout rule={row} onClose={jest.fn()} timeRange={timeWindow} />
      </I18nProvider>
    );
  }

  beforeEach(() => {
    jest.clearAllMocks();
    // Keep the window inside CloudWatch's 30-day history whenever the tests run.
    jest.spyOn(Date, 'now').mockReturnValue(timeWindow.endMs);
  });
  afterEach(() => jest.restoreAllMocks());

  it('fetches the detail for the window', () => {
    mockHook({ isLoading: true });
    renderWithWindow();
    expect(useDetailMock).toHaveBeenCalledWith({
      dsId: 'cloudwatch',
      alarmName: 'checkout-errors-high',
      startTime: '2026-10-01T12:00:00.000Z',
      endTime: '2026-10-02T12:00:00.000Z',
    });
  });

  it('says when nothing changed in the window and when the last change was', () => {
    mockHook({
      detail: {
        ...detailFixture(),
        alarm: { ...detailFixture().alarm, stateUpdatedTimestamp: '2026-09-24T12:00:00.000Z' },
        history: [stateUpdate('2026-09-24T12:00:00.000Z', 'OK', 'ALARM')],
      },
    });
    renderWithWindow();
    expect(screen.getByTestId('cwAlarmHistoryNoChanges')).toHaveTextContent(
      'No changes in last 24h, last change 9/24'
    );
    expect(screen.getByTestId('cwAlarmNoMetricData')).toHaveTextContent(
      'No metric data in last 24h.'
    );
  });

  it('lists only the changes inside the window', () => {
    mockHook({
      detail: {
        ...detailFixture(),
        history: [
          stateUpdate('2026-10-02T06:00:00.000Z', 'OK', 'ALARM'),
          stateUpdate('2026-09-24T12:00:00.000Z', 'ALARM', 'OK'),
        ],
      },
    });
    renderWithWindow();
    expect(screen.getByText('Alarm updated from OK to ALARM')).toBeInTheDocument();
    expect(screen.queryByText('Alarm updated from ALARM to OK')).toBeNull();
    expect(screen.queryByTestId('cwAlarmHistoryNoChanges')).toBeNull();
  });

  it("draws a composite's current state across a window with no changes", () => {
    mockHook({
      detail: {
        ...detailFixture(),
        alarm: {
          alarmName: 'checkout-composite',
          alarmType: 'composite',
          stateValue: 'ALARM',
          stateUpdatedTimestamp: '2026-09-24T12:00:00.000Z',
        },
        history: [],
      },
    });
    render(
      <I18nProvider>
        <CloudWatchAlarmDetailFlyout
          rule={{
            ...row,
            monitorType: 'composite',
            cloudWatch: { state: 'ALARM', alarmType: 'composite' },
          }}
          onClose={jest.fn()}
          timeRange={timeWindow}
        />
      </I18nProvider>
    );
    expect(screen.getByTestId('mockEcharts')).toBeInTheDocument();
    expect(screen.getByTestId('cwAlarmTimelineNoChanges')).toHaveTextContent(
      'No changes in last 24h, last change 9/24'
    );
  });
});

describe('CloudWatchAlarmDetailFlyout polish', () => {
  beforeEach(() => jest.clearAllMocks());

  it('shows no Experimental or Read-only tag, and the last change in the local format', () => {
    mockHook({ detail: detailFixture() });
    renderFlyout();
    expect(screen.queryByText('Read-only')).toBeNull();
    expect(screen.queryByTestId('cwAlarmReadOnlyBadge')).toBeNull();
    expect(screen.queryByText('Experimental')).toBeNull();
    expect(screen.getByTestId('cwAlarmDetailLastChange')).not.toHaveTextContent('T10:00:00');
  });

  it('shows a trail of the alarms opened in the flyout, each a way back', () => {
    mockHook({
      detail: {
        ...detailFixture(),
        alarm: { alarmName: 'checkout-composite', alarmType: 'composite', stateValue: 'ALARM' },
        causedBy: {
          alarmName: 'checkout-service-degraded',
          alarmType: 'metric',
          stateValue: 'ALARM',
        },
      },
    });
    renderFlyout();
    expect(screen.queryByTestId('cwAlarmFlyoutTrail')).toBeNull();
    fireEvent.click(screen.getByTestId('cwAlarmDetailCausedByLink'));
    const trail = screen.getByTestId('cwAlarmFlyoutTrail');
    expect(trail).toHaveTextContent('checkout-errors-high');
    expect(trail).toHaveTextContent('checkout-service-degraded');
    fireEvent.click(screen.getByText('checkout-errors-high', { selector: 'button, a' }));
    expect(screen.queryByTestId('cwAlarmFlyoutTrail')).toBeNull();
  });
});

describe('CloudWatchAlarmDetailFlyout metric preview', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockChartSpecs.length = 0;
  });
  const withPreview = (alarmBands?: Array<[number, number]>) => ({
    ...detailFixture(),
    metricPreview: {
      label: 'HTTPCode_Target_5XX_Count',
      threshold: 10,
      points: [
        { timestamp: 1_000, value: 4 },
        { timestamp: 2_000, value: 13 },
        { timestamp: 3_000, value: 12 },
      ],
      alarmBands,
    },
  });
  const previewSpec = () => mockChartSpecs.find((s) => s.legend)!;

  it('puts the ALARM band label above the plot, clear of the line', () => {
    mockHook({ detail: withPreview([[1_500, 3_000]]) });
    renderFlyout();
    const spec = previewSpec();
    const label = spec.series[0].markArea!.data[0][0].label;
    expect(label).toMatchObject({ show: true, formatter: 'ALARM', position: 'top' });
    // The grid leaves top room for the label, so it never sits inside the plot area.
    expect(spec.grid.top).toBeGreaterThanOrEqual(24);
  });

  it('keeps the threshold label on the markLine, which draws above the line', () => {
    mockHook({ detail: withPreview() });
    renderFlyout();
    const markLine = previewSpec().series[0].markLine!;
    expect(markLine.data[0].label.formatter).toBe('threshold 10');
    // markLine defaults to z 5, above the line series (z 3); no lower z override.
    expect(markLine.z).toBeUndefined();
  });
});

describe('buildTimelineSegments', () => {
  const start = 1_000;
  const end = 10_000;
  const update = (ts: number, oldState: string, newState: string) => ({
    timestamp: new Date(ts).toISOString(),
    historyItemType: 'StateUpdate' as const,
    oldState: oldState as 'OK',
    newState: newState as 'ALARM',
  });

  it('splits the window at each change and counts them', () => {
    expect(
      buildTimelineSegments(
        [update(4_000, 'OK', 'ALARM'), update(7_000, 'ALARM', 'OK')],
        start,
        end
      )
    ).toEqual({
      segments: [
        { start, end: 4_000, state: 'OK' },
        { start: 4_000, end: 7_000, state: 'ALARM' },
        { start: 7_000, end, state: 'OK' },
      ],
      changes: 2,
    });
  });

  it('draws the state carried in from before the window when nothing changed in it', () => {
    expect(buildTimelineSegments([update(500, 'OK', 'ALARM')], start, end)).toEqual({
      segments: [{ start, end, state: 'ALARM' }],
      changes: 0,
    });
  });
});
