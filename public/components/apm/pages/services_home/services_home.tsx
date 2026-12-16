/*
 * Copyright OpenSearch Contributors
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useState, useCallback, useMemo, useEffect, useRef } from 'react';
import {
  EuiPage,
  EuiPageBody,
  EuiPageContent,
  EuiPageContentBody,
  EuiInMemoryTable,
  EuiBasicTableColumn,
  EuiSpacer,
  EuiCallOut,
  EuiFlexGroup,
  EuiFlexItem,
  EuiLoadingSpinner,
  EuiLink,
  EuiPanel,
  EuiButtonIcon,
  EuiButtonGroup,
  EuiToolTip,
  EuiCheckboxGroup,
  EuiAccordion,
  EuiFieldSearch,
  EuiText,
  EuiHorizontalRule,
  EuiIcon,
  EuiResizableContainer,
  Criteria,
} from '@elastic/eui';
import get from 'lodash/get';
import { PartialResultIcon, QueryWarning } from '../../../common/query_warnings';
import { ChromeBreadcrumb } from '../../../../../../../src/core/public';
import { useServices } from '../../shared/hooks/use_services';
import { useServicesRedMetrics, serviceNodeKey } from '../../shared/hooks/use_services_red_metrics';
import { useControlledPagination } from '../../shared/hooks/use_controlled_pagination';
import { buildScopeFilters, PageScope } from '../../shared/utils/scope_filters';
import { useApmConfig } from '../../config/apm_config_context';
import { SloApiClient } from '../slos/slo_api_client';
import {
  SloHealthCell,
  SloHealthPanel,
  SLO_HEALTH_COLUMN_HEADER,
  SLO_HEALTH_COLUMN_HEADER_TIP,
  SLO_HEALTH_COLUMN_WIDTH,
} from './slo_health_panel';
import {
  SloHealthAccessError,
  SloHealthBucket,
  toSloHealthAccessError,
  useServiceSloHealth,
} from '../slos/slo_health_summary';
import { coreRefs } from '../../../../framework/core_refs';
import { ApmPageHeader } from '../../shared/components/apm_page_header';
import { EmptyState } from '../../shared/components/empty_state';
import { ServiceNodeIcon } from '../../shared/components/service_node_icon';
import { MetricSparkline } from '../../shared/components/metric_sparkline';
import { TopServicesByFaultRate } from '../../shared/components/fault_widgets/top_services_by_fault_rate';
import { TopDependenciesByFaultRate } from '../../shared/components/fault_widgets/top_dependencies_by_fault_rate';
import { TimeRange, ServiceTableItem } from '../../common/types/service_types';
import { parseTimeRange } from '../../shared/utils/time_utils';
import { usePersistentTimeRange } from '../../shared/hooks/use_persistent_time_range';
import {
  navigateToServiceMap,
  navigateToServiceDetails,
} from '../../shared/utils/navigation_utils';
import { ServiceCorrelationsFlyout } from '../../shared/components/service_correlations_flyout';
import {
  LatencyRangeFilter,
  ThroughputRangeFilter,
  FailureRateThresholdFilter,
  ErrorRateThreshold,
  matchesErrorRateThreshold,
  THRESHOLD_LABELS,
} from '../../shared/components/filters';
import { ActiveFilterBadges, FilterBadge } from '../../shared/components/active_filter_badges';
import { getEnvironmentLabel, APM_CONSTANTS } from '../../common/constants';
import {
  isDependencyType,
  getNodeTypeLabel,
  normalizeNodeType,
  NODE_TYPES,
} from '../../shared/utils/platform_utils';
import { servicesI18nTexts as i18nTexts } from './services_home_i18n';
import { formatThroughput } from '../../common/format_utils';
import { TruncatedLabel } from '../../../common/truncated_label';
import '../../shared/styles/apm_common.scss';
import { ApmErrorState } from '../../shared/components/apm_error_state';
import { SlowLoadingBanner } from '../../shared/components/loading_states';

const toMetricsNode = (s: ServiceTableItem) => ({
  serviceName: s.serviceName,
  environment: s.environment,
  type: s.type,
});

// Sort value for a metric that may be unavailable (its query failed): below every real value.
const UNAVAILABLE_SORT_VALUE = -1;

/** Initial node-type filter: services only (see selectedTypes). */
const DEFAULT_TYPE_FILTER: Record<string, boolean> = { service: true };

const LATENCY_PERCENTILE_OPTIONS = [
  { id: 'p99', label: 'P99' },
  { id: 'p90', label: 'P90' },
  { id: 'p50', label: 'P50' },
];

// Module-level React.memo component for the services table panel (right side).
// EuiResizableContainer triggers a rerender for every mouseover action.
// Memoizing prevents the table from re-rendering and losing pagination state.
interface ServicesTablePanelProps {
  timeRange: TimeRange;
  displayedServices: ServiceTableItem[];
  columns: Array<EuiBasicTableColumn<ServiceTableItem>>;
  isTableLoading: boolean;
  /** Retry from the still-loading / timeout banner. */
  onRetryLoading?: () => void;
  onTableChange: (criteria: Criteria<ServiceTableItem>) => void;
  // Controlled pagination + sort, so the metrics hook's visible-page slice
  // stays in step with what the table renders (and page clamps on filter).
  pageIndex: number;
  pageSize: number;
  sortField: string;
  sortDirection: 'asc' | 'desc';
  refreshTrigger: number;
  /** The page's filtered scope, so the fault-rate widgets rank within it. */
  pageScope: PageScope;
  /** False while the service list for the time range is loading. */
  scopeReady: boolean;
  /** A metrics query failed: affected cells show "-". */
  metricsFailed: boolean;
  /** The filter was too broad to narrow the metrics queries. */
  scopeFellBack: boolean;
  /** The service list is partial (connection page cap reached, or a later page failed). */
  catalogTruncated?: boolean;
  /** Partial-result warnings of the queries behind the service list. */
  warnings?: QueryWarning[];
  latencyPercentile: string;
  setLatencyPercentile: (v: 'p99' | 'p90' | 'p50') => void;
  onServiceClick?: (
    serviceName: string,
    environment: string,
    language?: string,
    timeRange?: TimeRange,
    nodeType?: string
  ) => void;
  sloAggregate: SloHealthBucket;
  sloBySvc: Map<string, SloHealthBucket>;
  sloAllServices: string[];
  sloIsLoading: boolean;
  sloError: SloHealthAccessError | undefined;
  sloRefetch: () => void;
  /** Prometheus datasource id used by SLO-rule queries. Empty string disables the sparkline. */
  sloDatasourceId: string;
  /** Feature flag — when false the SLO health panel is omitted entirely. */
  sloFeatureEnabled: boolean;
}

/**
 * Shape of the per-row SLO accessor. Returning a fresh object is OK — the
 * cell is `React.memo`-wrapped and compares by `serviceName` + `isLoading` +
 * `error` + `bucket` identity (`bucket` identity is stable as long as `bySvc`
 * is).
 */
interface SloHealthAccessorResult {
  bucket: SloHealthBucket | undefined;
  isLoading: boolean;
  error: SloHealthAccessError | undefined;
}

const ServicesTablePanelUI: React.FC<ServicesTablePanelProps> = ({
  timeRange,
  displayedServices,
  columns,
  isTableLoading,
  onRetryLoading,
  onTableChange,
  pageIndex,
  pageSize,
  sortField,
  sortDirection,
  refreshTrigger,
  pageScope,
  scopeReady,
  metricsFailed,
  scopeFellBack,
  catalogTruncated,
  warnings,
  latencyPercentile,
  setLatencyPercentile,
  onServiceClick,
  sloAggregate,
  sloBySvc,
  sloAllServices,
  sloIsLoading,
  sloError,
  sloRefetch,
  sloDatasourceId,
  sloFeatureEnabled,
}) => (
  <>
    {/* Top Widgets Row */}
    <EuiFlexGroup gutterSize="s" direction="row" alignItems="stretch">
      <TopServicesByFaultRate
        timeRange={timeRange}
        onServiceClick={(serviceName, environment) => {
          if (onServiceClick) {
            onServiceClick(serviceName, environment, undefined, timeRange);
          }
        }}
        refreshTrigger={refreshTrigger}
        scope={pageScope}
        enabled={scopeReady}
      />
      <TopDependenciesByFaultRate
        timeRange={timeRange}
        refreshTrigger={refreshTrigger}
        onServiceClick={(serviceName, environment) => {
          if (onServiceClick) {
            onServiceClick(serviceName, environment, undefined, timeRange);
          }
        }}
        onDependencyClick={(sourceService, dependencyService, environment) => {
          navigateToServiceDetails(sourceService, environment, {
            tab: 'dependencies',
            dependency: dependencyService,
            timeRange,
          });
        }}
        scope={pageScope}
        enabled={scopeReady}
      />
    </EuiFlexGroup>

    <EuiSpacer size="s" />

    {/* SLO health summary — independent of the time picker on purpose.
        Suppressed when the SLO feature flag is off. */}
    {sloFeatureEnabled && (
      <SloHealthPanel
        aggregate={sloAggregate}
        bySvc={sloBySvc}
        allServices={sloAllServices}
        isLoading={sloIsLoading}
        error={sloError}
        onRetry={sloRefetch}
        prometheusConnectionId={sloDatasourceId}
        timeRange={timeRange}
      />
    )}

    {/* Services Table */}
    <EuiPanel>
      <EuiFlexGroup justifyContent="spaceBetween" alignItems="center">
        <EuiFlexItem grow={false}>
          <EuiFlexGroup gutterSize="s" alignItems="center" responsive={false}>
            <EuiFlexItem grow={false}>
              <EuiText size="m">
                <h4>Service Catalog</h4>
              </EuiText>
            </EuiFlexItem>
            <EuiFlexItem grow={false}>
              <PartialResultIcon warnings={warnings ?? []} />
            </EuiFlexItem>
          </EuiFlexGroup>
        </EuiFlexItem>
        <EuiFlexItem grow={false}>
          <EuiFlexGroup gutterSize="s" alignItems="center">
            <EuiFlexItem grow={false}>
              <EuiText size="s">
                <strong>Latency</strong>
              </EuiText>
            </EuiFlexItem>
            <EuiFlexItem grow={false}>
              <EuiButtonGroup
                legend="Select latency percentile"
                // Primary, not the default dark-gray "text" fill, matching the other toggles.
                color="primary"
                options={LATENCY_PERCENTILE_OPTIONS}
                idSelected={latencyPercentile}
                onChange={(id) => setLatencyPercentile(id as 'p99' | 'p90' | 'p50')}
                buttonSize="compressed"
              />
            </EuiFlexItem>
          </EuiFlexGroup>
        </EuiFlexItem>
      </EuiFlexGroup>
      <EuiSpacer size="s" />

      {catalogTruncated && (
        <>
          <EuiCallOut
            size="s"
            color="warning"
            iconType="alert"
            title={i18nTexts.metricsNotice.catalogPartialTitle}
            data-test-subj="servicesCatalogPartialCallout"
          >
            {i18nTexts.metricsNotice.catalogPartialBody}
          </EuiCallOut>
          <EuiSpacer size="s" />
        </>
      )}
      <SlowLoadingBanner isLoading={isTableLoading} onRetry={onRetryLoading} />
      {metricsFailed && !isTableLoading && (
        <>
          <EuiCallOut
            size="s"
            color="warning"
            iconType="alert"
            title={i18nTexts.metricsNotice.failedTitle}
            data-test-subj="servicesMetricsFailedCallout"
          >
            {i18nTexts.metricsNotice.failedBody}
          </EuiCallOut>
          <EuiSpacer size="s" />
        </>
      )}
      {scopeFellBack && (
        <>
          <EuiCallOut
            size="s"
            color="primary"
            iconType="iInCircle"
            title={i18nTexts.metricsNotice.broadFilterTitle}
            data-test-subj="servicesBroadFilterCallout"
          >
            {i18nTexts.metricsNotice.broadFilterBody}
          </EuiCallOut>
          <EuiSpacer size="s" />
        </>
      )}

      {!isTableLoading && displayedServices.length === 0 ? (
        <EmptyState
          title={i18nTexts.noMatching.title}
          body={i18nTexts.noMatching.body}
          iconType="search"
        />
      ) : (
        <EuiInMemoryTable
          items={displayedServices}
          columns={columns}
          pagination={{
            pageIndex,
            pageSize,
            pageSizeOptions: [...APM_CONSTANTS.PAGE_SIZE_OPTIONS],
          }}
          sorting={{
            sort: {
              field: sortField as keyof ServiceTableItem,
              direction: sortDirection,
            },
          }}
          loading={isTableLoading}
          onTableChange={onTableChange}
          className="apmStandardRows"
          data-test-subj="servicesTable"
        />
      )}
    </EuiPanel>
  </>
);

const ServicesTablePanel = React.memo(ServicesTablePanelUI);

export interface ServicesHomeProps {
  chrome: any;
  /** Opens the APM settings (the error state offers it when the dataset is wrong). */
  onOpenSettings?: () => void;
  parentBreadcrumb: ChromeBreadcrumb;
  onServiceClick?: (
    serviceName: string,
    environment: string,
    language?: string,
    timeRange?: TimeRange,
    nodeType?: string
  ) => void;
}

interface FlyoutState {
  serviceName: string;
  environment: string;
  language?: string;
  tab: 'spans' | 'logs';
}

/**
 * ServicesHome - Main page listing all APM services
 *
 * Shows:
 * - Filterable table of services
 * - Service name, environment
 * - Click to navigate to service details
 */
export const ServicesHome: React.FC<ServicesHomeProps> = ({
  chrome,
  parentBreadcrumb: _parentBreadcrumb,
  onServiceClick,
  onOpenSettings,
}) => {
  // Shared, persisted time range (sessionStorage) so the picker keeps the
  // user's selection instead of resetting on every navigation/reload.
  const [timeRange, setTimeRange] = usePersistentTimeRange();

  // Flyout state
  const [flyoutState, setFlyoutState] = useState<FlyoutState | null>(null);

  const [selectedEnvironments, setSelectedEnvironments] = useState<Record<string, boolean>>({});
  // Node-type filter (service / database / messaging / external). Defaults to services only:
  // large deployments have many more dependencies than services, and the whole-range
  // dependency metric queries (caller-derived, over every remote target) are the heaviest on
  // the page. Selecting a dependency type (or clearing the filter) brings them in.
  const [selectedTypes, setSelectedTypes] = useState<Record<string, boolean>>(DEFAULT_TYPE_FILTER);
  const [selectedGroupByAttributes, setSelectedGroupByAttributes] = useState<
    Record<string, Record<string, boolean>>
  >({});
  const [attributeSearchQueries, setAttributeSearchQueries] = useState<Record<string, string>>({});
  const [expandedAttributes, setExpandedAttributes] = useState<Record<string, boolean>>({});
  const [environmentSearchQuery, setEnvironmentSearchQuery] = useState('');
  const [environmentExpanded, setEnvironmentExpanded] = useState(false);
  const [refreshTrigger, setRefreshTrigger] = useState(0);
  const [searchQuery, setSearchQuery] = useState('');

  // Metric filter state
  const [latencyRange, setLatencyRange] = useState<[number, number]>([0, 0]);
  const [throughputRange, setThroughputRange] = useState<[number, number]>([0, 0]);
  const [selectedFailureRateThresholds, setSelectedFailureRateThresholds] = useState<
    ErrorRateThreshold[]
  >([]);

  // Latency percentile selector state
  const [latencyPercentile, setLatencyPercentile] = useState<'p99' | 'p90' | 'p50'>('p99');

  // Track whether the user has explicitly interacted with range filters.
  // Use as state, so the activeFilters memo re-runs when a flag flips.
  const [latencyUserModified, setLatencyUserModified] = useState(false);
  const [throughputUserModified, setThroughputUserModified] = useState(false);

  // Visible-page tracking: sparklines are fetched only for the shown rows.
  const [visibleServices, setVisibleServices] = useState<
    Array<{ serviceName: string; environment?: string; type?: string }>
  >([]);
  // Sort is mirrored so the visible-page slice matches the table's order; the
  // page index/size come from useControlledPagination (declared after
  // displayedServices, since it needs the post-filter row count to clamp).
  const [tableSortField, setTableSortField] = useState<string>('serviceName');
  const [tableSortDirection, setTableSortDirection] = useState<'asc' | 'desc'>('asc');

  // EuiResizableContainer togglePanel ref — captured inside render-prop, never passed as a prop
  const togglePanelRef = useRef<((id: string, options: { direction: string }) => void) | null>(
    null
  );
  const handleTogglePanel = useCallback(() => {
    togglePanelRef.current?.('services-filter-sidebar', { direction: 'left' });
  }, []);

  // Stabilized callbacks for sidebar to prevent re-renders through EuiResizableContainer
  const onLatencyRangeChange = useCallback((val: [number, number]) => {
    setLatencyUserModified(true);
    setLatencyRange(val);
  }, []);

  const onThroughputRangeChange = useCallback((val: [number, number]) => {
    setThroughputUserModified(true);
    setThroughputRange(val);
  }, []);

  // Set breadcrumbs
  React.useEffect(() => {
    chrome.setBreadcrumbs([
      {
        text: i18nTexts.breadcrumb,
        href: '#/services',
      },
    ]);
  }, [chrome]);

  const parsedTimeRange = useMemo(
    () => parseTimeRange(timeRange),
    // Recalculate when refreshTrigger changes so relative ranges advance to `now`
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [timeRange, refreshTrigger]
  );

  const {
    data: services,
    isLoading,
    error,
    availableGroupByAttributes,
    truncated: catalogTruncated,
    warnings: catalogWarnings,
    refetch,
  } = useServices({
    startTime: parsedTimeRange.startTime,
    endTime: parsedTimeRange.endTime,
    refreshTrigger,
  });

  // The Type column, filter and badge only appear when the data has dependency nodes.
  // Service-only data (data-prepper without dependency nodes, or with them disabled)
  // renders exactly as before, and a stale type selection is ignored.
  const hasDependencyRows = useMemo(
    () => (services || []).some((s) => isDependencyType(s.type)),
    [services]
  );
  // The known types, plus any type in the data this version has no label for.
  const typeFilterOptions = useMemo(() => {
    const extra = new Set<string>();
    (services || []).forEach((s) => {
      const t = normalizeNodeType(s.type);
      if (!NODE_TYPES.includes(t)) extra.add(t);
    });
    return [...NODE_TYPES, ...Array.from(extra).sort()];
  }, [services]);

  // --- SLO health rollup ---------------------------------------------------
  // We want the hook to fetch once per service-set change, *not* on every
  // `useServices` refresh (which fires on time-picker changes). Deriving the
  // list from a sorted-joined key means a stable memo identity as long as the
  // service names are the same.
  const apmConfig = useApmConfig();
  const sloDatasourceId = apmConfig.config?.prometheusDataSource?.name ?? '';

  const sloApiClient = useMemo(() => {
    const http = coreRefs.http;
    return http ? new SloApiClient(http) : undefined;
  }, []);

  // Stable stub so the hook's `apiClient` dep doesn't change between renders
  // when SLOs aren't configured (no http, no datasource). The hook short-
  // circuits on empty serviceNames / datasourceId, so `.list` never runs.
  const sloApiClientStub = useMemo(
    () =>
      ({
        list: () =>
          Promise.resolve({
            results: [],
            total: 0,
            pageSize: 0,
            hasMore: false,
            nextCursor: null,
            prevCursor: null,
          }),
      }) as unknown as SloApiClient,
    []
  );

  // SLOs are defined on instrumented services, so dependency rows are not offered for them
  // and do not count against the rollup's name cap.
  const serviceNamesKey = useMemo(() => {
    const names = (services || [])
      .filter((s) => !isDependencyType(s.type))
      .map((s) => s.serviceName);
    names.sort();
    return names.join('\n');
  }, [services]);

  const stableServiceNames = useMemo(
    () => (serviceNamesKey.length === 0 ? [] : serviceNamesKey.split('\n')),
    [serviceNamesKey]
  );

  // Feature flag: when `observability.slo.enabled` is false the SLO panel,
  // table column, and rollup hook all short-circuit. Mirrors the
  // `!sloApiClient || !sloDatasourceId` "not configured" path so the page
  // renders without SLO surfaces at all.
  const sloFeatureEnabled = !!coreRefs.sloEnabled;
  const sloHealthDisabled = !sloFeatureEnabled || !sloApiClient || !sloDatasourceId;
  const sloHealth = useServiceSloHealth({
    // Passing an empty array when SLOs aren't configured keeps the hook
    // side-effect-free without having to branch in the consumer components.
    serviceNames: sloHealthDisabled ? [] : stableServiceNames,
    datasourceId: sloHealthDisabled ? '' : sloDatasourceId,
    apiClient: sloApiClient ?? sloApiClientStub,
  });

  const sloHealthError: SloHealthAccessError | undefined = useMemo(
    () => toSloHealthAccessError(sloHealth.error),
    [sloHealth.error]
  );

  // Stable accessor used by the per-row cell. Only changes when the hook's
  // Map identity changes — which happens on refetch, not on every mousemove.
  const getSloHealth = useCallback(
    (serviceName: string): SloHealthAccessorResult => ({
      bucket: sloHealth.bySvc.get(serviceName),
      isLoading: sloHealth.isLoading,
      error: sloHealthError,
    }),
    [sloHealth.bySvc, sloHealth.isLoading, sloHealthError]
  );

  const handleTimeChange = useCallback(
    (newTimeRange: TimeRange) => {
      setTimeRange(newTimeRange);
    },
    [setTimeRange]
  );

  // Filtered attribute values based on search queries
  const filteredAttributeValues = useMemo(() => {
    const result: Record<string, string[]> = {};

    Object.entries(availableGroupByAttributes || {}).forEach(([attrPath, values]) => {
      const attrSearchQuery = attributeSearchQueries[attrPath] || '';
      if (!attrSearchQuery) {
        result[attrPath] = values;
      } else {
        const searchLower = attrSearchQuery.toLowerCase();
        result[attrPath] = values.filter((v) => v.toLowerCase().includes(searchLower));
      }
    });

    return result;
  }, [availableGroupByAttributes, attributeSearchQueries]);

  // Unique environment values in the services data. Filtered by exact value (not by platform
  // prefix) so e.g. `dev` and `fvt` are separate choices.
  const availableEnvironments = useMemo(() => {
    const envSet = new Set<string>();
    (services || []).forEach((service) => {
      if (service.environment) envSet.add(service.environment);
    });
    return Array.from(envSet).sort((a, b) =>
      getEnvironmentLabel(a).localeCompare(getEnvironmentLabel(b))
    );
  }, [services]);

  const filteredEnvironments = useMemo(() => {
    if (!environmentSearchQuery) return availableEnvironments;
    const searchLower = environmentSearchQuery.toLowerCase();
    return availableEnvironments.filter(
      (env) =>
        env.toLowerCase().includes(searchLower) ||
        getEnvironmentLabel(env).toLowerCase().includes(searchLower)
    );
  }, [availableEnvironments, environmentSearchQuery]);

  // Handle environment filter changes
  const onEnvironmentChange = useCallback((id: string) => {
    setSelectedEnvironments((prev) => ({
      ...prev,
      [id]: !prev[id],
    }));
  }, []);

  const handleSelectAllEnvironments = useCallback(() => {
    setSelectedEnvironments((prev) => {
      const next = { ...prev };
      filteredEnvironments.forEach((env) => {
        next[env] = true;
      });
      return next;
    });
  }, [filteredEnvironments]);

  const handleClearAllEnvironments = useCallback(() => {
    setSelectedEnvironments({});
  }, []);

  // Handle select all for a specific attribute. Merges the currently-filtered
  // values into the existing selection (rather than replacing it) so values
  // selected under a previous search term survive — matching the Environment
  // filter's handleSelectAllEnvironments semantics.
  const handleSelectAllForAttribute = useCallback(
    (attrPath: string) => {
      const allValues = filteredAttributeValues[attrPath] || [];
      setSelectedGroupByAttributes((prev) => {
        const next = { ...(prev[attrPath] || {}) };
        allValues.forEach((value) => {
          next[value] = true;
        });
        return { ...prev, [attrPath]: next };
      });
    },
    [filteredAttributeValues]
  );

  // Handle clear all for a specific attribute
  const handleClearAllForAttribute = useCallback((attrPath: string) => {
    setSelectedGroupByAttributes((prev) => ({
      ...prev,
      [attrPath]: {},
    }));
  }, []);

  // Handle search change for a specific attribute
  const handleSearchChange = useCallback((attrPath: string, searchValue: string) => {
    setAttributeSearchQueries((prev) => ({
      ...prev,
      [attrPath]: searchValue,
    }));
  }, []);

  // Apply search, environment and groupByAttributes filtering
  const fullyFilteredItems = useMemo(() => {
    let filtered = [...(services || [])];

    // Filter by search query (service name or environment)
    if (searchQuery.trim()) {
      const query = searchQuery.toLowerCase().trim();
      filtered = filtered.filter(
        (service) =>
          service.serviceName.toLowerCase().includes(query) ||
          service.environment.toLowerCase().includes(query)
      );
    }

    // Filter by environment (exact value)
    const hasSelectedEnvironments = Object.values(selectedEnvironments).some((v) => v);
    if (hasSelectedEnvironments) {
      filtered = filtered.filter((service) => selectedEnvironments[service.environment] === true);
    }

    // Filter by node type (service / database / messaging / external)
    const hasSelectedTypes = Object.values(selectedTypes).some((v) => v);
    if (hasDependencyRows && hasSelectedTypes) {
      filtered = filtered.filter((service) => {
        return selectedTypes[normalizeNodeType(service.type)] === true;
      });
    }

    // Filter by groupByAttributes
    const hasGroupByAttributeFilters = Object.keys(selectedGroupByAttributes).some((attrPath) =>
      Object.values(selectedGroupByAttributes[attrPath]).some((v) => v)
    );

    if (hasGroupByAttributeFilters) {
      filtered = filtered.filter((service) => {
        // Check if service matches any selected groupByAttribute values
        for (const [attrPath, selectedValues] of Object.entries(selectedGroupByAttributes)) {
          const hasSelectedValues = Object.entries(selectedValues).some(
            ([_val, isSelected]) => isSelected
          );
          if (!hasSelectedValues) continue;

          // Get service's value for this attribute path
          const serviceValue = get(service.groupByAttributes || {}, attrPath);

          // Check if service's value is selected
          const matches = Object.entries(selectedValues).some(
            ([val, isSelected]) => isSelected && String(serviceValue) === val
          );

          if (!matches) return false;
        }
        return true;
      });
    }

    return filtered;
  }, [
    services,
    searchQuery,
    selectedEnvironments,
    selectedTypes,
    hasDependencyRows,
    selectedGroupByAttributes,
  ]);

  // Fetch RED (Request rate, Error rate, Duration) metrics. The instant queries
  // scan the whole time range, so they are scoped to the rows the search /
  // environment / type / attribute filters leave (the metric-range filters below
  // are evaluated on these metrics). Narrowing after the full catalog has loaded
  // reuses its data with no new request.
  const catalogNodes = useMemo(() => (services || []).map(toMetricsNode), [services]);
  const scopeNodes = useMemo(() => fullyFilteredItems.map(toMetricsNode), [fullyFilteredItems]);
  // Push the environment facet down as a label matcher (short at any scale); search text and
  // attribute facets can only be expressed as a name list.
  const selectedEnvironmentList = useMemo(
    () =>
      Object.keys(selectedEnvironments)
        .filter((k) => selectedEnvironments[k])
        .sort(),
    [selectedEnvironments]
  );
  const needsNameList =
    !!searchQuery.trim() ||
    Object.values(selectedGroupByAttributes).some((vals) => Object.values(vals).some(Boolean));
  const scopeFilters = useMemo(
    () =>
      buildScopeFilters({
        catalog: catalogNodes,
        scope: scopeNodes,
        environments: selectedEnvironmentList.length ? selectedEnvironmentList : undefined,
        needsNameList,
      }),
    [catalogNodes, scopeNodes, selectedEnvironmentList, needsNameList]
  );
  const pageScope = useMemo<PageScope>(
    () => ({ filters: scopeFilters, services: scopeNodes }),
    [scopeFilters, scopeNodes]
  );
  const {
    metricsMap,
    isLoading: metricsLoading,
    isCoreLoading: coreMetricsLoading,
    isLatencyLoading: latencyLoading,
    error: metricsError,
    scopeFellBack,
    refetch: refetchMetrics,
  } = useServicesRedMetrics({
    services: catalogNodes,
    scopeServices: scopeNodes,
    scopeFilters,
    sparklineServices: visibleServices,
    startTime: parsedTimeRange.startTime,
    endTime: parsedTimeRange.endTime,
    latencyPercentile,
    // Wait for the service list of the current time range; querying with the
    // previous range's list would be cancelled and re-sent when it lands, and a
    // cancelled request still runs to completion in Prometheus.
    enabled: !isLoading,
  });

  const handleRefresh = useCallback(() => {
    setRefreshTrigger((prev) => prev + 1);
    refetch();
    refetchMetrics();
  }, [refetch, refetchMetrics]);

  // Combined loading state for table and filters
  // The table waits for the rows' core numbers only; the latency column fills in on its own
  // (it is the heaviest query and can fail at long ranges without blanking the rest).
  const isTableLoading = isLoading || coreMetricsLoading;

  // Compute min/max values for range filters based on filtered services' metrics
  const metricRanges = useMemo(() => {
    if (metricsMap.size === 0 || fullyFilteredItems.length === 0) {
      return {
        latencyMin: 0,
        latencyMax: 1000,
        throughputMin: 0,
        throughputMax: 100,
      };
    }

    let latencyMin = Infinity;
    let latencyMax = -Infinity;
    let throughputMin = Infinity;
    let throughputMax = -Infinity;

    // Iterate only over filtered services' metrics
    fullyFilteredItems.forEach((service) => {
      const metrics = metricsMap.get(serviceNodeKey(service.serviceName, service.environment));
      if (!metrics) return;

      // Get average latency value over the time period (already in ms from PromQL)
      const avgLatency = metrics.avgLatency || 0;
      if (avgLatency > 0) {
        latencyMin = Math.min(latencyMin, avgLatency);
        latencyMax = Math.max(latencyMax, avgLatency);
      }

      // Get average throughput value over the time period
      const avgThroughput = metrics.avgThroughput || 0;
      if (avgThroughput > 0) {
        throughputMin = Math.min(throughputMin, avgThroughput);
        throughputMax = Math.max(throughputMax, avgThroughput);
      }
    });

    // Handle case where no valid data was found
    if (!isFinite(latencyMin)) latencyMin = 0;
    if (!isFinite(latencyMax)) latencyMax = 1000;
    if (!isFinite(throughputMin)) throughputMin = 0;
    if (!isFinite(throughputMax)) throughputMax = 100;

    // Round to nice values
    latencyMin = Math.floor(latencyMin);
    latencyMax = Math.ceil(latencyMax);
    throughputMin = Math.floor(throughputMin);
    throughputMax = Math.ceil(throughputMax);

    return { latencyMin, latencyMax, throughputMin, throughputMax };
  }, [metricsMap, fullyFilteredItems]);

  // Track the sliders to the metric bounds only while the user has NOT touched
  // them, and never clear the user-modified flags here. Two reasons:
  //  - Depend on the primitive bounds, not the metricRanges object: that object
  //    gets a fresh identity whenever metricsMap changes (e.g. a page's
  //    sparklines loading), and firing on identity churn would reset an active
  //    filter mid-browse.
  //  - Instant metrics arrive in several waves, so a bound can jump from 0 to a
  //    real value in a later wave. Clearing the flags on that change would wipe
  //    a filter the user set during the load; gating on the flag (and not
  //    resetting it) keeps their selection.
  useEffect(() => {
    if (!latencyUserModified) {
      setLatencyRange([metricRanges.latencyMin, metricRanges.latencyMax]);
    }
    if (!throughputUserModified) {
      setThroughputRange([metricRanges.throughputMin, metricRanges.throughputMax]);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    metricRanges.latencyMin,
    metricRanges.latencyMax,
    metricRanges.throughputMin,
    metricRanges.throughputMax,
  ]);

  // Apply metric filters for display (on top of already filtered items)
  const displayedServices = useMemo(() => {
    let filtered = [...fullyFilteredItems];

    // Only apply metric filters if we have metrics data
    if (metricsMap.size === 0) {
      return filtered;
    }

    // Filter by latency range (only if range has been adjusted from full range). While the
    // percentile reloads the previous values are kept and still filter; it is skipped only while no
    // row has a value yet (nothing could be placed in the range, so every row would be dropped).
    const hasAnyLatency = filtered.some(
      (service) =>
        metricsMap.get(serviceNodeKey(service.serviceName, service.environment))?.avgLatency !==
        undefined
    );
    const isLatencyFilterActive =
      latencyUserModified &&
      (hasAnyLatency || !latencyLoading) &&
      (latencyRange[0] > metricRanges.latencyMin || latencyRange[1] < metricRanges.latencyMax);
    if (isLatencyFilterActive) {
      filtered = filtered.filter((service) => {
        const metrics = metricsMap.get(serviceNodeKey(service.serviceName, service.environment));
        // An unavailable value (failed query) cannot be placed in the range.
        if (metrics?.avgLatency === undefined) return false;
        const avgLatency = metrics.avgLatency;
        return avgLatency >= latencyRange[0] && avgLatency <= latencyRange[1];
      });
    }

    // Filter by throughput range (only if range has been adjusted from full range)
    const isThroughputFilterActive =
      throughputUserModified &&
      (throughputRange[0] > metricRanges.throughputMin ||
        throughputRange[1] < metricRanges.throughputMax);
    if (isThroughputFilterActive) {
      filtered = filtered.filter((service) => {
        const metrics = metricsMap.get(serviceNodeKey(service.serviceName, service.environment));
        if (metrics?.avgThroughput === undefined) return false;
        // Filter by total throughput over the time period
        const avgThroughput = metrics.avgThroughput;
        return avgThroughput >= throughputRange[0] && avgThroughput <= throughputRange[1];
      });
    }

    // Filter by failure rate threshold (OR logic - match ANY selected threshold)
    if (selectedFailureRateThresholds.length > 0) {
      filtered = filtered.filter((service) => {
        const metrics = metricsMap.get(serviceNodeKey(service.serviceName, service.environment));
        if (metrics?.avgFailureRatio === undefined) return false;
        const avgFailureRatio = metrics.avgFailureRatio;
        return selectedFailureRateThresholds.some((threshold) =>
          matchesErrorRateThreshold(avgFailureRatio, threshold)
        );
      });
    }

    return filtered;
  }, [
    fullyFilteredItems,
    metricsMap,
    metricRanges,
    latencyLoading,
    latencyUserModified,
    throughputUserModified,
    latencyRange,
    throughputRange,
    selectedFailureRateThresholds,
  ]);

  // Controlled pagination: clamps the page index to the post-filter row count,
  // so shrinking the result set (via a filter) can never strand the user on an
  // empty page with no sparklines. Sort is captured alongside so the slice below
  // mirrors the table's actual order.
  const {
    pageIndex,
    pageSize,
    onTableChange: onPaginationChange,
    resetPage,
  } = useControlledPagination<ServiceTableItem>(displayedServices.length);

  const handleTableChange = useCallback(
    (criteria: Criteria<ServiceTableItem>) => {
      onPaginationChange(criteria);
      if (criteria.sort) {
        setTableSortField(criteria.sort.field as string);
        setTableSortDirection(criteria.sort.direction);
      }
    },
    [onPaginationChange]
  );

  // Return to the first page when the user changes a filter, matching the
  // service-details tables. (The clamp above already prevents an empty page;
  // this just lands the user on page 1 rather than a mid-range page.)
  const filterSignature = [
    searchQuery,
    latencyUserModified ? latencyRange.join(',') : '',
    throughputUserModified ? throughputRange.join(',') : '',
    selectedFailureRateThresholds.join(','),
  ].join('|');
  const prevFilterSignature = useRef(filterSignature);
  useEffect(() => {
    if (prevFilterSignature.current !== filterSignature) {
      prevFilterSignature.current = filterSignature;
      resetPage();
    }
  }, [filterSignature, resetPage]);

  // Mirror the table's current sort + page to derive the visible rows, so the
  // metrics hook fetches sparklines only for those. Sorting uses the same
  // instant metric values the columns sort by. The name guard prevents a
  // refetch loop when only sparkline data (not order) changes.
  useEffect(() => {
    const getSortVal = (item: ServiceTableItem): string | number => {
      const m = metricsMap.get(serviceNodeKey(item.serviceName, item.environment));
      switch (tableSortField) {
        // Unavailable metrics sort below real values, as in the column sort comparators,
        // so this derived visible slice stays in step with the rendered rows.
        case 'latency':
          return m?.avgLatency ?? UNAVAILABLE_SORT_VALUE;
        case 'throughput':
          return m?.avgThroughput ?? UNAVAILABLE_SORT_VALUE;
        case 'failureRatio':
          return m?.avgFailureRatio ?? UNAVAILABLE_SORT_VALUE;
        case 'environment':
          return item.environment ?? '';
        case 'type':
          return item.type ?? '';
        default:
          return item.serviceName ?? '';
      }
    };
    const sorted = [...displayedServices].sort((a, b) => {
      const va = getSortVal(a);
      const vb = getSortVal(b);
      const cmp = va < vb ? -1 : va > vb ? 1 : 0;
      return tableSortDirection === 'desc' ? -cmp : cmp;
    });
    const start = pageIndex * pageSize;
    const slice = sorted.slice(start, start + pageSize);
    setVisibleServices((prev) => {
      const sameKeys =
        prev.length === slice.length &&
        prev.every(
          (p, i) => p.serviceName === slice[i].serviceName && p.environment === slice[i].environment
        );
      return sameKeys
        ? prev
        : slice.map((s) => ({
            serviceName: s.serviceName,
            environment: s.environment,
            type: s.type,
          }));
    });
  }, [displayedServices, metricsMap, tableSortField, tableSortDirection, pageIndex, pageSize]);

  // Build active filter badges from current filter state
  const activeFilters: FilterBadge[] = useMemo(() => {
    const badges: FilterBadge[] = [];

    // Environment filter badges
    const selectedEnvValues = Object.entries(selectedEnvironments)
      .filter(([_, isSelected]) => isSelected)
      .map(([env]) => getEnvironmentLabel(env));
    if (selectedEnvValues.length > 0) {
      badges.push({
        key: 'environment',
        category: i18nTexts.filters.environment,
        values: selectedEnvValues,
        onRemove: () => setSelectedEnvironments({}),
      });
    }

    // Node type filter badge
    const selectedTypeValues = Object.entries(selectedTypes)
      .filter(([_, isSelected]) => isSelected)
      .map(([type]) => getNodeTypeLabel(type));
    // The services-only default is the baseline, not an applied filter: no badge for it.
    const isDefaultTypes =
      Object.keys(selectedTypes)
        .filter((k) => selectedTypes[k])
        .join('|') === Object.keys(DEFAULT_TYPE_FILTER).join('|');
    if (hasDependencyRows && selectedTypeValues.length > 0 && !isDefaultTypes) {
      badges.push({
        key: 'type',
        category: i18nTexts.table.type,
        values: selectedTypeValues,
        // Back to the default (services only), not to every type: all types would bring back the
        // whole-catalog dependency queries.
        onRemove: () => setSelectedTypes(DEFAULT_TYPE_FILTER),
      });
    }

    // Latency range filter badge (only if user explicitly modified)
    const isLatencyModified =
      latencyUserModified &&
      (latencyRange[0] > metricRanges.latencyMin || latencyRange[1] < metricRanges.latencyMax);
    if (isLatencyModified) {
      badges.push({
        key: 'latency',
        category: i18nTexts.filters.latency,
        values: [`${latencyRange[0].toFixed(0)}-${latencyRange[1].toFixed(0)}ms`],
        onRemove: () => {
          setLatencyUserModified(false);
          setLatencyRange([metricRanges.latencyMin, metricRanges.latencyMax]);
        },
      });
    }

    // Throughput range filter badge (only if user explicitly modified)
    const isThroughputModified =
      throughputUserModified &&
      (throughputRange[0] > metricRanges.throughputMin ||
        throughputRange[1] < metricRanges.throughputMax);
    if (isThroughputModified) {
      badges.push({
        key: 'throughput',
        category: i18nTexts.filters.throughput,
        values: [
          `${formatThroughput(throughputRange[0])} - ${formatThroughput(throughputRange[1])}`,
        ],
        onRemove: () => {
          setThroughputUserModified(false);
          setThroughputRange([metricRanges.throughputMin, metricRanges.throughputMax]);
        },
      });
    }

    // Failure rate threshold badges (display labels from THRESHOLD_LABELS)
    if (selectedFailureRateThresholds.length > 0) {
      badges.push({
        key: 'failureRate',
        category: i18nTexts.filters.failureRatio,
        values: selectedFailureRateThresholds.map(
          (threshold) => THRESHOLD_LABELS.errorRate[threshold]
        ),
        onRemove: () => setSelectedFailureRateThresholds([]),
      });
    }

    // GroupByAttributes filter badges
    Object.entries(selectedGroupByAttributes).forEach(([attrPath, selections]) => {
      const selectedValues = Object.entries(selections)
        .filter(([_, isSelected]) => isSelected)
        .map(([value]) => value);
      if (selectedValues.length > 0) {
        badges.push({
          key: `attr-${attrPath}`,
          category: attrPath,
          values: selectedValues,
          onRemove: () =>
            setSelectedGroupByAttributes((prev) => ({
              ...prev,
              [attrPath]: {},
            })),
        });
      }
    });

    return badges;
  }, [
    selectedEnvironments,
    selectedTypes,
    hasDependencyRows,
    latencyUserModified,
    throughputUserModified,
    latencyRange,
    throughputRange,
    selectedFailureRateThresholds,
    selectedGroupByAttributes,
    metricRanges,
  ]);

  // Clear all filters handler
  const handleClearAllFilters = useCallback(() => {
    setSelectedEnvironments({});
    setSelectedTypes(DEFAULT_TYPE_FILTER);
    setLatencyRange([metricRanges.latencyMin, metricRanges.latencyMax]);
    setThroughputRange([metricRanges.throughputMin, metricRanges.throughputMax]);
    setSelectedFailureRateThresholds([]);
    setSelectedGroupByAttributes({});
    setLatencyUserModified(false);
    setThroughputUserModified(false);
  }, [metricRanges]);

  const columns: Array<EuiBasicTableColumn<ServiceTableItem>> = useMemo(
    () => [
      {
        field: 'serviceName',
        name: i18nTexts.table.serviceName,
        sortable: true,
        // Column widths sum to 100% so EuiBasicTable doesn't overflow its
        // container — the prior mix of %s + fixed-px columns added up to
        // ~110%, and at typical table widths (~720px once the left filter
        // sidebar claims its share) the failure-ratio header truncated
        // mid-word and the throughput sparkline visibly bled into the
        // failure-rate cell. Metric columns (latency / throughput /
        // failure rate) need ~130px to fit `<value>` + the 60px sparkline and
        // share one width so the three trend charts line up; the remaining
        // columns are budgeted from what is left.
        width: '14%',
        render: (serviceName: string, item: ServiceTableItem) => {
          const language = item.groupByAttributes?.telemetry?.sdk?.language;

          return (
            <EuiFlexGroup gutterSize="s" alignItems="center" responsive={false}>
              <EuiFlexItem grow={false}>
                <ServiceNodeIcon
                  name={serviceName}
                  nodeType={item.type}
                  language={language}
                  environment={item.environment}
                  size="m"
                />
              </EuiFlexItem>
              <EuiFlexItem>
                <EuiLink
                  onClick={() => {
                    if (onServiceClick) {
                      onServiceClick(serviceName, item.environment, language, timeRange, item.type);
                    }
                  }}
                  data-test-subj={`serviceLink-${serviceName}`}
                >
                  <strong>{serviceName}</strong>
                </EuiLink>
              </EuiFlexItem>
            </EuiFlexGroup>
          );
        },
      },
      {
        name: (
          <EuiFlexGroup gutterSize="xs" alignItems="center" responsive={false}>
            <EuiFlexItem grow={false}>{i18nTexts.table.actions}</EuiFlexItem>
          </EuiFlexGroup>
        ),
        width: '8%',
        align: 'center',
        render: (item: ServiceTableItem) => (
          <EuiFlexGroup
            gutterSize="s"
            responsive={false}
            alignItems="center"
            justifyContent="center"
          >
            {/* Spans/logs are keyed by serviceName; inferred dependencies emit no
                spans/logs under their own name, so these are hidden for them. */}
            {!isDependencyType(item.type) && (
              <EuiFlexItem grow={false}>
                <EuiToolTip content={i18nTexts.actions.viewSpans}>
                  <EuiButtonIcon
                    iconType="apmTrace"
                    aria-label={i18nTexts.actions.viewSpans}
                    onClick={() =>
                      setFlyoutState({
                        serviceName: item.serviceName,
                        environment: item.environment,
                        language: item.groupByAttributes?.telemetry?.sdk?.language,
                        tab: 'spans',
                      })
                    }
                    data-test-subj={`serviceSpansButton-${item.serviceName}`}
                  />
                </EuiToolTip>
              </EuiFlexItem>
            )}
            {!isDependencyType(item.type) && (
              <EuiFlexItem grow={false}>
                <EuiToolTip content={i18nTexts.actions.viewLogs}>
                  <EuiButtonIcon
                    iconType="discoverApp"
                    autoFocus={false}
                    aria-label={i18nTexts.actions.viewLogs}
                    onClick={() =>
                      setFlyoutState({
                        serviceName: item.serviceName,
                        environment: item.environment,
                        language: item.groupByAttributes?.telemetry?.sdk?.language,
                        tab: 'logs',
                      })
                    }
                    data-test-subj={`serviceLogsButton-${item.serviceName}`}
                  />
                </EuiToolTip>
              </EuiFlexItem>
            )}
            <EuiFlexItem grow={false}>
              <EuiToolTip content={i18nTexts.actions.viewServiceMap}>
                <EuiButtonIcon
                  iconType="navAiFlow"
                  aria-label={i18nTexts.actions.viewServiceMap}
                  onClick={() =>
                    navigateToServiceMap(item.serviceName, item.environment, { timeRange })
                  }
                  data-test-subj={`serviceMapButton-${item.serviceName}`}
                />
              </EuiToolTip>
            </EuiFlexItem>
          </EuiFlexGroup>
        ),
      },
      {
        field: 'latency' as any,
        name: (
          <EuiFlexGroup gutterSize="xs" alignItems="center" responsive={false}>
            <EuiFlexItem grow={false}>{`Latency (${latencyPercentile.toUpperCase()})`}</EuiFlexItem>
            <EuiFlexItem grow={false}>
              <EuiToolTip content={i18nTexts.tableTooltips.latency}>
                <EuiIcon type="questionInCircle" size="s" color="subdued" aria-hidden={true} />
              </EuiToolTip>
            </EuiFlexItem>
          </EuiFlexGroup>
        ),
        width: '20%',
        align: 'center',
        sortable: (item: ServiceTableItem) => {
          if (!item?.serviceName) return 0;
          const metrics = metricsMap.get(serviceNodeKey(item.serviceName, item.environment));
          return metrics?.avgLatency ?? UNAVAILABLE_SORT_VALUE;
        },
        render: (_fieldValue: any, item: ServiceTableItem) => {
          const metrics = metricsMap.get(serviceNodeKey(item.serviceName, item.environment));
          const latencyData = metrics?.latency || [];
          // Use average latency over the time period
          const avgLatency = metrics?.avgLatency;
          const latencyText =
            avgLatency === undefined
              ? latencyLoading
                ? ''
                : i18nTexts.unavailable
              : `${avgLatency.toFixed(0)} ms`;

          return (
            <EuiFlexGroup
              direction="row"
              gutterSize="xs"
              justifyContent="center"
              responsive={false}
            >
              <EuiFlexItem grow={false} style={{ minWidth: APM_CONSTANTS.METRIC_VALUE_MIN_WIDTH }}>
                {latencyLoading && avgLatency === undefined ? (
                  <EuiLoadingSpinner size="s" data-test-subj="latencyCellLoading" />
                ) : (
                  <EuiText size="s">{latencyText}</EuiText>
                )}
              </EuiFlexItem>
              {/* Sparkline grows to fill the cell so wide screens get a
                  longer trend; minWidth keeps it readable when the column
                  shrinks; maxWidth keeps it from looking absurdly stretched
                  on a 4K display. */}
              <EuiFlexItem grow={1} style={{ minWidth: 60, maxWidth: 200 }}>
                <MetricSparkline
                  data={latencyData}
                  isLoading={metricsLoading}
                  color={APM_CONSTANTS.COLORS.LATENCY}
                  height={APM_CONSTANTS.SPARKLINE_HEIGHT}
                />
              </EuiFlexItem>
            </EuiFlexGroup>
          );
        },
      },
      {
        field: 'throughput' as any,
        name: (
          <EuiFlexGroup gutterSize="xs" alignItems="center" responsive={false}>
            <EuiFlexItem grow={false}>{i18nTexts.table.throughput}</EuiFlexItem>
            <EuiFlexItem grow={false}>
              <EuiToolTip content={i18nTexts.tableTooltips.throughput}>
                <EuiIcon type="questionInCircle" size="s" color="subdued" aria-hidden={true} />
              </EuiToolTip>
            </EuiFlexItem>
          </EuiFlexGroup>
        ),
        width: '20%',
        align: 'center',
        sortable: (item: ServiceTableItem) => {
          if (!item?.serviceName) return 0;
          const metrics = metricsMap.get(serviceNodeKey(item.serviceName, item.environment));
          // Sort by average throughput over the time period
          return metrics?.avgThroughput ?? UNAVAILABLE_SORT_VALUE;
        },
        render: (_fieldValue: any, item: ServiceTableItem) => {
          const metrics = metricsMap.get(serviceNodeKey(item.serviceName, item.environment));
          const throughputData = metrics?.throughput || [];
          // Display average throughput over the time period
          const avgThroughput = metrics?.avgThroughput;
          const throughputFormatted =
            avgThroughput === undefined ? i18nTexts.unavailable : formatThroughput(avgThroughput);

          return (
            <EuiFlexGroup
              direction="row"
              gutterSize="xs"
              justifyContent="center"
              responsive={false}
            >
              <EuiFlexItem grow={false} style={{ minWidth: APM_CONSTANTS.METRIC_VALUE_MIN_WIDTH }}>
                <EuiText size="s">{throughputFormatted}</EuiText>
              </EuiFlexItem>
              <EuiFlexItem grow={1} style={{ minWidth: 60, maxWidth: 200 }}>
                <MetricSparkline
                  data={throughputData}
                  isLoading={metricsLoading}
                  color={APM_CONSTANTS.COLORS.THROUGHPUT}
                  height={APM_CONSTANTS.SPARKLINE_HEIGHT}
                />
              </EuiFlexItem>
            </EuiFlexGroup>
          );
        },
      },
      {
        field: 'failureRatio' as any,
        name: (
          <EuiFlexGroup gutterSize="xs" alignItems="center" responsive={false}>
            <EuiFlexItem grow={false}>{i18nTexts.table.failureRatio}</EuiFlexItem>
            <EuiFlexItem grow={false}>
              <EuiToolTip content={i18nTexts.tableTooltips.failureRatio}>
                <EuiIcon type="questionInCircle" size="s" color="subdued" aria-hidden={true} />
              </EuiToolTip>
            </EuiFlexItem>
          </EuiFlexGroup>
        ),
        width: '20%',
        align: 'center',
        sortable: (item: ServiceTableItem) => {
          if (!item?.serviceName) return 0;
          const metrics = metricsMap.get(serviceNodeKey(item.serviceName, item.environment));
          return metrics?.avgFailureRatio ?? UNAVAILABLE_SORT_VALUE;
        },
        render: (_fieldValue: any, item: ServiceTableItem) => {
          const metrics = metricsMap.get(serviceNodeKey(item.serviceName, item.environment));
          const failureData = metrics?.failureRatio || [];
          // Use average failure ratio over the time period
          const avgFailureRatio = metrics?.avgFailureRatio;
          const failureFormatted =
            avgFailureRatio === undefined
              ? i18nTexts.unavailable
              : `${avgFailureRatio.toFixed(1)}%`;

          return (
            <EuiFlexGroup
              direction="row"
              gutterSize="xs"
              justifyContent="center"
              responsive={false}
            >
              <EuiFlexItem grow={false} style={{ minWidth: APM_CONSTANTS.METRIC_VALUE_MIN_WIDTH }}>
                <EuiText size="s">{failureFormatted}</EuiText>
              </EuiFlexItem>
              <EuiFlexItem grow={1} style={{ minWidth: 60, maxWidth: 200 }}>
                <MetricSparkline
                  data={failureData}
                  isLoading={metricsLoading}
                  color={APM_CONSTANTS.COLORS.FAILURE_RATE}
                  height={APM_CONSTANTS.SPARKLINE_HEIGHT}
                />
              </EuiFlexItem>
            </EuiFlexGroup>
          );
        },
      },
      {
        field: 'environment',
        name: (
          <EuiFlexGroup gutterSize="xs" alignItems="center" responsive={false}>
            <EuiFlexItem grow={false}>{i18nTexts.table.environment}</EuiFlexItem>
          </EuiFlexGroup>
        ),
        sortable: true,
        align: 'center',
        width: '8%',
        // Widths: 14 + 8 + 20 + 20 + 20 + 8 = 90%, plus 10% for the SLO health column
        // (sloFeatureEnabled) = 100%. The Type column (10%, only with dependency rows) is
        // not budgeted: with both shown the table is over 100% and EuiBasicTable's flex
        // rules shrink the columns proportionally.
        render: (environment: string) => {
          return <EuiText size="s">{getEnvironmentLabel(environment)}</EuiText>;
        },
      },
      ...(hasDependencyRows
        ? [
            {
              field: 'type',
              name: (
                <EuiFlexGroup gutterSize="xs" alignItems="center" responsive={false}>
                  <EuiFlexItem grow={false}>{i18nTexts.table.type}</EuiFlexItem>
                </EuiFlexGroup>
              ),
              sortable: true,
              align: 'center' as const,
              width: '10%',
              render: (_type: string, item: ServiceTableItem) => {
                return <EuiText size="s">{getNodeTypeLabel(item.type)}</EuiText>;
              },
            },
          ]
        : []),
      ...(sloFeatureEnabled
        ? [
            {
              field: 'serviceName' as any,
              name: (
                <EuiFlexGroup gutterSize="xs" alignItems="center" responsive={false}>
                  <EuiFlexItem grow={false}>{SLO_HEALTH_COLUMN_HEADER}</EuiFlexItem>
                  <EuiFlexItem grow={false}>
                    <EuiToolTip content={SLO_HEALTH_COLUMN_HEADER_TIP}>
                      <EuiIcon
                        type="questionInCircle"
                        size="s"
                        color="subdued"
                        aria-hidden={true}
                      />
                    </EuiToolTip>
                  </EuiFlexItem>
                </EuiFlexGroup>
              ),
              width: SLO_HEALTH_COLUMN_WIDTH,
              align: 'left' as const,
              // Do NOT read the cell value from `item` here — we go through the
              // stable accessor so the cell re-renders only when the hook's Map
              // actually changes, not on every EuiResizableContainer mousemove.
              render: (_value: unknown, item: ServiceTableItem) => {
                // SLOs apply to owned services, not inferred dependency nodes.
                if (isDependencyType(item.type)) {
                  return (
                    <EuiText size="s" color="subdued">
                      —
                    </EuiText>
                  );
                }
                const accessed = getSloHealth(item.serviceName);
                return (
                  <SloHealthCell
                    serviceName={item.serviceName}
                    bucket={accessed.bucket}
                    isLoading={accessed.isLoading}
                    error={accessed.error}
                    timeRange={timeRange}
                  />
                );
              },
            },
          ]
        : []),
    ],
    [
      onServiceClick,
      metricsMap,
      metricsLoading,
      latencyLoading,
      timeRange,
      latencyPercentile,
      getSloHealth,
      sloFeatureEnabled,
      hasDependencyRows,
    ]
  );

  if (error) {
    return (
      <EuiPage data-test-subj="servicesPage">
        <EuiPageBody>
          <EuiPageContent>
            <EuiPageContentBody>
              <ApmErrorState
                title={i18nTexts.error.title}
                error={error}
                onRetry={refetch}
                onOpenSettings={onOpenSettings}
                data-test-subj="servicesError"
              />
            </EuiPageContentBody>
          </EuiPageContent>
        </EuiPageBody>
      </EuiPage>
    );
  }

  const showEmptyState = !isLoading && (!services || services.length === 0);

  return (
    <EuiPage data-test-subj="servicesPage">
      <EuiPageBody component="main">
        <EuiPageContent color="transparent" hasBorder={false} paddingSize="none">
          <EuiPageContentBody>
            {/* Search bar and time filter */}
            <ApmPageHeader
              timeRange={timeRange}
              onTimeChange={handleTimeChange}
              onRefresh={handleRefresh}
              searchQuery={searchQuery}
              onSearchChange={setSearchQuery}
            />

            {/* Active filter badges */}
            {activeFilters.length > 0 && (
              <>
                <EuiSpacer size="s" />
                <ActiveFilterBadges filters={activeFilters} onClearAll={handleClearAllFilters} />
              </>
            )}

            {/* Empty state when no services found */}
            {showEmptyState ? (
              <EuiPanel style={{ marginTop: '8px' }}>
                <EmptyState
                  title={i18nTexts.empty.title}
                  body={i18nTexts.empty.body}
                  iconType="search"
                />
              </EuiPanel>
            ) : (
              /* Main content with filter sidebar */
              <EuiResizableContainer style={{ marginTop: '8px' }}>
                {(EuiResizablePanel, EuiResizableButton, { togglePanel }) => {
                  togglePanelRef.current = togglePanel ?? null;
                  return (
                    <>
                      {/* Left Side: Filter Sidebar */}
                      <EuiResizablePanel
                        id="services-filter-sidebar"
                        initialSize={15}
                        minSize="10%"
                        paddingSize="none"
                        mode={['custom', { position: 'top' }]}
                        style={{ paddingTop: '8px', paddingRight: '8px' }}
                      >
                        <EuiPanel style={{ height: '100%', overflowY: 'auto' }}>
                          <EuiFlexGroup justifyContent="spaceBetween" alignItems="center">
                            <EuiFlexItem grow={false}>
                              <strong>{i18nTexts.filters.title}</strong>
                            </EuiFlexItem>
                            <EuiFlexItem grow={false}>
                              <EuiButtonIcon
                                iconType="menuLeft"
                                aria-label="Collapse sidebar"
                                onClick={handleTogglePanel}
                              />
                            </EuiFlexItem>
                          </EuiFlexGroup>

                          <EuiHorizontalRule margin="xs" />

                          {/* Node Type Filter - Accordion (only when dependency nodes exist) */}
                          {hasDependencyRows && (
                            <>
                              <EuiAccordion
                                id="typeAccordion"
                                buttonContent={
                                  <EuiText size="xs">
                                    <strong>{i18nTexts.table.type}</strong>
                                  </EuiText>
                                }
                                initialIsOpen={true}
                                data-test-subj="typeAccordion"
                              >
                                <EuiSpacer size="xs" />
                                <EuiCheckboxGroup
                                  className="apmFilterCheckboxGroup"
                                  options={typeFilterOptions.map((id) => ({
                                    id,
                                    label: getNodeTypeLabel(id),
                                  }))}
                                  idToSelectedMap={selectedTypes}
                                  onChange={(id) =>
                                    setSelectedTypes((prev) => ({ ...prev, [id]: !prev[id] }))
                                  }
                                  compressed
                                  data-test-subj="typeCheckboxGroup"
                                />
                              </EuiAccordion>

                              <EuiHorizontalRule margin="xs" />
                            </>
                          )}

                          {/* Environment Filter - Accordion */}
                          <EuiAccordion
                            id="environmentAccordion"
                            buttonContent={
                              <EuiText size="xs">
                                <strong>{i18nTexts.filters.environment}</strong>
                              </EuiText>
                            }
                            initialIsOpen={true}
                            data-test-subj="environmentAccordion"
                          >
                            <EuiSpacer size="xs" />

                            {availableEnvironments.length > 0 ? (
                              <>
                                {/* Search box */}
                                <EuiFieldSearch
                                  placeholder=""
                                  value={environmentSearchQuery}
                                  onChange={(e) => setEnvironmentSearchQuery(e.target.value)}
                                  isClearable
                                  fullWidth
                                  compressed
                                  data-test-subj="environmentSearch"
                                />

                                <EuiSpacer size="s" />

                                {/* Select all / Clear all links */}
                                {filteredEnvironments.length > 0 && (
                                  <>
                                    <EuiFlexGroup gutterSize="s" justifyContent="spaceBetween">
                                      <EuiFlexItem grow={false}>
                                        <EuiLink
                                          onClick={handleSelectAllEnvironments}
                                          data-test-subj="environmentSelectAll"
                                          color="primary"
                                        >
                                          <EuiText size="xs">{i18nTexts.filters.selectAll}</EuiText>
                                        </EuiLink>
                                      </EuiFlexItem>
                                      <EuiFlexItem grow={false}>
                                        <EuiLink
                                          onClick={handleClearAllEnvironments}
                                          data-test-subj="environmentClearAll"
                                          color="primary"
                                        >
                                          <EuiText size="xs">{i18nTexts.filters.clearAll}</EuiText>
                                        </EuiLink>
                                      </EuiFlexItem>
                                    </EuiFlexGroup>
                                    <EuiSpacer size="s" />
                                  </>
                                )}

                                {/* Checkbox list */}
                                {filteredEnvironments.length > 0 ? (
                                  <>
                                    <div
                                      style={
                                        environmentExpanded
                                          ? {
                                              maxBlockSize:
                                                APM_CONSTANTS.FILTER_VALUES_EXPANDED_MAX_HEIGHT,
                                              overflowY: 'auto',
                                            }
                                          : undefined
                                      }
                                    >
                                      <EuiCheckboxGroup
                                        className="apmFilterCheckboxGroup"
                                        options={(environmentExpanded
                                          ? filteredEnvironments
                                          : filteredEnvironments.slice(
                                              0,
                                              APM_CONSTANTS.ATTRIBUTE_VALUES_INITIAL_LIMIT
                                            )
                                        ).map((env) => ({
                                          id: env,
                                          label: <TruncatedLabel text={getEnvironmentLabel(env)} />,
                                        }))}
                                        idToSelectedMap={selectedEnvironments}
                                        onChange={onEnvironmentChange}
                                        compressed
                                        data-test-subj="environmentCheckboxGroup"
                                      />
                                    </div>
                                    {/* Show more / Show less link */}
                                    {filteredEnvironments.length >
                                      APM_CONSTANTS.ATTRIBUTE_VALUES_INITIAL_LIMIT && (
                                      <>
                                        <EuiSpacer size="xs" />
                                        <EuiLink
                                          onClick={() => setEnvironmentExpanded((prev) => !prev)}
                                          data-test-subj="environmentShowMore"
                                        >
                                          <EuiText size="xs">
                                            {environmentExpanded
                                              ? i18nTexts.filters.showLess
                                              : i18nTexts.filters.showMore(
                                                  filteredEnvironments.length -
                                                    APM_CONSTANTS.ATTRIBUTE_VALUES_INITIAL_LIMIT
                                                )}
                                          </EuiText>
                                        </EuiLink>
                                      </>
                                    )}
                                  </>
                                ) : (
                                  <EuiText size="s" color="subdued">
                                    {i18nTexts.filters.noMatchingValues}
                                  </EuiText>
                                )}
                              </>
                            ) : (
                              <EuiText size="s" color="subdued">
                                {i18nTexts.filters.noEnvironments}
                              </EuiText>
                            )}
                          </EuiAccordion>

                          <EuiHorizontalRule margin="xs" />

                          {/* Latency Filter - Accordion */}
                          <EuiAccordion
                            id="latencyAccordion"
                            buttonContent={
                              <EuiText size="xs">
                                <strong>{i18nTexts.filters.latency}</strong>
                              </EuiText>
                            }
                            initialIsOpen={true}
                            data-test-subj="latencyAccordion"
                          >
                            <EuiSpacer size="xs" />
                            <LatencyRangeFilter
                              value={latencyRange}
                              onChange={onLatencyRangeChange}
                              min={metricRanges.latencyMin}
                              max={metricRanges.latencyMax}
                              dataTestSubj="latencyRangeFilter"
                            />
                          </EuiAccordion>

                          <EuiHorizontalRule margin="xs" />

                          {/* Throughput Filter - Accordion */}
                          <EuiAccordion
                            id="throughputAccordion"
                            buttonContent={
                              <EuiText size="xs">
                                <strong>{i18nTexts.filters.throughput}</strong>
                              </EuiText>
                            }
                            initialIsOpen={true}
                            data-test-subj="throughputAccordion"
                          >
                            <EuiSpacer size="xs" />
                            <ThroughputRangeFilter
                              value={throughputRange}
                              onChange={onThroughputRangeChange}
                              min={metricRanges.throughputMin}
                              max={metricRanges.throughputMax}
                              dataTestSubj="throughputRangeFilter"
                            />
                          </EuiAccordion>

                          <EuiHorizontalRule margin="xs" />

                          {/* Failure Rate Filter - Accordion */}
                          <EuiAccordion
                            id="failureRateAccordion"
                            buttonContent={
                              <EuiText size="xs">
                                <strong>{i18nTexts.filters.failureRatio}</strong>
                              </EuiText>
                            }
                            initialIsOpen={true}
                            data-test-subj="failureRateAccordion"
                          >
                            <EuiSpacer size="s" />
                            <FailureRateThresholdFilter
                              selectedThresholds={selectedFailureRateThresholds}
                              onSelectionChange={setSelectedFailureRateThresholds}
                              dataTestSubj="failureRateThresholdFilter"
                              idPrefix="failure-rate"
                            />
                          </EuiAccordion>

                          <EuiHorizontalRule margin="xs" />

                          {/* Dynamic GroupByAttributes Filters */}
                          {availableGroupByAttributes &&
                            Object.keys(availableGroupByAttributes).length > 0 && (
                              <>
                                <EuiText size="s" data-test-subj="attributesTitle">
                                  <strong>{i18nTexts.filters.attributes}</strong>
                                </EuiText>
                                <EuiSpacer size="s" />

                                {/* Inner accordions for each attribute */}
                                {Object.entries(availableGroupByAttributes).map(
                                  ([attrPath, _values], index) => {
                                    const filteredValues = filteredAttributeValues[attrPath] || [];
                                    const attrSearchQuery = attributeSearchQueries[attrPath] || '';
                                    const isExpanded = expandedAttributes[attrPath] || false;
                                    const displayedValues = isExpanded
                                      ? filteredValues
                                      : filteredValues.slice(
                                          0,
                                          APM_CONSTANTS.ATTRIBUTE_VALUES_INITIAL_LIMIT
                                        );
                                    const remainingCount =
                                      filteredValues.length -
                                      APM_CONSTANTS.ATTRIBUTE_VALUES_INITIAL_LIMIT;

                                    return (
                                      <React.Fragment key={attrPath}>
                                        {index > 0 && <EuiHorizontalRule margin="xs" />}

                                        <EuiAccordion
                                          className="apmAttributeAccordion"
                                          id={`attribute-${attrPath}-accordion`}
                                          buttonContent={
                                            <EuiText size="xs" className="apmAttributeTitleText">
                                              <TruncatedLabel text={attrPath} />
                                            </EuiText>
                                          }
                                          initialIsOpen={index === 0}
                                          data-test-subj={`attribute-${attrPath}-accordion`}
                                        >
                                          <EuiSpacer size="s" />

                                          {/* Search box */}
                                          <EuiFieldSearch
                                            placeholder=""
                                            value={attrSearchQuery}
                                            onChange={(e) =>
                                              handleSearchChange(attrPath, e.target.value)
                                            }
                                            isClearable
                                            fullWidth
                                            compressed
                                            data-test-subj={`attribute-${attrPath}-search`}
                                          />

                                          <EuiSpacer size="s" />

                                          {/* Select all / Clear all links */}
                                          {filteredValues.length > 0 && (
                                            <>
                                              <EuiFlexGroup
                                                gutterSize="s"
                                                justifyContent="spaceBetween"
                                              >
                                                <EuiFlexItem grow={false}>
                                                  <EuiLink
                                                    onClick={() =>
                                                      handleSelectAllForAttribute(attrPath)
                                                    }
                                                    data-test-subj={`attribute-${attrPath}-selectAll`}
                                                    color="primary"
                                                  >
                                                    <EuiText size="xs">
                                                      {i18nTexts.filters.selectAll}
                                                    </EuiText>
                                                  </EuiLink>
                                                </EuiFlexItem>
                                                <EuiFlexItem grow={false}>
                                                  <EuiLink
                                                    onClick={() =>
                                                      handleClearAllForAttribute(attrPath)
                                                    }
                                                    data-test-subj={`attribute-${attrPath}-clearAll`}
                                                    color="primary"
                                                  >
                                                    <EuiText size="xs">
                                                      {i18nTexts.filters.clearAll}
                                                    </EuiText>
                                                  </EuiLink>
                                                </EuiFlexItem>
                                              </EuiFlexGroup>
                                              <EuiSpacer size="s" />
                                            </>
                                          )}

                                          {/* Checkbox list */}
                                          {filteredValues.length > 0 ? (
                                            <>
                                              <div
                                                style={
                                                  isExpanded
                                                    ? {
                                                        maxBlockSize:
                                                          APM_CONSTANTS.FILTER_VALUES_EXPANDED_MAX_HEIGHT,
                                                        overflowY: 'auto',
                                                      }
                                                    : undefined
                                                }
                                              >
                                                <EuiCheckboxGroup
                                                  className="apmFilterCheckboxGroup"
                                                  options={displayedValues.map((value) => ({
                                                    id: value,
                                                    label: <TruncatedLabel text={value} />,
                                                  }))}
                                                  idToSelectedMap={
                                                    selectedGroupByAttributes[attrPath] || {}
                                                  }
                                                  onChange={(id) => {
                                                    setSelectedGroupByAttributes((prev) => ({
                                                      ...prev,
                                                      [attrPath]: {
                                                        ...(prev[attrPath] || {}),
                                                        [id]: !prev[attrPath]?.[id],
                                                      },
                                                    }));
                                                  }}
                                                  compressed
                                                  data-test-subj={`attribute-${attrPath}-checkboxGroup`}
                                                />
                                              </div>
                                              {/* Show more / Show less link */}
                                              {filteredValues.length >
                                                APM_CONSTANTS.ATTRIBUTE_VALUES_INITIAL_LIMIT && (
                                                <>
                                                  <EuiSpacer size="xs" />
                                                  <EuiLink
                                                    onClick={() =>
                                                      setExpandedAttributes((prev) => ({
                                                        ...prev,
                                                        [attrPath]: !prev[attrPath],
                                                      }))
                                                    }
                                                    data-test-subj={`attribute-${attrPath}-showMore`}
                                                  >
                                                    <EuiText size="xs">
                                                      {isExpanded
                                                        ? i18nTexts.filters.showLess
                                                        : i18nTexts.filters.showMore(
                                                            remainingCount
                                                          )}
                                                    </EuiText>
                                                  </EuiLink>
                                                </>
                                              )}
                                            </>
                                          ) : (
                                            <EuiText size="s" color="subdued">
                                              {i18nTexts.filters.noMatchingValues}
                                            </EuiText>
                                          )}
                                        </EuiAccordion>
                                      </React.Fragment>
                                    );
                                  }
                                )}
                              </>
                            )}
                        </EuiPanel>
                      </EuiResizablePanel>

                      <EuiResizableButton />

                      {/* Right Side: Main Content */}
                      <EuiResizablePanel
                        initialSize={85}
                        minSize="50%"
                        paddingSize="none"
                        scrollable={false}
                        style={{ padding: '8px 0px 0px 8px' }}
                      >
                        <ServicesTablePanel
                          timeRange={timeRange}
                          displayedServices={displayedServices}
                          columns={columns}
                          isTableLoading={isTableLoading}
                          onRetryLoading={handleRefresh}
                          onTableChange={handleTableChange}
                          pageIndex={pageIndex}
                          pageSize={pageSize}
                          sortField={tableSortField}
                          sortDirection={tableSortDirection}
                          refreshTrigger={refreshTrigger}
                          pageScope={pageScope}
                          scopeReady={!isLoading}
                          metricsFailed={!!metricsError}
                          scopeFellBack={scopeFellBack}
                          catalogTruncated={catalogTruncated}
                          warnings={catalogWarnings}
                          latencyPercentile={latencyPercentile}
                          setLatencyPercentile={setLatencyPercentile}
                          onServiceClick={onServiceClick}
                          sloAggregate={sloHealth.aggregate}
                          sloBySvc={sloHealth.bySvc}
                          sloAllServices={stableServiceNames}
                          sloIsLoading={sloHealth.isLoading}
                          sloError={sloHealthError}
                          sloRefetch={sloHealth.refetch}
                          sloDatasourceId={sloDatasourceId}
                          sloFeatureEnabled={sloFeatureEnabled}
                        />
                      </EuiResizablePanel>
                    </>
                  );
                }}
              </EuiResizableContainer>
            )}
          </EuiPageContentBody>
        </EuiPageContent>
      </EuiPageBody>

      {/* Service Correlations Flyout */}
      {flyoutState && (
        <ServiceCorrelationsFlyout
          serviceName={flyoutState.serviceName}
          environment={flyoutState.environment}
          language={flyoutState.language}
          timeRange={timeRange}
          initialTab={flyoutState.tab}
          onClose={() => setFlyoutState(null)}
        />
      )}
    </EuiPage>
  );
};
