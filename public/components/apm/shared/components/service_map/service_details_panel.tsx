/*
 * Copyright OpenSearch Contributors
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useMemo } from 'react';
import {
  EuiFlyout,
  EuiFlyoutHeader,
  EuiFlyoutBody,
  EuiTitle,
  EuiFlexGroup,
  EuiFlexItem,
  EuiText,
  EuiSpacer,
  EuiAccordion,
  EuiLoadingSpinner,
  EuiHorizontalRule,
  EuiPanel,
  EuiButtonEmpty,
  EuiButtonIcon,
  EuiToolTip,
} from '@elastic/eui';
import { HealthDonut, HEALTH_DONUT_COLORS } from '@osd/apm-topology';
import { ServiceNodeIcon } from '../service_node_icon';
import { PromQLLineChart } from '../promql_line_chart';
import { ApmCursorContext, createApmCursorBus } from '../../hooks/apm_cursor_context';
import { SelectedNodeState, ServiceMapNodeMetrics } from '../../../common/types/service_map_types';
import {
  getPlatformDisplayName,
  getNodeSubtitle,
  APPLICATION_MAP_CONSTANTS,
  APM_CONSTANTS,
} from '../../../common/constants';
import { applicationMapI18nTexts as i18nTexts } from '../../../pages/application_map/application_map_i18n';
import {
  getQueryServiceRequests,
  getQueryServiceFaults,
  getQueryServiceErrors,
  getQueryApplicationRequests,
  getQueryApplicationFaults,
  getQueryApplicationErrors,
  getQueryApplicationLatency,
  getQueryDependencyRequests,
  getQueryDependencyFaults,
  getQueryDependencyErrors,
  getQueryDependencyLatency,
} from '../../../query_services/query_requests/promql_queries';
import { escapePromQLLabel } from '../../../query_services/query_requests/escape_utils';
import { formatCount, formatLatency } from '../../../common/format_utils';
import { isDependencyType } from '../../utils/platform_utils';
import { useChartStepWindow } from '../../hooks/use_chart_step_window';
import { colorSwatchStyle } from './edge_metrics_flyout';
import { METRIC_COLORS } from '../../../common/metric_definitions';

export interface ServiceDetailsPanelProps {
  node: SelectedNodeState;
  metrics: ServiceMapNodeMetrics | null;
  isLoading: boolean;
  timeRange: { from: string; to: string };
  prometheusConnectionId: string;
  onClose: () => void;
  onViewDetails: (serviceName: string, environment: string) => void;
  onShowSpans?: (serviceName: string, environment: string) => void;
  onShowLogs?: (serviceName: string, environment: string) => void;
  // Optional, experimental: open correlated dashboards for this node's service.
  onShowDashboards?: (serviceName: string, environment: string) => void;
  refreshTrigger?: number;
  /**
   * When provided, drag-selecting on a metric chart zooms the page time range
   * (ISO-8601 start/end), same as the service-details tabs.
   */
  onTimeRangeChange?: (from: string, to: string) => void;
}

/**
 * ServiceDetailsPanel - Right flyout showing detailed metrics for a selected node
 *
 * Displays:
 * - Health donut with fault/error/success breakdown
 * - Error rate and fault rate badges
 * - Metric charts: Requests, Latency (P99/P90/P50), Faults, Errors
 */
export const ServiceDetailsPanel: React.FC<ServiceDetailsPanelProps> = ({
  node,
  metrics,
  isLoading,
  timeRange,
  prometheusConnectionId,
  onClose,
  onViewDetails,
  onShowSpans,
  onShowLogs,
  onShowDashboards,
  refreshTrigger,
  onTimeRangeChange,
}) => {
  // One cursor bus for this flyout → its charts share a synced crosshair.
  const cursorBus = useMemo(() => createApmCursorBus(), []);

  // Detect if this is the Application root node (aggregated view)
  const isApplicationNode = node.nodeId === 'application-root';

  // Detect if this is a group node (from Group By feature)
  const isGroupNode = node.nodeId.startsWith('group-') || node.platformType === 'Group';

  // Dependency nodes (database / messaging / external) have no SERVER-span metrics;
  // their charts are sourced from the callers' CLIENT-span series (remoteService=name).
  const isDependencyNode = isDependencyType(node.nodeType);
  const groupByAttribute = isGroupNode ? Object.keys(node.groupByAttributes || {})[0] : null;
  const groupByValue = isGroupNode ? node.serviceName : null; // serviceName holds the group value

  const platformDisplay = isApplicationNode
    ? 'Application'
    : isDependencyNode
      ? getNodeSubtitle(node.nodeType, node.environment)
      : getPlatformDisplayName(node.platformType);
  const language = node.groupByAttributes?.['telemetry.sdk.language'];

  // For group nodes, build queries that filter by the group attribute
  // Convert attribute dots to underscores for Prometheus (e.g., telemetry.sdk.language → telemetry_sdk_language)
  const prometheusLabel = groupByAttribute?.replace(/\./g, '_') || '';
  const groupLabelFilter = `${prometheusLabel}="${escapePromQLLabel(
    groupByValue ?? ''
  )}",namespace="span_derived"`;

  // Calculate chart step window for sum_over_time aggregation
  // This ensures chart data points represent per-step totals consistent with the Health donut total
  const { window: chartStepWindow } = useChartStepWindow(timeRange);

  // PromQL queries for charts - use application-level, group-level, or service-level based on node type
  const requestsQuery = isGroupNode
    ? `sum(request{${groupLabelFilter}})`
    : isApplicationNode
      ? getQueryApplicationRequests()
      : isDependencyNode
        ? getQueryDependencyRequests(node.environment, node.serviceName, chartStepWindow)
        : getQueryServiceRequests(node.environment, node.serviceName, chartStepWindow);
  const faultsQuery = isGroupNode
    ? `sum(fault{${groupLabelFilter}})`
    : isApplicationNode
      ? getQueryApplicationFaults()
      : isDependencyNode
        ? getQueryDependencyFaults(node.environment, node.serviceName, chartStepWindow)
        : getQueryServiceFaults(node.environment, node.serviceName, chartStepWindow);
  const errorsQuery = isGroupNode
    ? `sum(error{${groupLabelFilter}})`
    : isApplicationNode
      ? getQueryApplicationErrors()
      : isDependencyNode
        ? getQueryDependencyErrors(node.environment, node.serviceName, chartStepWindow)
        : getQueryServiceErrors(node.environment, node.serviceName, chartStepWindow);

  const serviceLatencySelector = `environment="${escapePromQLLabel(
    node.environment
  )}",service="${escapePromQLLabel(node.serviceName)}",remoteService="",namespace="span_derived"`;

  // Latency query (P99, P90, P50 combined) - use application-level, group-level, or service-level
  const latencyQuery = isGroupNode
    ? `
label_replace(
  histogram_quantile(0.99,
    sum by (le) (
      latency_seconds_bucket{${groupLabelFilter}}
    )
  ) * 1000,
  "percentile", "p99", "", ""
)
or
label_replace(
  histogram_quantile(0.90,
    sum by (le) (
      latency_seconds_bucket{${groupLabelFilter}}
    )
  ) * 1000,
  "percentile", "p90", "", ""
)
or
label_replace(
  histogram_quantile(0.50,
    sum by (le) (
      latency_seconds_bucket{${groupLabelFilter}}
    )
  ) * 1000,
  "percentile", "p50", "", ""
)
`
    : isApplicationNode
      ? getQueryApplicationLatency()
      : isDependencyNode
        ? getQueryDependencyLatency(node.environment, node.serviceName)
        : `
label_replace(
  histogram_quantile(0.99,
    sum by (le) (
      latency_seconds_bucket{${serviceLatencySelector}}
    )
  ) * 1000,
  "percentile", "p99", "", ""
)
or
label_replace(
  histogram_quantile(0.90,
    sum by (le) (
      latency_seconds_bucket{${serviceLatencySelector}}
    )
  ) * 1000,
  "percentile", "p90", "", ""
)
or
label_replace(
  histogram_quantile(0.50,
    sum by (le) (
      latency_seconds_bucket{${serviceLatencySelector}}
    )
  ) * 1000,
  "percentile", "p50", "", ""
)
`;

  // Display title - "Application" for root node, group value for group nodes, service name otherwise
  const displayTitle = isApplicationNode
    ? i18nTexts.navigation.application
    : isGroupNode
      ? node.serviceName // Group value (e.g., "nodejs")
      : node.serviceName;

  return (
    <EuiFlyout
      size="s"
      type="push"
      paddingSize="m"
      onClose={onClose}
      ownFocus={false}
      aria-labelledby="serviceDetailsPanelTitle"
    >
      <EuiFlyoutHeader hasBorder style={{ paddingRight: 40 }}>
        <EuiFlexGroup alignItems="center" gutterSize="s" responsive={false}>
          {!isApplicationNode && (
            <EuiFlexItem grow={false}>
              <ServiceNodeIcon
                name={node.serviceName}
                nodeType={node.nodeType}
                language={language}
                environment={node.environment}
                size="l"
              />
            </EuiFlexItem>
          )}
          <EuiFlexItem>
            <EuiTitle size="s">
              <h2 id="serviceDetailsPanelTitle">{displayTitle}</h2>
            </EuiTitle>
            <EuiText size="xs" color="subdued">
              {platformDisplay}
            </EuiText>
          </EuiFlexItem>
          {!isApplicationNode && !isGroupNode && (
            <EuiFlexItem grow={false}>
              <EuiFlexGroup gutterSize="xs" alignItems="center" responsive={false}>
                {/* Spans/logs are keyed by serviceName; inferred dependencies emit no
                    spans under their own name, so these are hidden for dependency nodes. */}
                {onShowSpans && !isDependencyNode && (
                  <EuiFlexItem grow={false}>
                    <EuiToolTip content={i18nTexts.actions.viewSpans}>
                      <EuiButtonIcon
                        iconType="apmTrace"
                        aria-label={i18nTexts.actions.viewSpans}
                        onClick={() => onShowSpans(node.serviceName, node.environment)}
                      />
                    </EuiToolTip>
                  </EuiFlexItem>
                )}
                {onShowLogs && !isDependencyNode && (
                  <EuiFlexItem grow={false}>
                    <EuiToolTip content={i18nTexts.actions.viewLogs}>
                      <EuiButtonIcon
                        iconType="discoverApp"
                        aria-label={i18nTexts.actions.viewLogs}
                        onClick={() => onShowLogs(node.serviceName, node.environment)}
                      />
                    </EuiToolTip>
                  </EuiFlexItem>
                )}
                {onShowDashboards && (
                  <EuiFlexItem grow={false}>
                    <EuiToolTip content={i18nTexts.actions.viewDashboards}>
                      <EuiButtonIcon
                        iconType="dashboardApp"
                        aria-label={i18nTexts.actions.viewDashboards}
                        onClick={() => onShowDashboards(node.serviceName, node.environment)}
                        data-test-subj="apmNodeViewCorrelatedDashboards"
                      />
                    </EuiToolTip>
                  </EuiFlexItem>
                )}
                <EuiFlexItem grow={false}>
                  <EuiButtonEmpty
                    size="s"
                    iconType="popout"
                    iconSide="right"
                    onClick={() => onViewDetails(node.serviceName, node.environment)}
                  >
                    {i18nTexts.detailsPanel.viewDetails}
                  </EuiButtonEmpty>
                </EuiFlexItem>
              </EuiFlexGroup>
            </EuiFlexItem>
          )}
        </EuiFlexGroup>
      </EuiFlyoutHeader>

      <EuiFlyoutBody>
        {isLoading ? (
          <EuiFlexGroup justifyContent="center" alignItems="center" style={{ minHeight: 200 }}>
            <EuiFlexItem grow={false}>
              <EuiLoadingSpinner size="xl" />
            </EuiFlexItem>
          </EuiFlexGroup>
        ) : (
          <>
            {/* Health Section */}
            <EuiAccordion
              id="healthAccordion"
              buttonContent={
                <EuiText size="s">
                  <strong>{i18nTexts.detailsPanel.health}</strong>
                </EuiText>
              }
              initialIsOpen={true}
              paddingSize="s"
            >
              <EuiFlexGroup alignItems="center" gutterSize="m">
                <EuiFlexItem grow={false}>
                  <HealthDonut
                    metrics={{
                      requests: metrics?.totalRequests || 0,
                      faults5xx: metrics?.totalFaults || 0,
                      errors4xx: metrics?.totalErrors || 0,
                    }}
                    size={APPLICATION_MAP_CONSTANTS.HEALTH_DONUT_SIZE}
                    isLegendEnabled={false}
                  />
                </EuiFlexItem>
                <EuiFlexItem>
                  <EuiFlexGroup direction="column" gutterSize="xs">
                    <EuiFlexItem>
                      <EuiFlexGroup alignItems="center" gutterSize="xs" responsive={false}>
                        <EuiFlexItem grow={false}>
                          <span style={colorSwatchStyle(HEALTH_DONUT_COLORS.ok2xx)} />
                        </EuiFlexItem>
                        <EuiFlexItem>
                          <EuiText size="xs">
                            <strong>{i18nTexts.detailsPanel.totalRequests}:</strong>{' '}
                            {metrics ? formatCount(metrics.totalRequests) : '-'}
                          </EuiText>
                        </EuiFlexItem>
                      </EuiFlexGroup>
                    </EuiFlexItem>
                    <EuiFlexItem>
                      <EuiFlexGroup alignItems="center" gutterSize="xs" responsive={false}>
                        <EuiFlexItem grow={false}>
                          <span style={colorSwatchStyle(HEALTH_DONUT_COLORS.error4xx)} />
                        </EuiFlexItem>
                        <EuiFlexItem>
                          <EuiText size="xs">
                            <strong>{i18nTexts.detailsPanel.totalErrors}:</strong>{' '}
                            {metrics ? formatCount(metrics.totalErrors) : '-'}
                          </EuiText>
                        </EuiFlexItem>
                      </EuiFlexGroup>
                    </EuiFlexItem>
                    <EuiFlexItem>
                      <EuiFlexGroup alignItems="center" gutterSize="xs" responsive={false}>
                        <EuiFlexItem grow={false}>
                          <span style={colorSwatchStyle(HEALTH_DONUT_COLORS.fault5xx)} />
                        </EuiFlexItem>
                        <EuiFlexItem>
                          <EuiText size="xs">
                            <strong>{i18nTexts.detailsPanel.totalFaults}:</strong>{' '}
                            {metrics ? formatCount(metrics.totalFaults) : '-'}
                          </EuiText>
                        </EuiFlexItem>
                      </EuiFlexGroup>
                    </EuiFlexItem>
                  </EuiFlexGroup>
                </EuiFlexItem>
              </EuiFlexGroup>
            </EuiAccordion>

            <EuiHorizontalRule margin="s" />

            {/* Metrics Section */}
            <ApmCursorContext.Provider value={cursorBus}>
              <EuiAccordion
                id="metricsAccordion"
                buttonContent={
                  <EuiText size="s">
                    <strong>{i18nTexts.detailsPanel.metrics}</strong>
                  </EuiText>
                }
                initialIsOpen={true}
                paddingSize="s"
              >
                {/* Requests Chart */}
                <EuiPanel paddingSize="s" hasBorder>
                  <PromQLLineChart
                    header={
                      <EuiText size="xs">
                        <strong>{i18nTexts.detailsPanel.requests}</strong>
                      </EuiText>
                    }
                    promqlQuery={requestsQuery}
                    timeRange={timeRange}
                    prometheusConnectionId={prometheusConnectionId}
                    chartType="area"
                    height={APPLICATION_MAP_CONSTANTS.CHART_HEIGHT}
                    showLegend={false}
                    formatValue={formatCount}
                    refreshTrigger={refreshTrigger}
                    onTimeRangeChange={onTimeRangeChange}
                    color={APM_CONSTANTS.COLORS.THROUGHPUT}
                    seriesLabel={i18nTexts.detailsPanel.requests}
                  />
                </EuiPanel>

                <EuiSpacer size="s" />

                {/* Latency Chart (P99, P90, P50) */}
                <EuiPanel paddingSize="s" hasBorder>
                  <PromQLLineChart
                    header={
                      <EuiText size="xs">
                        <strong>{i18nTexts.detailsPanel.latency}</strong>
                      </EuiText>
                    }
                    promqlQuery={latencyQuery}
                    timeRange={timeRange}
                    prometheusConnectionId={prometheusConnectionId}
                    chartType="line"
                    height={APPLICATION_MAP_CONSTANTS.CHART_HEIGHT}
                    showLegend={true}
                    formatValue={formatLatency}
                    refreshTrigger={refreshTrigger}
                    onTimeRangeChange={onTimeRangeChange}
                    labelField="percentile"
                  />
                </EuiPanel>

                <EuiSpacer size="s" />

                {/* Faults (5xx) Chart */}
                <EuiPanel paddingSize="s" hasBorder>
                  <PromQLLineChart
                    header={
                      <EuiText size="xs">
                        <strong>{i18nTexts.detailsPanel.faults5xx}</strong>
                      </EuiText>
                    }
                    promqlQuery={faultsQuery}
                    timeRange={timeRange}
                    prometheusConnectionId={prometheusConnectionId}
                    chartType="area"
                    height={APPLICATION_MAP_CONSTANTS.CHART_HEIGHT}
                    showLegend={false}
                    formatValue={formatCount}
                    refreshTrigger={refreshTrigger}
                    onTimeRangeChange={onTimeRangeChange}
                    color={METRIC_COLORS.fault}
                    seriesLabel={i18nTexts.detailsPanel.faults5xx}
                  />
                </EuiPanel>

                <EuiSpacer size="s" />

                {/* Errors (4xx) Chart */}
                <EuiPanel paddingSize="s" hasBorder>
                  <PromQLLineChart
                    header={
                      <EuiText size="xs">
                        <strong>{i18nTexts.detailsPanel.errors4xx}</strong>
                      </EuiText>
                    }
                    promqlQuery={errorsQuery}
                    timeRange={timeRange}
                    prometheusConnectionId={prometheusConnectionId}
                    chartType="area"
                    height={APPLICATION_MAP_CONSTANTS.CHART_HEIGHT}
                    showLegend={false}
                    formatValue={formatCount}
                    refreshTrigger={refreshTrigger}
                    onTimeRangeChange={onTimeRangeChange}
                    color={METRIC_COLORS.error}
                    seriesLabel={i18nTexts.detailsPanel.errors4xx}
                  />
                </EuiPanel>
              </EuiAccordion>
            </ApmCursorContext.Provider>
          </>
        )}
      </EuiFlyoutBody>
    </EuiFlyout>
  );
};
