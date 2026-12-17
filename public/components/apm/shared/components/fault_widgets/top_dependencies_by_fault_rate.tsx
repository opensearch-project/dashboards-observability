/*
 * Copyright OpenSearch Contributors
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useMemo } from 'react';
import {
  EuiText,
  EuiSpacer,
  EuiFlexGroup,
  EuiFlexItem,
  EuiPanel,
  EuiBasicTable,
  EuiBasicTableColumn,
} from '@elastic/eui';
import { i18n } from '@osd/i18n';
import { useTopDependenciesByFaultRate } from '../../hooks/use_top_dependencies_by_fault_rate';
import { TimeRange } from '../../../common/types/service_types';
import { parseTimeRange } from '../../utils/time_utils';
import { FaultRateCell, getRelativePercentage } from './fault_rate_cell';
import { DependencyCell } from './dependency_cell';
import { ServiceCell } from './service_cell';
import { PageScope, SCOPED_TOPK } from '../../utils/scope_filters';
import { chunkNames } from '../../utils/name_batches';
import { escapePromQLRegex } from '../../../query_services/query_requests/escape_utils';
import { isDependencyType } from '../../utils/platform_utils';
import { serviceNodeKey } from '../../hooks/use_services_red_metrics';
import { LoadingPanel } from '../loading_states';
import { ApmErrorState } from '../apm_error_state';

// i18n translations
const i18nTexts = {
  title: i18n.translate('observability.apm.faultWidgets.dependencies.title', {
    defaultMessage: 'Top dependency paths by server error rate',
  }),
  columnDependencyService: i18n.translate(
    'observability.apm.faultWidgets.dependencies.columnDependencyService',
    {
      defaultMessage: 'Dependency service',
    }
  ),
  columnService: i18n.translate('observability.apm.faultWidgets.dependencies.columnService', {
    defaultMessage: 'Service',
  }),
  columnFaultRate: i18n.translate('observability.apm.faultWidgets.dependencies.columnFaultRate', {
    defaultMessage: 'Server error rate',
  }),
  prometheusRequired: i18n.translate(
    'observability.apm.faultWidgets.dependencies.prometheusRequired',
    {
      defaultMessage:
        'Prometheus connection required. Configure a Prometheus data source to view dependency server error rate metrics.',
    }
  ),
  noData: i18n.translate('observability.apm.faultWidgets.dependencies.noData', {
    defaultMessage: 'No dependency server error rate data available',
  }),
};

export interface TopDependenciesByFaultRateProps {
  timeRange: TimeRange;
  refreshTrigger?: number;
  onServiceClick?: (serviceName: string, environment: string) => void;
  onDependencyClick?: (
    sourceService: string,
    dependencyService: string,
    environment: string
  ) => void;
  /**
   * The page's filtered scope. Paths are kept whose calling service is in it, or, when it holds
   * only dependency rows, whose target is. Omit for all paths.
   */
  scope?: PageScope;
  /** When false nothing is fetched (e.g. the page's service list is still loading). */
  enabled?: boolean;
}

interface DependencyFaultRateItem {
  source: string;
  target: string;
  sourceEnvironment: string;
  faultRate: number;
  relativePercentage: number;
  sourceHref?: string;
}

/**
 * Widget displaying top service dependencies ranked by server error rate
 * Shows remote service -> calling service and server error rate percentage with progress bar
 */
export const TopDependenciesByFaultRate: React.FC<TopDependenciesByFaultRateProps> = ({
  timeRange,
  refreshTrigger,
  onServiceClick,
  onDependencyClick,
  scope,
  enabled,
}) => {
  // Parse time range using datemath for proper handling of all relative formats
  // Recalculate when refreshTrigger changes to get fresh timestamps
  const { startTime, endTime } = useMemo(() => {
    return parseTimeRange(timeRange);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [timeRange, refreshTrigger]);

  // Within the page's filters (see `scope`): bound the query, then re-check rows against the
  // scope (the query filter can be broader) before taking the top 5.
  const filters = scope?.filters;
  const scoped = !!filters && (filters.bounded || filters.fellBack);
  const byCaller = !!filters?.runServices;
  const scopeMatch = useMemo(() => {
    if (!scoped) return null;
    const rows = scope!.services;
    const callers = new Set(
      rows
        .filter((s) => !isDependencyType(s.type))
        .map((s) => serviceNodeKey(s.serviceName, s.environment))
    );
    const targets = new Set(rows.filter((s) => isDependencyType(s.type)).map((s) => s.serviceName));
    return byCaller
      ? (d: { source: string; environment: string }) =>
          callers.has(serviceNodeKey(d.source, d.environment))
      : (d: { target: string }) => targets.has(d.target);
  }, [scoped, scope, byCaller]);
  // No single caller name list bounds the query (a type-only filter such as the services-only
  // default, or no filter): run the topk per batch of the scope's caller names instead of over
  // every caller in the workspace.
  const callerBatches = useMemo(() => {
    if (!byCaller || (filters?.bounded && filters.serviceFilter) || !scope) return undefined;
    const callers = Array.from(
      new Set(scope.services.filter((s) => !isDependencyType(s.type)).map((s) => s.serviceName))
    );
    return chunkNames(callers).map(
      (names) => `service=~"${names.map(escapePromQLRegex).join('|')}"`
    );
  }, [byCaller, filters, scope]);
  // Dependency rows only (e.g. a Database / Messaging / External type filter): run the topk once
  // per batch of the scope's dependency names (one batch when the list is short) rather than over
  // every caller and target, where the top 50 could all be paths to targets outside the scope.
  const remoteBatches = useMemo(() => {
    if (!scoped || byCaller || !filters?.runDependencies) return undefined;
    return filters.dependencyBatches.map((b) => b.filter);
  }, [scoped, byCaller, filters]);
  const {
    data: dependencies,
    isLoading,
    error,
    refetch,
  } = useTopDependenciesByFaultRate({
    startTime,
    endTime,
    limit: 5,
    refreshTrigger,
    callerFilter: filters?.bounded && byCaller ? filters.serviceFilter : undefined,
    callerBatches,
    remoteBatches,
    queryLimit: scoped ? SCOPED_TOPK : undefined,
    include: scopeMatch ?? undefined,
    skip: scoped && !filters!.runServices && !filters!.runDependencies,
    enabled,
  });

  // Calculate relative percentages for progress bars
  const tableItems: DependencyFaultRateItem[] = useMemo(() => {
    if (!dependencies || dependencies.length === 0) {
      return [];
    }

    const filteredDependencies = dependencies;

    // Calculate sum for relative percentages
    const faultRateSum = filteredDependencies.reduce((sum, d) => sum + d.faultRate, 0);

    return filteredDependencies.map((dep) => ({
      source: dep.source,
      target: dep.target,
      sourceEnvironment: dep.environment,
      faultRate: dep.faultRate,
      relativePercentage: getRelativePercentage(dep.faultRate, faultRateSum),
      sourceHref: `#/service-details/${encodeURIComponent(dep.source)}/${encodeURIComponent(
        dep.environment
      )}`,
    }));
  }, [dependencies]);

  // Define table columns
  const columns: Array<EuiBasicTableColumn<DependencyFaultRateItem>> = [
    {
      field: 'target',
      name: <span style={{ whiteSpace: 'normal' }}>{i18nTexts.columnDependencyService}</span>,
      width: '38%',
      truncateText: true,
      render: (target: string, item: DependencyFaultRateItem) => (
        <DependencyCell
          name={target}
          onClick={
            onDependencyClick
              ? () => onDependencyClick(item.source, target, item.sourceEnvironment)
              : undefined
          }
        />
      ),
    },
    {
      name: <span style={{ whiteSpace: 'normal' }}>{i18nTexts.columnService}</span>,
      width: '30%',
      truncateText: true,
      render: (item: DependencyFaultRateItem) => (
        <ServiceCell
          service={item.source}
          environment={item.sourceEnvironment}
          href={item.sourceHref}
          onClick={
            onServiceClick ? () => onServiceClick(item.source, item.sourceEnvironment) : undefined
          }
        />
      ),
    },
    {
      name: <span style={{ whiteSpace: 'normal' }}>{i18nTexts.columnFaultRate}</span>,
      width: '32%',
      render: (item: DependencyFaultRateItem) => (
        <FaultRateCell faultRate={item.faultRate} relativePercentage={item.relativePercentage} />
      ),
    },
  ];

  if (isLoading) {
    return (
      <EuiFlexItem>
        <EuiPanel>
          <EuiText size="m">
            <h4>{i18nTexts.title}</h4>
          </EuiText>
          <EuiSpacer size="s" />
          <LoadingPanel
            variant="list"
            rows={5}
            timeoutTitle={i18n.translate(
              'observability.apm.faultWidgets.topDependencyPaths.timeoutTitle',
              {
                defaultMessage: 'Couldn’t load the top dependency paths',
              }
            )}
            onRetry={refetch}
          />
        </EuiPanel>
      </EuiFlexItem>
    );
  }

  if (error) {
    const isConfigError = error.message.includes('No Prometheus connection configured');
    const isAuthError =
      error.message.includes('Unauthorized') || error.message.includes('Authentication');

    return (
      <EuiFlexItem>
        <EuiPanel>
          <EuiText size="m">
            <h4>{i18nTexts.title}</h4>
          </EuiText>
          <EuiSpacer size="s" />
          {isConfigError || isAuthError ? (
            <EuiText color="subdued" size="s">
              <p>{i18nTexts.prometheusRequired}</p>
            </EuiText>
          ) : (
            <ApmErrorState
              appearance="panel"
              title={i18n.translate(
                'observability.apm.faultWidgets.topDependencyPaths.errorTitle',
                {
                  defaultMessage: 'Couldn’t load the top dependency paths',
                }
              )}
              error={error}
              onRetry={refetch}
            />
          )}
        </EuiPanel>
      </EuiFlexItem>
    );
  }

  if (!dependencies || dependencies.length === 0) {
    return (
      <EuiFlexItem>
        <EuiPanel>
          <EuiText size="m">
            <h4>{i18nTexts.title}</h4>
          </EuiText>
          <EuiSpacer size="s" />
          <EuiText color="subdued" size="s">
            <p>{i18nTexts.noData}</p>
          </EuiText>
        </EuiPanel>
      </EuiFlexItem>
    );
  }

  return (
    <EuiFlexItem>
      <EuiPanel>
        <EuiText size="m">
          <h4>{i18nTexts.title}</h4>
        </EuiText>
        <EuiSpacer size="s" />
        <EuiBasicTable
          items={tableItems}
          columns={columns}
          tableLayout="fixed"
          className="apmStandardRows"
        />
      </EuiPanel>
    </EuiFlexItem>
  );
};
