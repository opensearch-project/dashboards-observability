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
  EuiLink,
} from '@elastic/eui';
import { i18n } from '@osd/i18n';
import { TruncatedLabel } from '../../../../common/truncated_label';
import { useServiceDependenciesByFaultRate } from '../../hooks/use_service_dependencies_by_fault_rate';
import { TimeRange } from '../../../common/types/service_types';
import { parseTimeRange } from '../../utils/time_utils';
import { FaultRateCell, getRelativePercentage } from './fault_rate_cell';
import { LoadingPanel } from '../loading_states';
import { ApmErrorState } from '../apm_error_state';

// i18n translations
const i18nTexts = {
  title: i18n.translate('observability.apm.faultWidgets.serviceDependencies.title', {
    defaultMessage: 'Top dependencies by server error rate',
  }),
  columnDependencyService: i18n.translate(
    'observability.apm.faultWidgets.serviceDependencies.columnDependencyService',
    {
      defaultMessage: 'Dependency service',
    }
  ),
  columnFaultRate: i18n.translate(
    'observability.apm.faultWidgets.serviceDependencies.columnFaultRate',
    {
      defaultMessage: 'Server error rate',
    }
  ),
  prometheusRequired: i18n.translate(
    'observability.apm.faultWidgets.serviceDependencies.prometheusRequired',
    {
      defaultMessage:
        'Prometheus connection required. Configure a Prometheus data source to view dependency server error rate metrics.',
    }
  ),
  noData: i18n.translate('observability.apm.faultWidgets.serviceDependencies.noData', {
    defaultMessage: 'No dependency server error rate data available',
  }),
};

export interface ServiceDependenciesByFaultRateProps {
  serviceName: string;
  environment: string;
  timeRange: TimeRange;
  refreshTrigger?: number;
  onDependencyClick?: (dependencyService: string) => void;
}

interface DependencyFaultRateItem {
  remoteService: string;
  faultRate: number;
  relativePercentage: number;
}

/**
 * Widget displaying top dependencies by server error rate for a specific service
 * Shows only Remote Service and Fault Rate columns (service column removed since user already knows the service)
 */
export const ServiceDependenciesByFaultRate: React.FC<ServiceDependenciesByFaultRateProps> = ({
  serviceName,
  environment,
  timeRange,
  refreshTrigger,
  onDependencyClick,
}) => {
  // Parse time range using datemath for proper handling of relative dates
  // Recalculate when refreshTrigger changes to get fresh timestamps
  const { startTime, endTime } = useMemo(() => {
    return parseTimeRange(timeRange);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [timeRange, refreshTrigger]);

  const {
    data: dependencies,
    isLoading,
    error,
    refetch,
  } = useServiceDependenciesByFaultRate({
    serviceName,
    environment,
    startTime,
    endTime,
    limit: 5,
    refreshTrigger,
  });

  // Calculate relative percentages for progress bars
  const tableItems: DependencyFaultRateItem[] = useMemo(() => {
    if (!dependencies || dependencies.length === 0) {
      return [];
    }

    // Calculate sum for relative percentages
    const faultRateSum = dependencies.reduce((sum, d) => sum + d.faultRate, 0);

    return dependencies.map((dep) => ({
      remoteService: dep.remoteService,
      faultRate: dep.faultRate,
      relativePercentage: getRelativePercentage(dep.faultRate, faultRateSum),
    }));
  }, [dependencies]);

  // Define table columns - only 2 columns (no Service column)
  const columns: Array<EuiBasicTableColumn<DependencyFaultRateItem>> = [
    {
      field: 'remoteService',
      name: i18nTexts.columnDependencyService,
      width: '50%',
      truncateText: true,
      render: (remoteService: string) =>
        onDependencyClick ? (
          <EuiLink
            onClick={() => onDependencyClick(remoteService)}
            data-test-subj="apmDependencyLink"
          >
            <TruncatedLabel text={remoteService} bold />
          </EuiLink>
        ) : (
          <TruncatedLabel text={remoteService} bold />
        ),
    },
    {
      name: i18nTexts.columnFaultRate,
      width: '50%',
      render: (item: DependencyFaultRateItem) => (
        <FaultRateCell faultRate={item.faultRate} relativePercentage={item.relativePercentage} />
      ),
    },
  ];

  if (isLoading) {
    return (
      <EuiFlexItem>
        <EuiPanel>
          <EuiText size="s">
            <h4>{i18nTexts.title}</h4>
          </EuiText>
          <EuiSpacer size="xs" />
          <LoadingPanel
            variant="list"
            rows={5}
            timeoutTitle={i18n.translate(
              'observability.apm.faultWidgets.serviceDependencies.timeoutTitle',
              {
                defaultMessage: 'Couldn’t load the top dependencies',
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
          <EuiText size="s">
            <h4>{i18nTexts.title}</h4>
          </EuiText>
          <EuiSpacer size="xs" />
          {isConfigError || isAuthError ? (
            <EuiText color="subdued" size="s">
              <p>{i18nTexts.prometheusRequired}</p>
            </EuiText>
          ) : (
            <ApmErrorState
              appearance="panel"
              title={i18n.translate(
                'observability.apm.faultWidgets.serviceDependencies.errorTitle',
                {
                  defaultMessage: 'Couldn’t load the top dependencies',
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
          <EuiText size="s">
            <h4>{i18nTexts.title}</h4>
          </EuiText>
          <EuiSpacer size="xs" />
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
        <EuiText size="s">
          <h4>{i18nTexts.title}</h4>
        </EuiText>
        <EuiSpacer size="xs" />
        <EuiBasicTable
          items={tableItems}
          columns={columns}
          tableLayout="fixed"
          className="apmWrapHeaders"
        />
      </EuiPanel>
    </EuiFlexItem>
  );
};
