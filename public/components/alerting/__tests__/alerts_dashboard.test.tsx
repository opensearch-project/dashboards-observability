/*
 * Copyright OpenSearch Contributors
 * SPDX-License-Identifier: Apache-2.0
 */

import React from 'react';
import { render, fireEvent, screen, within } from '@testing-library/react';

jest.mock('echarts', () => ({
  init: jest.fn(() => ({
    setOption: jest.fn(),
    resize: jest.fn(),
    dispose: jest.fn(),
  })),
  graphic: { LinearGradient: jest.fn() },
}));

global.ResizeObserver = jest.fn().mockImplementation(() => ({
  observe: jest.fn(),
  disconnect: jest.fn(),
  unobserve: jest.fn(),
}));

// Spy on AlertTimeline so we can assert the resolved startMs/endMs values
// flow through as numeric props (rather than the picker's date-math strings).
const mockTimeline = jest.fn();
jest.mock('../alerts_charts', () => ({
  AlertTimeline: (props: { alerts: unknown[]; startMs: number; endMs: number }) => {
    mockTimeline(props);
    return <div data-test-subj="alertTimelineStub" />;
  },
  AlertTimelineLegend: () => <div data-test-subj="alertTimelineLegendStub" />,
  countAlertsStartedInWindow: jest.requireActual('../alerts_charts').countAlertsStartedInWindow,
}));

const CW_LOGO = '/plugins/workspace/assets/cloudwatch_logo.svg';
jest.mock('../cloudwatch_icon', () => ({
  ...jest.requireActual('../cloudwatch_icon'),
  useCloudWatchIconType: () => '/plugins/workspace/assets/cloudwatch_logo.svg',
}));
import { AlertsDashboard, formatAgo } from '../alerts_dashboard';
import { promAlertToUnified } from '../../../../server/services/alerting/alert_utils';
import type { UnifiedAlertSummary, Datasource } from '../../../../common/types/alerting';

const sampleAlert: UnifiedAlertSummary = {
  id: 'a-1',
  datasourceId: 'ds-1',
  datasourceType: 'opensearch',
  name: 'HighCPU',
  state: 'active',
  severity: 'critical',
  startTime: new Date().toISOString(),
  lastUpdated: new Date().toISOString(),
  labels: {},
  annotations: {},
};

function buildAnomaly(overrides: Partial<UnifiedAlertSummary> = {}): UnifiedAlertSummary {
  return {
    id: 'ad-1',
    datasourceId: 'ds-1',
    datasourceType: 'opensearch',
    alertKind: 'anomaly',
    name: 'test - DestCityName=London',
    state: 'active',
    severity: 'high',
    message: 'Anomaly grade 0.88, score 1.23 (test=90)',
    startTime: '2026-06-04T22:03:00.000Z',
    lastUpdated: '2026-06-04T22:04:00.000Z',
    labels: {
      detector_id: 'detector-1',
      detector_name: 'test',
      entity: 'DestCityName=London',
    },
    annotations: {
      anomaly_grade: '0.88',
      confidence: '0.95',
      feature_data: 'test=90',
    },
    ...overrides,
  };
}

const sampleDs: Datasource = {
  id: 'ds-1',
  name: 'Local',
  type: 'opensearch',
  url: '',
  enabled: true,
};

const samplePrometheusDs: Datasource = {
  id: 'prometheus-1',
  name: 'Prometheus',
  type: 'prometheus',
  url: '',
  enabled: true,
};

const HOUR_MS = 60 * 60 * 1000;
const NOW = Date.now();

const baseProps = {
  alerts: [] as UnifiedAlertSummary[],
  datasources: [sampleDs],
  loading: false,
  onViewDetail: jest.fn(),
  onAcknowledge: jest.fn(),
  selectedDsIds: ['ds-1'],
  onDatasourceChange: jest.fn(),
  maxDatasources: 5,
  onDatasourceCapReached: jest.fn(),
  rulesTotal: 1,
  defaultDatasources: [],
  onGoToRules: jest.fn(),
  onCreateLogsRule: jest.fn(),
  onCreateMetricsRule: jest.fn(),
  onCreateAnomalyDetection: jest.fn(),
  onCreateForecasting: jest.fn(),
  startMs: NOW - HOUR_MS,
  endMs: NOW,
  pickerStart: 'now-24h',
  pickerEnd: 'now',
  onTimeChange: jest.fn(),
  onRefresh: jest.fn(),
};

beforeEach(() => {
  mockTimeline.mockClear();
});

describe('AlertsDashboard', () => {
  it('renders "no alerts in range" empty state when rules exist but no alerts', () => {
    const { getByText } = render(<AlertsDashboard {...baseProps} />);
    expect(getByText('No alerts in the selected time range')).toBeInTheDocument();
    expect(
      getByText('No alerts or anomalies were detected in the selected time range.')
    ).toBeInTheDocument();
  });

  it('renders one Regions control, inside the CloudWatch group, once an account is checked', () => {
    const cwDatasources: Datasource[] = [
      sampleDs,
      {
        id: 'cloudwatch_us-east-1_prod',
        name: 'CloudWatch · Prod account · us-east-1',
        type: 'cloudwatch',
        url: 'cloudwatch',
        enabled: true,
        region: 'us-east-1',
        cloudWatchScope: 'prod',
        cloudWatchScopeLabel: 'Prod account',
      },
    ];
    const cloudWatch = {
      regions: [
        { id: 'us-east-1', name: 'US East (N. Virginia)' },
        { id: 'eu-west-1', name: 'Europe (Ireland)' },
      ],
      selectedRegions: ['us-east-1'],
      onRegionsChange: jest.fn(),
      onPairCapReached: jest.fn(),
    };
    const { rerender } = render(
      <AlertsDashboard {...baseProps} datasources={cwDatasources} cloudWatch={cloudWatch} />
    );
    expect(screen.queryByTestId('cloudWatchRegionControl')).toBeNull();
    rerender(
      <AlertsDashboard
        {...baseProps}
        datasources={cwDatasources}
        selectedDsIds={['ds-1', 'cloudwatch_us-east-1_prod']}
        cloudWatch={cloudWatch}
      />
    );
    expect(screen.getAllByTestId('cloudWatchRegionControl')).toHaveLength(1);
    const group = within(screen.getByTestId('datasourceFacet-group-cloudwatch'));
    expect(group.getByTestId('cloudWatchRegionControl')).toBeInTheDocument();
    expect(group.getByText('Prod account')).toBeInTheDocument();
    expect(group.getByTestId('cloudWatchRegion-us-east-1')).toBeChecked();
    expect(group.getByTestId('cloudWatchRegion-eu-west-1')).not.toBeChecked();
    expect(group.getByText('us-east-1')).toBeInTheDocument();
  });

  it('shows the data source once, in its own column, with the region below', () => {
    const cwDs = (scope: string, label: string): Datasource => ({
      id: `cloudwatch_us-east-1_${scope}`,
      name: `CloudWatch · ${label} · us-east-1`,
      type: 'cloudwatch',
      url: 'cloudwatch',
      enabled: true,
      region: 'us-east-1',
      cloudWatchScope: scope,
      cloudWatchScopeLabel: label,
    });
    const own: Datasource = {
      id: 'cloudwatch',
      name: 'CloudWatch',
      type: 'cloudwatch',
      url: 'cloudwatch',
      enabled: true,
      cloudWatchScopeLabel: 'CloudWatch',
      accountId: '111111111111',
    };
    const datasources = [sampleDs, own, cwDs('s1', 'Prod'), cwDs('s2', 'Staging')];
    const cwAlert = (id: string, dsId: string, region: string): UnifiedAlertSummary => ({
      ...sampleAlert,
      id,
      datasourceId: dsId,
      datasourceType: 'cloudwatch',
      name: 'checkout-api-cpu-high-0',
      cloudWatch: { state: 'ALARM', alarmType: 'metric', region },
    });
    render(
      <AlertsDashboard
        {...baseProps}
        datasources={datasources}
        selectedDsIds={datasources.map((d) => d.id)}
        alerts={[
          cwAlert('cw-1', 'cloudwatch_us-east-1_s1', 'us-east-1'),
          cwAlert('cw-2', 'cloudwatch_us-east-1_s2', 'us-east-1'),
          cwAlert('cw-3', 'cloudwatch', 'us-west-2'),
          sampleAlert,
        ]}
      />
    );
    const cells = screen.getAllByTestId('alertsTableDatasource');
    expect(cells.map((el) => el.querySelector('.euiBadge')?.textContent)).toEqual(
      expect.arrayContaining(['Prod', 'Staging', 'This account (111111111111)', 'Local'])
    );
    expect(
      screen.getAllByTestId('alertsTableDatasource-detail').map((el) => el.textContent)
    ).toEqual(
      expect.arrayContaining([
        'Cross-account · us-east-1',
        'Cross-account · us-east-1',
        'us-west-2',
      ])
    );
    // OpenSearch rows get no second line.
    expect(screen.getAllByTestId('alertsTableDatasource-detail')).toHaveLength(3);
    // The Alert cell no longer repeats the source (no icon, no account line).
    const nameCell = screen.getAllByText('checkout-api-cpu-high-0')[0].closest('td')!;
    expect(nameCell.querySelector('.euiButtonEmpty__icon')).toBeNull();
  });

  it('passes the data source limit message to the Data source filter', () => {
    const { rerender } = render(<AlertsDashboard {...baseProps} />);
    expect(screen.queryByTestId('datasourceFacetLimitMessage')).toBeNull();
    rerender(<AlertsDashboard {...baseProps} datasourceLimitMessage="Limit reached" />);
    expect(
      within(screen.getByTestId('facetGroup-datasource')).getByTestId('datasourceFacetLimitMessage')
    ).toHaveTextContent('Limit reached');
  });

  it('orders the columns Status, Started, Severity, Alert, Data source, Actions', () => {
    render(<AlertsDashboard {...baseProps} alerts={[sampleAlert]} />);
    const headers = Array.from(document.querySelectorAll('thead th')).map((th) =>
      th.textContent?.trim()
    );
    expect(headers).toEqual(['Status', 'Started', 'Severity', 'Alert', 'Data source', 'Actions']);
    expect(headers).not.toContain('Message');
  });

  it('sorts Status as Firing, Pending, No data, then the ended states', () => {
    const at = (id: string, state: UnifiedAlertSummary['state']): UnifiedAlertSummary => ({
      ...sampleAlert,
      id,
      name: `alert-${state}`,
      state,
    });
    render(
      <AlertsDashboard
        {...baseProps}
        alerts={[
          at('a1', 'resolved'),
          at('a2', 'error'),
          at('a3', 'active'),
          at('a4', 'acknowledged'),
          { ...at('a5', 'pending'), datasourceType: 'prometheus' },
          { ...at('a6', 'insufficient_data'), datasourceType: 'cloudwatch' },
          { ...at('a7', 'silenced'), datasourceType: 'prometheus' },
          { ...at('a8', 'active'), name: 'alert-anomaly', alertKind: 'anomaly' },
        ]}
      />
    );
    const statusHeader = () =>
      within(document.querySelector('thead')!).getByRole('button', { name: /^Status/ });
    const names = () =>
      Array.from(document.querySelectorAll('.altAlertNameText')).map((el) => el.textContent);
    // One click: ascending by rank. Error, silenced and the anomaly row share the last rank and
    // keep their input order.
    fireEvent.click(statusHeader());
    expect(names()).toEqual([
      'alert-active',
      'alert-pending',
      'alert-insufficient_data',
      'alert-acknowledged',
      'alert-resolved',
      'alert-error',
      'alert-silenced',
      'alert-anomaly',
    ]);
    // A second click reverses the ranks.
    fireEvent.click(statusHeader());
    expect(names().slice(3)).toEqual([
      'alert-resolved',
      'alert-acknowledged',
      'alert-insufficient_data',
      'alert-pending',
      'alert-active',
    ]);
  });
  it('leaves CloudWatch account and region out of the Labels facet', () => {
    const cwAlert: UnifiedAlertSummary = {
      ...sampleAlert,
      id: 'cw-1',
      datasourceId: 'cloudwatch',
      datasourceType: 'cloudwatch',
      labels: { account: '444455556666', region: 'us-east-1', namespace: 'AWS/EC2' },
    };
    const promAlert: UnifiedAlertSummary = {
      ...sampleAlert,
      id: 'p-1',
      datasourceId: 'prometheus-1',
      datasourceType: 'prometheus',
      labels: { region: 'eu' },
    };
    render(
      <AlertsDashboard
        {...baseProps}
        alerts={[cwAlert, promAlert]}
        datasources={[sampleDs, samplePrometheusDs]}
      />
    );
    expect(screen.queryByTestId('facetGroup-label:account')).toBeNull();
    expect(screen.getByTestId('facetGroup-label:namespace')).toBeInTheDocument();
    const region = within(screen.getByTestId('facetGroup-label:region'));
    fireEvent.click(region.getByTestId('facetGroup-label:region-toggle'));
    expect(region.getByText('eu')).toBeInTheDocument();
    expect(region.queryByText('us-east-1')).toBeNull();
  });

  it('shows no source logo in the Alert cell; the Data source tag carries the type icon', () => {
    const cwAlert: UnifiedAlertSummary = {
      ...sampleAlert,
      id: 'cw-1',
      name: 'cw-alarm',
      datasourceId: 'cloudwatch',
      datasourceType: 'cloudwatch',
    };
    const { container } = render(
      <AlertsDashboard {...baseProps} alerts={[cwAlert, sampleAlert]} />
    );
    const rowIcons = Array.from(container.querySelectorAll('.altAlertNameButton')).map((b) =>
      b.querySelector('img')?.getAttribute('src')
    );
    expect(rowIcons).toEqual([undefined, undefined]);
    expect(container.querySelectorAll('.altAlertNameButton .euiButtonEmpty__icon')).toHaveLength(0);
    expect(container.querySelector(`.altAlertNameButton img[src="${CW_LOGO}"]`)).toBeNull();
    // The Data source tag shows the type's icon, so the type isn't only in its tooltip.
    const cwCell = screen
      .getAllByTestId('alertsTableDatasource')
      .find((el) => el.getAttribute('data-title') === 'CloudWatch')!;
    expect(cwCell.querySelector(`.euiBadge__icon[src="${CW_LOGO}"]`)).not.toBeNull();
  });
  it('renders "no datasource" empty state when selection is empty', () => {
    const { getByText } = render(<AlertsDashboard {...baseProps} selectedDsIds={[]} />);
    expect(
      getByText('Define rules, detect anomalies, and forecast from one place')
    ).toBeInTheDocument();
    expect(getByText('Alerting')).toBeInTheDocument();
    expect(getByText('Anomaly detection')).toBeInTheDocument();
    expect(getByText('Forecasting')).toBeInTheDocument();
    expect(
      getByText('Select a datasource to view alerts and detected anomalies.')
    ).toBeInTheDocument();
  });

  it('offers logs and metrics creation from the Alerting capability card', () => {
    const onCreateLogsRule = jest.fn();
    const onCreateMetricsRule = jest.fn();
    const onCreateAnomalyDetection = jest.fn();
    const onCreateForecasting = jest.fn();
    const { getByText } = render(
      <AlertsDashboard
        {...baseProps}
        datasources={[sampleDs, samplePrometheusDs]}
        selectedDsIds={[]}
        onCreateLogsRule={onCreateLogsRule}
        onCreateMetricsRule={onCreateMetricsRule}
        onCreateAnomalyDetection={onCreateAnomalyDetection}
        onCreateForecasting={onCreateForecasting}
      />
    );

    fireEvent.click(getByText('Alerting'));
    expect(screen.getByTestId('alertsEmptyAlertingRuleTypeModal')).toBeInTheDocument();
    expect(document.querySelectorAll('.euiOverlayMask, .ouiOverlayMask')).toHaveLength(1);
    fireEvent.click(screen.getByTestId('alertsEmptyCreateLogsRule'));
    expect(onCreateLogsRule).toHaveBeenCalledTimes(1);

    fireEvent.click(getByText('Alerting'));
    fireEvent.click(screen.getByTestId('alertsEmptyCreateMetricsRule'));
    expect(onCreateMetricsRule).toHaveBeenCalledTimes(1);

    fireEvent.click(getByText('Anomaly detection'));
    expect(onCreateAnomalyDetection).toHaveBeenCalledTimes(1);

    fireEvent.click(getByText('Forecasting'));
    expect(onCreateForecasting).toHaveBeenCalledTimes(1);
  });

  it('disables Metrics creation when no Prometheus datasource is available', () => {
    const onCreateMetricsRule = jest.fn();
    render(
      <AlertsDashboard
        {...baseProps}
        selectedDsIds={[]}
        onCreateMetricsRule={onCreateMetricsRule}
      />
    );

    fireEvent.click(screen.getByText('Alerting'));

    const metricsCard = screen.getByTestId('alertsEmptyCreateMetricsRule');
    expect(metricsCard).toHaveClass('euiCard-isDisabled');
    expect(
      screen.getByText('A Prometheus datasource is required to create a metrics alert rule.')
    ).toBeInTheDocument();

    fireEvent.click(metricsCard);
    expect(onCreateMetricsRule).not.toHaveBeenCalled();
  });

  it('disables AD and Forecasting cards when no standard OpenSearch datasource is available', () => {
    const onCreateAnomalyDetection = jest.fn();
    const onCreateForecasting = jest.fn();
    const unavailableDatasources: Datasource[] = [
      {
        id: 'aoss-1',
        name: 'OpenSearch Serverless',
        type: 'opensearch',
        url: '',
        enabled: true,
        engineType: 'OpenSearch Serverless',
      },
      {
        id: 'prometheus-1',
        name: 'Prometheus',
        type: 'prometheus',
        url: '',
        enabled: true,
      },
    ];

    render(
      <AlertsDashboard
        {...baseProps}
        datasources={unavailableDatasources}
        selectedDsIds={[]}
        onCreateAnomalyDetection={onCreateAnomalyDetection}
        onCreateForecasting={onCreateForecasting}
      />
    );

    const anomalyCard = screen.getByTestId('alertsEmptyCreateAnomalyDetection');
    const forecastingCard = screen.getByTestId('alertsEmptyCreateForecasting');
    expect(anomalyCard).toHaveClass('euiCard-isDisabled');
    expect(forecastingCard).toHaveClass('euiCard-isDisabled');
    expect(
      screen.getByText('An OpenSearch datasource is required to create an anomaly detection rule.')
    ).toBeInTheDocument();
    expect(
      screen.getByText('An OpenSearch datasource is required to create a forecasting rule.')
    ).toBeInTheDocument();

    fireEvent.click(anomalyCard);
    fireEvent.click(forecastingCard);
    expect(onCreateAnomalyDetection).not.toHaveBeenCalled();
    expect(onCreateForecasting).not.toHaveBeenCalled();
  });

  it('renders "no rules or detectors" empty state when rulesTotal is 0', () => {
    const { getByText } = render(<AlertsDashboard {...baseProps} rulesTotal={0} />);
    expect(
      getByText('Define rules, detect anomalies, and forecast from one place')
    ).toBeInTheDocument();
    expect(
      getByText(
        'Create an alerting, anomaly detection, or forecasting rule for the selected datasource.'
      )
    ).toBeInTheDocument();
    expect(
      getByText(
        'Create a rule to get started. Triggered alerts and detected anomalies will appear here.'
      )
    ).toBeInTheDocument();
    expect(getByText('Go to Rules')).toBeInTheDocument();
  });

  it('names each failed datasource in place of the onboarding state when all selected failed', () => {
    const { getByText, getByTestId, queryByTestId } = render(
      <AlertsDashboard
        {...baseProps}
        rulesTotal={0}
        unreachableDatasources={[{ name: 'Local', error: 'Could not connect. ENOTFOUND' }]}
      />
    );
    expect(getByText("Couldn't reach the selected datasources")).toBeInTheDocument();
    expect(getByTestId('alertingUnreachableDatasources').textContent).toContain(
      'Local: Could not connect. ENOTFOUND'
    );
    expect(queryByTestId('alertsUnifiedSignalsEmptyState')).toBeNull();
  });
  it('shows the severity legend in the timeline header only while the chart is shown', () => {
    const { container, rerender } = render(
      <AlertsDashboard {...baseProps} alerts={[sampleAlert]} />
    );
    const legend = container.querySelector('[data-test-subj="alertTimelineLegendStub"]');
    expect(legend).not.toBeNull();
    // Same header row as the date picker, not under the chart.
    const header = container
      .querySelector('[data-test-subj="alertManagerDatePicker"]')!
      .closest('.euiFlexGroup');
    expect(header!.contains(legend)).toBe(true);

    rerender(<AlertsDashboard {...baseProps} alerts={[]} />);
    expect(container.querySelector('[data-test-subj="alertTimelineLegendStub"]')).toBeNull();
  });

  it('renders alert table when alerts provided', () => {
    const { getByText } = render(<AlertsDashboard {...baseProps} alerts={[sampleAlert]} />);
    expect(getByText('HighCPU')).toBeInTheDocument();
  });

  it('keeps one row per alert series and drops filtered-out rows', () => {
    // One Prometheus rule firing on several series (no `instance` label), mapped the way the
    // server maps live alerts, plus an OpenSearch alert whose id a second connection repeats.
    const promAlerts = ['cart', 'checkout', 'payment'].flatMap((service) =>
      [
        { alertname: 'test-rule', severity: 'critical' },
        { alertname: 'rule-123', severity: 'warning' },
      ].map((labels) =>
        promAlertToUnified(
          {
            labels: { ...labels, service },
            annotations: {},
            state: 'firing',
            activeAt: new Date(NOW - 10 * 60 * 1000).toISOString(),
            value: '1',
          },
          'prometheus-1'
        )
      )
    );
    const osAlert: UnifiedAlertSummary = { ...sampleAlert, name: 'LocalMonitor' };
    const mirroredOsAlert: UnifiedAlertSummary = {
      ...sampleAlert,
      datasourceId: 'ds-2',
      name: 'MirroredMonitor',
      severity: 'medium',
    };
    const datasources = [sampleDs, samplePrometheusDs, { ...sampleDs, id: 'ds-2', name: 'Mirror' }];
    const tableRowNames = () =>
      Array.from(document.querySelectorAll('.altAlertsTable tbody tr')).map(
        (row) => row.querySelector('.altAlertNameText')?.textContent
      );
    const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
    const { rerender } = render(
      <AlertsDashboard
        {...baseProps}
        datasources={datasources}
        selectedDsIds={['ds-1', 'prometheus-1', 'ds-2']}
        alerts={[osAlert, mirroredOsAlert, ...promAlerts]}
      />
    );
    expect(tableRowNames()).toHaveLength(8);
    // Deselecting the Prometheus datasource and the mirror leaves only local-cluster rows.
    rerender(
      <AlertsDashboard
        {...baseProps}
        datasources={datasources}
        selectedDsIds={['ds-1']}
        alerts={[osAlert]}
      />
    );
    expect(tableRowNames()).toEqual(['LocalMonitor']);
    expect(screen.getByText('1 row')).toBeInTheDocument();
    // Back to every source, then Severity = Critical keeps only the critical rows.
    rerender(
      <AlertsDashboard
        {...baseProps}
        datasources={datasources}
        selectedDsIds={['ds-1', 'prometheus-1', 'ds-2']}
        alerts={[osAlert, mirroredOsAlert, ...promAlerts]}
      />
    );
    fireEvent.click(within(screen.getByTestId('facetGroup-severity')).getByLabelText(/critical/i));
    const critical = tableRowNames();
    expect(critical).toHaveLength(4);
    expect(critical.filter((name) => name === 'test-rule')).toHaveLength(3);
    expect(critical).toContain('LocalMonitor');
    const duplicateKeyWarnings = errorSpy.mock.calls.filter((call) =>
      String(call[0]).includes('Encountered two children with the same key')
    );
    errorSpy.mockRestore();
    expect(duplicateKeyWarnings).toEqual([]);
  });

  it('puts the All Alerts title and search on one row and the row count under the table', () => {
    const { container } = render(<AlertsDashboard {...baseProps} alerts={[sampleAlert]} />);
    const title = screen.getByText('All Alerts');
    const search = screen.getByPlaceholderText('Search alerts by name, message, or label...');
    // Same flex row.
    expect(title.closest('.euiFlexGroup')).toBe(search.closest('.euiFlexGroup'));
    // The count follows the table in document order.
    const count = screen.getByTestId('alertsTableCount');
    expect(count).toHaveTextContent('1 row');
    const all = Array.from(container.querySelectorAll('*'));
    expect(all.indexOf(count)).toBeGreaterThan(all.indexOf(container.querySelector('table')!));
  });

  it('shows one coarse relative Started time and no Duration column', () => {
    const started = new Date(Date.now() - (37 * 24 + 20) * 3600_000).toISOString(); // 37d 20h ago → 38d
    render(<AlertsDashboard {...baseProps} alerts={[{ ...sampleAlert, startTime: started }]} />);
    const headers = Array.from(document.querySelectorAll('thead th')).map((th) =>
      th.textContent?.trim()
    );
    expect(headers.some((h) => h?.startsWith('Started'))).toBe(true);
    expect(headers.some((h) => h?.startsWith('Duration'))).toBe(false);
    expect(screen.getByText('38d ago')).toBeInTheDocument();
    expect(screen.queryByText('37d 20h')).not.toBeInTheDocument();
  });

  it('formatAgo rounds to the nearest single unit', () => {
    const now = Date.UTC(2026, 10, 11, 12, 0, 0);
    const ago = (ms: number) => formatAgo(now - ms, now);
    expect(ago(30_000)).toBe('<1m');
    expect(ago(59 * 60_000)).toBe('59m');
    expect(ago((60 + 41) * 60_000)).toBe('2h');
    expect(ago((47 * 60 + 10) * 60_000)).toBe('2d');
    expect(ago((37 * 24 + 20) * 3600_000)).toBe('38d');
  });

  it('Show last 30 days keeps an absolute end and only widens the start', () => {
    const onTimeChange = jest.fn();
    const end = Date.UTC(2026, 9, 1, 12, 0, 0);
    render(
      <AlertsDashboard
        {...baseProps}
        alerts={[{ ...sampleAlert, startTime: new Date(end - 2 * 3600_000).toISOString() }]}
        startMs={end - 3600_000}
        endMs={end}
        pickerStart={new Date(end - 3600_000).toISOString()}
        pickerEnd={new Date(end).toISOString()}
        onTimeChange={onTimeChange}
      />
    );
    const latest = mockTimeline.mock.calls[mockTimeline.mock.calls.length - 1][0] as {
      onShowLast30Days: () => void;
    };
    latest.onShowLast30Days();
    expect(onTimeChange).toHaveBeenCalledWith({
      start: new Date(end - 30 * 24 * 3600_000).toISOString(),
      end: new Date(end).toISOString(),
    });
  });

  it.each([
    ['now', 'now-30d'],
    ['now-1h', 'now-1h-30d'],
    ['now/d', 'now/d-30d'],
  ])('Show last 30 days keeps a relative end %s relative', (pickerEnd, expectedStart) => {
    const onTimeChange = jest.fn();
    render(
      <AlertsDashboard
        {...baseProps}
        alerts={[sampleAlert]}
        pickerStart="now-1h"
        pickerEnd={pickerEnd}
        onTimeChange={onTimeChange}
      />
    );
    const latest = mockTimeline.mock.calls[mockTimeline.mock.calls.length - 1][0] as {
      onShowLast30Days: () => void;
    };
    latest.onShowLast30Days();
    expect(onTimeChange).toHaveBeenCalledWith({ start: expectedStart, end: pickerEnd });
  });

  it('keeps the title and search row at the top of the table panel', () => {
    render(<AlertsDashboard {...baseProps} />);
    const panel = document.querySelector('.altTablePanel');
    expect(panel?.firstElementChild).toHaveClass('altTablePanelHeader');
  });

  it('groups anomalies by detector and entity in the alerts table', () => {
    const onViewDetail = jest.fn();
    render(
      <AlertsDashboard
        {...baseProps}
        onViewDetail={onViewDetail}
        alerts={[
          buildAnomaly({
            id: 'ad-older',
            startTime: '2026-06-04T21:03:00.000Z',
            lastUpdated: '2026-06-04T21:04:00.000Z',
            annotations: {
              anomaly_grade: '1',
              confidence: '0.42',
              feature_data: 'test=45',
            },
          }),
          buildAnomaly({
            id: 'ad-latest',
            startTime: '2026-06-04T22:03:00.000Z',
            lastUpdated: '2026-06-04T22:13:00.000Z',
          }),
        ]}
      />
    );

    expect(screen.getByText('test - DestCityName: London')).toBeInTheDocument();
    expect(screen.getByText('2 occurrences')).toBeInTheDocument();
    expect(screen.getAllByText(/^anomaly$/i).length).toBeGreaterThan(0);
    expect(screen.getByText('1 row')).toBeInTheDocument();
    expect(screen.getByText('2 alerts grouped')).toBeInTheDocument();

    fireEvent.click(screen.getByText('test - DestCityName: London'));
    expect(screen.getByText('Occurrence 2 of 2')).toBeInTheDocument();
    expect(screen.getByText('Occurrence 1 of 2')).toBeInTheDocument();
    expect(screen.queryByText('Latest')).not.toBeInTheDocument();
    // Occurrence rows line up with the six table columns: no Message or Duration cell,
    // and Started reads like the parent row ("… ago", one unit).
    const grids = document.querySelectorAll('.altGroupedOccurrenceGrid');
    expect(grids.length).toBe(2);
    grids.forEach((grid) => expect(grid.children).toHaveLength(6));
    // Started sits under Started (2nd), the occurrence under Alert (4th).
    expect(grids[0].children[1]).toHaveTextContent(/ago$/);
    expect(grids[0].children[3]).toHaveTextContent(/^Occurrence 2 of 2/);
    expect(screen.queryByText('10m')).not.toBeInTheDocument();
    expect(onViewDetail).not.toHaveBeenCalled();

    fireEvent.click(screen.getByText('Occurrence 1 of 2'));
    expect(onViewDetail).toHaveBeenLastCalledWith(expect.objectContaining({ id: 'ad-older' }));
  });

  it('shows anomalies as anomaly in the Status facet, in the OpenSearch group', () => {
    const cwAlert: UnifiedAlertSummary = {
      ...sampleAlert,
      id: 'cw-a',
      name: 'cw-alarm',
      datasourceId: 'cloudwatch',
      datasourceType: 'cloudwatch',
    };
    render(<AlertsDashboard {...baseProps} alerts={[sampleAlert, buildAnomaly(), cwAlert]} />);
    const stateFacet = within(screen.getByTestId('facetGroup-state'));
    expect(stateFacet.getByText('Active')).toBeInTheDocument();
    expect(stateFacet.getByText('Anomaly')).toBeInTheDocument();
    // Anomaly detection is an OpenSearch feature: the option sits under the OpenSearch
    // heading, not after the last (CloudWatch) group where it would read as a CloudWatch status.
    const groups = stateFacet.getAllByTestId('facetGroup-state-optionGroup');
    const groupOf = (text: string) =>
      groups
        .find((g) => within(g).queryByText(text))
        ?.querySelector('[data-test-subj="facetOptionGroupHeading"]')?.textContent;
    expect(groupOf('Anomaly')).toBe('OpenSearch');
    expect(groupOf('In alarm')).toBe('CloudWatch');

    fireEvent.click(stateFacet.getByLabelText(/anomaly/i));

    expect(screen.queryByText('HighCPU')).not.toBeInTheDocument();
    expect(screen.getByText('test - DestCityName=London')).toBeInTheDocument();
    expect(screen.getByText('1 filter')).toBeInTheDocument();
  });

  it("groups the Status facet by data source, in each source's own word", () => {
    const cwDs: Datasource = {
      id: 'cloudwatch',
      name: 'CloudWatch',
      type: 'cloudwatch',
      url: 'cloudwatch',
      enabled: true,
    };
    const alerts: UnifiedAlertSummary[] = [
      { ...sampleAlert, id: 'os-a', name: 'os-active' },
      { ...sampleAlert, id: 'os-e', name: 'os-error', state: 'error' },
      {
        ...sampleAlert,
        id: 'p-a',
        name: 'prom-firing',
        datasourceId: 'prometheus-1',
        datasourceType: 'prometheus',
      },
      {
        ...sampleAlert,
        id: 'p-p',
        name: 'prom-pending',
        datasourceId: 'prometheus-1',
        datasourceType: 'prometheus',
        state: 'pending',
      },
      {
        ...sampleAlert,
        id: 'cw-a',
        name: 'cw-in-alarm',
        datasourceId: 'cloudwatch',
        datasourceType: 'cloudwatch',
      },
      {
        ...sampleAlert,
        id: 'cw-n',
        name: 'cw-no-data',
        datasourceId: 'cloudwatch',
        datasourceType: 'cloudwatch',
        state: 'insufficient_data',
      },
    ];
    render(
      <AlertsDashboard
        {...baseProps}
        datasources={[sampleDs, samplePrometheusDs, cwDs]}
        selectedDsIds={['ds-1', 'prometheus-1', 'cloudwatch']}
        alerts={alerts}
      />
    );
    const facet = screen.getByTestId('facetGroup-state');
    expect(
      within(facet)
        .getAllByTestId('facetOptionGroupHeading')
        .map((h) => h.textContent)
    ).toEqual(['OpenSearch', 'Prometheus', 'CloudWatch']);
    const groups = within(facet).getAllByTestId('facetGroup-state-optionGroup');
    const words = (g: HTMLElement) =>
      Array.from(g.querySelectorAll('.euiCheckbox label')).map((l) =>
        l.textContent?.replace(/\(\d+\)$/, '')
      );
    expect(words(groups[0])).toEqual(['Active', 'Error']);
    expect(words(groups[1])).toEqual(['Firing', 'Pending']);
    expect(words(groups[2])).toEqual(['In alarm', 'Insufficient data']);

    fireEvent.click(within(facet).getByLabelText(/In alarm/));
    const names = Array.from(document.querySelectorAll('.altAlertNameText')).map(
      (el) => el.textContent
    );
    expect(names).toEqual(['cw-in-alarm']);
  });

  it('filters by alert type and hides noisy anomaly label keys', () => {
    render(
      <AlertsDashboard
        {...baseProps}
        alerts={[
          sampleAlert,
          buildAnomaly({
            labels: {
              detector_id: 'detector-1',
              detector_name: 'test',
              entity: 'DestCityName=London',
              anomaly_result_id: 'result-1',
              source: 'anomaly_detection',
            },
          }),
        ]}
      />
    );

    const typeFacet = within(screen.getByTestId('facetGroup-type'));
    expect(typeFacet.getByText('Alert')).toBeInTheDocument();
    expect(typeFacet.getByText('Anomaly')).toBeInTheDocument();

    expect(screen.queryByText('anomaly_result_id')).not.toBeInTheDocument();
    expect(screen.queryByText('detector_id')).not.toBeInTheDocument();
    expect(screen.queryByText('source')).not.toBeInTheDocument();

    fireEvent.click(typeFacet.getByLabelText(/anomaly/i));

    expect(screen.queryByText('HighCPU')).not.toBeInTheDocument();
    expect(screen.getByText('test - DestCityName=London')).toBeInTheDocument();
    expect(screen.getByText('1 filter')).toBeInTheDocument();
  });

  it('renders timeline title without the (24h) suffix', () => {
    const { getByText, queryByText } = render(
      <AlertsDashboard {...baseProps} alerts={[sampleAlert]} />
    );
    expect(getByText('Alerts timeline')).toBeInTheDocument();
    expect(queryByText('Alerts timeline (24h)')).not.toBeInTheDocument();
  });

  it('forwards numeric startMs/endMs to AlertTimeline (not the date-math strings)', () => {
    render(<AlertsDashboard {...baseProps} alerts={[sampleAlert]} />);
    expect(mockTimeline).toHaveBeenCalled();
    const lastCall = mockTimeline.mock.calls[mockTimeline.mock.calls.length - 1][0];
    expect(lastCall.startMs).toBe(NOW - HOUR_MS);
    expect(lastCall.endMs).toBe(NOW);
  });

  // The former inline "truncated" and "fallback" EuiCallOuts have been
  // migrated to page-level toasts (see useAlertingPageToasts). They are
  // no longer part of AlertsDashboard's render output — the corresponding
  // callout render tests were removed.

  it('anchors alertManagerDatePicker on a real DOM element (regression: EuiSuperDatePicker drops data-test-subj)', () => {
    // EuiSuperDatePicker doesn't forward arbitrary DOM attributes to its
    // rendered control, so a `data-test-subj` prop on the picker itself is
    // silently discarded. The wrapper div lives one level above the picker
    // so Cypress / functional selectors resolve regardless of EUI's prop
    // forwarding behavior.
    const { container } = render(<AlertsDashboard {...baseProps} alerts={[sampleAlert]} />);
    const anchor = container.querySelector('[data-test-subj="alertManagerDatePicker"]');
    expect(anchor).not.toBeNull();
    expect(anchor!.tagName).toBe('DIV');
    // The picker control itself should be a descendant of the anchor.
    expect(anchor!.querySelector('.euiSuperDatePicker')).not.toBeNull();
  });

  // Fallback callout render tests removed — see comment above.

  // Regression: deselecting all datasources must wipe both the dependent
  // facet selections AND the search box. The Rules tab does this in
  // monitors_table/index.tsx#clearAllFilters; the cascade-clear behavior
  // should match across tabs.
  it('clears the search box when all datasources are deselected', () => {
    const onDatasourceChange = jest.fn();
    render(
      <AlertsDashboard
        {...baseProps}
        alerts={[sampleAlert]}
        onDatasourceChange={onDatasourceChange}
      />
    );

    const searchInput = screen.getByLabelText('Search alerts') as HTMLInputElement;
    fireEvent.change(searchInput, { target: { value: 'HighCPU' } });
    expect(searchInput.value).toBe('HighCPU');

    // Uncheck the only selected datasource — drives onChange([]) which
    // routes through clearDependentFilters in the dashboard.
    fireEvent.click(screen.getByLabelText(/Local/));

    expect(onDatasourceChange).toHaveBeenCalledWith([]);
    expect(searchInput.value).toBe('');
  });

  // B1 / A11Y1 + CLAR2: severity must be conveyed by a labeled indicator
  // (translated text), not a bare color dot. Reverting to the dot removes the
  // human-readable "Critical" text and this fails.
  it('renders severity as an outlined neutral tag and its filter without swatches', () => {
    render(
      <AlertsDashboard
        {...baseProps}
        alerts={[sampleAlert, { ...sampleAlert, id: 'a-2', name: 'LowDisk', severity: 'medium' }]}
      />
    );
    const medium = within(screen.getByText('LowDisk').closest('tr') as HTMLElement).getByTestId(
      'alertSeverityBadge'
    );
    expect(medium).toHaveTextContent('Medium');
    expect(medium.className).toMatch(/euiBadge--hollow/);
    const critical = within(screen.getByText('HighCPU').closest('tr') as HTMLElement).getByTestId(
      'alertSeverityBadge'
    );
    expect(critical.className).toMatch(/euiBadge--hollow/);
    const facet = screen.getByTestId('facetGroup-severity');
    expect(facet.querySelector('[data-test-subj^="facetGroup-severity-swatch-"]')).toBeNull();
    expect(facet.querySelector('.euiHealth')).toBeNull();
    expect(within(facet).getByText('Critical')).toBeInTheDocument();
    // The tag's non-color cue: Critical carries its icon in the tag and in the filter.
    expect(critical.querySelector('.euiBadge__icon')).not.toBeNull();
    expect(medium.querySelector('.euiBadge__icon')).toBeNull();
    expect(within(facet).getByTestId('facetGroup-severity-icon-critical')).toBeInTheDocument();
    expect(within(facet).queryByTestId('facetGroup-severity-icon-medium')).toBeNull();
  });
  it('renders severity as a labeled badge, not a bare color dot', () => {
    render(<AlertsDashboard {...baseProps} alerts={[sampleAlert]} />);
    const badge = screen.getByTestId('alertSeverityBadge');
    expect(badge).toHaveTextContent('Critical');
    // The raw lowercase wire enum must not leak into the table cell.
    expect(badge).not.toHaveTextContent('critical');
  });

  // CLAR2: the State column routes the raw enum through getStateLabel, so it
  // reads "Active" rather than the lowercase wire value `active`.
  it('offers Ack on OpenSearch alerts but not on CloudWatch alarms', () => {
    const cloudWatchAlarm: UnifiedAlertSummary = {
      ...sampleAlert,
      id: 'checkout-errors-high',
      name: 'checkout-errors-high',
      datasourceId: 'cloudwatch',
      datasourceType: 'cloudwatch',
      alertKind: 'alert',
      cloudWatch: { state: 'ALARM', alarmType: 'metric' },
    };
    render(<AlertsDashboard {...baseProps} alerts={[sampleAlert, cloudWatchAlarm]} />);
    const table = within(screen.getByRole('table'));
    // One Ack button, on the OpenSearch row only.
    expect(table.getAllByText('Ack')).toHaveLength(1);
    const cwRow = table.getByText('checkout-errors-high').closest('tr')!;
    expect(within(cwRow).queryByText('Ack')).toBeNull();
  });
  it('heads the status column and its filter "Status", never "State"', () => {
    render(<AlertsDashboard {...baseProps} alerts={[sampleAlert]} />);
    const table = within(screen.getByRole('table'));
    expect(table.getAllByText('Status').length).toBeGreaterThanOrEqual(1);
    expect(within(screen.getByTestId('facetGroup-state')).getByText('Status')).toBeInTheDocument();
    expect(screen.queryByText('State')).toBeNull();
  });
  it('shows one native status word per row, with the red dot only for a breach', () => {
    const alerts: UnifiedAlertSummary[] = [
      { ...sampleAlert, id: 'os-active', name: 'OsActive' },
      { ...sampleAlert, id: 'os-done', name: 'OsDone', state: 'resolved' },
      { ...sampleAlert, id: 'os-err', name: 'OsErr', state: 'error' },
      { ...sampleAlert, id: 'p-fire', name: 'PromFire', datasourceType: 'prometheus' },
      {
        ...sampleAlert,
        id: 'p-pend',
        name: 'PromPend',
        datasourceType: 'prometheus',
        state: 'pending',
      },
      {
        ...sampleAlert,
        id: 'cw-alarm',
        name: 'CwAlarm',
        datasourceType: 'cloudwatch',
        cloudWatch: { state: 'ALARM', alarmType: 'metric' },
      },
      {
        ...sampleAlert,
        id: 'cw-nodata',
        name: 'CwNoData',
        datasourceType: 'cloudwatch',
        state: 'insufficient_data',
        cloudWatch: { state: 'INSUFFICIENT_DATA', alarmType: 'metric' },
      },
      buildAnomaly(),
    ];
    render(<AlertsDashboard {...baseProps} alerts={alerts} />);
    const statusOf = (name: string) =>
      within(screen.getByText(name).closest('tr') as HTMLElement).getByTestId('alertsTableStatus');
    const expected: Array<[string, string, boolean]> = [
      ['OsActive', 'Active', true],
      ['OsDone', 'Completed', false],
      ['OsErr', 'Error', false],
      ['PromFire', 'Firing', true],
      ['PromPend', 'Pending', false],
      ['CwAlarm', 'In alarm', true],
      ['CwNoData', 'Insufficient data', false],
      ['test - DestCityName=London', 'Anomaly', false],
    ];
    for (const [name, word, breached] of expected) {
      const cell = statusOf(name);
      expect(cell).toHaveTextContent(word);
      if (breached) expect(cell).toHaveAttribute('data-breached', 'true');
      else expect(cell).not.toHaveAttribute('data-breached');
    }
    expect(within(screen.getByRole('table')).queryByText(/CW:/)).toBeNull();
  });
  it('renders the alert state as a human label in the table', () => {
    render(<AlertsDashboard {...baseProps} alerts={[sampleAlert]} />);
    // The facet still lists the raw `active` option; the table cell shows "Active".
    const table = within(screen.getByRole('table'));
    expect(table.getByText('Active')).toBeInTheDocument();
  });

  // CLAR4: a single empty placeholder (EMPTY_VALUE = '—') everywhere. The old
  // Started-cell glyph was '---'; reintroducing it fails this test.
  it('uses a single unified empty placeholder and never the legacy --- glyph', () => {
    const emptyAlert: UnifiedAlertSummary = {
      ...sampleAlert,
      id: 'empty-1',
      name: 'EmptyFields',
      message: undefined,
      startTime: '',
      lastUpdated: '',
    };
    render(<AlertsDashboard {...baseProps} alerts={[emptyAlert]} />);
    const table = within(screen.getByRole('table'));
    // Message, Started, and Duration cells all collapse to the em dash.
    expect(table.getAllByText('—').length).toBeGreaterThan(0);
    // The legacy triple-hyphen glyph must be gone.
    expect(table.queryByText('---')).toBeNull();
  });

  // A11Y4: the grouped-anomaly expand toggle exposes its state via
  // aria-expanded, and flips it on toggle.
  it('sets aria-expanded on the anomaly occurrences toggle in both states', () => {
    render(
      <AlertsDashboard
        {...baseProps}
        alerts={[
          buildAnomaly({ id: 'ad-a', startTime: '2026-06-04T21:03:00.000Z' }),
          buildAnomaly({ id: 'ad-b', startTime: '2026-06-04T22:03:00.000Z' }),
        ]}
      />
    );
    const toggle = screen.getByLabelText('Show or hide grouped anomaly occurrences');
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(toggle);
    expect(screen.getByLabelText('Show or hide grouped anomaly occurrences')).toHaveAttribute(
      'aria-expanded',
      'true'
    );
  });

  // OBS1: a deep link (`#/alerts?q=...`) seeds the search box on first render,
  // and the user can still type over it afterwards.
  it('counts the region rows from the search-matched alerts, like the other filters', () => {
    const countRegions = jest.fn(() => ({}));
    render(
      <AlertsDashboard
        {...baseProps}
        alerts={[sampleAlert, { ...sampleAlert, id: 'a-2', name: 'LowDisk' }]}
        initialSearchQuery="LowDisk"
        cloudWatch={{
          regions: [
            { id: 'us-east-1', name: 'us-east-1' },
            { id: 'eu-west-1', name: 'eu-west-1' },
          ],
          selectedRegions: ['us-east-1'],
          onRegionsChange: jest.fn(),
          onPairCapReached: jest.fn(),
          countRegions,
        }}
      />
    );
    const counted = countRegions.mock.calls[countRegions.mock.calls.length - 1] as unknown[];
    expect((counted[0] as UnifiedAlertSummary[]).map((a) => a.id)).toEqual(['a-2']);
  });
  it('seeds the search box from initialSearchQuery without blocking later input', () => {
    render(<AlertsDashboard {...baseProps} alerts={[sampleAlert]} initialSearchQuery="HighCPU" />);
    const searchInput = screen.getByLabelText('Search alerts') as HTMLInputElement;
    expect(searchInput.value).toBe('HighCPU');
    // Seeded query actually filters the table down to the match.
    expect(screen.getByText('HighCPU')).toBeInTheDocument();
    // Subsequent typing is honored — the seed does not re-apply and overwrite it.
    fireEvent.change(searchInput, { target: { value: 'something-else' } });
    expect(searchInput.value).toBe('something-else');
  });
});
