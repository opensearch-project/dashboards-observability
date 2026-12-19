/*
 * Copyright OpenSearch Contributors
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useState, useMemo, useCallback, useEffect, useRef } from 'react';
import {
  EuiInMemoryTable,
  EuiBasicTableColumn,
  Criteria,
  EuiPanel,
  EuiSpacer,
  EuiCallOut,
  EuiFlexGroup,
  EuiFlexItem,
  EuiHealth,
  EuiButtonIcon,
  EuiFieldSearch,
  EuiSuperSelect,
  EuiToolTip,
  EuiIcon,
  EuiLink,
  EuiText,
  EuiResizableContainer,
} from '@elastic/eui';
import { i18n } from '@osd/i18n';
import { hasPartialResult, PartialResultIcon, QueryWarning } from '../../../common/query_warnings';
import { TimeRange } from '../../common/types/service_details_types';
import { PromQLLineChart } from '../../shared/components/promql_line_chart';
import {
  SERVICE_DETAILS_CONSTANTS,
  AvailabilityThreshold,
  ErrorRateThreshold,
  THRESHOLD_LABELS,
  AVAILABILITY_THRESHOLD_OPTIONS,
  ERROR_RATE_THRESHOLD_OPTIONS,
} from '../../common/constants';
import {
  matchesAvailabilityThreshold,
  matchesErrorRateThreshold,
} from '../../shared/components/filters';
import {
  getQueryOperationRequestsOverTime,
  getQueryOperationFaultsAndErrorsOverTime,
  getQueryOperationLatencyPercentilesOverTime,
} from '../../query_services/query_requests/promql_queries';
import { useOperations } from '../../shared/hooks/use_operations';
import { useOperationMetrics } from '../../shared/hooks/use_operation_metrics';
import { useControlledPagination } from '../../shared/hooks/use_controlled_pagination';
import { parseTimeRange } from '../../shared/utils/time_utils';
import { useChartStepWindow } from '../../shared/hooks/use_chart_step_window';
import { OperationFilterSidebar } from '../../shared/components/operation_filter_sidebar';
import { ActiveFilterBadges, FilterBadge } from '../../shared/components/active_filter_badges';
import { formatCount, formatLatency } from '../../common/format_utils';
import { navigateToServiceDetails } from '../../shared/utils/navigation_utils';
import { ServiceCorrelationsFlyout } from '../../shared/components/service_correlations_flyout';
import { useDebouncedValue } from '../../shared/hooks/use_debounced_value';
import {
  FAULT_ERROR_SERIES_COLORS,
  METRIC_LABELS,
  METRIC_TOOLTIPS,
} from '../../common/metric_definitions';
import { ApmErrorState } from '../../shared/components/apm_error_state';
import { TruncatedLabel } from '../../../common/truncated_label';
import { ExpandedRowEmpty, SlowLoadingBanner } from '../../shared/components/loading_states';

// Tooltip content for column headers
const tableTooltips = {
  latency: i18n.translate('observability.apm.operations.tooltip.latency', {
    defaultMessage: 'Response time at the selected percentile over the time range',
  }),
  requests: i18n.translate('observability.apm.operations.tooltip.requests', {
    defaultMessage: 'Total number of requests in the selected time range',
  }),
  faultRate: METRIC_TOOLTIPS.faultRate,
  errorRate: METRIC_TOOLTIPS.errorRate,
  availability: METRIC_TOOLTIPS.availability,
  dependencies: i18n.translate('observability.apm.operations.tooltip.dependencies', {
    defaultMessage: 'Number of downstream dependencies called by this operation',
  }),
};

// Latency percentile options for EuiSuperSelect
const LATENCY_OPTIONS = [
  { value: 'p99', inputDisplay: 'P99' },
  { value: 'p90', inputDisplay: 'P90' },
  { value: 'p50', inputDisplay: 'P50' },
];

export interface ServiceOperationsProps {
  serviceName: string;
  environment?: string;
  timeRange: TimeRange;
  prometheusConnectionId: string;
  serviceMapDataset: string;
  refreshTrigger?: number;
  /** Brush selection on any inline chart zooms the whole page range. */
  onTimeRangeChange?: (from: string, to: string) => void;
}

interface OperationRow {
  operationName: string;
  requestCount: number;
  p50Duration: number;
  p90Duration: number;
  p99Duration: number;
  /** Fault rate (5xx), Error rate (4xx), Availability: undefined when their query failed. */
  faultRate?: number;
  errorRate?: number;
  availability?: number;
  dependencyCount: number;
}

// Module-level React.memo component for the operations table panel.
// EuiResizableContainer triggers a rerender for every mouseover action.
// Memoizing prevents the table from re-rendering and losing pagination state.
interface OperationsTablePanelProps {
  filteredOperations: OperationRow[];
  columns: Array<EuiBasicTableColumn<OperationRow>>;
  isLoading: boolean;
  itemIdToExpandedRowMap: Record<string, React.ReactNode>;
  noDataMessage: string;
  noFilteredDataMessage: string;
  operationsCount: number;
  pageIndex: number;
  pageSize: number;
  onTableChange: (criteria: Criteria<OperationRow>) => void;
}

const OperationsTablePanelUI: React.FC<OperationsTablePanelProps> = ({
  filteredOperations,
  columns,
  isLoading,
  itemIdToExpandedRowMap,
  noDataMessage,
  noFilteredDataMessage,
  operationsCount,
  pageIndex,
  pageSize,
  onTableChange,
}) => (
  <EuiPanel>
    {!isLoading && filteredOperations.length === 0 ? (
      <EuiText color="subdued" textAlign="center">
        <p>{operationsCount === 0 ? noDataMessage : noFilteredDataMessage}</p>
      </EuiText>
    ) : (
      // Switching percentile rebuilds the items array (new reference). Keying the table on it
      // would remount and reload the row charts; leaving pagination uncontrolled would reset
      // pageIndex to 0. So the table is not keyed and pagination is controlled.
      <EuiInMemoryTable
        items={filteredOperations}
        columns={columns}
        loading={isLoading}
        sorting={{
          sort: {
            field: 'availability',
            direction: 'asc',
          },
        }}
        pagination={{
          pageIndex,
          pageSize,
          pageSizeOptions: SERVICE_DETAILS_CONSTANTS.PAGE_SIZE_OPTIONS,
        }}
        onTableChange={onTableChange}
        itemId="operationName"
        isExpandable={true}
        itemIdToExpandedRowMap={itemIdToExpandedRowMap}
        tableLayout="fixed"
      />
    )}
  </EuiPanel>
);

const OperationsTablePanel = React.memo(OperationsTablePanelUI);

/**
 * ServiceOperations - Operations tab for service details
 *
 * Layout:
 * - Filter sidebar (left, resizable)
 * - Operations table (right) with expandable rows
 *
 * Table columns:
 * | Expand | Name | Latency (dynamic) | Requests | Error Rate | Availability |
 *
 * Expanded row content:
 * - 3 charts side-by-side: Requests & Availability, Faults & Errors, Latency Percentiles
 */
export const ServiceOperations: React.FC<ServiceOperationsProps> = ({
  serviceName,
  environment = '',
  timeRange,
  prometheusConnectionId,
  serviceMapDataset: _serviceMapDataset,
  refreshTrigger,
  onTimeRangeChange,
}) => {
  // Expandable rows state
  const [expandedRows, setExpandedRows] = useState<Set<string>>(new Set());
  const expandedRowsRef = useRef<Set<string>>(expandedRows);
  expandedRowsRef.current = expandedRows;
  const hasAutoExpandedRef = useRef(false);

  const { window: chartStepWindow } = useChartStepWindow(timeRange);

  // Filter sidebar state
  // Sidebar state is now managed by EuiResizableContainer
  const [selectedOperations, setSelectedOperations] = useState<string[]>([]);

  // Threshold filter states (using semantic enum keys)
  const [selectedAvailabilityThresholds, setSelectedAvailabilityThresholds] = useState<
    AvailabilityThreshold[]
  >([]);
  const [selectedErrorRateThresholds, setSelectedErrorRateThresholds] = useState<
    ErrorRateThreshold[]
  >([]);

  // Range filter states
  const [latencyRange, setLatencyRange] = useState<[number, number]>([0, 0]);
  const [requestsRange, setRequestsRange] = useState<[number, number]>([0, 0]);
  // Track whether the user has explicitly interacted with range filters.
  // Use as state, so the memos that read them re-run when a flag flips.
  const [latencyUserModified, setLatencyUserModified] = useState(false);
  const [requestsUserModified, setRequestsUserModified] = useState(false);

  // Search and latency selector states
  const [searchQuery, setSearchQuery] = useState('');
  const debouncedSearchQuery = useDebouncedValue(searchQuery, 150);
  const [latencyPercentile, setLatencyPercentile] = useState<'p99' | 'p90' | 'p50'>('p99');

  // Flyout state for viewing correlated spans/logs
  const [flyoutState, setFlyoutState] = useState<{
    isOpen: boolean;
    operationName: string | null;
    initialTab: 'spans' | 'logs';
  }>({ isOpen: false, operationName: null, initialTab: 'spans' });

  const openCorrelationsFlyout = useCallback((operationName: string, tab: 'spans' | 'logs') => {
    setFlyoutState({ isOpen: true, operationName, initialTab: tab });
  }, []);

  const closeFlyout = useCallback(() => {
    setFlyoutState({ isOpen: false, operationName: null, initialTab: 'spans' });
  }, []);

  // EuiResizableContainer togglePanel ref — captured inside render-prop, never passed as a prop
  const togglePanelRef = useRef<((id: string, options: { direction: string }) => void) | null>(
    null
  );
  const handleTogglePanel = useCallback(() => {
    togglePanelRef.current?.('operations-filter-sidebar', { direction: 'left' });
  }, []);

  // Parse time range
  const parsedTimeRange = useMemo(() => {
    try {
      return parseTimeRange(timeRange);
    } catch (e) {
      console.error('[ServiceOperations] Failed to parse time range:', e);
      return {
        startTime: new Date(Date.now() - 3600000),
        endTime: new Date(),
      };
    }
    // Recalculate when refreshTrigger changes so relative ranges advance to `now`
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [timeRange, refreshTrigger]);

  // The operations list (PPL) and the metrics (PromQL) must query the same
  // environment, otherwise rows and metrics line up under different env values.
  const normalizedEnvironment = environment || 'generic:default';

  // Fetch operations list from PPL
  const {
    data: operationsData,
    isLoading: opsLoading,
    error: opsError,
    warnings: opsWarnings,
    refetch: refetchOperations,
  } = useOperations({
    serviceName,
    environment: normalizedEnvironment,
    startTime: parsedTimeRange.startTime,
    endTime: parsedTimeRange.endTime,
    refreshTrigger,
  });

  // Fetch Prometheus metrics for operations
  const {
    metrics: operationMetrics,
    isLoading: metricsLoading,
    error: metricsError,
    refetch: refetchMetrics,
  } = useOperationMetrics({
    operations: operationsData || [],
    serviceName,
    environment: normalizedEnvironment,
    startTime: parsedTimeRange.startTime,
    endTime: parsedTimeRange.endTime,
    prometheusConnectionId,
    refreshTrigger,
  });

  // Retry both the operation list and the metrics queries; refetching the list alone leaves
  // slow metrics untouched.
  const retryAll = useCallback(() => {
    refetchOperations();
    refetchMetrics();
  }, [refetchOperations, refetchMetrics]);

  // Merge operations with metrics
  const operations: OperationRow[] = useMemo(() => {
    if (!operationsData) return [];
    return operationsData.map((op) => {
      const metrics = operationMetrics.get(op.operationName);
      return {
        operationName: op.operationName,
        requestCount: metrics?.requestCount ?? 0, // Use Prometheus request count
        p50Duration: metrics?.p50Duration ?? 0,
        p90Duration: metrics?.p90Duration ?? 0,
        p99Duration: metrics?.p99Duration ?? 0,
        faultRate: metrics?.faultRate,
        errorRate: metrics?.errorRate,
        availability: metrics?.availability,
        dependencyCount: op.dependencyCount ?? 0,
      };
    });
  }, [operationsData, operationMetrics]);

  // Extract operation names for filter sidebar
  const operationNames = useMemo(() => {
    return operations.map((op) => op.operationName);
  }, [operations]);

  // Step 1: Apply text/category filters (before metric filters)
  // These are used to compute dynamic bounds for sliders
  const textFilteredOperations = useMemo(() => {
    return operations.filter((op) => {
      // Search query filter (using debounced value for performance)
      if (debouncedSearchQuery.trim()) {
        const query = debouncedSearchQuery.toLowerCase().trim();
        if (!op.operationName.toLowerCase().includes(query)) {
          return false;
        }
      }

      // Operation name filter (if any operations selected from sidebar)
      if (selectedOperations.length > 0 && !selectedOperations.includes(op.operationName)) {
        return false;
      }

      // Availability threshold filter (OR logic - pass if matches ANY selected threshold)
      if (selectedAvailabilityThresholds.length > 0) {
        const matchesAny = selectedAvailabilityThresholds.some(
          (threshold) =>
            op.availability !== undefined &&
            matchesAvailabilityThreshold(op.availability, threshold)
        );
        if (!matchesAny) return false;
      }

      // Error rate threshold filter (OR logic)
      if (selectedErrorRateThresholds.length > 0) {
        const matchesAny = selectedErrorRateThresholds.some(
          (threshold) =>
            op.errorRate !== undefined && matchesErrorRateThreshold(op.errorRate, threshold)
        );
        if (!matchesAny) return false;
      }

      return true;
    });
  }, [
    operations,
    debouncedSearchQuery,
    selectedOperations,
    selectedAvailabilityThresholds,
    selectedErrorRateThresholds,
  ]);

  // Step 2: Calculate min/max bounds from text-filtered data
  // Use the selected percentile's duration for bounds calculation
  const latencyBounds = useMemo(() => {
    if (textFilteredOperations.length === 0) return { min: 0, max: 10000 };
    const latencies = textFilteredOperations.map((op) => {
      if (latencyPercentile === 'p99') return op.p99Duration;
      if (latencyPercentile === 'p90') return op.p90Duration;
      return op.p50Duration;
    });
    const min = Math.floor(Math.min(...latencies));
    const max = Math.ceil(Math.max(...latencies)) || 10000;
    return { min, max: Math.max(max, min + 1) };
  }, [textFilteredOperations, latencyPercentile]);

  const requestsBounds = useMemo(() => {
    if (textFilteredOperations.length === 0) return { min: 0, max: 100000 };
    const requests = textFilteredOperations.map((op) => op.requestCount);
    const min = Math.floor(Math.min(...requests));
    const max = Math.ceil(Math.max(...requests)) || 100000;
    return { min, max: Math.max(max, min + 1) };
  }, [textFilteredOperations]);

  // Step 3: Reset slider ranges when bounds change
  // Use functional update to prevent unnecessary re-renders when values haven't changed
  useEffect(() => {
    setLatencyUserModified(false);
    setLatencyRange((prev) => {
      if (prev[0] === latencyBounds.min && prev[1] === latencyBounds.max) {
        return prev; // Return same reference to avoid re-render
      }
      return [latencyBounds.min, latencyBounds.max];
    });
  }, [latencyBounds.min, latencyBounds.max]);

  useEffect(() => {
    setRequestsUserModified(false);
    setRequestsRange((prev) => {
      if (prev[0] === requestsBounds.min && prev[1] === requestsBounds.max) {
        return prev; // Return same reference to avoid re-render
      }
      return [requestsBounds.min, requestsBounds.max];
    });
  }, [requestsBounds.min, requestsBounds.max]);

  // Cleanup expanded rows when operations list changes to remove stale entries
  useEffect(() => {
    if (operations.length === 0) return;
    const currentOpNames = new Set(operations.map((op) => op.operationName));
    setExpandedRows((prev) => {
      const cleaned = new Set([...prev].filter((name) => currentOpNames.has(name)));
      return cleaned.size === prev.size ? prev : cleaned;
    });
  }, [operations]);

  // Step 4: Apply metric filters (latency, requests ranges) on top of text-filtered data
  const filteredOperations = useMemo(() => {
    return textFilteredOperations.filter((op) => {
      // Latency range filter (only if range has been adjusted)
      const isLatencyFilterActive =
        // Gating on latencyUserModified avoids a false positive after a percentile switch
        latencyUserModified &&
        (latencyRange[0] > latencyBounds.min || latencyRange[1] < latencyBounds.max);
      if (isLatencyFilterActive) {
        // Use the selected percentile's duration for filtering
        const opLatency =
          latencyPercentile === 'p99'
            ? op.p99Duration
            : latencyPercentile === 'p90'
              ? op.p90Duration
              : op.p50Duration;
        if (opLatency === undefined || opLatency < latencyRange[0] || opLatency > latencyRange[1]) {
          return false;
        }
      }

      // Requests range filter (only if range has been adjusted)
      const isRequestsFilterActive =
        requestsUserModified &&
        (requestsRange[0] > requestsBounds.min || requestsRange[1] < requestsBounds.max);
      if (isRequestsFilterActive) {
        if (op.requestCount < requestsRange[0] || op.requestCount > requestsRange[1]) {
          return false;
        }
      }

      return true;
    });
  }, [
    textFilteredOperations,
    latencyUserModified,
    requestsUserModified,
    latencyRange,
    requestsRange,
    latencyBounds,
    requestsBounds,
    latencyPercentile,
  ]);

  // Controlled pagination (clamped against the current row count). Declared after
  // filteredOperations because the hook needs the row count to clamp.
  const { pageIndex, pageSize, onTableChange, resetPage } = useControlledPagination<OperationRow>(
    filteredOperations.length
  );

  // Stabilized callbacks for sidebar to prevent re-renders through EuiResizableContainer.
  // Range-slider changes reset the page to 1 (a filter change), unlike a percentile switch.
  const onLatencyRangeChange = useCallback(
    (val: [number, number]) => {
      setLatencyUserModified(true);
      setLatencyRange(val);
      resetPage();
    },
    [resetPage]
  );

  const onRequestsRangeChange = useCallback(
    (val: [number, number]) => {
      setRequestsUserModified(true);
      setRequestsRange(val);
      resetPage();
    },
    [resetPage]
  );

  // Reset to page 1 on filter changes. Excludes latencyRange/requestsRange on purpose: a
  // percentile switch resets latencyRange, so watching the ranges here would reset the page on
  // a percentile switch too and defeat the fix (#2849). The sliders reset in their own handlers.
  useEffect(() => {
    resetPage();
  }, [
    debouncedSearchQuery,
    selectedOperations,
    selectedAvailabilityThresholds,
    selectedErrorRateThresholds,
    resetPage,
  ]);

  const isLoading = opsLoading || metricsLoading;
  const error = opsError;

  // Build active filter badges from current filter state
  const activeFilters: FilterBadge[] = useMemo(() => {
    const badges: FilterBadge[] = [];

    // Operations filter badge
    if (selectedOperations.length > 0) {
      badges.push({
        key: 'operations',
        category: i18n.translate('observability.apm.operations.filterCategory.operations', {
          defaultMessage: 'Operation',
        }),
        values: selectedOperations,
        onRemove: () => setSelectedOperations([]),
      });
    }

    // Availability threshold badges (display labels from THRESHOLD_LABELS)
    if (selectedAvailabilityThresholds.length > 0) {
      badges.push({
        key: 'availability',
        category: i18n.translate('observability.apm.operations.filterCategory.availability', {
          defaultMessage: 'Availability',
        }),
        values: selectedAvailabilityThresholds.map(
          (threshold) => THRESHOLD_LABELS.availability[threshold]
        ),
        onRemove: () => setSelectedAvailabilityThresholds([]),
      });
    }

    // Error rate threshold badges (display labels from THRESHOLD_LABELS)
    if (selectedErrorRateThresholds.length > 0) {
      badges.push({
        key: 'errorRate',
        category: i18n.translate('observability.apm.operations.filterCategory.errorRate', {
          defaultMessage: 'Client error rate',
        }),
        values: selectedErrorRateThresholds.map(
          (threshold) => THRESHOLD_LABELS.errorRate[threshold]
        ),
        onRemove: () => setSelectedErrorRateThresholds([]),
      });
    }

    // Latency range filter badge (only if user has interacted and modified from default bounds)
    const isLatencyModified =
      latencyUserModified &&
      (latencyRange[0] > latencyBounds.min || latencyRange[1] < latencyBounds.max);
    if (isLatencyModified) {
      badges.push({
        key: 'latency',
        category: i18n.translate('observability.apm.operations.filterCategory.latency', {
          defaultMessage: 'Latency',
        }),
        values: [`${latencyRange[0].toFixed(0)}-${latencyRange[1].toFixed(0)}ms`],
        onRemove: () => {
          setLatencyUserModified(false);
          setLatencyRange([latencyBounds.min, latencyBounds.max]);
          resetPage();
        },
      });
    }

    // Requests range filter badge (only if user has interacted and modified from default bounds)
    const isRequestsModified =
      requestsUserModified &&
      (requestsRange[0] > requestsBounds.min || requestsRange[1] < requestsBounds.max);
    if (isRequestsModified) {
      badges.push({
        key: 'requests',
        category: i18n.translate('observability.apm.operations.filterCategory.requests', {
          defaultMessage: 'Requests',
        }),
        values: [`${requestsRange[0].toFixed(0)}-${requestsRange[1].toFixed(0)}`],
        onRemove: () => {
          setRequestsUserModified(false);
          setRequestsRange([requestsBounds.min, requestsBounds.max]);
          resetPage();
        },
      });
    }

    return badges;
  }, [
    selectedOperations,
    selectedAvailabilityThresholds,
    selectedErrorRateThresholds,
    latencyUserModified,
    requestsUserModified,
    latencyRange,
    requestsRange,
    latencyBounds,
    requestsBounds,
    resetPage,
  ]);

  // Clear all filters handler
  const handleClearAllFilters = useCallback(() => {
    setSelectedOperations([]);
    setSelectedAvailabilityThresholds([]);
    setSelectedErrorRateThresholds([]);
    setLatencyUserModified(false);
    setRequestsUserModified(false);
    setLatencyRange([latencyBounds.min, latencyBounds.max]);
    setRequestsRange([requestsBounds.min, requestsBounds.max]);
    resetPage();
  }, [latencyBounds, requestsBounds, resetPage]);

  // Auto-expand the first row (lowest availability) on initial page load
  useEffect(() => {
    if (
      hasAutoExpandedRef.current ||
      filteredOperations.length === 0 ||
      isLoading ||
      operationMetrics.size === 0
    ) {
      return;
    }

    // Find item with minimum availability (matches table sort: availability asc)
    const lowestAvailItem = filteredOperations.reduce((min, curr) => {
      const minAvail = min.availability ?? Infinity;
      const currAvail = curr.availability ?? Infinity;
      return currAvail < minAvail ? curr : min;
    });

    setExpandedRows(new Set([lowestAvailItem.operationName]));
    hasAutoExpandedRef.current = true;
  }, [filteredOperations, isLoading, operationMetrics]);

  // Toggle expand/collapse for a row
  const toggleRowExpand = useCallback((operationName: string) => {
    setExpandedRows((current) => {
      const newSet = new Set(current);
      if (newSet.has(operationName)) {
        newSet.delete(operationName);
      } else {
        newSet.add(operationName);
      }
      return newSet;
    });
  }, []);

  // Note: rate values from PromQL are already in percentage (0-100) format
  const formatRate = (rate: number | undefined, operation: OperationRow): React.ReactNode => {
    // Show '-' if no data (no requests)
    if (rate === undefined || isNaN(rate) || operation.requestCount === 0) return '-';
    const percentage = rate.toFixed(2);
    const color = rate === 0 ? 'success' : rate > 5 ? 'danger' : rate > 1 ? 'warning' : 'success';
    return (
      <EuiToolTip content="< 1% = Healthy, 1-5% = Degraded, > 5% = Critical">
        <EuiHealth color={color} style={{ whiteSpace: 'nowrap' }}>
          {percentage}%
        </EuiHealth>
      </EuiToolTip>
    );
  };

  // Note: availability values from PromQL are already in percentage (0-100) format
  const formatAvailability = (
    avail: number | undefined,
    operation: OperationRow
  ): React.ReactNode => {
    // Show '-' if no data (no requests)
    if (avail === undefined || isNaN(avail) || operation.requestCount === 0) return '-';
    const percentage = avail.toFixed(1);
    const color =
      avail === 0 ? 'danger' : avail >= 99 ? 'success' : avail >= 95 ? 'warning' : 'danger';
    return (
      <EuiToolTip content="≥ 99% = Healthy, 95-99% = Degraded, < 95% = Critical">
        <EuiHealth color={color} style={{ whiteSpace: 'nowrap' }}>
          {percentage}%
        </EuiHealth>
      </EuiToolTip>
    );
  };

  // Table columns
  const columns: Array<EuiBasicTableColumn<OperationRow>> = useMemo(
    () => [
      {
        name: '',
        width: '40px',
        render: (operation: OperationRow) => (
          <EuiButtonIcon
            onClick={() => toggleRowExpand(operation.operationName)}
            iconType={
              expandedRowsRef.current.has(operation.operationName) ? 'arrowDown' : 'arrowRight'
            }
            aria-label={
              expandedRowsRef.current.has(operation.operationName) ? 'Collapse' : 'Expand'
            }
          />
        ),
      },
      {
        field: 'operationName',
        name: i18n.translate('observability.apm.operations.name', { defaultMessage: 'Operation' }),
        sortable: true,
        // The table is fixed-layout: without a width this column shares the leftover space
        // equally and ends up narrower than the metric columns.
        width: '28%',
        truncateText: true,
        // Operation names often share a long prefix ("POST /service/v2/..."), so keep the tail.
        render: (name: string) => <TruncatedLabel text={name} bold tailChars={14} />,
      },
      {
        name: i18n.translate('observability.apm.operations.correlations', {
          defaultMessage: 'Correlations',
        }),
        width: '100px',
        render: (operation: OperationRow) => (
          <EuiFlexGroup gutterSize="xs" responsive={false}>
            <EuiFlexItem grow={false}>
              <EuiToolTip
                content={i18n.translate('observability.apm.operations.viewSpans', {
                  defaultMessage: 'View correlated spans',
                })}
              >
                <EuiButtonIcon
                  iconType="apmTrace"
                  aria-label="View spans"
                  onClick={() => openCorrelationsFlyout(operation.operationName, 'spans')}
                />
              </EuiToolTip>
            </EuiFlexItem>
            <EuiFlexItem grow={false}>
              <EuiToolTip
                content={i18n.translate('observability.apm.operations.viewLogs', {
                  defaultMessage: 'View associated logs',
                })}
              >
                <EuiButtonIcon
                  iconType="discoverApp"
                  aria-label="View logs"
                  onClick={() => openCorrelationsFlyout(operation.operationName, 'logs')}
                />
              </EuiToolTip>
            </EuiFlexItem>
          </EuiFlexGroup>
        ),
      },
      {
        field: 'dependencyCount',
        name: (
          <EuiFlexGroup gutterSize="xs" alignItems="center" responsive={false}>
            <EuiFlexItem grow={false}>
              {i18n.translate('observability.apm.operations.dependencies', {
                defaultMessage: 'Dependencies',
              })}
            </EuiFlexItem>
            <EuiFlexItem grow={false}>
              <EuiToolTip content={tableTooltips.dependencies}>
                <EuiIcon type="questionInCircle" size="s" color="subdued" />
              </EuiToolTip>
            </EuiFlexItem>
          </EuiFlexGroup>
        ),
        sortable: true,
        render: (count: number, operation: OperationRow) => {
          if (count === 0 || count === undefined) return '-';
          return (
            <EuiLink
              onClick={() => {
                // Navigate to dependencies tab with operation filter in URL
                navigateToServiceDetails(serviceName, environment || 'default', {
                  tab: 'dependencies',
                  operation: operation.operationName,
                });
              }}
            >
              {count}
            </EuiLink>
          );
        },
      },
      {
        field:
          latencyPercentile === 'p99'
            ? 'p99Duration'
            : latencyPercentile === 'p90'
              ? 'p90Duration'
              : 'p50Duration',
        name: (
          <EuiFlexGroup gutterSize="xs" alignItems="center" responsive={false}>
            <EuiFlexItem grow={false}>
              {i18n.translate('observability.apm.operations.latency', {
                defaultMessage: 'Latency ({percentile})',
                values: { percentile: latencyPercentile.toUpperCase() },
              })}
            </EuiFlexItem>
            <EuiFlexItem grow={false}>
              <EuiToolTip content={tableTooltips.latency}>
                <EuiIcon type="questionInCircle" size="s" color="subdued" />
              </EuiToolTip>
            </EuiFlexItem>
          </EuiFlexGroup>
        ),
        sortable: true,
        render: formatLatency,
      },
      {
        field: 'requestCount',
        name: (
          <EuiFlexGroup gutterSize="xs" alignItems="center" responsive={false}>
            <EuiFlexItem grow={false}>
              {i18n.translate('observability.apm.operations.requests', {
                defaultMessage: 'Requests',
              })}
            </EuiFlexItem>
            <EuiFlexItem grow={false}>
              <EuiToolTip content={tableTooltips.requests}>
                <EuiIcon type="questionInCircle" size="s" color="subdued" />
              </EuiToolTip>
            </EuiFlexItem>
          </EuiFlexGroup>
        ),
        sortable: true,
        render: (count: number) => formatCount(count),
      },
      {
        field: 'faultRate',
        name: (
          <EuiFlexGroup gutterSize="xs" alignItems="center" responsive={false} wrap>
            <EuiFlexItem grow={false} style={{ whiteSpace: 'normal', minWidth: 0 }}>
              {METRIC_LABELS.faultRate5xx}
            </EuiFlexItem>
            <EuiFlexItem grow={false}>
              <EuiToolTip content={tableTooltips.faultRate}>
                <EuiIcon type="questionInCircle" size="s" color="subdued" />
              </EuiToolTip>
            </EuiFlexItem>
          </EuiFlexGroup>
        ),
        sortable: true,
        render: (rate: number | undefined, operation: OperationRow) => formatRate(rate, operation),
      },
      {
        field: 'errorRate',
        name: (
          <EuiFlexGroup gutterSize="xs" alignItems="center" responsive={false} wrap>
            <EuiFlexItem grow={false} style={{ whiteSpace: 'normal', minWidth: 0 }}>
              {METRIC_LABELS.errorRate4xx}
            </EuiFlexItem>
            <EuiFlexItem grow={false}>
              <EuiToolTip content={tableTooltips.errorRate}>
                <EuiIcon type="questionInCircle" size="s" color="subdued" />
              </EuiToolTip>
            </EuiFlexItem>
          </EuiFlexGroup>
        ),
        sortable: true,
        render: (rate: number, operation: OperationRow) => formatRate(rate, operation),
      },
      {
        field: 'availability',
        name: (
          <EuiFlexGroup gutterSize="xs" alignItems="center" responsive={false} wrap>
            <EuiFlexItem grow={false} style={{ whiteSpace: 'normal', minWidth: 0 }}>
              {METRIC_LABELS.availability}
            </EuiFlexItem>
            <EuiFlexItem grow={false}>
              <EuiToolTip content={tableTooltips.availability}>
                <EuiIcon type="questionInCircle" size="s" color="subdued" />
              </EuiToolTip>
            </EuiFlexItem>
          </EuiFlexGroup>
        ),
        sortable: true,
        render: (avail: number | undefined, operation: OperationRow) =>
          formatAvailability(avail, operation),
      },
    ],
    [toggleRowExpand, latencyPercentile, serviceName, environment, openCorrelationsFlyout]
  );

  // Create expanded row content
  const requestCounts = useMemo(
    () => new Map(operations.map((op) => [op.operationName, op.requestCount])),
    [operations]
  );

  const itemIdToExpandedRowMap = useMemo(() => {
    const map: Record<string, React.ReactNode> = {};

    expandedRows.forEach((operationName) => {
      // Metrics loaded and the operation has no requests in the window: say so once, instead of
      // "No data available" in every chart.
      if (!metricsLoading && !metricsError && requestCounts.get(operationName) === 0) {
        map[operationName] = (
          <EuiPanel color="subdued" paddingSize="m">
            <ExpandedRowEmpty
              subject={i18n.translate('observability.apm.operations.emptyRowSubject', {
                defaultMessage: 'operation',
              })}
            />
          </EuiPanel>
        );
        return;
      }
      map[operationName] = (
        <EuiPanel color="subdued" paddingSize="m">
          <EuiSpacer size="s" />
          <EuiFlexGroup gutterSize="m">
            <EuiFlexItem>
              <PromQLLineChart
                title="Requests"
                promqlQuery={getQueryOperationRequestsOverTime(
                  environment,
                  serviceName,
                  operationName,
                  chartStepWindow
                )}
                prometheusConnectionId={prometheusConnectionId}
                timeRange={timeRange}
                height={SERVICE_DETAILS_CONSTANTS.EXPANDED_ROW_CHART_HEIGHT}
                seriesLabel="Requests"
                onTimeRangeChange={onTimeRangeChange}
              />
            </EuiFlexItem>
            <EuiFlexItem>
              <PromQLLineChart
                title={i18n.translate('observability.apm.operations.faultsAndErrorsChart', {
                  defaultMessage: 'Server error rate and client error rate',
                })}
                seriesColorByName={FAULT_ERROR_SERIES_COLORS}
                promqlQuery={getQueryOperationFaultsAndErrorsOverTime(
                  environment,
                  serviceName,
                  operationName
                )}
                prometheusConnectionId={prometheusConnectionId}
                timeRange={timeRange}
                height={SERVICE_DETAILS_CONSTANTS.EXPANDED_ROW_CHART_HEIGHT}
                onTimeRangeChange={onTimeRangeChange}
              />
            </EuiFlexItem>
            <EuiFlexItem>
              <PromQLLineChart
                title="Latency (p50, p90, p99)"
                promqlQuery={getQueryOperationLatencyPercentilesOverTime(
                  environment,
                  serviceName,
                  operationName
                )}
                prometheusConnectionId={prometheusConnectionId}
                timeRange={timeRange}
                height={SERVICE_DETAILS_CONSTANTS.EXPANDED_ROW_CHART_HEIGHT}
                onTimeRangeChange={onTimeRangeChange}
              />
            </EuiFlexItem>
          </EuiFlexGroup>
        </EuiPanel>
      );
    });

    return map;
  }, [
    expandedRows,
    requestCounts,
    metricsLoading,
    metricsError,
    environment,
    serviceName,
    timeRange,
    prometheusConnectionId,
    chartStepWindow,
    onTimeRangeChange,
  ]);

  if (error) {
    return (
      <ApmErrorState
        title={i18n.translate('observability.apm.operations.error', {
          defaultMessage: 'Couldn’t load operations',
        })}
        error={error}
        onRetry={retryAll}
      />
    );
  }

  return (
    <div data-test-subj="serviceOperations">
      <EuiSpacer size="m" />

      {/* Search bar and latency selector - at top */}
      <EuiFlexGroup gutterSize="m" alignItems="center">
        <EuiFlexItem>
          <EuiFieldSearch
            placeholder={i18n.translate('observability.apm.operations.searchPlaceholder', {
              defaultMessage: 'Filter operations...',
            })}
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            isClearable
            fullWidth
            compressed
            data-test-subj="operationsSearchBar"
          />
        </EuiFlexItem>
        {hasPartialResult(opsWarnings) && (
          <EuiFlexItem grow={false}>
            <PartialResultIcon warnings={opsWarnings} />
          </EuiFlexItem>
        )}
        <EuiFlexItem grow={false}>
          <EuiSuperSelect
            options={LATENCY_OPTIONS}
            valueOfSelected={latencyPercentile}
            onChange={(value) => {
              // Reset the range: the bounds effect will not fire if the bounds round the same.
              setLatencyUserModified(false);
              setLatencyRange([latencyBounds.min, latencyBounds.max]);
              setLatencyPercentile(value as 'p99' | 'p90' | 'p50');
            }}
            compressed
            prepend="Latency"
            data-test-subj="latencyPercentileSelector"
          />
        </EuiFlexItem>
      </EuiFlexGroup>

      {/* Active filter badges */}
      {activeFilters.length > 0 && (
        <>
          <EuiSpacer size="s" />
          <ActiveFilterBadges filters={activeFilters} onClearAll={handleClearAllFilters} />
        </>
      )}

      <EuiSpacer size="m" />

      {/* Sidebar + Table layout with resizable panels */}
      <EuiResizableContainer>
        {(EuiResizablePanel, EuiResizableButton, { togglePanel }) => {
          togglePanelRef.current = togglePanel ?? null;
          return (
            <>
              <EuiResizablePanel
                id="operations-filter-sidebar"
                initialSize={15}
                minSize="10%"
                paddingSize="none"
                mode={['custom', { position: 'top' }]}
                style={{ paddingTop: '8px', paddingRight: '8px' }}
              >
                <OperationFilterSidebar
                  availabilityThresholds={AVAILABILITY_THRESHOLD_OPTIONS as unknown as string[]}
                  selectedAvailabilityThresholds={
                    selectedAvailabilityThresholds as unknown as string[]
                  }
                  onAvailabilityThresholdsChange={
                    setSelectedAvailabilityThresholds as (selected: string[]) => void
                  }
                  errorRateThresholds={ERROR_RATE_THRESHOLD_OPTIONS as unknown as string[]}
                  selectedErrorRateThresholds={selectedErrorRateThresholds as unknown as string[]}
                  onErrorRateThresholdsChange={
                    setSelectedErrorRateThresholds as (selected: string[]) => void
                  }
                  operationNames={operationNames}
                  selectedOperations={selectedOperations}
                  onOperationChange={setSelectedOperations}
                  latencyRange={latencyRange}
                  onLatencyRangeChange={onLatencyRangeChange}
                  latencyMin={latencyBounds.min}
                  latencyMax={latencyBounds.max}
                  requestsRange={requestsRange}
                  onRequestsRangeChange={onRequestsRangeChange}
                  requestsMin={requestsBounds.min}
                  requestsMax={requestsBounds.max}
                  renderMode="embedded"
                  onTogglePanel={handleTogglePanel}
                />
              </EuiResizablePanel>

              <EuiResizableButton />

              <EuiResizablePanel
                initialSize={85}
                minSize="50%"
                paddingSize="none"
                scrollable={false}
                style={{ padding: '8px 0px 0px 8px' }}
              >
                <SlowLoadingBanner isLoading={isLoading} onRetry={retryAll} />
                <OperationsTablePanel
                  filteredOperations={filteredOperations}
                  columns={columns}
                  isLoading={isLoading}
                  itemIdToExpandedRowMap={itemIdToExpandedRowMap}
                  noDataMessage={i18n.translate('observability.apm.operations.noData', {
                    defaultMessage:
                      'No operations found for this service in the selected time range.',
                  })}
                  noFilteredDataMessage={i18n.translate(
                    'observability.apm.operations.noFilteredData',
                    {
                      defaultMessage:
                        'No operations match the current filters. Try adjusting your filter criteria.',
                    }
                  )}
                  operationsCount={operations.length}
                  pageIndex={pageIndex}
                  pageSize={pageSize}
                  onTableChange={onTableChange}
                />
              </EuiResizablePanel>
            </>
          );
        }}
      </EuiResizableContainer>

      {/* Correlations flyout for viewing spans/logs filtered by operation */}
      {flyoutState.isOpen && flyoutState.operationName && (
        <ServiceCorrelationsFlyout
          serviceName={serviceName}
          environment={environment}
          timeRange={timeRange}
          initialTab={flyoutState.initialTab}
          onClose={closeFlyout}
          operationFilter={flyoutState.operationName}
        />
      )}
    </div>
  );
};
