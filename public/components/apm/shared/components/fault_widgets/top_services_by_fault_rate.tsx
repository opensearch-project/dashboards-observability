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
import { useTopServicesByFaultRate } from '../../hooks/use_top_services_by_fault_rate';
import { TimeRange } from '../../../common/types/service_types';
import { parseTimeRange } from '../../utils/time_utils';
import { FaultRateCell, getRelativePercentage } from './fault_rate_cell';
import { ServiceCell } from './service_cell';
import { PageScope, SCOPED_TOPK } from '../../utils/scope_filters';
import { isDependencyType } from '../../utils/platform_utils';
import { serviceNodeKey } from '../../hooks/use_services_red_metrics';
import { LoadingPanel } from '../loading_states';
import { ApmErrorState } from '../apm_error_state';

// i18n translations
const i18nTexts = {
  title: i18n.translate('observability.apm.faultWidgets.services.title', {
    defaultMessage: 'Top services by server error rate',
  }),
  columnService: i18n.translate('observability.apm.faultWidgets.services.columnService', {
    defaultMessage: 'Service',
  }),
  columnFaultRate: i18n.translate('observability.apm.faultWidgets.services.columnFaultRate', {
    defaultMessage: 'Server error rate',
  }),
  prometheusRequired: i18n.translate('observability.apm.faultWidgets.services.prometheusRequired', {
    defaultMessage:
      'Prometheus connection required. Configure a Prometheus data source to view server error rate metrics.',
  }),
  noData: i18n.translate('observability.apm.faultWidgets.services.noData', {
    defaultMessage: 'No server error rate data available',
  }),
};

export interface TopServicesByFaultRateProps {
  timeRange: TimeRange;
  onServiceClick?: (serviceName: string, environment: string) => void;
  refreshTrigger?: number;
  /** The page's filtered scope; the top services are taken within it. Omit for all services. */
  scope?: PageScope;
  /** When false nothing is fetched (e.g. the page's service list is still loading). */
  enabled?: boolean;
}

interface ServiceFaultRateItem {
  serviceName: string;
  environment: string;
  faultRate: number;
  relativePercentage: number;
  href?: string;
}

/**
 * Widget displaying top services ranked by server error rate
 * Shows service name, environment, and server error rate percentage with progress bar
 */
export const TopServicesByFaultRate: React.FC<TopServicesByFaultRateProps> = ({
  timeRange,
  onServiceClick,
  refreshTrigger,
  scope,
  enabled,
}) => {
  // Parse time range using datemath for proper handling of all relative formats
  // Recalculate when refreshTrigger changes to get fresh timestamps
  const { startTime, endTime } = useMemo(() => {
    return parseTimeRange(timeRange);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [timeRange, refreshTrigger]);

  // Within the page's filters: bound the query, then re-check rows against the scope (the query
  // filter can be broader) before taking the top 5.
  const scoped = !!scope && (scope.filters.bounded || scope.filters.fellBack);
  const scopeKeys = useMemo(
    () =>
      scoped
        ? new Set(
            scope!.services
              .filter((s) => !isDependencyType(s.type))
              .map((s) => serviceNodeKey(s.serviceName, s.environment))
          )
        : null,
    [scoped, scope]
  );
  const {
    data: services,
    isLoading,
    error,
    refetch,
  } = useTopServicesByFaultRate({
    startTime,
    endTime,
    limit: 5,
    refreshTrigger,
    serviceFilter: scope?.filters.bounded ? scope.filters.serviceFilter : undefined,
    queryLimit: scoped ? SCOPED_TOPK : undefined,
    include: scopeKeys
      ? (s) => scopeKeys.has(serviceNodeKey(s.serviceName, s.environment))
      : undefined,
    skip: scoped && !scope!.filters.runServices,
    enabled,
  });

  // Build table items with relative percentages for progress bars
  const tableItems: ServiceFaultRateItem[] = useMemo(() => {
    if (!services || services.length === 0) {
      return [];
    }

    const filteredServices = services;

    // Calculate sum for relative percentages (capped at 100 in getRelativePercentage)
    const faultRateSum = filteredServices.reduce((sum, s) => sum + s.faultRate, 0);

    return filteredServices.map((service) => ({
      serviceName: service.serviceName,
      environment: service.environment,
      faultRate: service.faultRate,
      relativePercentage: getRelativePercentage(service.faultRate, faultRateSum),
      href: `#/service-details/${encodeURIComponent(service.serviceName)}/${encodeURIComponent(
        service.environment
      )}`,
    }));
  }, [services]);

  // Define table columns
  const columns: Array<EuiBasicTableColumn<ServiceFaultRateItem>> = [
    {
      name: i18nTexts.columnService,
      width: '40%',
      truncateText: true,
      render: (item: ServiceFaultRateItem) => (
        <ServiceCell
          service={item.serviceName}
          environment={item.environment}
          href={item.href}
          onClick={
            onServiceClick ? () => onServiceClick(item.serviceName, item.environment) : undefined
          }
        />
      ),
    },
    {
      name: i18nTexts.columnFaultRate,
      width: '60%',
      render: (item: ServiceFaultRateItem) => (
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
              'observability.apm.faultWidgets.topServices.timeoutTitle',
              {
                defaultMessage: 'Couldn’t load the top services',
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
              title={i18n.translate('observability.apm.faultWidgets.topServices.errorTitle', {
                defaultMessage: 'Couldn’t load the top services',
              })}
              error={error}
              onRetry={refetch}
            />
          )}
        </EuiPanel>
      </EuiFlexItem>
    );
  }

  if (!services || services.length === 0) {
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
          tableLayout="auto"
          className="apmStandardRows"
        />
      </EuiPanel>
    </EuiFlexItem>
  );
};
