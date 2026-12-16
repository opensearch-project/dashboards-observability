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
  EuiToolTip,
  EuiText,
  EuiFieldSearch,
  EuiSuperSelect,
  EuiIcon,
  EuiResizableContainer,
  EuiLink,
} from '@elastic/eui';
import { i18n } from '@osd/i18n';
import { hasPartialResult, PartialResultIcon } from '../../../common/query_warnings';
import { TimeRange, GroupedDependency } from '../../common/types/service_details_types';
import { PromQLLineChart } from '../../shared/components/promql_line_chart';
import { navigateToServiceDetails } from '../../shared/utils/navigation_utils';
import { isDependencyPlaceholder } from '../../shared/utils/platform_utils';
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
  getQueryDependencyRequestsOverTime,
  getQueryDependencyFaultsAndErrorsOverTime,
  getQueryDependencyLatencyPercentilesOverTime,
} from '../../query_services/query_requests/promql_queries';
import { useDependencies } from '../../shared/hooks/use_dependencies';
import { useDependencyMetrics } from '../../shared/hooks/use_dependency_metrics';
import { useControlledPagination } from '../../shared/hooks/use_controlled_pagination';
import { parseTimeRange } from '../../shared/utils/time_utils';
import { useChartStepWindow } from '../../shared/hooks/use_chart_step_window';
import { DependencyFilterSidebar } from '../../shared/components/dependency_filter_sidebar';
import { ActiveFilterBadges, FilterBadge } from '../../shared/components/active_filter_badges';
import { formatCount, formatLatency } from '../../common/format_utils';
import { useDebouncedValue } from '../../shared/hooks/use_debounced_value';
import {
  FAULT_ERROR_SERIES_COLORS,
  METRIC_LABELS,
  METRIC_TOOLTIPS,
} from '../../common/metric_definitions';
import { ApmErrorState } from '../../shared/components/apm_error_state';
import { ExpandedRowEmpty, SlowLoadingBanner } from '../../shared/components/loading_states';

// Latency percentile options for EuiSuperSelect
const LATENCY_OPTIONS = [
  { value: 'p99', inputDisplay: 'P99' },
  { value: 'p90', inputDisplay: 'P90' },
  { value: 'p50', inputDisplay: 'P50' },
];

// Tooltip content for column headers
const tableTooltips = {
  latency: i18n.translate('observability.apm.dependencies.tooltip.latency', {
    defaultMessage: 'Response time at the selected percentile over the time range',
  }),
  requests: i18n.translate('observability.apm.dependencies.tooltip.requests', {
    defaultMessage: 'Total number of requests in the selected time range',
  }),
  faultRate: METRIC_TOOLTIPS.faultRate,
  errorRate: METRIC_TOOLTIPS.errorRate,
  availability: METRIC_TOOLTIPS.availability,
};

// Module-level React.memo component for the dependencies table panel.
// EuiResizableContainer triggers a rerender for every mouseover action.
// Memoizing prevents the table from re-rendering and losing pagination state.
interface DependenciesTablePanelProps {
  filteredDependencies: GroupedDependency[];
  columns: Array<EuiBasicTableColumn<GroupedDependency>>;
  isLoading: boolean;
  itemIdToExpandedRowMap: Record<string, React.ReactNode>;
  noDataMessage: string;
  noFilteredDataMessage: string;
  dependenciesCount: number;
  pageIndex: number;
  pageSize: number;
  onTableChange: (criteria: Criteria<GroupedDependency>) => void;
}

const DependenciesTablePanelUI: React.FC<DependenciesTablePanelProps> = ({
  filteredDependencies,
  columns,
  isLoading,
  itemIdToExpandedRowMap,
  noDataMessage,
  noFilteredDataMessage,
  dependenciesCount,
  pageIndex,
  pageSize,
  onTableChange,
}) => (
  <EuiPanel>
    {!isLoading && filteredDependencies.length === 0 ? (
      <EuiText color="subdued" textAlign="center">
        <p>{dependenciesCount === 0 ? noDataMessage : noFilteredDataMessage}</p>
      </EuiText>
    ) : (
      // Switching percentile rebuilds the items array (new reference). Keying the table on it
      // would remount and reload the row charts; leaving pagination uncontrolled would reset
      // pageIndex to 0. So the table is not keyed and pagination is controlled.
      <EuiInMemoryTable
        items={filteredDependencies}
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
        itemId={(item: GroupedDependency) => `${item.serviceName}:${item.remoteOperation}`}
        isExpandable={true}
        itemIdToExpandedRowMap={itemIdToExpandedRowMap}
        tableLayout="fixed"
      />
    )}
  </EuiPanel>
);

const DependenciesTablePanel = React.memo(DependenciesTablePanelUI);

export interface ServiceDependenciesProps {
  serviceName: string;
  environment?: string;
  timeRange: TimeRange;
  prometheusConnectionId: string;
  serviceMapDataset: string;
  refreshTrigger?: number;
  /** Brush selection on any inline chart zooms the whole page range. */
  onTimeRangeChange?: (from: string, to: string) => void;
}

/**
 * ServiceDependencies - Dependencies tab for service details
 *
 * Layout:
 * - Filter sidebar (left)
 * - Dependencies table (right) with expandable rows
 *
 * Table columns:
 * | Expand | Dependency Service | Remote Operation | Service Operation(s) | Latency | Requests | Error Rate | Availability |
 *
 * Expanded row content:
 * - 3 charts side-by-side: Requests & Availability, Faults & Errors, Latency Percentiles
 */
export const ServiceDependencies: React.FC<ServiceDependenciesProps> = ({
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

  // Helper to parse URL params from hash
  const getUrlParams = () => {
    const hash = window.location.hash;
    const hashQueryIndex = hash.indexOf('?');
    if (hashQueryIndex >= 0) {
      return new URLSearchParams(hash.substring(hashQueryIndex + 1));
    }
    return new URLSearchParams();
  };

  // Filter sidebar state - initialized from URL params
  const [selectedDependencies, setSelectedDependencies] = useState<string[]>(() => {
    const params = getUrlParams();
    const dep = params.get('dependency');
    return dep ? [dep] : [];
  });
  const [selectedServiceOperations, setSelectedServiceOperations] = useState<string[]>(() => {
    const params = getUrlParams();
    const op = params.get('operation');
    return op ? [op] : [];
  });
  const [selectedRemoteOperations, setSelectedRemoteOperations] = useState<string[]>([]);

  // Listen for URL hash changes and update filter state
  useEffect(() => {
    const handleHashChange = () => {
      const params = getUrlParams();
      const dep = params.get('dependency');
      const op = params.get('operation');

      if (dep) {
        setSelectedDependencies([dep]);
      }
      if (op) {
        setSelectedServiceOperations([op]);
      }
    };

    window.addEventListener('hashchange', handleHashChange);
    return () => window.removeEventListener('hashchange', handleHashChange);
  }, []);

  // EuiResizableContainer togglePanel ref — captured inside render-prop, never passed as a prop
  const togglePanelRef = useRef<((id: string, options: { direction: string }) => void) | null>(
    null
  );
  const handleTogglePanel = useCallback(() => {
    togglePanelRef.current?.('dependencies-filter-sidebar', { direction: 'left' });
  }, []);

  // Threshold filter states (using semantic enum keys)
  const [selectedAvailabilityThresholds, setSelectedAvailabilityThresholds] = useState<
    AvailabilityThreshold[]
  >([]);
  const [selectedErrorRateThresholds, setSelectedErrorRateThresholds] = useState<
    ErrorRateThreshold[]
  >([]);

  // Search and latency selector state
  const [searchQuery, setSearchQuery] = useState('');
  const debouncedSearchQuery = useDebouncedValue(searchQuery, 150);
  const [latencyPercentile, setLatencyPercentile] = useState<'p99' | 'p90' | 'p50'>('p99');

  // Range filter states
  const [latencyRange, setLatencyRange] = useState<[number, number]>([0, 0]);
  const [requestsRange, setRequestsRange] = useState<[number, number]>([0, 0]);
  // Track whether the user has explicitly interacted with range filters.
  // Use as state, so the memos that read them re-run when a flag flips.
  const [latencyUserModified, setLatencyUserModified] = useState(false);
  const [requestsUserModified, setRequestsUserModified] = useState(false);

  // Parse time range
  const parsedTimeRange = useMemo(() => {
    try {
      return parseTimeRange(timeRange);
    } catch (e) {
      console.error('[ServiceDependencies] Failed to parse time range:', e);
      return {
        startTime: new Date(Date.now() - 3600000),
        endTime: new Date(),
      };
    }
    // Recalculate when refreshTrigger changes so relative ranges advance to `now`
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [timeRange, refreshTrigger]);

  // Fetch dependencies list from PPL
  const {
    groupedData: dependenciesData,
    isLoading: depsLoading,
    error: depsError,
    warnings: depsWarnings,
    refetch: refetchDependencies,
  } = useDependencies({
    serviceName,
    environment,
    startTime: parsedTimeRange.startTime,
    endTime: parsedTimeRange.endTime,
    refreshTrigger,
  });

  // Fetch Prometheus metrics for dependencies
  const {
    metrics: dependencyMetrics,
    isLoading: metricsLoading,
    error: metricsError,
    refetch: refetchMetrics,
  } = useDependencyMetrics({
    dependencies: dependenciesData || [],
    serviceName,
    environment: environment || 'generic:default',
    startTime: parsedTimeRange.startTime,
    endTime: parsedTimeRange.endTime,
    prometheusConnectionId,
    refreshTrigger,
  });

  // Retry both the dependency list and the metrics queries; refetching the list alone leaves
  // slow metrics untouched.
  const retryAll = useCallback(() => {
    refetchDependencies();
    refetchMetrics();
  }, [refetchDependencies, refetchMetrics]);

  // Merge dependencies with metrics
  const dependencies: GroupedDependency[] = useMemo(() => {
    if (!dependenciesData) return [];
    return dependenciesData.map((dep) => {
      const key = `${dep.serviceName}:${dep.remoteOperation}`;
      const metrics = dependencyMetrics.get(key);
      return {
        ...dep,
        requestCount: metrics?.requestCount ?? 0, // Use Prometheus request count
        p50Duration: metrics?.p50Duration,
        p90Duration: metrics?.p90Duration,
        p99Duration: metrics?.p99Duration,
        faultRate: metrics?.faultRate,
        errorRate: metrics?.errorRate,
        availability: metrics?.availability,
      };
    });
  }, [dependenciesData, dependencyMetrics]);

  // Extract unique values for filter sidebar
  const dependencyNames = useMemo(() => {
    const names = new Set(dependencies.map((dep) => dep.serviceName));
    return Array.from(names).sort();
  }, [dependencies]);

  const remoteOperations = useMemo(() => {
    const ops = new Set(dependencies.map((dep) => dep.remoteOperation).filter(Boolean));
    return Array.from(ops).sort();
  }, [dependencies]);

  const serviceOperations = useMemo(() => {
    const ops = new Set<string>();
    dependencies.forEach((dep) => {
      if (dep.serviceOperations) {
        dep.serviceOperations.forEach((op) => ops.add(op));
      }
    });
    return Array.from(ops).sort();
  }, [dependencies]);

  // Step 1: Apply text/category filters (before metric filters)
  // These are used to compute dynamic bounds for sliders
  const textFilteredDependencies = useMemo(() => {
    return dependencies.filter((dep) => {
      // Search filter - matches serviceName, remoteOperation, and serviceOperations
      // Using debounced value for performance with large datasets
      if (debouncedSearchQuery) {
        const searchLower = debouncedSearchQuery.toLowerCase();
        const matchesServiceName = dep.serviceName.toLowerCase().includes(searchLower);
        const matchesRemoteOp = dep.remoteOperation?.toLowerCase().includes(searchLower);
        const matchesServiceOps = dep.serviceOperations?.some((op) =>
          op.toLowerCase().includes(searchLower)
        );
        if (!matchesServiceName && !matchesRemoteOp && !matchesServiceOps) {
          return false;
        }
      }

      // Dependency name filter
      if (selectedDependencies.length > 0 && !selectedDependencies.includes(dep.serviceName)) {
        return false;
      }

      // Remote operation filter
      if (
        selectedRemoteOperations.length > 0 &&
        !selectedRemoteOperations.includes(dep.remoteOperation)
      ) {
        return false;
      }

      // Service operations filter (dependency must have at least one matching service operation)
      if (selectedServiceOperations.length > 0) {
        if (
          !dep.serviceOperations ||
          !dep.serviceOperations.some((op) => selectedServiceOperations.includes(op))
        ) {
          return false;
        }
      }

      // Availability threshold filter (OR logic)
      if (selectedAvailabilityThresholds.length > 0) {
        if (dep.availability === undefined) return false;
        const matchesAny = selectedAvailabilityThresholds.some((threshold) =>
          matchesAvailabilityThreshold(dep.availability!, threshold)
        );
        if (!matchesAny) return false;
      }

      // Error rate threshold filter (OR logic)
      if (selectedErrorRateThresholds.length > 0) {
        if (dep.errorRate === undefined) return false;
        const matchesAny = selectedErrorRateThresholds.some((threshold) =>
          matchesErrorRateThreshold(dep.errorRate!, threshold)
        );
        if (!matchesAny) return false;
      }

      return true;
    });
  }, [
    dependencies,
    debouncedSearchQuery,
    selectedDependencies,
    selectedRemoteOperations,
    selectedServiceOperations,
    selectedAvailabilityThresholds,
    selectedErrorRateThresholds,
  ]);

  // Step 2: Calculate min/max bounds from text-filtered data
  // Use the selected percentile's duration for bounds calculation
  const latencyBounds = useMemo(() => {
    if (textFilteredDependencies.length === 0) return { min: 0, max: 10000 };
    const latencies = textFilteredDependencies
      .map((dep) => {
        if (latencyPercentile === 'p99') return dep.p99Duration;
        if (latencyPercentile === 'p90') return dep.p90Duration;
        return dep.p50Duration;
      })
      .filter((v): v is number => v !== undefined);
    if (latencies.length === 0) return { min: 0, max: 10000 };
    const min = Math.floor(Math.min(...latencies));
    const max = Math.ceil(Math.max(...latencies)) || 10000;
    return { min, max: Math.max(max, min + 1) };
  }, [textFilteredDependencies, latencyPercentile]);

  const requestsBounds = useMemo(() => {
    if (textFilteredDependencies.length === 0) return { min: 0, max: 100000 };
    const requests = textFilteredDependencies.map((dep) => dep.requestCount ?? 0);
    const min = Math.floor(Math.min(...requests));
    const max = Math.ceil(Math.max(...requests)) || 100000;
    return { min, max: Math.max(max, min + 1) };
  }, [textFilteredDependencies]);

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

  // Cleanup expanded rows when dependencies list changes to remove stale entries
  useEffect(() => {
    if (dependencies.length === 0) return;
    const currentKeys = new Set(
      dependencies.map((dep) => `${dep.serviceName}:${dep.remoteOperation}`)
    );
    setExpandedRows((prev) => {
      const cleaned = new Set([...prev].filter((key) => currentKeys.has(key)));
      return cleaned.size === prev.size ? prev : cleaned;
    });
  }, [dependencies]);

  // Step 4: Apply metric filters (latency, requests ranges) on top of text-filtered data
  const filteredDependencies = useMemo(() => {
    return textFilteredDependencies.filter((dep) => {
      // Latency range filter (only if range has been adjusted)
      const isLatencyFilterActive =
        // Gating on latencyUserModified avoids a false positive after a percentile switch
        latencyUserModified &&
        (latencyRange[0] > latencyBounds.min || latencyRange[1] < latencyBounds.max);
      if (isLatencyFilterActive) {
        // Use the selected percentile's duration for filtering
        const depLatency =
          latencyPercentile === 'p99'
            ? dep.p99Duration
            : latencyPercentile === 'p90'
              ? dep.p90Duration
              : dep.p50Duration;
        if (
          depLatency === undefined ||
          depLatency < latencyRange[0] ||
          depLatency > latencyRange[1]
        ) {
          return false;
        }
      }

      // Requests range filter (only if range has been adjusted)
      const isRequestsFilterActive =
        requestsUserModified &&
        (requestsRange[0] > requestsBounds.min || requestsRange[1] < requestsBounds.max);
      if (isRequestsFilterActive) {
        const depRequestCount = dep.requestCount ?? 0;
        if (depRequestCount < requestsRange[0] || depRequestCount > requestsRange[1]) {
          return false;
        }
      }

      return true;
    });
  }, [
    textFilteredDependencies,
    latencyUserModified,
    requestsUserModified,
    latencyRange,
    requestsRange,
    latencyBounds,
    requestsBounds,
    latencyPercentile,
  ]);

  // Controlled pagination (clamped against the current row count). Declared after
  // filteredDependencies because the hook needs the row count to clamp.
  const { pageIndex, pageSize, onTableChange, resetPage } =
    useControlledPagination<GroupedDependency>(filteredDependencies.length);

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
    selectedDependencies,
    selectedServiceOperations,
    selectedRemoteOperations,
    selectedAvailabilityThresholds,
    selectedErrorRateThresholds,
    resetPage,
  ]);

  const isLoading = depsLoading || metricsLoading;
  const error = depsError;

  // Build active filter badges from current filter state
  const activeFilters: FilterBadge[] = useMemo(() => {
    const badges: FilterBadge[] = [];

    // Dependencies filter badge
    if (selectedDependencies.length > 0) {
      badges.push({
        key: 'dependencies',
        category: i18n.translate('observability.apm.dependencies.filterCategory.dependency', {
          defaultMessage: 'Dependency',
        }),
        values: selectedDependencies,
        onRemove: () => setSelectedDependencies([]),
      });
    }

    // Service operations filter badge
    if (selectedServiceOperations.length > 0) {
      badges.push({
        key: 'serviceOperations',
        category: i18n.translate('observability.apm.dependencies.filterCategory.serviceOp', {
          defaultMessage: 'Service op',
        }),
        values: selectedServiceOperations,
        onRemove: () => setSelectedServiceOperations([]),
      });
    }

    // Remote operations filter badge
    if (selectedRemoteOperations.length > 0) {
      badges.push({
        key: 'remoteOperations',
        category: i18n.translate('observability.apm.dependencies.filterCategory.remoteOp', {
          defaultMessage: 'Remote op',
        }),
        values: selectedRemoteOperations,
        onRemove: () => setSelectedRemoteOperations([]),
      });
    }

    // Availability threshold badges (display labels from THRESHOLD_LABELS)
    if (selectedAvailabilityThresholds.length > 0) {
      badges.push({
        key: 'availability',
        category: i18n.translate('observability.apm.dependencies.filterCategory.availability', {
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
        category: i18n.translate('observability.apm.dependencies.filterCategory.errorRate', {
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
        category: i18n.translate('observability.apm.dependencies.filterCategory.latency', {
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
        category: i18n.translate('observability.apm.dependencies.filterCategory.requests', {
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
    selectedDependencies,
    selectedServiceOperations,
    selectedRemoteOperations,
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
    setSelectedDependencies([]);
    setSelectedServiceOperations([]);
    setSelectedRemoteOperations([]);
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
      filteredDependencies.length === 0 ||
      isLoading ||
      dependencyMetrics.size === 0
    ) {
      return;
    }

    // Find item with minimum availability (matches table sort: availability asc)
    const lowestAvailItem = filteredDependencies.reduce((min, curr) => {
      const minAvail = min.availability ?? Infinity;
      const currAvail = curr.availability ?? Infinity;
      return currAvail < minAvail ? curr : min;
    });

    const compositeKey = `${lowestAvailItem.serviceName}:${lowestAvailItem.remoteOperation}`;
    setExpandedRows(new Set([compositeKey]));
    hasAutoExpandedRef.current = true;
  }, [filteredDependencies, isLoading, dependencyMetrics]);

  // Toggle expand/collapse for a row
  const toggleRowExpand = useCallback((compositeKey: string) => {
    setExpandedRows((current) => {
      const newSet = new Set(current);
      if (newSet.has(compositeKey)) {
        newSet.delete(compositeKey);
      } else {
        newSet.add(compositeKey);
      }
      return newSet;
    });
  }, []);

  // Note: rate values from PromQL are already in percentage (0-100) format
  const formatRate = (rate: number | undefined): React.ReactNode => {
    if (rate === undefined || isNaN(rate)) return '-';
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
  const formatAvailability = (avail: number | undefined): React.ReactNode => {
    if (avail === undefined || isNaN(avail)) return '-';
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
  const columns: Array<EuiBasicTableColumn<GroupedDependency>> = useMemo(
    () => [
      {
        name: '',
        width: '40px',
        render: (dependency: GroupedDependency) => {
          const compositeKey = `${dependency.serviceName}:${dependency.remoteOperation}`;
          return (
            <EuiButtonIcon
              onClick={() => toggleRowExpand(compositeKey)}
              iconType={expandedRowsRef.current.has(compositeKey) ? 'arrowDown' : 'arrowRight'}
              aria-label={expandedRowsRef.current.has(compositeKey) ? 'Collapse' : 'Expand'}
            />
          );
        },
      },
      {
        field: 'serviceName',
        name: i18n.translate('observability.apm.dependencies.dependencyService', {
          defaultMessage: 'Dependency service',
        }),
        sortable: true,
        width: '15%',
        truncateText: true,
        // Opens the dependency's own page, keeping the time range, so an investigation can
        // follow the slow or failing call downstream. A placeholder (an unresolved remote
        // service) has no page, so it stays plain text.
        render: (name: string, row: GroupedDependency) =>
          isDependencyPlaceholder(name, row.type) ? (
            <strong data-test-subj={`dependencyServiceName-${name}`}>{name}</strong>
          ) : (
            <EuiLink
              onClick={() =>
                navigateToServiceDetails(name, row.environment, { timeRange, nodeType: row.type })
              }
              data-test-subj={`dependencyServiceLink-${name}`}
            >
              <strong>{name}</strong>
            </EuiLink>
          ),
      },
      {
        field: 'remoteOperation',
        name: i18n.translate('observability.apm.dependencies.remoteOp', {
          defaultMessage: 'Remote operation',
        }),
        sortable: true,
        width: '14%',
        truncateText: true,
        render: (operation: string) => operation || '-',
      },
      {
        field: 'serviceOperations',
        name: i18n.translate('observability.apm.dependencies.serviceOps', {
          defaultMessage: 'Service operation(s)',
        }),
        sortable: false,
        width: '12%',
        truncateText: true,
        render: (operations: string[]) => {
          if (!operations || operations.length === 0) return '-';
          const sortedOps = [...operations].sort();
          const displayText = sortedOps.join(', ');
          return (
            <EuiToolTip content={displayText}>
              <span>{displayText}</span>
            </EuiToolTip>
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
              {i18n.translate('observability.apm.dependencies.latency', {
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
        width: '11%',
        render: formatLatency,
      },
      {
        field: 'requestCount',
        name: (
          <EuiFlexGroup gutterSize="xs" alignItems="center" responsive={false}>
            <EuiFlexItem grow={false}>
              {i18n.translate('observability.apm.dependencies.requests', {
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
        width: '9%',
        render: (count: number | undefined) => formatCount(count ?? 0),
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
        width: '12%',
        sortable: true,
        render: formatRate,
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
        width: '12%',
        render: formatRate,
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
        width: '11%',
        render: formatAvailability,
      },
    ],
    [toggleRowExpand, latencyPercentile, timeRange]
  );

  // Create expanded row content
  const itemIdToExpandedRowMap = useMemo(() => {
    const map: Record<string, React.ReactNode> = {};

    expandedRows.forEach((compositeKey) => {
      const dependency = dependencies.find(
        (dep) => `${dep.serviceName}:${dep.remoteOperation}` === compositeKey
      );
      if (dependency && !metricsLoading && !metricsError && dependency.requestCount === 0) {
        map[compositeKey] = (
          <EuiPanel color="subdued" paddingSize="m">
            <ExpandedRowEmpty
              subject={i18n.translate('observability.apm.dependencies.emptyRowSubject', {
                defaultMessage: 'dependency',
              })}
            />
          </EuiPanel>
        );
      } else if (dependency) {
        map[compositeKey] = (
          <EuiPanel color="subdued" paddingSize="m">
            <EuiSpacer size="s" />
            <EuiFlexGroup gutterSize="m">
              <EuiFlexItem>
                <PromQLLineChart
                  title="Requests"
                  promqlQuery={getQueryDependencyRequestsOverTime(
                    environment,
                    serviceName,
                    dependency.serviceName,
                    dependency.remoteOperation,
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
                  title={i18n.translate('observability.apm.dependencies.faultsAndErrorsChart', {
                    defaultMessage: 'Server error rate and client error rate',
                  })}
                  seriesColorByName={FAULT_ERROR_SERIES_COLORS}
                  promqlQuery={getQueryDependencyFaultsAndErrorsOverTime(
                    environment,
                    serviceName,
                    dependency.serviceName,
                    dependency.remoteOperation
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
                  promqlQuery={getQueryDependencyLatencyPercentilesOverTime(
                    environment,
                    serviceName,
                    dependency.serviceName,
                    dependency.remoteOperation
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
      }
    });

    return map;
  }, [
    expandedRows,
    dependencies,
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
        title={i18n.translate('observability.apm.dependencies.error', {
          defaultMessage: 'Couldn’t load dependencies',
        })}
        error={error}
        onRetry={retryAll}
      />
    );
  }

  return (
    <div data-test-subj="serviceDependencies">
      <EuiSpacer size="m" />

      {/* Search bar and latency selector - at top under tabs */}
      <EuiFlexGroup gutterSize="m" alignItems="center">
        <EuiFlexItem>
          <EuiFieldSearch
            placeholder={i18n.translate('observability.apm.dependencies.searchPlaceholder', {
              defaultMessage: 'Filter dependencies...',
            })}
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            isClearable
            fullWidth
            compressed
          />
        </EuiFlexItem>
        {hasPartialResult(depsWarnings) && (
          <EuiFlexItem grow={false}>
            <PartialResultIcon warnings={depsWarnings} />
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
            data-test-subj="dependencyLatencyPercentileSelector"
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
                id="dependencies-filter-sidebar"
                initialSize={15}
                minSize="10%"
                paddingSize="none"
                mode={['custom', { position: 'top' }]}
                style={{ paddingTop: '8px', paddingRight: '8px' }}
              >
                <DependencyFilterSidebar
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
                  dependencyNames={dependencyNames}
                  selectedDependencies={selectedDependencies}
                  onDependencyChange={setSelectedDependencies}
                  serviceOperations={serviceOperations}
                  selectedServiceOperations={selectedServiceOperations}
                  onServiceOperationChange={setSelectedServiceOperations}
                  remoteOperations={remoteOperations}
                  selectedRemoteOperations={selectedRemoteOperations}
                  onRemoteOperationChange={setSelectedRemoteOperations}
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
                <DependenciesTablePanel
                  filteredDependencies={filteredDependencies}
                  columns={columns}
                  isLoading={isLoading}
                  itemIdToExpandedRowMap={itemIdToExpandedRowMap}
                  noDataMessage={i18n.translate('observability.apm.dependencies.noData', {
                    defaultMessage:
                      'No dependencies found for this service in the selected time range.',
                  })}
                  noFilteredDataMessage={i18n.translate(
                    'observability.apm.dependencies.noFilteredData',
                    {
                      defaultMessage:
                        'No dependencies match the current filters. Try adjusting your filter criteria.',
                    }
                  )}
                  dependenciesCount={dependencies.length}
                  pageIndex={pageIndex}
                  pageSize={pageSize}
                  onTableChange={onTableChange}
                />
              </EuiResizablePanel>
            </>
          );
        }}
      </EuiResizableContainer>
    </div>
  );
};
