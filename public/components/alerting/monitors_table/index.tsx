/*
 * Copyright OpenSearch Contributors
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * Enhanced Monitors Table — search, filter, sort, saved searches, and bulk
 * delete.
 *
 * This file is the top-level component and state owner. Sub-files in this
 * folder:
 *   - `monitors_table_columns.tsx`  — ColumnId, DEFAULT_VISIBLE, cell renderers
 *   - `monitors_table_filters.tsx`  — FilterState + search/filter/label helpers
 *   - `monitors_table_helpers.ts`   — constants + SavedSearch type
 *   - `resizable_columns.ts`        — DEFAULT_WIDTHS + `useResizableColumns`
 *   - `monitors_eui_table.tsx`      — memoized EuiInMemoryTable wrapper
 *   - `monitors_filters_panel.tsx`  — left-hand filters-panel render
 *   - `monitors_main_panel.tsx`     — right-hand table-panel render
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { EuiResizableContainer } from '@elastic/eui';
import { Datasource, UnifiedRuleSummary } from '../../../../common/types/alerting';
import { useFacetCollapse } from '../facet_filter_panel';
import { isStandardOpenSearchDatasource, sortBySeverity } from '../shared_constants';
import { buildTableColumns, DEFAULT_VISIBLE } from './monitors_table_columns';
import { isPending } from './pending_rules';
import {
  buildSuggestions,
  collectLabelKeys,
  collectUniqueValues,
  emptyFilters,
  FilterState,
  matchesFilters,
  matchesSearch,
  ruleStatusKey,
} from './monitors_table_filters';
import { SavedSearch } from './monitors_table_helpers';
import { DEFAULT_WIDTHS, useResizableColumns } from './resizable_columns';
import { MonitorsFiltersPanel } from './monitors_filters_panel';
import { MonitorsMainPanel } from './monitors_main_panel';
import { RULES_END_TIME_KEY, RULES_START_TIME_KEY } from '../alarms_page_helpers';
import { useTimeRange } from '../hooks/use_time_range';
import { useCloudWatchStatesAt } from '../hooks/use_cloudwatch_states_at';
import type { DatasourceFacetCloudWatch } from '../datasource_facet';
import { facetLabels } from '../../../../common/services/alerting/facet_labels';
import { useCloudWatchIconType } from '../cloudwatch_icon';
import type { UnreachableDatasource } from '../unreachable_datasources_prompt';
import '../alerting.scss';

interface MonitorsTableProps {
  rules: UnifiedRuleSummary[];
  datasources: Datasource[];
  loading: boolean;
  onDelete: (ids: string[]) => void;
  onClone?: (monitor: UnifiedRuleSummary) => void;
  onEdit?: (monitor: UnifiedRuleSummary) => void;
  onEditDetectorSettings?: (detector: UnifiedRuleSummary) => void;
  onEditDetectorFeatures?: (detector: UnifiedRuleSummary) => void;
  onEditForecaster?: (forecaster: UnifiedRuleSummary) => void;
  onStartResources?: (resources: UnifiedRuleSummary[]) => Promise<void> | void;
  onStopResources?: (resources: UnifiedRuleSummary[]) => Promise<void> | void;
  /**
   * Optional Disable / Enable handler. Forwarded to the detail flyout.
   * Wired only for PPL monitors at the page layer.
   */
  onToggleEnabled?: (monitor: UnifiedRuleSummary) => Promise<void> | void;
  onCreateMonitor?: (
    type: 'logs' | 'prometheus' | 'metrics' | 'slo' | 'detector' | 'forecaster'
  ) => void;
  /** Manually refetch the rules list (e.g. to pick up a just-created rule). */
  onRefresh?: () => void;
  /** True while a refetch is in flight — drives the Refresh button spinner. */
  refreshing?: boolean;
  /** Currently selected datasource IDs */
  selectedDsIds: string[];
  /** Callback when datasource selection changes */
  onDatasourceChange: (ids: string[]) => void;
  /** Cap on concurrently selected datasources (from uiSettings). */
  maxDatasources: number;
  /** Callback fired when user tries to exceed `maxDatasources`. */
  onDatasourceCapReached: () => void;
  /**
   * Per-datasource error text, keyed by datasource NAME (the label key used
   * by the datasource facet). Rendered as an error icon next to the
   * affected row in the filter panel; click opens a popover with details.
   */
  datasourceErrorMap?: Record<string, string>;
  /**
   * Set when every selected datasource failed: an empty list shows
   * "Couldn't reach the selected datasources" with these errors.
   */
  unreachableDatasources?: UnreachableDatasource[];
  /** CloudWatch accounts and regions for the Datasource facet; omitted without CloudWatch targets. */
  cloudWatch?: DatasourceFacetCloudWatch;
  /**
   * The Data source filter's limit message, shown at the bottom of the filter after a refused
   * selection. Set and cleared by the page.
   */
  datasourceLimitMessage?: React.ReactNode;
  /**
   * Optional pre-fill for the search box. Used by deep links from the SLO
   * detail page so users can jump straight to a specific recording rule
   * without typing it. Empty / undefined leaves the box blank.
   */
  initialSearchQuery?: string;
  /** Changes on every inbound deep link, so the same query re-applies. */
  initialSearchQueryKey?: number;
  /** Called when the user changes the search (typing, clearing, a suggestion, a saved search). */
  onInitialSearchQueryEdited?: () => void;
}

// ============================================================================
// Main Component
// ============================================================================

export const MonitorsTable: React.FC<MonitorsTableProps> = ({
  rules,
  datasources,
  loading,
  onDelete,
  onClone,
  onEdit,
  onEditDetectorSettings,
  onEditDetectorFeatures,
  onEditForecaster,
  onStartResources,
  onStopResources,
  onToggleEnabled,
  onCreateMonitor,
  onRefresh,
  refreshing,
  selectedDsIds,
  onDatasourceChange,
  maxDatasources,
  onDatasourceCapReached,
  datasourceErrorMap,
  unreachableDatasources,
  cloudWatch,
  datasourceLimitMessage,
  initialSearchQuery,
  initialSearchQueryKey,
  onInitialSearchQueryEdited,
}) => {
  const [searchQuery, setSearchQueryState] = useState(initialSearchQuery ?? '');
  // Re-seed the search box whenever the parent supplies a fresh deep link.
  // The page propagates a hashchange-driven `deepLink.q` into this prop so
  // cross-tab deep-links from inside the alerting app (alert-flyout "Open
  // rule" — BUG-14) update the filter live; the key re-applies a link even
  // when its query matches the last one. Falsy values (empty string /
  // undefined) don't clobber the user's typed query — only an actual
  // deep-link update overrides.
  useEffect(() => {
    if (initialSearchQuery && initialSearchQuery.trim() !== '') {
      setSearchQueryState(initialSearchQuery);
    }
  }, [initialSearchQuery, initialSearchQueryKey]);
  // Every user-driven change goes through here, so the page can drop a
  // deep link's query from the URL once the user has replaced it.
  const setSearchQuery = useCallback<React.Dispatch<React.SetStateAction<string>>>(
    (value) => {
      setSearchQueryState(value);
      onInitialSearchQueryEdited?.();
    },
    [onInitialSearchQueryEdited]
  );
  const [filters, setFilters] = useState<FilterState>(emptyFilters());
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [savedSearches, setSavedSearches] = useState<SavedSearch[]>([]);
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);
  const [suggestions, setSuggestions] = useState<string[]>([]);
  const [showSuggestions, setShowSuggestions] = useState(false);
  const [activeSuggestion, setActiveSuggestion] = useState(-1);
  const [columnWidths, setColumnWidths] = useState<Record<string, number>>({ ...DEFAULT_WIDTHS });
  const [selectedMonitor, setSelectedMonitor] = useState<UnifiedRuleSummary | null>(null);
  const [lifecycleActionPending, setLifecycleActionPending] = useState(false);
  // Keep `selectedMonitor` in sync with the latest version of itself in the
  // rules list. Without this, an optimistic update at the page level (e.g.
  // toggling `enabled` from the detail flyout) wouldn't reflect back into
  // the flyout's button label / status pill — the flyout would render off
  // a stale snapshot until the user closes and reopens it.
  useEffect(() => {
    if (!selectedMonitor) return;
    // Match the datasource too: a CloudWatch alarm read through two account scopes is two rows
    // with the same id (its ARN), and the open flyout must stay on the row that was clicked.
    const fresh = rules.find(
      (r) => r.id === selectedMonitor.id && r.datasourceId === selectedMonitor.datasourceId
    );
    if (!fresh) return;
    if (fresh !== selectedMonitor) setSelectedMonitor(fresh);
  }, [rules, selectedMonitor]);
  const [showCreatePopover, setShowCreatePopover] = useState(false);
  const [showSaveSearchInput, setShowSaveSearchInput] = useState(false);
  const [saveSearchName, setSaveSearchName] = useState('');
  const searchRef = useRef<HTMLDivElement>(null);
  const tableWrapperRef = useRef<HTMLDivElement>(null);

  // Column-customization UI was removed — render the default visible set.
  const visibleColumns = useMemo(() => new Set(DEFAULT_VISIBLE), []);

  const rowProps = useCallback(
    (item: UnifiedRuleSummary) => ({
      style: selectedIds.has(item.id) ? { backgroundColor: '#F0F5FF' } : undefined,
    }),
    [selectedIds]
  );

  const dsNameMap = useMemo(() => new Map(datasources.map((d) => [d.id, d.name])), [datasources]);
  const dsById = useMemo(() => new Map(datasources.map((d) => [d.id, d])), [datasources]);

  const selectedDatasources = useMemo(
    () =>
      selectedDsIds
        .map((id) => datasources.find((d) => d.id === id))
        .filter((d): d is Datasource => !!d),
    [datasources, selectedDsIds]
  );

  // Logs / Metrics popover entries are grayed out when the parent's selection
  // can't satisfy them: Logs needs at least one OpenSearch datasource, Metrics
  // needs at least one Prometheus. The empty-selection case is "no datasource
  // selected → no create options viable", so gate both. When a selection
  // exists, each option is disabled iff EVERY selected datasource is the wrong
  // type for it — i.e. only-Prometheus disables Logs, only-OpenSearch disables
  // Metrics (symmetric).
  const [logsCreateDisabled, metricsCreateDisabled] = useMemo(() => {
    const selected = selectedDsIds
      .map((id) => datasources.find((d) => d.id === id))
      .filter((d): d is Datasource => !!d);
    if (selected.length === 0) return [true, true];
    return [
      selected.every((d) => d.type === 'prometheus'),
      selected.every((d) => d.type === 'opensearch'),
    ];
  }, [datasources, selectedDsIds]);

  const adCreateDisabled = !selectedDatasources.some(isStandardOpenSearchDatasource);

  const allSuggestions = useMemo(() => buildSuggestions(rules), [rules]);
  const labelKeys = useMemo(() => collectLabelKeys(rules), [rules]);

  // Update suggestions as user types
  useEffect(() => {
    if (!searchQuery) {
      setSuggestions([]);
      return;
    }
    const q = searchQuery.toLowerCase();
    const matches = allSuggestions.filter((s) => s.toLowerCase().includes(q)).slice(0, 10);
    setSuggestions(matches);
  }, [searchQuery, allSuggestions]);

  // Close suggestions on outside click
  useEffect(() => {
    const handler = (e: MouseEvent) => {
      if (searchRef.current && !searchRef.current.contains(e.target as Node)) {
        setShowSuggestions(false);
      }
    };
    document.addEventListener('mousedown', handler);
    return () => document.removeEventListener('mousedown', handler);
  }, []);

  // The Rules tab's own window (picker in the main panel). For CloudWatch rows the Status and
  // Health columns show the state at its end; other rules have no state history. The Status
  // filter's options, counts and matches use the same shown status.
  const rulesTime = useTimeRange({ startKey: RULES_START_TIME_KEY, endKey: RULES_END_TIME_KEY });
  const { stateAt: cloudWatchStateAt } = useCloudWatchStatesAt({
    rules,
    endMs: rulesTime.endMs,
    refreshToken: rulesTime.refreshToken,
    disabled: rulesTime.isInvalid,
  });

  // Filter (sorting is handled by EuiInMemoryTable via the column `sortable` keys)
  const filtered = useMemo(
    () =>
      rules.filter(
        (r) => matchesSearch(r, searchQuery) && matchesFilters(r, filters, cloudWatchStateAt)
      ),
    [rules, searchQuery, filters, cloudWatchStateAt]
  );
  // Pending (optimistic, unconfirmed) rows carry a synthetic id the backend
  // doesn't know yet, so they must not be checkbox-selectable — a bulk delete
  // against a `new-` id would 404.
  const selectableIds = useMemo(
    () => new Set(rules.filter((r) => !isPending(r)).map((r) => r.id)),
    [rules]
  );
  useEffect(() => {
    setSelectedIds((prev) => {
      const next = new Set(Array.from(prev).filter((id) => selectableIds.has(id)));
      return next.size === prev.size ? prev : next;
    });
  }, [selectableIds]);

  // Prune selectedIds that are no longer in the filtered list (e.g., after
  // search/filter changes remove items from view).
  useEffect(() => {
    const visibleIds = new Set(filtered.map((r) => r.id));
    setSelectedIds((prev) => {
      const pruned = new Set([...prev].filter((id) => visibleIds.has(id)));
      return pruned.size === prev.size ? prev : pruned;
    });
  }, [filtered]);

  const activeFilterCount = useMemo(() => {
    let count = 0;
    count += filters.status.length;
    count += filters.severity.length;
    count += filters.monitorType.length;
    count += filters.healthStatus.length;
    count += filters.createdBy.length;
    count += filters.destinations.length;
    for (const vals of Object.values(filters.labels)) count += vals.length;
    return count;
  }, [filters]);

  // Selection
  const toggleSelect = (id: string) => {
    if (!selectableIds.has(id)) return;
    const next = new Set(selectedIds);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    setSelectedIds(next);
  };
  const toggleSelectAll = () => {
    const selectableFiltered = filtered.filter((r) => selectableIds.has(r.id));
    const allSelected =
      selectableFiltered.length > 0 && selectableFiltered.every((r) => selectedIds.has(r.id));
    const next = new Set(selectedIds);
    if (allSelected) selectableFiltered.forEach((r) => next.delete(r.id));
    else selectableFiltered.forEach((r) => next.add(r.id));
    setSelectedIds(next);
  };

  // Saved searches
  const saveCurrentSearch = () => {
    setShowSaveSearchInput(true);
  };
  const loadSavedSearch = (ss: SavedSearch) => {
    setSearchQuery(ss.query);
    setFilters(ss.filters);
  };
  const deleteSavedSearch = (id: string) => {
    setSavedSearches((prev) => prev.filter((s) => s.id !== id));
  };

  // Bulk delete
  const handleBulkDelete = () => {
    const deletableIds = Array.from(selectedIds).filter((id) => selectableIds.has(id));
    if (deletableIds.length === 0) return;
    onDelete(deletableIds);
    setSelectedIds(new Set());
    setShowDeleteConfirm(false);
  };

  const handleLifecycleAction = useCallback(
    async (
      resources: UnifiedRuleSummary[],
      handler?: (resourcesToUpdate: UnifiedRuleSummary[]) => Promise<void> | void
    ) => {
      if (!handler || resources.length === 0 || lifecycleActionPending) return;
      setLifecycleActionPending(true);
      try {
        await handler(resources);
        setSelectedIds(new Set());
      } finally {
        setLifecycleActionPending(false);
      }
    },
    [lifecycleActionPending]
  );

  const cloudWatchIconType = useCloudWatchIconType();
  // Build table columns from visible set
  const tableColumns = useMemo(() => {
    return buildTableColumns({
      visibleColumns,
      filtered,
      selectedIds,
      columnWidths,
      dsNameMap,
      dsById,
      toggleSelect,
      toggleSelectAll,
      setSelectedMonitor,
      cloudWatchStateAt,
      cloudWatchIconType,
    });
    // `toggleSelect`/`toggleSelectAll` are recreated every render; adding them
    // would invalidate this memo every render. The closures only read from
    // `selectedIds`/`filtered` which are in the dep list, so staleness is
    // bounded to the same render cycle as the columns.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    visibleColumns,
    selectedIds,
    filtered,
    dsNameMap,
    dsById,
    columnWidths,
    cloudWatchStateAt,
    cloudWatchIconType,
  ]);

  // Attach DOM-based resize handles to table header cells
  useResizableColumns(tableWrapperRef, columnWidths, setColumnWidths, visibleColumns);

  // Unique values for filter dropdowns
  const uniqueStatuses = useMemo(
    () => collectUniqueValues(rules, (r) => ruleStatusKey(r, cloudWatchStateAt)),
    [rules, cloudWatchStateAt]
  );
  const uniqueSeverities = useMemo(
    () => sortBySeverity(collectUniqueValues(rules, (r) => r.severity)),
    [rules]
  );
  const uniqueTypes = useMemo(() => collectUniqueValues(rules, (r) => r.monitorType), [rules]);
  const uniqueHealth = useMemo(() => collectUniqueValues(rules, (r) => r.healthStatus), [rules]);
  const uniqueCreators = useMemo(() => collectUniqueValues(rules, (r) => r.createdBy), [rules]);

  const updateFilter = <K extends keyof FilterState>(key: K, value: FilterState[K]) => {
    setFilters((prev) => ({ ...prev, [key]: value }));
  };

  const updateLabelFilter = (key: string, values: string[]) => {
    setFilters((prev) => ({
      ...prev,
      labels: { ...prev.labels, [key]: values },
    }));
  };

  const clearAllFilters = () => {
    setFilters(emptyFilters());
    setSearchQuery('');
  };

  const handleSearchKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActiveSuggestion((prev) => Math.min(prev + 1, suggestions.length - 1));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActiveSuggestion((prev) => Math.max(prev - 1, -1));
    } else if (e.key === 'Enter' && activeSuggestion >= 0 && suggestions[activeSuggestion]) {
      e.preventDefault();
      setSearchQuery(suggestions[activeSuggestion]);
      setShowSuggestions(false);
      setActiveSuggestion(-1);
    } else if (e.key === 'Escape') {
      setShowSuggestions(false);
    }
  };

  // Facet helper: count items per value for a given field
  // Count against the search-matched (but not filter-matched) rules so counts update with search
  const searchMatched = useMemo(
    () => rules.filter((r) => matchesSearch(r, searchQuery)),
    [rules, searchQuery]
  );
  // The Regions rows count the same search-matched rules as the other filters.
  const cloudWatchFacet = useMemo(
    () =>
      cloudWatch?.countRegions
        ? { ...cloudWatch, regionCounts: cloudWatch.countRegions(searchMatched) }
        : cloudWatch,
    [cloudWatch, searchMatched]
  );
  const facetCounts = useMemo(() => {
    const counts: Record<string, Record<string, number>> = {
      status: {},
      severity: {},
      monitorType: {},
      healthStatus: {},
      createdBy: {},
    };
    for (const r of searchMatched) {
      const statusKey = ruleStatusKey(r, cloudWatchStateAt);
      counts.status[statusKey] = (counts.status[statusKey] || 0) + 1;
      counts.severity[r.severity] = (counts.severity[r.severity] || 0) + 1;
      counts.monitorType[r.monitorType] = (counts.monitorType[r.monitorType] || 0) + 1;
      counts.healthStatus[r.healthStatus] = (counts.healthStatus[r.healthStatus] || 0) + 1;
      counts.createdBy[r.createdBy] = (counts.createdBy[r.createdBy] || 0) + 1;
    }
    // Label counts
    const labelCounts: Record<string, Record<string, number>> = {};
    for (const key of labelKeys) {
      labelCounts[key] = {};
      for (const r of searchMatched) {
        const v = facetLabels(r)[key];
        if (v) labelCounts[key][v] = (labelCounts[key][v] || 0) + 1;
      }
    }
    return { counts, labelCounts };
  }, [searchMatched, labelKeys, cloudWatchStateAt]);

  // Collapsible facet sections state (shared hook)
  const { toggleFacetCollapse, isCollapsed: isFacetCollapsed } = useFacetCollapse();

  return (
    <EuiResizableContainer className="altResizableContainer">
      {(EuiResizablePanel, EuiResizableButton, { togglePanel }) => {
        return (
          <>
            <EuiResizablePanel
              id="filters-panel"
              initialSize={15}
              minSize="10%"
              mode={['custom', { position: 'top' }]}
              paddingSize="none"
              scrollable={false}
              className="altFiltersPanel"
            >
              <MonitorsFiltersPanel
                rules={rules}
                datasources={datasources}
                selectedDsIds={selectedDsIds}
                onDatasourceChange={onDatasourceChange}
                maxDatasources={maxDatasources}
                onDatasourceCapReached={onDatasourceCapReached}
                datasourceErrorMap={datasourceErrorMap}
                cloudWatch={cloudWatchFacet}
                datasourceLimitMessage={datasourceLimitMessage}
                filters={filters}
                activeFilterCount={activeFilterCount}
                clearAllFilters={clearAllFilters}
                updateFilter={updateFilter}
                updateLabelFilter={updateLabelFilter}
                labelKeys={labelKeys}
                uniqueStatuses={uniqueStatuses}
                uniqueSeverities={uniqueSeverities}
                uniqueTypes={uniqueTypes}
                uniqueHealth={uniqueHealth}
                uniqueCreators={uniqueCreators}
                facetCounts={facetCounts}
                isFacetCollapsed={isFacetCollapsed}
                toggleFacetCollapse={toggleFacetCollapse}
                onToggleOpen={() => togglePanel?.('filters-panel', { direction: 'left' })}
                savedSearches={savedSearches}
                setSavedSearches={setSavedSearches}
                loadSavedSearch={loadSavedSearch}
                deleteSavedSearch={deleteSavedSearch}
                showSaveSearchInput={showSaveSearchInput}
                setShowSaveSearchInput={setShowSaveSearchInput}
                saveSearchName={saveSearchName}
                setSaveSearchName={setSaveSearchName}
                saveCurrentSearch={saveCurrentSearch}
                searchQuery={searchQuery}
              />
            </EuiResizablePanel>

            <EuiResizableButton />

            <EuiResizablePanel
              initialSize={85}
              minSize="400px"
              paddingSize="none"
              scrollable={false}
              className="altContentPanel"
            >
              <MonitorsMainPanel
                rules={rules}
                filtered={filtered}
                loading={loading}
                tableColumns={tableColumns}
                rowProps={rowProps}
                tableWrapperRef={tableWrapperRef}
                searchQuery={searchQuery}
                setSearchQuery={setSearchQuery}
                showSuggestions={showSuggestions}
                setShowSuggestions={setShowSuggestions}
                suggestions={suggestions}
                activeSuggestion={activeSuggestion}
                setActiveSuggestion={setActiveSuggestion}
                handleSearchKeyDown={handleSearchKeyDown}
                searchRef={searchRef}
                activeFilterCount={activeFilterCount}
                clearAllFilters={clearAllFilters}
                selectedIds={selectedIds}
                setSelectedIds={setSelectedIds}
                onCreateMonitor={onCreateMonitor}
                onRefresh={onRefresh}
                refreshing={refreshing}
                logsCreateDisabled={logsCreateDisabled}
                metricsCreateDisabled={metricsCreateDisabled}
                detectorCreateDisabled={adCreateDisabled}
                forecasterCreateDisabled={adCreateDisabled}
                noDatasourceSelected={selectedDsIds.length === 0}
                unreachableDatasources={unreachableDatasources}
                showCreatePopover={showCreatePopover}
                setShowCreatePopover={setShowCreatePopover}
                showDeleteConfirm={showDeleteConfirm}
                setShowDeleteConfirm={setShowDeleteConfirm}
                handleBulkDelete={handleBulkDelete}
                selectedMonitor={selectedMonitor}
                setSelectedMonitor={setSelectedMonitor}
                onDelete={onDelete}
                onClone={onClone}
                onEdit={onEdit}
                onEditDetectorSettings={onEditDetectorSettings}
                onEditDetectorFeatures={onEditDetectorFeatures}
                onEditForecaster={onEditForecaster}
                onStartResources={(resources) => handleLifecycleAction(resources, onStartResources)}
                onStopResources={(resources) => handleLifecycleAction(resources, onStopResources)}
                lifecycleActionPending={lifecycleActionPending}
                onToggleEnabled={onToggleEnabled}
                rulesTime={rulesTime}
                dsById={dsById}
              />
            </EuiResizablePanel>
          </>
        );
      }}
    </EuiResizableContainer>
  );
};
