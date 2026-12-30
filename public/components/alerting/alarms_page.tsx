/*
 * Copyright OpenSearch Contributors
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * Alert Manager UI — top-level container.
 *
 * Owns:
 *   - Datasource selection (persisted per-tab in `localStorage` by name).
 *   - Time-range picker state (persisted per-tab in `sessionStorage` as
 *     date-math strings, defaulting to `now-24h` → `now`). Pagination of the
 *     in-memory alerts list stays local.
 *   - `refreshToken` state bumped by the refresh button next to the picker;
 *     `useAlerts` treats it as an effect dependency so bumping it refetches
 *     without changing the range.
 *
 * Alerts data flows via `useAlerts` — the hook wraps the APM-pattern
 * `AlertingOpenSearchService.listAlerts` transport (no `alarms_client.ts`).
 * Rules data flows via `useRulesData` — the hook owns the rules array,
 * total, loading state, error, and per-datasource warnings.
 *
 * sessionStorage keys:
 *   - `AlertManagerStartTime` — date-math string for picker start.
 *   - `AlertManagerEndTime`   — date-math string for picker end.
 */
import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { EuiLink, EuiTab, EuiTabs } from '@elastic/eui';
import { i18n } from '@osd/i18n';
import { FormattedMessage } from '@osd/i18n/react';
import { toMountPoint } from '../../../../../src/plugins/opensearch_dashboards_react/public';
import { useToast } from '../common/toast';
import {
  ClassifiedErrorToastBody,
  classifiedToastColor,
  classifiedToastText,
  extractClassifiedError,
} from '../common/error';
import { CloudWatchErrorCode, localizeClassified } from '../../../common/error';
import type { ClassifiedError } from '../../../common/error';
import {
  CloudWatchTargets,
  Datasource,
  UnifiedAlertSummary,
  UnifiedRule,
  UnifiedRuleSummary,
} from '../../../common/types/alerting';
import { MonitorsTable } from './monitors_table';
import { CreateMonitor, MonitorFormState } from './create_monitor';
import type { PrometheusFormState } from './create_monitor/create_monitor_types';
import { CreateAdRuleFlyout, CreateAdRuleType } from './create_ad_rule_flyout';
import { EditMonitor } from './create_monitor/edit_monitor';
import { CreateMetricsMonitor, MetricsMonitorFormState } from './create_metrics_monitor';
import { AlertsDashboard } from './alerts_dashboard';
import { AlertDetailFlyout, SourceRuleStatus } from './alert_detail_flyout';
import { AnomalyDetailFlyout } from './anomaly_detail_flyout';
import { CloudWatchAlarmDetailFlyout } from './cloudwatch_alarm_detail_flyout';
import { NotificationRoutingPanel } from './notification_routing_panel';
import { TabRowActionsProvider } from './tab_row_actions';
import { HeaderControlledComponentsWrapper } from '../../plugin_helpers/plugin_headerControl';
import type { MonitorBackendType } from './monitor_form_components';
import { useAlerts } from './hooks/use_alerts';
import { useAlertingPluginAvailability } from './hooks/use_alerting_plugin_availability';
import { useAlertingPageToasts } from './hooks/use_alerting_page_toasts';
import { useDatasourceSelection } from './hooks/use_datasource_selection';
import { useMonitorMutations } from './hooks/use_monitor_mutations';
import { useRulesData } from './hooks/use_rules_data';
import { AlertingOpenSearchService } from './query_services/alerting_opensearch_service';
import { useTimeRange } from './hooks/use_time_range';
import { coreRefs } from '../../framework/core_refs';
import { setNavBreadCrumbs } from '../../../common/utils/set_nav_bread_crumbs';
import { observabilityID, observabilityTitle } from '../../../common/constants/shared';
import {
  ALERT_MANAGER_MAX_CLOUDWATCH_PAIRS,
  ALERT_MANAGER_MAX_DATASOURCES_SETTING,
} from '../../../common/constants/alerting_settings';
import {
  clampToDatasourceCap,
  cloudWatchScopeKeyOf,
  decodeCloudWatchDatasourceId,
} from '../../../common/services/alerting/cloudwatch_datasource_id';
import type { DatasourceFacetCloudWatch } from './datasource_facet';
import { transformPplFormToPayload } from '../../../common/services/alerting/form_transforms';
import { PPL_MONITOR_NAME_MAX } from '../../../common/services/alerting/validators';
import { showMonitorCreatedToast } from './toast_helpers';
import { isAdResourceRunning, isDetectorRule, isForecasterRule } from './shared_constants';
import './alerting.scss';
import type { OpenSearchFormState } from './create_monitor/create_monitor_types';
import {
  countCloudWatchItemsByRegion,
  cloudWatchRegionIssues,
  extractPplValidationError,
  extractServerErrorMessage,
  extractServerErrorStatus,
  formStateToRule,
  hasPersistedTimeRange,
  rangeCoveringActiveAlerts,
  resolveDatasourceTokens,
} from './alarms_page_helpers';
import { usePendingRules } from './hooks/use_pending_rules';
import {
  applyCloudWatchRegionChange,
  sanitizeCloudWatchRegions,
} from './hooks/use_cloudwatch_regions';
import { key as pendingRuleKey, PendingEntry } from './monitors_table/pending_rules';

// ============================================================================
// Main Page Component
// ============================================================================
interface AlarmsPageProps {
  /** Datasources sourced from saved-object types (data-source + data-connection). */
  datasources: Datasource[];
  /** True while the initial datasource discovery is pending. */
  datasourcesLoading: boolean;
  /** True while the CloudWatch datasources are loading (they aren't in `datasources` yet). */
  cloudWatchLoading?: boolean;
  /** True when the CloudWatch accounts couldn't be read (only the single CloudWatch row is listed). */
  cloudWatchFailed?: boolean;
  /** Reads the CloudWatch accounts again after a failure. */
  onCloudWatchRetry?: () => void;
  /** Datasource names/ids to pre-select on first mount (from uiSettings). */
  defaultDatasources: string[];
  /** Cap on concurrently selected datasources (from uiSettings). */
  maxDatasources: number;
  /** The CloudWatch source's account scopes and regions, when it reported them. */
  cloudWatchTargets?: CloudWatchTargets;
  /** The selected CloudWatch regions. */
  cloudWatchRegions?: string[];
  /** Stores a new CloudWatch region selection. */
  onCloudWatchRegionsChange?: (regions: string[]) => void;
}

type TabId = 'alerts' | 'rules' | 'routing';
interface AdEditTarget {
  ruleType: CreateAdRuleType;
  id: string;
  datasourceId: string;
  initialStep?: 'define' | 'model';
}

type AdResourceLifecycleAction = 'start' | 'stop';

/**
 * Parse a hash-route deep link of the form `#/rules?q=<query>&ds=<dsId>`
 * into the tab to land on, an optional initial search query, and an
 * optional datasource id to add to the selection on mount. Returns an
 * empty object on any unknown shape so the caller keeps its default
 * state (Alerts tab, empty search, persisted DS selection). Tested
 * through `<AlarmsPage>` mount tests.
 *
 * The `ds` param exists because deep-links from SLO detail (BUG-12) and
 * any future cross-app entry point need to land the user on a filter
 * selection that *includes* the rules they came to look at — without
 * `ds`, the persisted last-used selection wins and an SLO whose rules
 * live on a Prometheus datasource the user just unchecked silently
 * shows zero matches.
 */
export function parseAlarmsHashRoute(hash: string): {
  tab?: TabId;
  q?: string;
  ds?: string;
} {
  if (!hash) return {};
  // Strip leading `#` then `/`. The hash router's URLs are
  // `#/rules?q=…` or `#/routing` etc.
  const stripped = hash.replace(/^#\/?/, '');
  if (stripped.length === 0) return {};
  const [pathPart, queryPart = ''] = stripped.split('?', 2);
  const segment = pathPart.split('/')[0];
  const tab: TabId | undefined =
    segment === 'rules' || segment === 'alerts' || segment === 'routing' ? segment : undefined;
  let q: string | undefined;
  let ds: string | undefined;
  if (queryPart) {
    try {
      const params = new URLSearchParams(queryPart);
      const rawQ = params.get('q');
      if (rawQ && rawQ.trim()) q = rawQ;
      const rawDs = params.get('ds');
      if (rawDs && rawDs.trim()) ds = rawDs;
    } catch {
      // Malformed query string — treat as no params rather than throwing.
    }
  }
  return { tab, q, ds };
}

/** A parsed deep link plus `seq`, which counts link arrivals. */
type AlarmsDeepLink = ReturnType<typeof parseAlarmsHashRoute> & { seq: number };

const TAB_LABELS: Record<TabId, string> = {
  alerts: i18n.translate('observability.alerting.alarmsPage.tabLabel.alerts', {
    defaultMessage: 'Alerts',
  }),
  rules: i18n.translate('observability.alerting.alarmsPage.tabLabel.rules', {
    defaultMessage: 'Rules',
  }),
  routing: i18n.translate('observability.alerting.alarmsPage.tabLabel.routing', {
    defaultMessage: 'Routing',
  }),
};

/**
 * Build the payload for Prometheus rule create/edit/clone operations.
 * The PromQL query itself defines the alert condition — no separate
 * operator/threshold is sent.
 */
function buildPrometheusRulePayload(opts: {
  name: string;
  query: string;
  forDuration: string;
  evaluationInterval: string;
  labels: Record<string, string>;
  annotations: Record<string, string>;
  enabled: boolean;
  groupName?: string;
  /**
   * Allow replacing an existing same-named rule in the group. Edit flows set
   * this; create flows leave it false so the server rejects a name collision
   * (409) instead of silently overwriting.
   */
  overwrite?: boolean;
}) {
  return {
    name: opts.name,
    query: opts.query,
    forDuration: opts.forDuration,
    evaluationInterval: opts.evaluationInterval,
    labels: opts.labels,
    annotations: opts.annotations,
    enabled: opts.enabled,
    ...(opts.groupName ? { groupName: opts.groupName } : {}),
    ...(opts.overwrite ? { overwrite: true } : {}),
  };
}

/**
 * Build a clone name that doesn't collide with an existing rule on the same
 * datasource. Tries the bare suffix first (`makeSuffix(1)`, e.g. ` (Copy)`),
 * then numbered variants (`makeSuffix(2)` → ` (Copy 2)`, …) until it finds a
 * name the `isTaken` predicate reports as free. Each candidate is capped at
 * `maxLen` by trimming the BASE name — never the suffix — so the disambiguator
 * is always preserved. A bounded attempt count guarantees termination even
 * against a pathological set of existing names; the final fallback appends a
 * timestamp to stay unique.
 */
function buildUniqueCloneName(
  baseName: string,
  makeSuffix: (n: number) => string,
  isTaken: (candidate: string) => boolean,
  maxLen: number
): string {
  const withSuffix = (suffix: string): string => {
    // Trim by CODE POINTS, not UTF-16 units, so a boundary that falls inside a
    // surrogate pair (emoji / astral CJK) doesn't split the character into a
    // lone half (which renders as U+FFFD). `[...str]` iterates code points.
    // Measure the suffix in code points too so the budget stays consistent (all
    // current suffixes are ASCII, so this is defensive against future ones).
    const codePoints = [...baseName];
    const suffixLen = [...suffix].length;
    const base =
      codePoints.length + suffixLen > maxLen
        ? codePoints.slice(0, Math.max(0, maxLen - suffixLen)).join('')
        : baseName;
    return `${base}${suffix}`;
  };
  const MAX_ATTEMPTS = 1000;
  for (let n = 1; n <= MAX_ATTEMPTS; n++) {
    const candidate = withSuffix(makeSuffix(n));
    if (!isTaken(candidate)) return candidate;
  }
  // Practically unreachable — a thousand same-named clones on one datasource.
  // Guarantee a unique name rather than loop forever.
  return withSuffix(`${makeSuffix(1)}-${Date.now()}`);
}

/**
 * The scope id of a CloudWatch datasource that reads through a source-defined account scope
 * (e.g. a data connection). Undefined for the default scope and for any other datasource.
 */
function cloudWatchScopeIdOf(datasourceId: string): string | undefined {
  return decodeCloudWatchDatasourceId(datasourceId)?.scopeId;
}

export const AlarmsPage: React.FC<AlarmsPageProps> = ({
  datasources,
  datasourcesLoading,
  cloudWatchLoading = false,
  cloudWatchFailed = false,
  onCloudWatchRetry,
  defaultDatasources,
  maxDatasources,
  cloudWatchTargets,
  cloudWatchRegions,
  onCloudWatchRegionsChange,
}) => {
  const mutations = useMonitorMutations();
  const osService = useMemo(() => new AlertingOpenSearchService(), []);

  // Deep-link parsing — when SLO detail (or any other surface) navigates to
  // `#/rules?q=<rulename>&ds=<dsId>` we want to land on the Rules tab with
  // the search box pre-filled and the right datasource selected. Tracked as
  // state with a `hashchange` listener so cross-tab deep-links from inside
  // the alerting app itself (e.g. the alert-detail flyout's "Open monitor"
  // button — BUG-14) re-apply the params; otherwise `navigateToApp` within
  // the same app would change `window.location.hash` without re-mounting
  // this component, and the static one-shot read would miss the update.
  // The hash-router lives at
  // `/<basepath>/app/observability-alerting#/rules?q=…`, so the `?q=…` is a
  // tail of `location.hash`, not `location.search`.
  //
  // `seq` counts arrivals so a repeated link (same `q`, same `ds`) still
  // re-applies. The params belong to the link, not the page: a tab click
  // clears them (see `handleTabClick`), so they never re-seed a tab after the
  // user has moved on.
  const [deepLink, setDeepLink] = useState<AlarmsDeepLink>(() => ({
    ...parseAlarmsHashRoute(window.location.hash),
    seq: 0,
  }));
  useEffect(() => {
    const onHashChange = () =>
      setDeepLink((prev) => ({ ...parseAlarmsHashRoute(window.location.hash), seq: prev.seq + 1 }));
    window.addEventListener('hashchange', onHashChange);
    return () => window.removeEventListener('hashchange', onHashChange);
  }, []);
  const [activeTab, setActiveTab] = useState<TabId>(deepLink.tab ?? 'alerts');
  // The tab row's controls slot. A state ref, so the tabs re-render and portal
  // into it once it mounts.
  const [tabActionsEl, setTabActionsEl] = useState<HTMLDivElement | null>(null);
  // Where that slot lives: the page title row's right-side controls when the
  // header supports them (the same check as HeaderControlledComponentsWrapper),
  // else the tab row. The slot element is memoized so the header mounts it once.
  const headerControlsEnabled = !!(
    coreRefs.chrome?.navGroup.getNavGroupEnabled() && coreRefs.navigation?.ui.HeaderControl
  );
  const headerSlot = useMemo(
    () => [
      <div
        key="alertManagerTabActions"
        ref={setTabActionsEl}
        className="altHeaderActions"
        data-test-subj="alertManagerTabActions"
      />,
    ],
    []
  );
  // Switch tab whenever the deep-link updates with a valid tab. Uses the
  // full `deepLink` object as the dependency (not just `.tab`) so that
  // repeated navigations to the same tab (e.g. #/rules?q=A then #/rules?q=B)
  // still re-apply the tab switch even when the user has manually clicked
  // away to a different tab in between.
  useEffect(() => {
    if (deepLink.tab) setActiveTab(deepLink.tab);
  }, [deepLink]);

  // Mirror the active tab into the URL hash so reload / bookmark / back-button
  // round-trip the user's selection. Skipped when the hash already matches
  // (avoids redundant history entries on same-tab clicks).
  //
  // Deep-link query params (`q=…&ds=…`) are intentionally not preserved on
  // user-initiated tab clicks — a stale filter from an inbound link
  // shouldn't follow the user into the Alerts / Routing tabs they navigate
  // to next, or come back when they return to the tab the link opened. Both
  // the URL and the `deepLink` state drop them: tabs unmount on switch and
  // re-seed their search box from `deepLink.q` when they mount again.
  //
  // `replaceState` does NOT fire `hashchange`, which is exactly what we
  // want here: we've already updated `activeTab` directly, and firing the
  // event would round-trip back through the deep-link `useEffect` for no
  // benefit. `navigateToApp` would force a remount; `replaceState` is the
  // cheapest path that still updates the URL bar.
  const handleTabClick = useCallback((next: TabId) => {
    setActiveTab(next);
    setDeepLink((prev) => (prev.tab || prev.q || prev.ds ? { seq: prev.seq } : prev));
    const desiredHash = `#/${next}`;
    if (window.location.hash !== desiredHash) {
      window.history.replaceState(null, '', desiredHash);
    }
  }, []);

  // Once the user edits a search a link seeded, the link's `q` in the URL no
  // longer describes the page — drop it so a reload doesn't bring back a
  // search they cleared. The `deepLink` state is left alone: the tab already
  // holds the user's own query, and the state is cleared on the next tab click.
  // Only `q` is dropped: `ds` still names the datasource the link selected, so
  // a reload keeps it selected.
  const handleLinkedSearchEdited = useCallback(() => {
    const { tab, q, ds } = parseAlarmsHashRoute(window.location.hash);
    if (!tab || !q) return;
    const rest = ds ? `?${new URLSearchParams({ ds }).toString()}` : '';
    window.history.replaceState(null, '', `#/${tab}${rest}`);
  }, []);
  // The tab a link's `q` was meant for. A link without a tab opens Alerts.
  const linkedSearchFor = (tab: TabId): string | undefined =>
    (deepLink.tab ?? 'alerts') === tab ? deepLink.q : undefined;

  // ---- Datasource selection (priority order + persistence) ----
  const { selectedDsIds, setSelectedDsIds } = useDatasourceSelection({
    datasources,
    datasourcesLoading,
    cloudWatchLoading,
    cloudWatchUnavailable: cloudWatchFailed,
    defaultDatasources,
    maxDatasources,
  });

  // The Data source filter's limit message: shown inline under the filter's search when a
  // selection is refused, and cleared by the next selection change (a click, a region change
  // or a deep link).
  // Each refusal gets a new `seq`, used as the key of the rendered message, so a repeated
  // refusal replaces the text in the filter's live region and is announced again.
  const [datasourceLimit, setDatasourceLimit] = useState<{
    message: React.ReactNode;
    seq: number;
  }>();
  const setDatasourceLimitMessage = useCallback((message: React.ReactNode | undefined) => {
    setDatasourceLimit((prev) =>
      message === undefined ? undefined : { message, seq: (prev?.seq ?? 0) + 1 }
    );
  }, []);
  const datasourceLimitMessage = useMemo(
    () =>
      datasourceLimit ? (
        <React.Fragment key={datasourceLimit.seq}>{datasourceLimit.message}</React.Fragment>
      ) : undefined,
    [datasourceLimit]
  );

  // Apply the deep-link `ds` once the datasource list is hydrated so the
  // landing tab actually has rows to show. Without this, a deep-link from
  // SLO detail (BUG-12) or the alert-detail flyout (BUG-14) lands on
  // Rules tab with the persisted DS selection — and if the linked DS
  // isn't in that selection the rules table renders zero matches even
  // though the rules exist. We *augment* (not replace) the persisted
  // selection so the user doesn't lose unrelated DS picks; if the cap
  // would be exceeded we slice off the oldest entries.
  //
  // Tracked by the link's `seq` so each deep-link applies once even though
  // the effect's deps churn on every selection change, and a later link to
  // the same datasource (after the user unchecked it) still re-applies.
  const lastAppliedDsSeqRef = useRef<number | undefined>(undefined);
  useEffect(() => {
    const dsId = deepLink.ds;
    if (!dsId) return;
    if (datasourcesLoading) return;
    // Wait for the CloudWatch accounts too, so the stored ones are restored first and the link
    // adds to them (a CloudWatch link also needs its row listed). The update reads the latest
    // selection, which the restore may have just changed.
    if (cloudWatchLoading) return;
    if (lastAppliedDsSeqRef.current === deepLink.seq) return;
    if (!datasources.some((d) => d.id === dsId)) return;
    lastAppliedDsSeqRef.current = deepLink.seq;
    setSelectedDsIds((prev) =>
      prev.includes(dsId) ? prev : clampToDatasourceCap([...prev, dsId], maxDatasources)
    );
    // The selection changed, so a refusal shown before no longer applies.
    setDatasourceLimitMessage(undefined);
  }, [
    deepLink.ds,
    deepLink.seq,
    datasources,
    datasourcesLoading,
    cloudWatchLoading,
    setSelectedDsIds,
    setDatasourceLimitMessage,
    maxDatasources,
  ]);

  // Probe each OS datasource once on mount to confirm `opensearch-alerting`
  // is installed. Without this check, users with the OSD feature flag on
  // but a vanilla cluster see cryptic transport errors at every interaction.
  const alertingAvailability = useAlertingPluginAvailability(datasources);

  // ---- Time-range state ----
  const {
    startTime,
    endTime,
    startMs,
    endMs,
    refreshToken,
    onTimeChange: handleTimeChange,
    onRefresh: handleRefreshTime,
    bumpRefreshToken,
  } = useTimeRange();

  // ---- Alerts data (migrated off inline fetchAlerts onto useAlerts) ----
  const alertsState = useAlerts({
    dsIds: selectedDsIds,
    startTime,
    endTime,
    refreshToken,
  });
  const { data: alertsData, isLoading: alertsLoading, error: alertsError } = alertsState;

  // Optimistic ack overrides — keyed by alertId. The hook owns the alerts
  // array (single source of truth), so we layer the user's pending acks
  // on top in render rather than mutating the hook's data. Cleared per-id
  // once a refetch confirms the ack landed (or the id disappears from the
  // list, e.g. retention drop). Without this, clicking Acknowledge feels
  // unresponsive because the Prometheus historical-reconstruction refetch
  // can take seconds before the row state visibly flips.
  const [ackOverrides, setAckOverrides] = useState<
    Record<string, { state: 'acknowledged'; lastUpdated: string }>
  >({});

  // Public-facing projections. Kept in the same shape the rest of this
  // component consumed before the migration so the downstream code didn't
  // have to change. Behaviorally identical to the old `alerts`/`alertsTotal`
  // state but now driven by the hook.
  const rawAlerts: UnifiedAlertSummary[] = useMemo(() => alertsData?.results || [], [alertsData]);
  const alerts: UnifiedAlertSummary[] = useMemo(() => {
    if (Object.keys(ackOverrides).length === 0) return rawAlerts;
    return rawAlerts.map((a) => {
      const ov = ackOverrides[a.id];
      return ov ? { ...a, state: ov.state, lastUpdated: ov.lastUpdated } : a;
    });
  }, [rawAlerts, ackOverrides]);
  const alertsTotal = alerts.length;

  // Open on a range that shows the active alerts: when nothing set a range yet this session and
  // an active alert started before the default 24h (e.g. an alarm active for 63 days), move the
  // picker to cover it, so the timeline isn't empty and the picker says what it shows. Once
  // only; a range the user picks afterwards stays.
  const [autoRangePending, setAutoRangePending] = useState(() => !hasPersistedTimeRange());
  useEffect(() => {
    // Wait for a loaded, non-empty list (the first fetch can run before datasources resolve).
    if (!autoRangePending || alertsLoading || rawAlerts.length === 0) return;
    setAutoRangePending(false);
    // The user picked a range in the meantime: leave it.
    if (hasPersistedTimeRange()) return;
    const start = rangeCoveringActiveAlerts(rawAlerts);
    if (start) handleTimeChange({ start, end: 'now' });
  }, [autoRangePending, alertsLoading, rawAlerts, handleTimeChange]);

  // Drop overrides whose target alert is now acknowledged on the server
  // (or has fallen out of the result set entirely). Runs after every hook
  // refetch — keeps the override map from leaking memory across many acks.
  useEffect(() => {
    setAckOverrides((prev) => {
      if (Object.keys(prev).length === 0) return prev;
      let changed = false;
      const next = { ...prev };
      const byId = new Map(rawAlerts.map((a) => [a.id, a]));
      for (const id of Object.keys(prev)) {
        const live = byId.get(id);
        if (!live || live.state === 'acknowledged') {
          delete next[id];
          changed = true;
        }
      }
      return changed ? next : prev;
    });
  }, [rawAlerts]);
  // A status names its datasource by the server's name; the page shows its own row name, matched
  // by id (a datasource the server couldn't resolve is named by its id).
  const datasourceDisplayName = useCallback(
    (s: { datasourceId: string; datasourceName: string }) =>
      datasources.find((d) => d.id === s.datasourceId)?.name ?? s.datasourceName,
    [datasources]
  );
  const alertsWarnings = useMemo(() => {
    const failed = (alertsData?.datasourceStatus || []).filter(
      (s) => s.status === 'error' || !!s.error
    );
    return failed.map((s) => ({
      datasourceId: s.datasourceId,
      datasourceName: datasourceDisplayName(s),
      error:
        s.error ||
        i18n.translate('observability.alerting.alarmsPage.unknownError', {
          defaultMessage: 'Unknown error',
        }),
      errorDetail: s.errorDetail,
    }));
  }, [alertsData, datasourceDisplayName]);
  // Backend hints surfaced through the dashboard banner props.
  const alertsTruncated = (alertsData?.datasourceStatus || []).some((s) => s.truncated);
  const alertsFallbackHints = useMemo(
    () =>
      (alertsData?.datasourceStatus || [])
        .filter((s) => s.fallback)
        .map((s) => ({
          datasourceName: datasourceDisplayName(s),
          fallback: s.fallback!,
        })),
    [alertsData, datasourceDisplayName]
  );
  const alertsErrorMessage =
    alertsError instanceof Error ? alertsError.message : alertsError ? String(alertsError) : null;

  // Pagination state: previously `alertsPage` / `alertsPageSize` lived here
  // to feed the old inline `fetchAlerts` callback. `useAlerts` returns the
  // full dataset (server doesn't paginate the unified endpoint), so local
  // alerts pagination state is no longer needed — `AlertsDashboard` slices
  // the results client-side via `EuiInMemoryTable`.

  // ---- Rules data ----
  const {
    rules,
    rulesTotal,
    isLoading: dataLoading,
    error,
    warnings: rulesWarnings,
    truncatedDatasourceNames: rulesTruncatedDatasources,
    setRules,
    setRulesTotal,
    refetch: refetchRules,
    backgroundRefetch: backgroundRefetchRules,
  } = useRulesData({ selectedDsIds });

  // Keep the rules list fresh without a manual reload. A rule created
  // elsewhere (e.g. the Metrics page "Create alert rule" flyout) only lands
  // in the unified list once Cortex's querier has loaded and first-evaluated
  // it, which can lag the create by up to the rule's evaluation interval — so
  // the initial mount fetch can miss it and the list would otherwise stay
  // stale until a filter toggle. Refetch when the user switches INTO the Rules
  // tab so a freshly-created rule shows up on navigation.
  const prevTabRef = useRef(activeTab);
  useEffect(() => {
    if (activeTab === 'rules' && prevTabRef.current !== 'rules') {
      refetchRules();
    }
    prevTabRef.current = activeTab;
  }, [activeTab, refetchRules]);

  // Also refetch when the window/tab regains focus, so returning to an
  // already-open Alerts app re-syncs (e.g. after creating a rule in another
  // browser tab). Uses the BACKGROUND refetch (no spinner, no error/warning
  // banner clobber) — a silent refocus re-sync, matching the 15s poll's
  // intent. `focus` and `visibilitychange` both fire when refocusing a
  // window, so throttle to one refetch per second to avoid a double request.
  const lastFocusRefetchRef = useRef(0);
  useEffect(() => {
    const onVisible = () => {
      if (document.visibilityState !== 'visible') return;
      const nowMs = Date.now();
      if (nowMs - lastFocusRefetchRef.current < 1000) return;
      lastFocusRefetchRef.current = nowMs;
      backgroundRefetchRules();
    };
    window.addEventListener('focus', onVisible);
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      window.removeEventListener('focus', onVisible);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [backgroundRefetchRules]);

  // While the Rules tab is open and visible, poll silently every 15s so a rule
  // that was just created — here or from the Metrics page — shows on its own
  // once Cortex's querier has loaded it, without the user clicking Refresh.
  // Background refetch = no spinner / no error-banner clobber.
  useEffect(() => {
    if (activeTab !== 'rules') return undefined;
    const intervalId = window.setInterval(() => {
      if (document.visibilityState === 'visible') backgroundRefetchRules();
    }, 15000);
    return () => window.clearInterval(intervalId);
  }, [activeTab, backgroundRefetchRules]);

  const [deletedRuleIds, setDeletedRuleIds] = useState<Set<string>>(new Set());
  const [showCreateMonitor, setShowCreateMonitor] = useState(false);

  // Inline error surface for the PPL editor — set when the most recent
  // create/update returns a `PPL Query validation failed: ...` 400 (BUG-4).
  // Cleared as soon as the user edits the query, the flyout closes, or a
  // subsequent save succeeds.
  const [pplSubmitError, setPplSubmitError] = useState<string | null>(null);

  // Build a (dsId, name) lookup over the currently-loaded rules, used by the
  // create/edit flyouts to flag duplicates inline before submit (BUG-1).
  // Comparison is case-insensitive against the trimmed candidate, matching
  // how a human reads alert lists. Note: this only knows about rules the
  // datasource filter has surfaced — saving against an unselected DS could
  // still create a same-name monitor on that DS, but that's a much narrower
  // footgun than the original "two identical names on the same cluster".
  // Duplicate-rule detection. Prometheus rule identity is (datasource, group,
  // name), so when a `group` is supplied the collision is scoped to that group
  // — this lets a user legitimately keep `HighLatency` in two different groups
  // without a false "already exists". When no group is supplied (OpenSearch/PPL
  // monitors, which have no group) the check falls back to datasource-wide.
  const isRuleNameTaken = useCallback(
    (name: string, dsId: string, group: string | undefined, excludeRuleId?: string) => {
      const trimmed = name.trim().toLowerCase();
      if (!trimmed) return false;
      const g = group?.trim().toLowerCase();
      return rules.some(
        (r) =>
          r.id !== excludeRuleId &&
          !deletedRuleIds.has(r.id) &&
          r.datasourceId === dsId &&
          r.name.trim().toLowerCase() === trimmed &&
          (g === undefined || g === '' || (r.group ?? '').trim().toLowerCase() === g)
      );
    },
    [rules, deletedRuleIds]
  );

  const isNameTakenForCreate = useCallback(
    (name: string, dsId: string, group?: string) => isRuleNameTaken(name, dsId, group),
    [isRuleNameTaken]
  );

  const buildIsNameTakenForEdit = useCallback(
    (excludeRuleId: string) => (name: string, dsId: string, group?: string) =>
      isRuleNameTaken(name, dsId, group, excludeRuleId),
    [isRuleNameTaken]
  );
  // The popover's "Logs" entry maps to an OpenSearch monitor and "Metrics"
  // maps to a Prometheus rule. When the user picks Logs the flyout is forced
  // to the OS variant via this override even if the parent-page selected
  // datasource happens to be Prometheus.
  const [createBackendType, setCreateBackendType] = useState<MonitorBackendType | null>(null);
  const [createAdRuleType, setCreateAdRuleType] = useState<CreateAdRuleType | null>(null);
  const [editTarget, setEditTarget] = useState<{
    dsId: string;
    ruleId: string;
  } | null>(null);
  const [editAdTarget, setEditAdTarget] = useState<AdEditTarget | null>(null);
  const [selectedAlert, setSelectedAlert] = useState<UnifiedAlertSummary | null>(null);
  const { setToast: addToast } = useToast();

  // Optimistic "pending rule" cache. A freshly-created Prometheus/metrics rule
  // is persisted synchronously but only appears in the querier-backed list
  // ~60s+ later; this layers an optimistic row on top and reconciles it against
  // each background poll / refetch (no dedicated timer). A poll that hasn't
  // seen the rule means "not propagated yet", so eviction on timeout warns
  // softly rather than reporting a failure.
  const warnedPendingKeysRef = useRef<Set<string>>(new Set());
  const { mergedRules, addPending, dropPendingOutsideDsIds } = usePendingRules({
    rules,
    deletedRuleIds,
    selectedDsIds,
    onEvictWarning: (entry) => {
      // One warning per key — reconcile can surface the same eviction on the
      // same tick from multiple triggers.
      if (warnedPendingKeysRef.current.has(entry.key)) return;
      warnedPendingKeysRef.current.add(entry.key);
      addToast(
        i18n.translate('observability.alerting.alarmsPage.toast.pendingRuleUnconfirmed.title', {
          defaultMessage: "'{name}' isn't showing up yet",
          values: { name: entry.optimisticRule.name },
        }),
        'warning',
        i18n.translate('observability.alerting.alarmsPage.toast.pendingRuleUnconfirmed.body', {
          defaultMessage:
            "The rule was submitted but the querier hasn't confirmed it after 2 minutes. It may still appear — click Refresh, or check the datasource is reachable.",
        })
      );
    },
  });

  // Register an optimistic pending row after a successful create/clone POST.
  // The row is keyed on the create payload's (dsId, group, name) so it lines up
  // with the eventual querier row; forcing `status: 'pending'` makes it render
  // as the pending badge and keeps its actions disabled (its synthetic id would
  // 404). See `pending_rules.ts`.
  const addOptimisticPending = useCallback(
    (
      rule: UnifiedRuleSummary,
      dsId: string,
      group: string | undefined,
      name: string,
      origin: PendingEntry['origin']
    ) => {
      const entryKey = pendingRuleKey(dsId, group, name);
      // Re-adding this key means a fresh create (e.g. a retry after a timeout);
      // `pendingRulesStore.add` resets its clock, so clear any prior "didn't
      // show up" warning too — otherwise a second timeout for the same rule
      // would be silently suppressed by the once-per-key guard below.
      warnedPendingKeysRef.current.delete(entryKey);
      addPending({
        key: entryKey,
        dsId,
        optimisticRule: { ...rule, datasourceId: dsId, group, status: 'pending' },
        attempts: 0,
        createdAt: Date.now(),
        origin,
      });
    },
    [addPending]
  );

  const handleNavigateToDetectorResults = useCallback((href: string) => {
    if (coreRefs.application?.navigateToUrl) {
      coreRefs.application.navigateToUrl(href);
      return;
    }
    window.location.assign(href);
  }, []);

  const visibleRules = useMemo(
    () => mergedRules.filter((r) => !deletedRuleIds.has(r.id)),
    [mergedRules, deletedRuleIds]
  );

  // Whether the open alert's monitor is still in the rules list, so the flyout
  // can say the monitor was deleted instead of linking to an empty Rules tab.
  // Only OpenSearch alerts carry a monitor id that equals a rule id, and the
  // answer is `unknown` unless that datasource's rules loaded completely.
  const listedRuleStatus = useMemo<SourceRuleStatus>(() => {
    if (!selectedAlert || selectedAlert.datasourceType !== 'opensearch') return 'unknown';
    const monitorId = selectedAlert.monitorId ?? selectedAlert.labels?.monitor_id;
    if (!monitorId || dataLoading || error) return 'unknown';
    const dsName = datasources.find((d) => d.id === selectedAlert.datasourceId)?.name;
    if (
      !selectedDsIds.includes(selectedAlert.datasourceId) ||
      (dsName &&
        (rulesTruncatedDatasources.includes(dsName) ||
          rulesWarnings.some((w) => w.datasourceName === dsName)))
    ) {
      return 'unknown';
    }
    return visibleRules.some(
      (r) => r.datasourceId === selectedAlert.datasourceId && r.id === monitorId
    )
      ? 'exists'
      : 'missing';
  }, [
    selectedAlert,
    dataLoading,
    error,
    datasources,
    selectedDsIds,
    rulesTruncatedDatasources,
    rulesWarnings,
    visibleRules,
  ]);

  // The rules list can be older than the alerts (it refreshes on Rules-tab
  // entry, focus and its poll), so a monitor created since it loaded would read
  // as missing. Confirm "missing" with a lookup of the monitor itself before
  // the flyout says it was deleted: a 404 confirms it, anything else leaves the
  // answer `unknown`, and a hit refreshes the list (once per monitor). Only a
  // confirmed `missing` is kept for the life of the page — a deleted monitor
  // doesn't come back. `exists` / `unknown` are dropped whenever the rules
  // list refetches, so a monitor deleted while the page is open is looked up
  // again rather than keeping its "Open rule".
  const selectedMonitorKey =
    selectedAlert && listedRuleStatus === 'missing'
      ? `${selectedAlert.datasourceId}\u0000${
          selectedAlert.monitorId ?? selectedAlert.labels?.monitor_id
        }`
      : undefined;
  const [monitorLookups, setMonitorLookups] = useState<Record<string, SourceRuleStatus>>({});
  const monitorLookupsStartedRef = useRef(new Set<string>());
  const monitorRefetchedRef = useRef(new Set<string>());
  useEffect(() => {
    setMonitorLookups((prev) => {
      const keep = Object.entries(prev).filter(([, status]) => status === 'missing');
      if (keep.length === Object.keys(prev).length) return prev;
      for (const key of Object.keys(prev)) {
        if (prev[key] !== 'missing') monitorLookupsStartedRef.current.delete(key);
      }
      return Object.fromEntries(keep);
    });
  }, [rules]);
  const selectedMonitorLookup = selectedMonitorKey ? monitorLookups[selectedMonitorKey] : undefined;
  useEffect(() => {
    if (!selectedAlert || !selectedMonitorKey || selectedMonitorLookup) return;
    if (monitorLookupsStartedRef.current.has(selectedMonitorKey)) return;
    monitorLookupsStartedRef.current.add(selectedMonitorKey);
    const key = selectedMonitorKey;
    const monitorId = selectedAlert.monitorId ?? selectedAlert.labels?.monitor_id ?? '';
    // The id is always an OpenSearch monitor id, so say so: the server then
    // doesn't try other rule types for it.
    osService.getRuleDetail(selectedAlert.datasourceId, monitorId, 'monitor').then(
      () => {
        setMonitorLookups((prev) => ({ ...prev, [key]: 'exists' }));
        // Refresh the list so it picks the monitor up — once, so a list that
        // still lacks it can't loop lookup → refetch → lookup.
        if (!monitorRefetchedRef.current.has(key)) {
          monitorRefetchedRef.current.add(key);
          backgroundRefetchRules();
        }
      },
      (err: unknown) => {
        const e = err as { response?: { status?: number }; body?: { statusCode?: number } };
        const status = e?.response?.status ?? e?.body?.statusCode;
        setMonitorLookups((prev) => ({ ...prev, [key]: status === 404 ? 'missing' : 'unknown' }));
      }
    );
  }, [selectedAlert, selectedMonitorKey, selectedMonitorLookup, osService, backgroundRefetchRules]);
  const selectedAlertRuleStatus: SourceRuleStatus = selectedMonitorKey
    ? (selectedMonitorLookup ?? 'unknown')
    : listedRuleStatus;

  // The "A CloudWatch account counts once" sentence applies only when CloudWatch sources exist.
  const hasCloudWatchDatasource = useMemo(
    () => datasources.some((ds) => ds.type === 'cloudwatch'),
    [datasources]
  );

  // Fires when a user tries to select past `maxDatasources`. The message's "settings" link
  // opens Advanced Settings showing only the max-datasources setting.
  //
  // The link is a plain same-tab href (a full page load, like the
  // `window.location.assign` workaround in trace_analytics
  // helper_functions.tsx) instead of `navigateToApp`/`navigateToUrl`, because
  // `navigateToApp('settings')` leaves the workspace. `basePath.get()`
  // includes the workspace prefix (`/w/<id>`), so the link stays in the
  // current workspace.
  const handleDatasourceCapReached = useCallback(() => {
    const http = coreRefs.http;
    // Advanced Settings' `/:query` route pre-fills its search bar, so the page
    // lists only the matching setting. A `#<key>-group` hash doesn't work: the
    // page looks for the row once while it still shows its loading spinner and
    // never scrolls. The key is lowercased so the query doesn't also match
    // "Alerts selected datasources", and the colon is left unencoded because
    // `%3A` matches nothing.
    const settingsHref = `${
      http?.basePath.get() ?? ''
    }/app/settings/${ALERT_MANAGER_MAX_DATASOURCES_SETTING.toLowerCase()}`;
    const values = {
      max: maxDatasources,
      settingsLink: (
        <EuiLink href={settingsHref} data-test-subj="alertManagerMaxDatasourcesSettingsLink">
          {i18n.translate('observability.alerting.alarmsPage.datasourceLimitMessage.settingsLink', {
            defaultMessage: 'settings',
          })}
        </EuiLink>
      ),
    };
    setDatasourceLimitMessage(
      hasCloudWatchDatasource ? (
        <FormattedMessage
          id="observability.alerting.alarmsPage.datasourceLimitMessageWithCloudWatch"
          defaultMessage="You can select up to {max} data sources. A CloudWatch account counts once, whatever the regions. Clear one to add another, or change the limit in {settingsLink}."
          values={values}
        />
      ) : (
        <FormattedMessage
          id="observability.alerting.alarmsPage.datasourceLimitMessage"
          defaultMessage="You can select up to {max} data sources. Clear one to add another, or change the limit in {settingsLink}."
          values={values}
        />
      )
    );
  }, [maxDatasources, hasCloudWatchDatasource, setDatasourceLimitMessage]);

  // ---- Breadcrumbs ----

  useEffect(() => {
    const pageLabel = i18n.translate('observability.alerting.alarmsPage.breadcrumb.alerts', {
      defaultMessage: 'Alerts',
    });
    const tabLabel = TAB_LABELS[activeTab];
    // Suppress the tab segment when it duplicates the page-level segment
    // (the "Alerts" tab and the page name are both "Alerts"). On another tab
    // the "Alerts" crumb links back to the Alerts tab.
    const trail =
      tabLabel === pageLabel
        ? [{ text: pageLabel }]
        : [
            {
              text: pageLabel,
              href: '#/alerts',
              onClick: (e: React.MouseEvent) => {
                // Let the browser handle modifier and middle clicks (open in a
                // new tab / window) through the crumb's href.
                if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
                e.preventDefault();
                handleTabClick('alerts');
              },
            },
            { text: tabLabel },
          ];
    setNavBreadCrumbs([{ text: observabilityTitle, href: `${observabilityID}#/` }], trail);
  }, [activeTab, handleTabClick]);

  // Reset pages when datasource selection changes. `useAlerts` refetches
  // automatically on `selectedDsIds` change, so no alerts-page reset here.
  const handleDatasourceChange = useCallback(
    (ids: string[]) => {
      setSelectedDsIds(ids);
      setDatasourceLimitMessage(undefined);
      setDeletedRuleIds(new Set());
      // Drop pending rows whose datasource is no longer selected (but keep the
      // rest — this is a scope change, not a blanket clear).
      dropPendingOutsideDsIds(ids);
    },
    [setSelectedDsIds, setDatasourceLimitMessage, dropPendingOutsideDsIds]
  );

  // Fires when a change would select more CloudWatch (account, region) datasources than one
  // request reads (the cap counts accounts, so this bounds the AWS calls instead).
  const handleCloudWatchPairCapReached = useCallback(() => {
    setDatasourceLimitMessage(
      i18n.translate('observability.alerting.cloudwatch.pairLimitMessage', {
        defaultMessage:
          'You can select up to {max} account and region pairs for CloudWatch. Clear one to add another.',
        values: { max: ALERT_MANAGER_MAX_CLOUDWATCH_PAIRS },
      })
    );
  }, [setDatasourceLimitMessage]);

  // A region change adds or drops the matching CloudWatch datasources in the selection: an added
  // region is selected for every account scope that already has one selected. A change past the
  // CloudWatch pair bound is refused: regions and selection stay as they are.
  const handleCloudWatchRegionsChange = useCallback(
    (next: string[]) => {
      if (!cloudWatchTargets || !onCloudWatchRegionsChange) return;
      const nextRegions = sanitizeCloudWatchRegions(next, cloudWatchTargets);
      const change = applyCloudWatchRegionChange({
        targets: cloudWatchTargets,
        prevRegions: cloudWatchRegions ?? [],
        nextRegions,
        selectedDsIds,
        maxDatasources,
      });
      if (change.pairCapReached) {
        handleCloudWatchPairCapReached();
        return;
      }
      if (change.capReached) {
        handleDatasourceCapReached();
        return;
      }
      onCloudWatchRegionsChange(nextRegions);
      setDatasourceLimitMessage(undefined);
      const changed =
        change.selectedDsIds.length !== selectedDsIds.length ||
        change.selectedDsIds.some((id, i) => id !== selectedDsIds[i]);
      if (changed) handleDatasourceChange(change.selectedDsIds);
    },
    [
      setDatasourceLimitMessage,
      cloudWatchTargets,
      cloudWatchRegions,
      onCloudWatchRegionsChange,
      selectedDsIds,
      maxDatasources,
      handleDatasourceChange,
      handleDatasourceCapReached,
      handleCloudWatchPairCapReached,
    ]
  );
  // The Datasource facet's CloudWatch group: accounts come from the datasource list; this adds
  // the Regions control (shown by the facet when an account is checked and >1 region exists).
  // While the CloudWatch datasources load, the group shows a loading state instead.
  const cloudWatchFacet = useMemo<DatasourceFacetCloudWatch | undefined>(() => {
    if (!coreRefs.cloudwatchEnabled) return undefined;
    if (cloudWatchLoading) {
      return {
        regions: [],
        selectedRegions: [],
        onRegionsChange: handleCloudWatchRegionsChange,
        onPairCapReached: handleCloudWatchPairCapReached,
        loading: true,
      };
    }
    if (cloudWatchFailed) {
      return {
        regions: [],
        selectedRegions: [],
        onRegionsChange: handleCloudWatchRegionsChange,
        onPairCapReached: handleCloudWatchPairCapReached,
        failed: true,
        onRetry: onCloudWatchRetry,
      };
    }
    return cloudWatchTargets
      ? {
          regions: cloudWatchTargets.regions,
          defaultRegion: cloudWatchTargets.defaultRegion,
          selectedRegions: cloudWatchRegions ?? [],
          onRegionsChange: handleCloudWatchRegionsChange,
          onPairCapReached: handleCloudWatchPairCapReached,
        }
      : undefined;
  }, [
    cloudWatchLoading,
    cloudWatchFailed,
    onCloudWatchRetry,
    cloudWatchTargets,
    cloudWatchRegions,
    handleCloudWatchRegionsChange,
    handleCloudWatchPairCapReached,
  ]);

  // Each tab counts its own search-matched rows per CloudWatch region with `countRegions`, so
  // the region counts follow the search like the Status and Severity counts.
  const cloudWatchFacetWithCounts = useMemo(
    () =>
      cloudWatchFacet && cloudWatchFacet.regions.length > 1
        ? {
            ...cloudWatchFacet,
            countRegions: (items: Array<{ datasourceId: string }>) =>
              countCloudWatchItemsByRegion(items, datasources, cloudWatchTargets),
          }
        : cloudWatchFacet,
    [cloudWatchFacet, datasources, cloudWatchTargets]
  );
  // ---- Handlers ----

  const handleAcknowledgeAlert = async (alertId: string) => {
    const alert = alerts.find((a) => a.id === alertId);
    try {
      await mutations.acknowledgeAlert(alertId, alert?.datasourceId, alert?.labels?.monitor_id);
      addToast(
        i18n.translate('observability.alerting.alarmsPage.toast.alertAcknowledged', {
          defaultMessage: 'Alert acknowledged',
        })
      );
      // Layer an optimistic override so the row flips to "acknowledged"
      // immediately. The override is dropped once the refetch's response
      // either confirms the ack or removes the row.
      const lastUpdated = new Date().toISOString();
      setAckOverrides((prev) => ({
        ...prev,
        [alertId]: { state: 'acknowledged', lastUpdated },
      }));
      // Bump the refresh token so the hook refetches and the override can
      // be reconciled / cleared once the backend agrees.
      bumpRefreshToken();
      // Update the flyout's selected alert inline so it stays open with fresh state
      setSelectedAlert((prev) =>
        prev && prev.id === alertId
          ? { ...prev, state: 'acknowledged' as const, lastUpdated }
          : prev
      );
    } catch (e: unknown) {
      addToast(
        i18n.translate('observability.alerting.alarmsPage.toast.acknowledgeAlertFailed', {
          defaultMessage: 'Failed to acknowledge alert',
        }),
        'danger',
        extractServerErrorMessage(e)
      );
    }
  };

  const callAdResourceLifecycleMutation = async (
    rule: UnifiedRuleSummary,
    action: AdResourceLifecycleAction
  ) => {
    if (isDetectorRule(rule)) {
      if (action === 'stop') return mutations.stopDetector(rule.id, rule.datasourceId);
      return mutations.startDetector(rule.id, rule.datasourceId);
    }

    if (isForecasterRule(rule)) {
      if (action === 'stop') return mutations.stopForecaster(rule.id, rule.datasourceId);
      return mutations.startForecaster(rule.id, rule.datasourceId);
    }

    throw new Error('Lifecycle actions are only supported for detectors and forecasters');
  };

  const getOptimisticLifecycleState = (
    rule: UnifiedRuleSummary,
    action: AdResourceLifecycleAction
  ): Pick<UnifiedRuleSummary, 'enabled' | 'status'> => {
    if (action === 'stop') return { enabled: false, status: 'Stopped' };
    return {
      enabled: true,
      status: isForecasterRule(rule) ? 'Initializing forecast' : 'Initializing',
    };
  };

  const handleAdResourceLifecycle = async (
    resources: UnifiedRuleSummary[],
    action: AdResourceLifecycleAction
  ) => {
    const succeeded: UnifiedRuleSummary[] = [];

    for (const resource of resources) {
      if (!isDetectorRule(resource) && !isForecasterRule(resource)) continue;
      try {
        await callAdResourceLifecycleMutation(resource, action);
        succeeded.push(resource);
      } catch (e: unknown) {
        addToast(
          i18n.translate('observability.alerting.alarmsPage.toast.adResourceLifecycleFailed', {
            defaultMessage: 'Failed to {action} {name}',
            values: { action, name: resource.name },
          }),
          'danger',
          extractServerErrorMessage(e)
        );
      }
    }

    if (succeeded.length > 0) {
      setRules((prev) =>
        prev.map((rule) => {
          const updated = succeeded.find((resource) => resource.id === rule.id);
          return updated
            ? {
                ...rule,
                ...getOptimisticLifecycleState(updated, action),
              }
            : rule;
        })
      );
      addToast(
        i18n.translate('observability.alerting.alarmsPage.toast.adResourcesLifecycleUpdated', {
          defaultMessage:
            '{count} {count, plural, one {resource} other {resources}} {action, select, start {started} stop {stopped} other {updated}}',
          values: { count: succeeded.length, action },
        })
      );
      refetchRules();
    }
  };

  const handleDeleteRules = async (ids: string[]) => {
    const failed: string[] = [];
    for (const id of ids) {
      const rule = rules.find((r) => r.id === id);
      if (!rule) {
        failed.push(id);
        addToast(
          i18n.translate('observability.alerting.alarmsPage.toast.deleteMonitorFailed', {
            defaultMessage: 'Failed to delete alert rule',
          }),
          'danger',
          i18n.translate('observability.alerting.alarmsPage.toast.monitorNotFoundInCache', {
            defaultMessage: 'Alert rule {id} not found in cache',
            values: { id },
          })
        );
        continue;
      }
      try {
        if (rule.datasourceType === 'prometheus') {
          // Prometheus rules are deleted via the Prometheus ruler API. Passing
          // the rule name makes the server splice just this rule out of the
          // group, preserving sibling rules in shared groups (the group is
          // only removed once it becomes empty).
          const groupName = rule.group || rule.name;
          await mutations.deletePrometheusRule(rule.datasourceId, groupName, rule.name);
        } else if (isDetectorRule(rule)) {
          if (isAdResourceRunning(rule)) {
            await mutations.stopDetector(id, rule.datasourceId);
          }
          await mutations.deleteDetector(id, rule.datasourceId);
        } else if (isForecasterRule(rule)) {
          if (isAdResourceRunning(rule)) {
            await mutations.stopForecaster(id, rule.datasourceId);
          }
          await mutations.deleteForecaster(id, rule.datasourceId);
        } else {
          await mutations.deleteMonitor(id, rule.datasourceId);
        }
      } catch (e: unknown) {
        failed.push(id);
        addToast(
          i18n.translate('observability.alerting.alarmsPage.toast.deleteMonitorFailed', {
            defaultMessage: 'Failed to delete alert rule',
          }),
          'danger',
          extractServerErrorMessage(e)
        );
      }
    }
    const succeeded = ids.filter((id) => !failed.includes(id));
    if (succeeded.length > 0) {
      addToast(
        i18n.translate('observability.alerting.alarmsPage.toast.monitorsDeleted', {
          defaultMessage: '{count} selected resource(s) deleted',
          values: { count: succeeded.length },
        })
      );
    }
    setDeletedRuleIds((prev) => {
      const next = new Set(prev);
      succeeded.forEach((id) => next.add(id));
      return next;
    });
    if (succeeded.length > 0) {
      setRulesTotal((prev) => Math.max(0, prev - succeeded.length));
    }
  };

  const handleToggleMonitorEnabled = async (monitor: UnifiedRuleSummary): Promise<void> => {
    // The detail flyout only renders this for PPL monitors today; defend at
    // the page boundary anyway so a wider rollout doesn't accidentally PUT
    // against an unsupported monitor type.
    if (monitor.monitorType !== 'ppl') {
      addToast(
        i18n.translate('observability.alerting.alarmsPage.toast.toggleEnabledUnsupported', {
          defaultMessage: 'Enabling/disabling is only supported for PPL alert rules.',
        }),
        'warning'
      );
      return;
    }
    const nextEnabled = !monitor.enabled;
    try {
      // Server-side `updateMonitor` runs a GET-merge-PUT against the upstream
      // alerting plugin and explicitly preserves plugin-owned keys against
      // client overwrites, so a minimal partial body is sufficient. `name` is
      // the only field the route schema requires; `enabled` is the only field
      // we actually want to change.
      await mutations.updateMonitor(
        monitor.id,
        { name: monitor.name, enabled: nextEnabled },
        monitor.datasourceId
      );
      // Optimistically reflect the new state in the loaded rules list so the
      // flyout footer button label / status badge flips immediately. The
      // refetch reconciles whatever the backend ultimately persisted.
      setRules((prev) =>
        prev.map((r) =>
          r.id === monitor.id
            ? {
                ...r,
                enabled: nextEnabled,
                status: nextEnabled ? 'active' : 'disabled',
              }
            : r
        )
      );
      addToast(
        nextEnabled
          ? i18n.translate('observability.alerting.alarmsPage.toast.monitorEnabled', {
              defaultMessage: 'Alert rule enabled',
            })
          : i18n.translate('observability.alerting.alarmsPage.toast.monitorDisabled', {
              defaultMessage: 'Alert rule disabled',
            })
      );
      refetchRules();
    } catch (e: unknown) {
      addToast(
        nextEnabled
          ? i18n.translate('observability.alerting.alarmsPage.toast.enableMonitorFailed', {
              defaultMessage: 'Failed to enable alert rule',
            })
          : i18n.translate('observability.alerting.alarmsPage.toast.disableMonitorFailed', {
              defaultMessage: 'Failed to disable alert rule',
            }),
        'danger',
        e instanceof Error ? e.message : String(e)
      );
    }
  };

  // Names of clones issued this session but not yet reconciled into `rules` by
  // a refetch. `isRuleNameTaken` only sees the fetched list, so cloning the
  // same rule twice in quick succession (before the background refetch lands)
  // would otherwise re-pick the same suffix and mint a duplicate name — the
  // very bug the unique-naming aims to prevent. This ref bridges that window;
  // entries are keyed by (datasourceId, lowercased name). A reserved name is
  // released only if the create fails (see the catch) — on success it stays
  // reserved until the refetch surfaces it in `rules` (which then covers it),
  // at which point the reconcile effect below drops it.
  const inFlightCloneNamesRef = useRef<Set<string>>(new Set());
  // Normalized `trim().toLowerCase()` to match `isRuleNameTaken` (which is
  // itself case-insensitive) — both sides compare names the same way, so a
  // name differing only by case can't slip past the dedup.
  const cloneNameKey = (dsId: string, name: string) => `${dsId}\n${name.trim().toLowerCase()}`;
  // Once a reserved clone name lands in the fetched `rules`, `isRuleNameTaken`
  // covers it, so drop it from the reservation set. This bounds the set to
  // genuinely in-flight names (no unbounded per-session growth) and frees a
  // name for reuse if that clone is later deleted (it left `rules`, so it's no
  // longer reserved either).
  useEffect(() => {
    const set = inFlightCloneNamesRef.current;
    if (set.size === 0) return;
    // Mirror `isRuleNameTaken`'s soft-delete filter: a deleted rule can linger
    // in `rules` (delete only marks `deletedRuleIds`, no immediate refetch), and
    // `isRuleNameTaken` ignores it — so we must NOT treat its name as "present"
    // here either, or we'd release the reservation while the name still reads as
    // free, re-opening the duplicate-name window.
    const present = new Set(
      rules
        .filter((r) => !deletedRuleIds.has(r.id))
        .map((r) => cloneNameKey(r.datasourceId, r.name))
    );
    set.forEach((key) => {
      if (present.has(key)) set.delete(key);
    });
  }, [rules, deletedRuleIds]);
  // Build a unique clone name that also avoids names reserved by in-flight
  // clones this session, then reserve the chosen name.
  const takeUniqueCloneName = (
    baseName: string,
    makeSuffix: (n: number) => string,
    dsId: string
  ): string => {
    const name = buildUniqueCloneName(
      baseName,
      makeSuffix,
      (candidate) =>
        isRuleNameTaken(candidate, dsId, undefined) ||
        inFlightCloneNamesRef.current.has(cloneNameKey(dsId, candidate)),
      PPL_MONITOR_NAME_MAX
    );
    inFlightCloneNamesRef.current.add(cloneNameKey(dsId, name));
    return name;
  };

  const handleCloneRule = async (monitor: UnifiedRuleSummary) => {
    // Tracked so a failed create can release the reserved clone name.
    let reservedCloneName: string | null = null;
    try {
      // Fetch the full rule detail to get the raw backend payload — the
      // summary shape doesn't carry the wire format needed for re-creation.
      const detail = await osService.getRuleDetail(
        monitor.datasourceId,
        monitor.id,
        monitor.definitionType
      );

      // Prometheus rules must be cloned via the Prometheus ruler API, not the
      // OpenSearch Alerting monitor API (which requires `schedule`).
      if (detail.datasourceType === 'prometheus') {
        // Use a suffix that's safe for the ruleId regex [A-Za-z0-9_-]+
        // (no spaces or parentheses), and disambiguate against existing rules
        // so cloning the same rule twice yields `-copy`, `-copy-2`, … instead
        // of two identical names. Prometheus rule identity is scoped by group,
        // but the clone POST omits the group (server defaults it to the rule
        // name), so we check datasource-wide to keep display names distinct.
        const clonedName = takeUniqueCloneName(
          monitor.name,
          (n) => (n === 1 ? '-copy' : `-copy-${n}`),
          monitor.datasourceId
        );
        reservedCloneName = clonedName;

        // Extract rule details from the unified shape + raw
        const rawDetail: unknown = detail.raw ?? {};
        const raw = rawDetail as Record<string, unknown>;
        const expr = String(raw.query || raw.expr || detail.query || '');
        const rawLabels = (raw.labels || detail.labels || {}) as Record<string, string>;
        const rawAnnotations = (raw.annotations || detail.annotations || {}) as Record<
          string,
          string
        >;
        const duration =
          typeof raw.duration === 'number'
            ? `${raw.duration}s`
            : String(raw.for || detail.pendingPeriod || '5m');
        const evalInterval = detail.evaluationInterval || '1m';

        // Clone the stored PromQL expression VERBATIM. The expression itself is
        // the complete alert condition, and the create/edit paths already send
        // `query` unchanged for the server to use as-is. The clone path used to
        // strip a trailing comparison and re-append a separately-parsed
        // operator/threshold, which corrupted any expression whose trailing
        // comparison differed from the first one — or had none at all. Examples
        // that broke: `(a) > 0.8 and cap > 0` became `... and cap > 0.8`;
        // `sum(rate(x[5m]))` gained a spurious `> 0`; `errors > 1e-05` became
        // `errors > 1`. Sending `expr` as-is keeps the clone identical to its
        // source.
        const payload = {
          name: clonedName,
          query: expr,
          forDuration: duration,
          evaluationInterval: evalInterval,
          labels: rawLabels,
          annotations: rawAnnotations,
          // Start the clone DISABLED: enabling it immediately would spin up a
          // second live rule firing the same notifications before the user has
          // reviewed/renamed it. The user enables it explicitly afterwards.
          enabled: false,
        };
        await mutations.createPrometheusRule(payload, monitor.datasourceId);
        // Optimistic pending row — the clone POST has no groupName, so the
        // server defaults the group to the (cloned) rule name.
        const optimisticClone: UnifiedRuleSummary = {
          ...monitor,
          id: `new-clone-${Date.now()}`,
          name: clonedName,
          group: clonedName,
          status: 'pending',
        };
        addOptimisticPending(
          optimisticClone,
          monitor.datasourceId,
          clonedName,
          clonedName,
          'clone'
        );
        addToast(
          i18n.translate('observability.alerting.alarmsPage.toast.monitorCloned', {
            defaultMessage: 'Monitor cloned',
          })
        );
        // Background refetch: the optimistic pending row is already showing, so
        // reconcile silently (no spinner, keeps any warning banner); the poll
        // reconciles too if the rule is slow to propagate.
        backgroundRefetchRules();
        return;
      }

      const rawDetail: unknown = detail.raw ?? {};
      const raw = rawDetail as Record<string, unknown>;
      // `detail.raw` is the faithful upstream monitor document (see
      // getOSRuleDetail), so it carries the real `monitor_type` and the fully
      // wrapped, type-specific triggers we need for a valid re-create. Strip
      // the server-owned / response-derived fields that must NOT be re-POSTed:
      // identity + audit stamps (`id`, `*_time`, `schema_version`, `version`),
      // ownership/principal/routing (`owner`, `user`, `data_sources`), and the
      // read-only enrichments the alerting API adds on GET (`item_type`,
      // `associated_workflows`, `associatedCompositeMonitorCnt`,
      // `last_run_context`). `user` (the security principal: name/backend_roles)
      // is stripped for parity with `owner` so the clone is attributed to and
      // access-scoped by the CALLER — the alerting plugin re-assigns it from the
      // request's auth context — rather than inheriting the original creator's
      // roles on any config that doesn't override it. Legit create-time fields
      // (e.g. the doc-level `delete_query_index_in_every_run` /
      // `should_create_single_alert_for_findings`) fall through in `...rest`.
      const {
        id: _id,
        last_update_time: _t,
        enabled_time: _et,
        schema_version: _sv,
        version: _v,
        owner: _ow,
        user: _user,
        data_sources: _ds,
        item_type: _it,
        associated_workflows: _aw,
        associatedCompositeMonitorCnt: _acmc,
        last_run_context: _lrc,
        ...rest
      } = raw;
      // Strip trigger IDs so the backend assigns fresh ones. Triggers live
      // inside wrapper keys like `ppl_trigger`, `query_level_trigger`, etc.,
      // and EACH wrapper carries an `actions[]` whose entries also have ids
      // — the backend rejects duplicate action ids on create, so we have to
      // strip those nested ids too. (F13.)
      const triggers = (rest.triggers as Array<Record<string, unknown>> | undefined) ?? [];
      const cleanTriggers = triggers.map((t) => {
        const cleaned: Record<string, unknown> = {};
        for (const [key, val] of Object.entries(t)) {
          if (val && typeof val === 'object' && !Array.isArray(val)) {
            const { id: _tid, actions: actionsRaw, ...trigBody } = val as Record<string, unknown>;
            const cleanedActions = Array.isArray(actionsRaw)
              ? (actionsRaw as Array<Record<string, unknown>>).map(
                  ({ id: _aid, ...actionBody }) => actionBody
                )
              : actionsRaw;
            cleaned[key] =
              cleanedActions !== undefined ? { ...trigBody, actions: cleanedActions } : trigBody;
          } else {
            cleaned[key] = val;
          }
        }
        return cleaned;
      });
      // Disambiguate the clone name so cloning the same monitor twice yields
      // `X (Copy)`, `X (Copy 2)`, … rather than two identical `X (Copy)`.
      // OpenSearch monitors have no group, so the check is datasource-wide.
      const clonedName = takeUniqueCloneName(
        monitor.name,
        (n) => (n === 1 ? ' (Copy)' : ` (Copy ${n})`),
        monitor.datasourceId
      );
      reservedCloneName = clonedName;
      // `rest.monitor_type` is the real upstream type (e.g.
      // `cluster_metrics_monitor`, `bucket_level_monitor`), so it round-trips
      // as-is — no reconstruction needed now that `raw` is faithful.
      const payload: Record<string, unknown> = {
        ...rest,
        triggers: cleanTriggers,
        name: clonedName,
        type: 'monitor',
        // Start the clone DISABLED (overriding the source's inherited `enabled`
        // in `...rest`): a freshly-cloned monitor shouldn't fire the same alerts
        // before the user reviews it. Matches the Prometheus clone path.
        enabled: false,
      };
      await mutations.createMonitor(payload, monitor.datasourceId);
      addToast(
        i18n.translate('observability.alerting.alarmsPage.toast.monitorCloned', {
          defaultMessage: 'Alert rule cloned',
        })
      );
      refetchRules();
    } catch (e: unknown) {
      // The create failed, so free the reserved name for the next attempt.
      if (reservedCloneName) {
        inFlightCloneNamesRef.current.delete(cloneNameKey(monitor.datasourceId, reservedCloneName));
      }
      addToast(
        i18n.translate('observability.alerting.alarmsPage.toast.cloneMonitorFailed', {
          defaultMessage: 'Failed to clone alert rule',
        }),
        'danger',
        extractServerErrorMessage(e)
      );
    }
  };

  const buildOptimisticRule = (formState: MonitorFormState, index = 0): UnifiedRule =>
    formStateToRule(formState, selectedDsIds[0], index);

  const resolveDatasourceId = (formState: MonitorFormState): string | null => {
    const dsId = formState.datasourceId || selectedDsIds[0];
    if (!dsId) {
      addToast(
        i18n.translate('observability.alerting.alarmsPage.toast.selectDatasourceForCreate', {
          defaultMessage: 'Select a datasource before creating an alert rule',
        }),
        'warning'
      );
      return null;
    }
    return dsId;
  };

  const resolveOpenSearchDatasourceId = useCallback((): string | null => {
    const selected = selectedDsIds
      .map((id) => datasources.find((ds) => ds.id === id))
      .filter((ds): ds is Datasource => !!ds);
    const openSearchDatasource = selected.find((ds) => ds.type === 'opensearch');
    if (!openSearchDatasource) {
      addToast(
        i18n.translate('observability.alerting.alarmsPage.toast.selectOpenSearchDatasource', {
          defaultMessage: 'Select an OpenSearch datasource before creating AD resources.',
        }),
        'warning'
      );
      return null;
    }
    return openSearchDatasource.id;
  }, [addToast, datasources, selectedDsIds]);

  const handleCreateADResource = useCallback(
    (resourceType: 'detector' | 'forecaster') => {
      if (resolveOpenSearchDatasourceId() === null) return;
      setCreateAdRuleType(resourceType);
    },
    [resolveOpenSearchDatasourceId]
  );

  const handleEditDetectorSettings = useCallback((detector: UnifiedRuleSummary) => {
    setEditAdTarget({
      ruleType: 'detector',
      id: detector.id,
      datasourceId: detector.datasourceId,
      initialStep: 'define',
    });
  }, []);

  const handleEditDetectorFeatures = useCallback((detector: UnifiedRuleSummary) => {
    setEditAdTarget({
      ruleType: 'detector',
      id: detector.id,
      datasourceId: detector.datasourceId,
      initialStep: 'model',
    });
  }, []);

  const handleEditForecaster = useCallback((forecaster: UnifiedRuleSummary) => {
    setEditAdTarget({
      ruleType: 'forecaster',
      id: forecaster.id,
      datasourceId: forecaster.datasourceId,
      initialStep: 'define',
    });
  }, []);

  // OS create flyout only authors PPL monitors; Prom rules pass raw form state
  // through (PR 2 will add the Prom transform).
  const buildPayload = (form: MonitorFormState): Record<string, unknown> => {
    if (form.datasourceType === 'opensearch') {
      const os = form as OpenSearchFormState;
      return transformPplFormToPayload({
        name: os.name,
        enabled: os.enabled,
        query: os.query,
        schedule: os.schedule,
        pplTriggers: os.pplTriggers,
        useLookBackWindow: os.useLookBackWindow,
        lookBackAmount: os.lookBackAmount,
        lookBackUnit: os.lookBackUnit,
        lookbackTimestampField: os.timeField,
      });
    }
    const formBody: unknown = form;
    return formBody as Record<string, unknown>;
  };

  const handleCreateMonitor = async (formState: MonitorFormState) => {
    const dsId = resolveDatasourceId(formState);
    if (!dsId) return;
    const newRule = buildOptimisticRule(formState);
    const isProm = formState.datasourceType === 'prometheus';
    // Group the optimistic pending row is keyed on. Prometheus rules carry a
    // group (from the _ruleGroup transport label or the rule name); OpenSearch
    // monitors have none.
    let optimisticGroup: string | undefined;
    try {
      if (isProm) {
        // Prometheus rules go to the Prometheus ruler API
        const promForm = formState as PrometheusFormState;
        // _ruleGroup is a form-transport metadata label, not a real Prometheus
        // label — extract it into groupName and strip it from persisted labels.
        const ruleGroupLabel = promForm.labels.find((l) => l.key === '_ruleGroup')?.value;
        optimisticGroup = ruleGroupLabel || promForm.name;
        const payload = buildPrometheusRulePayload({
          name: promForm.name,
          query: promForm.query,
          forDuration: promForm.threshold.forDuration,
          evaluationInterval: promForm.evaluationInterval,
          labels: Object.fromEntries(
            promForm.labels
              .filter((l) => l.key && l.value && l.key !== '_ruleGroup')
              .map((l) => [l.key, l.value])
          ),
          annotations: Object.fromEntries(
            promForm.annotations.filter((a) => a.key && a.value).map((a) => [a.key, a.value])
          ),
          enabled: promForm.enabled,
          groupName: optimisticGroup,
        });
        await mutations.createPrometheusRule(payload, dsId);
      } else {
        await mutations.createMonitor(buildPayload(formState), dsId);
      }
      // Prometheus creates lag the querier (~30-60s), so hint at the delay;
      // OpenSearch monitors confirm immediately.
      showMonitorCreatedToast({ monitorName: formState.name, dsId, pending: isProm });
      setShowCreateMonitor(false);
      setCreateBackendType(null);
      setPplSubmitError(null);
      if (isProm) {
        // Prometheus lags the querier ~60s: layer an optimistic pending row so
        // the UI is instant, then reconcile it via a BACKGROUND refetch — no
        // spinner over the row that's already showing, and any cross-datasource
        // warning banner survives — plus the ongoing poll.
        addOptimisticPending(newRule, dsId, optimisticGroup, formState.name, 'create');
        backgroundRefetchRules();
      } else {
        // OpenSearch confirms immediately (no querier lag), so no optimistic
        // pending row — one would wrongly render as a disabled spinner. A
        // foreground refetch shows the loading state until the real row lands.
        refetchRules();
      }
    } catch (e: unknown) {
      const message = extractServerErrorMessage(e);
      const pplError = extractPplValidationError(message);
      if (pplError) setPplSubmitError(pplError);
      // Prefer the server's classified error: show its title plus a "See full
      // error" expander carrying the exact, fully-unwrapped upstream diagnostic.
      // Fall back to the raw message.
      const classified = extractClassifiedError(e);
      if (classified) {
        addToast(
          classified.title,
          classifiedToastColor(classified),
          toMountPoint(<ClassifiedErrorToastBody error={classified} />)
        );
      } else {
        addToast(
          i18n.translate('observability.alerting.alarmsPage.toast.createMonitorFailed', {
            defaultMessage: 'Failed to create alert rule',
          }),
          'danger',
          message
        );
      }
    }
  };

  /**
   * Post-save handler for the shared CreateMetricsMonitor flyout (the same
   * component the Metrics Explore page uses). The flyout persists the rule
   * itself via the http client; this handler only reconciles the page:
   * optimistic insert, close, and a delayed refetch to bridge Prometheus's
   * eventual consistency (~30-60s propagation).
   */
  const handleMetricsRuleSaved = (form: MetricsMonitorFormState) => {
    // Mirror of the server's promSeverityFromLabels for the optimistic row
    const sev = form.labels.find((l) => l.key === 'severity')?.value || '';
    const severity: PrometheusFormState['severity'] =
      sev === 'critical' || sev === 'high' || sev === 'medium' || sev === 'low'
        ? sev
        : sev === 'warning'
          ? 'medium'
          : sev === 'page'
            ? 'critical'
            : 'info';
    // Adapt the flyout's form shape to the PrometheusFormState that
    // formStateToRule understands, for the optimistic table row
    const promForm: PrometheusFormState = {
      name: form.monitorName,
      datasourceId: form.datasourceId,
      datasourceType: 'prometheus',
      query: form.query,
      threshold: {
        operator: '>',
        value: 0,
        unit: '',
        forDuration: form.forDuration,
      },
      evaluationInterval: form.evalInterval,
      pendingPeriod: form.forDuration,
      firingPeriod: form.forDuration,
      labels: form.labels,
      annotations: form.description.trim()
        ? [
            ...form.annotations.filter((a) => a.key !== 'description'),
            { key: 'description', value: form.description.trim() },
          ]
        : form.annotations,
      severity,
      enabled: true,
    };
    const newRule = buildOptimisticRule(promForm);
    setShowCreateMonitor(false);
    setCreateBackendType(null);
    // The flyout persisted the rule itself with groupName `form.groupName ||
    // form.monitorName` — key the optimistic pending row on the same tuple.
    addOptimisticPending(
      newRule,
      form.datasourceId,
      form.groupName || form.monitorName,
      form.monitorName,
      'metrics'
    );
    // Optimistic row is showing — reconcile silently via background refetch + poll.
    backgroundRefetchRules();
  };

  const handleEditMonitor = async (formState: MonitorFormState, ruleId: string) => {
    const dsId = resolveDatasourceId(formState);
    if (!dsId) return;
    try {
      if (formState.datasourceType === 'prometheus') {
        // Prometheus rules use upsert semantics — same endpoint as create
        const promForm = formState as PrometheusFormState;

        // _ruleGroup is a form-transport metadata label — extract it into
        // groupName and strip it from persisted labels.
        const ruleGroupLabel = promForm.labels.find((l) => l.key === '_ruleGroup')?.value;

        // Resolve the rule's ORIGINAL identity (group, name) so we can tell an
        // in-place edit from a rename/group move. `ruleId` is normally the row
        // the user opened, so the rule is in the loaded `rules` — but a stale
        // list or a background-refetch race could miss it, which we treat as the
        // unsafe case (see below).
        const originalRule = rules.find((r) => r.id === ruleId);
        const newGroupName = ruleGroupLabel || promForm.name;
        // Overwrite ONLY for a confirmed in-place edit: the rule was found AND
        // its (group, name) is unchanged — the rule replacing itself, which the
        // server's create-collision guard would otherwise reject with a 409. For
        // a rename, a group move, OR when the original rule can't be resolved, we
        // must NOT force overwrite: doing so could let the create silently
        // destroy a DIFFERENT rule already occupying the target (group, name).
        // Without overwrite the server returns 409 and the collision surfaces as
        // an error instead of causing silent data loss.
        const isInPlaceEdit =
          !!originalRule &&
          (originalRule.group || originalRule.name) === newGroupName &&
          originalRule.name === promForm.name;
        const payload = buildPrometheusRulePayload({
          name: promForm.name,
          query: promForm.query,
          forDuration: promForm.threshold.forDuration,
          evaluationInterval: promForm.evaluationInterval,
          labels: Object.fromEntries(
            promForm.labels
              .filter((l) => l.key && l.value && l.key !== '_ruleGroup')
              .map((l) => [l.key, l.value])
          ),
          annotations: Object.fromEntries(
            promForm.annotations.filter((a) => a.key && a.value).map((a) => [a.key, a.value])
          ),
          enabled: promForm.enabled,
          groupName: newGroupName,
          overwrite: isInPlaceEdit,
        });
        // Create new rule first, then delete old on success (prevents data loss
        // if create fails — worst case is a harmless duplicate).
        await mutations.createPrometheusRule(payload, dsId);

        // Remove the old copy only when we KNOW the original identity AND it
        // changed (rename/group move). The rule-level delete splices it out of
        // the old group, preserving siblings. When the original rule wasn't
        // resolved we skip the delete entirely — deleting a guessed name could
        // remove the rule we just created.
        if (originalRule && !isInPlaceEdit) {
          const originalName = originalRule.name;
          const originalGroupName = originalRule.group || originalRule.name;
          try {
            await mutations.deletePrometheusRule(dsId, originalGroupName, originalName);
          } catch {
            // Orphaned old rule — harmless, user can delete manually
          }
        }
        // Immediate refetch; the background poll continues to reconcile once
        // Prometheus propagates the edited rule.
        refetchRules();
      } else {
        await mutations.updateMonitor(ruleId, buildPayload(formState), dsId);
        // Immediate refetch for OpenSearch monitors (no propagation delay)
        refetchRules();
      }
      addToast(
        i18n.translate('observability.alerting.alarmsPage.toast.monitorUpdated', {
          defaultMessage: 'Alert rule updated successfully',
        })
      );
      setEditTarget(null);
      setPplSubmitError(null);
    } catch (e: unknown) {
      const message = extractServerErrorMessage(e);
      const pplError = extractPplValidationError(message);
      if (pplError) setPplSubmitError(pplError);
      // A rename/group-move that lands on an existing rule now reaches the user
      // as a 409 (the edit no longer force-overwrites). Special-case it into an
      // actionable title instead of the generic failure, keeping the raw server
      // message as the toast detail.
      const isNameCollision =
        extractServerErrorStatus(e) === 409 || /already exists/i.test(message);
      addToast(
        isNameCollision
          ? i18n.translate('observability.alerting.alarmsPage.toast.updateMonitorNameCollision', {
              defaultMessage:
                'A rule named "{name}" already exists in this group. Rename it or pick a different group.',
              values: { name: formState.name },
            })
          : i18n.translate('observability.alerting.alarmsPage.toast.updateMonitorFailed', {
              defaultMessage: 'Failed to update alert rule',
            }),
        'danger',
        message
      );
    }
  };

  // ---- Render ----

  const tabs = [
    {
      id: 'alerts' as TabId,
      name: i18n.translate('observability.alerting.alarmsPage.tabs.alertsCount', {
        defaultMessage: 'Alerts ({count})',
        values: { count: alertsTotal },
      }),
    },
    {
      id: 'rules' as TabId,
      name:
        // Count what the table actually renders — `visibleRules` includes the
        // optimistic pending rows (and drops optimistically-deleted ones), so
        // the badge stays in sync with the list during the confirm window.
        // `rulesTotal` (querier length) is used only for the not-yet-loaded
        // sentinel: -1 → show "Rules" with no count.
        rulesTotal >= 0
          ? i18n.translate('observability.alerting.alarmsPage.tabs.rulesCount', {
              defaultMessage: 'Rules ({count})',
              values: { count: visibleRules.length },
            })
          : i18n.translate('observability.alerting.alarmsPage.tabs.rules', {
              defaultMessage: 'Rules',
            }),
    },
    {
      id: 'routing' as TabId,
      name: i18n.translate('observability.alerting.alarmsPage.tabs.routing', {
        defaultMessage: 'Routing',
      }),
    },
  ];

  const renderTable = () => {
    if (activeTab === 'alerts') {
      return (
        <>
          <AlertsDashboard
            alerts={alerts}
            datasources={datasources}
            loading={alertsLoading}
            onViewDetail={(alert) => setSelectedAlert(alert)}
            onAcknowledge={handleAcknowledgeAlert}
            selectedDsIds={selectedDsIds}
            onDatasourceChange={handleDatasourceChange}
            maxDatasources={maxDatasources}
            onDatasourceCapReached={handleDatasourceCapReached}
            rulesTotal={rulesTotal}
            defaultDatasources={clampToDatasourceCap(
              resolveDatasourceTokens(defaultDatasources, datasources),
              maxDatasources
            )}
            onGoToRules={() => handleTabClick('rules')}
            onCreateLogsRule={() => {
              setCreateBackendType('opensearch');
              setShowCreateMonitor(true);
            }}
            onCreateMetricsRule={() => {
              setCreateBackendType('prometheus');
              setShowCreateMonitor(true);
            }}
            onCreateAnomalyDetection={() => setCreateAdRuleType('detector')}
            onCreateForecasting={() => setCreateAdRuleType('forecaster')}
            startMs={startMs}
            endMs={endMs}
            pickerStart={startTime}
            pickerEnd={endTime}
            onTimeChange={handleTimeChange}
            onRefresh={handleRefreshTime}
            datasourceErrorMap={datasourceErrorMapByName}
            unreachableDatasources={unreachableSelection}
            cloudWatch={alertsCloudWatchFacet}
            datasourceLimitMessage={datasourceLimitMessage}
            initialSearchQuery={linkedSearchFor('alerts')}
            initialSearchQueryKey={deepLink.seq}
            onInitialSearchQueryEdited={handleLinkedSearchEdited}
          />
        </>
      );
    }
    if (activeTab === 'rules') {
      return (
        <MonitorsTable
          rules={visibleRules}
          datasources={datasources}
          loading={dataLoading}
          onRefresh={refetchRules}
          refreshing={dataLoading}
          onDelete={handleDeleteRules}
          onClone={handleCloneRule}
          onEdit={(monitor) => setEditTarget({ dsId: monitor.datasourceId, ruleId: monitor.id })}
          onEditDetectorSettings={handleEditDetectorSettings}
          onEditDetectorFeatures={handleEditDetectorFeatures}
          onEditForecaster={handleEditForecaster}
          onStartResources={(resources) => handleAdResourceLifecycle(resources, 'start')}
          onStopResources={(resources) => handleAdResourceLifecycle(resources, 'stop')}
          onToggleEnabled={handleToggleMonitorEnabled}
          onCreateMonitor={(type) => {
            if (type === 'logs') {
              setCreateBackendType('opensearch');
              setShowCreateMonitor(true);
            } else if (type === 'metrics') {
              setCreateBackendType('prometheus');
              setShowCreateMonitor(true);
            } else if (type === 'detector' || type === 'forecaster') {
              handleCreateADResource(type);
            }
          }}
          selectedDsIds={selectedDsIds}
          onDatasourceChange={handleDatasourceChange}
          maxDatasources={maxDatasources}
          onDatasourceCapReached={handleDatasourceCapReached}
          datasourceErrorMap={datasourceErrorMapByName}
          unreachableDatasources={unreachableSelection}
          cloudWatch={rulesCloudWatchFacet}
          datasourceLimitMessage={datasourceLimitMessage}
          initialSearchQuery={linkedSearchFor('rules')}
          initialSearchQueryKey={deepLink.seq}
          onInitialSearchQueryEdited={handleLinkedSearchEdited}
        />
      );
    }
    if (activeTab === 'routing') {
      return <NotificationRoutingPanel datasources={datasources} />;
    }
    return null;
  };

  // Merge datasource-connection failures from every source that reports them:
  //   - `alertsWarnings`: unified alerts-fetch datasourceStatus[].error
  //   - `rulesWarnings`:  unified rules-fetch datasourceStatus[].error
  //   - alerting-plugin probe: OS datasources whose `opensearch-alerting`
  //     backend didn't respond at all — flagged individually here (in addition
  //     to the aggregate "plugin not detected" toast when EVERY OS DS fails).
  //
  // Deduped by datasource id so a slow DS reporting the same error on both
  // paths doesn't produce a doubled indicator. The FIRST error wins; later
  // duplicates are dropped. The result feeds `datasourceErrorMapByName`, the
  // facet indicator (keyed by datasource name), and `unreachableSelection`,
  // the empty state shown when every selected datasource failed.
  const datasourceIssues = useMemo(() => {
    const byId = new Map<
      string,
      {
        datasourceId: string;
        datasourceName: string;
        error: string;
        errorDetail?: ClassifiedError;
      }
    >();
    const addOnce = (
      dsId: string | undefined,
      dsName: string,
      message: string,
      errorDetail?: ClassifiedError
    ) => {
      // Look the datasource up by id first (a CloudWatch datasource the server couldn't resolve
      // is named by its id), then by name. Use the row's name, so the facet indicator names
      // the row. Fall back to the warning's own id and name if the datasource list
      // hasn't hydrated yet.
      const ds =
        (dsId ? datasources.find((d) => d.id === dsId) : undefined) ??
        datasources.find((d) => d.name === dsName);
      const id = ds?.id ?? dsId ?? dsName;
      if (!byId.has(id))
        byId.set(id, {
          datasourceId: id,
          datasourceName: ds?.name ?? dsName,
          error: message,
          errorDetail,
        });
    };
    for (const w of alertsWarnings)
      addOnce(w.datasourceId, w.datasourceName, w.error, w.errorDetail);
    for (const w of rulesWarnings)
      addOnce(w.datasourceId, w.datasourceName, w.error, w.errorDetail);
    // Alerting-plugin probe: only decorate individual DSes when the probe
    // is finished (avoids flashing the indicator during the initial mount)
    // AND we're not already in the "everything failed" state — that latter
    // condition already fires its own aggregate toast, and adorning every
    // row on top would just be noise.
    if (!alertingAvailability.isLoading && !alertingAvailability.unavailable) {
      // The probe only knows the cluster didn't return a 200 — that covers a
      // missing plugin, a transient timeout (10s abort), or a network blip.
      // Don't assert the plugin is definitively uninstalled; state what we
      // actually observed and offer the most likely cause.
      const probeFailedText = i18n.translate(
        'observability.alerting.alarmsPage.datasourceErrors.probeFailed',
        {
          defaultMessage:
            'The cluster did not respond to the alerting probe. The opensearch-alerting plugin may be missing, or the cluster may be temporarily unreachable.',
        }
      );
      for (const id of alertingAvailability.unavailableDsIds) {
        const ds = datasources.find((d) => d.id === id);
        if (!ds) continue;
        if (!byId.has(id)) {
          byId.set(id, {
            datasourceId: id,
            datasourceName: ds.name,
            error: probeFailedText,
          });
        }
      }
    }
    return Array.from(byId.values());
  }, [alertsWarnings, rulesWarnings, alertingAvailability, datasources]);

  // The label of the account scope a CloudWatch datasource with a scope id reads through.
  // The scope's own label, not the datasource's display label: a display label can carry an
  // account id to tell repeated labels apart. Undefined for the default scope, any other
  // datasource, or a scope the targets don't list.
  const cloudWatchScopeLabelOf = useCallback(
    (datasourceId: string): string | undefined => {
      const scopeId = cloudWatchScopeIdOf(datasourceId);
      if (scopeId === undefined) return undefined;
      return cloudWatchTargets?.scopes.find((s) => s.id === scopeId)?.label;
    },
    [cloudWatchTargets]
  );

  // The text shown for one datasource issue, in the facet indicator and the
  // unreachable empty state.
  const datasourceIssueText = useCallback(
    (issue: { datasourceId: string; error: string; errorDetail?: ClassifiedError }) => {
      // Prefer the structured classification when the server attached one —
      // it names the failure class (e.g. "AWS session expired") and carries
      // remediation + safe diagnostics, which reads far better than the raw
      // transport message. Fall back to the legacy "Could not connect"
      // framing for unclassified failures.
      if (issue.errorDetail) {
        const localized = localizeClassified(issue.errorDetail);
        // A scope with an id reads with the credentials configured for it, not the caller's
        // own: an access denial names the scope instead of asking to grant "your identity".
        const scopeLabel =
          localized.code === CloudWatchErrorCode.ACCESS_DENIED
            ? cloudWatchScopeLabelOf(issue.datasourceId)
            : undefined;
        const shown =
          scopeLabel === undefined
            ? localized
            : {
                ...localized,
                remediation: i18n.translate(
                  'observability.alerting.alarmsPage.datasourceErrors.cloudWatchScopeAccessDenied',
                  {
                    defaultMessage:
                      'The credentials of "{scopeLabel}" aren\'t allowed to read alarms. Ask an administrator to grant them cloudwatch:DescribeAlarms, cloudwatch:DescribeAlarmHistory and cloudwatch:GetMetricData, then retry.',
                    values: { scopeLabel },
                  }
                ),
              };
        return `${shown.title} — ${classifiedToastText(shown)}`;
      }
      // Frame the raw error with "Could not connect" language so the
      // indicator popover reads as a complete thought
      // (the raw error alone — e.g. "getaddrinfo ENOTFOUND opensearch" — is
      // opaque without it). The datasource name is already shown as the
      // popover heading, so it is not repeated here.
      return i18n.translate('observability.alerting.alarmsPage.datasourceErrors.indicatorMessage', {
        defaultMessage: 'Could not connect. {error}',
        values: { error: issue.error },
      });
    },
    [cloudWatchScopeLabelOf]
  );

  const datasourceErrorMapByName = useMemo(() => {
    // A CloudWatch account shows the indicator only when every selected region of it failed; an
    // account where only some regions fail stays quiet. The default scope reads with the
    // caller's own credentials, so missing read permissions there are expected and stay quiet
    // too (the scope just contributes no rows). A scope with an id (e.g. a data connection)
    // reads with credentials configured for it, so a permission error there is shown.
    const issueIds = new Set(datasourceIssues.map((i) => i.datasourceId));
    const cloudWatchScopeShown = new Map<string, boolean>();
    const showCloudWatchScope = (scope: string) => {
      let shown = cloudWatchScopeShown.get(scope);
      if (shown === undefined) {
        const scopeIssues = datasourceIssues.filter(
          (i) => cloudWatchScopeKeyOf(i.datasourceId) === scope
        );
        const hasScopeId = scopeIssues.some(
          (i) => cloudWatchScopeIdOf(i.datasourceId) !== undefined
        );
        shown =
          selectedDsIds
            .filter((id) => cloudWatchScopeKeyOf(id) === scope)
            .every((id) => issueIds.has(id)) &&
          (hasScopeId || scopeIssues.every((i) => i.errorDetail?.category !== 'PERMISSION_DENIED'));
        cloudWatchScopeShown.set(scope, shown);
      }
      return shown;
    };
    const m: Record<string, string> = {};
    for (const issue of datasourceIssues) {
      const scope = cloudWatchScopeKeyOf(issue.datasourceId);
      if (scope !== undefined && !showCloudWatchScope(scope)) continue;
      m[issue.datasourceName] = datasourceIssueText(issue);
    }
    return m;
  }, [datasourceIssues, datasourceIssueText, selectedDsIds]);

  // Every selected datasource failed: the Alerts and Rules tabs show
  // "Couldn't reach the selected datasources" with each error, in place of
  // the onboarding empty state, and the "Alerting plugin not detected" toast
  // is held back (the unreachable clusters explain the failed probe).
  const unreachableSelection = useMemo(() => {
    if (selectedDsIds.length === 0) return [];
    const byId = new Map(datasourceIssues.map((i) => [i.datasourceId, i]));
    const issues = selectedDsIds.map((id) => byId.get(id));
    if (issues.some((i) => !i)) return [];
    return issues.map((i) => ({ name: i!.datasourceName, error: datasourceIssueText(i!) }));
  }, [selectedDsIds, datasourceIssues, datasourceIssueText]);

  // The Regions rows of each tab: a region whose read failed shows the error indicator (or, for
  // missing permissions, stays quiet) and no count, and no row shows a count while the tab's
  // items load, so "(0)" only ever means "nothing there".
  const cloudWatchRegionState = useMemo(
    () =>
      cloudWatchRegionIssues(
        selectedDsIds,
        datasources,
        cloudWatchTargets,
        datasourceIssues,
        datasourceIssueText
      ),
    [selectedDsIds, datasources, cloudWatchTargets, datasourceIssues, datasourceIssueText]
  );
  const cloudWatchFacetFor = useCallback(
    (regionsLoading: boolean): DatasourceFacetCloudWatch | undefined =>
      cloudWatchFacetWithCounts?.countRegions
        ? {
            ...cloudWatchFacetWithCounts,
            regionErrors: cloudWatchRegionState.errors,
            unreadRegions: cloudWatchRegionState.unread,
            regionsLoading,
          }
        : cloudWatchFacetWithCounts,
    [cloudWatchFacetWithCounts, cloudWatchRegionState]
  );
  const alertsCloudWatchFacet = useMemo(
    () => cloudWatchFacetFor(alertsLoading),
    [cloudWatchFacetFor, alertsLoading]
  );
  const rulesCloudWatchFacet = useMemo(
    () => cloudWatchFacetFor(dataLoading),
    [cloudWatchFacetFor, dataLoading]
  );

  // Fire toasts on transitions for the fetch errors, the missing alerting
  // plugin, result truncation and the Prometheus legacy fallback.
  // Per-datasource connection failures raise no toast. See the hook for the
  // per-condition dedupe strategy.
  useAlertingPageToasts({
    activeTab,
    alertsErrorMessage,
    rulesErrorMessage: error,
    alertingPluginMissing: alertingAvailability.unavailable && unreachableSelection.length === 0,
    // Wait for the data too, so an all-unreachable selection is known before the toast decides.
    alertingProbeLoading: alertingAvailability.isLoading || alertsLoading || dataLoading,
    alertsTruncated,
    rulesTruncatedDatasources,
    fallbackHints: alertsFallbackHints,
  });

  return (
    <div data-test-subj="alertManagerPage" className="altPageRoot">
      {/* Page-top banner callouts (errors, alerting-plugin missing, alerts     */}
      {/* truncation, Prom legacy fallback) have been migrated to toasts — see  */}
      {/* `useAlertingPageToasts`. Per-DS connection errors are shown next to   */}
      {/* the affected row in the datasource facet via                          */}
      {/* `datasourceErrorMapByName`, and in the empty state when every         */}
      {/* selected datasource failed (`unreachableSelection`).                  */}
      {/* The active tab's page-level controls (portaled in through
          `TabRowActions`) sit on the page title row, on the right, like "APM
          Settings" on the APM pages. Without the header controls (new
          navigation off), they sit on the right of the tab row instead. */}
      {headerControlsEnabled && <HeaderControlledComponentsWrapper components={headerSlot} />}
      <div className="altTabRow">
        <EuiTabs data-test-subj="alertManagerTabs" className="altTabRow__tabs">
          {tabs.map((t) => (
            <EuiTab
              key={t.id}
              isSelected={activeTab === t.id}
              onClick={() => handleTabClick(t.id)}
              data-test-subj={`alertManagerTabs-${t.id}`}
            >
              {t.name}
            </EuiTab>
          ))}
        </EuiTabs>
        {!headerControlsEnabled && (
          <div
            ref={setTabActionsEl}
            className="altTabRow__actions"
            data-test-subj="alertManagerTabActions"
          />
        )}
      </div>
      <div aria-live="polite" className="euiScreenReaderOnly">
        <FormattedMessage
          id="observability.alerting.alarmsPage.ariaLive.showingTab"
          defaultMessage="Showing {tabName} tab"
          values={{
            tabName: tabs.find((t) => t.id === activeTab)?.name ?? activeTab,
          }}
        />
      </div>
      <TabRowActionsProvider value={tabActionsEl}>{renderTable()}</TabRowActionsProvider>
      {/* Metrics rules use the SAME flyout component as the Metrics Explore
          page ("Create alert rule" action) so the two surfaces can never
          drift. It persists the rule itself; handleMetricsRuleSaved only
          reconciles the table. Logs (PPL) rules keep the CreateMonitor
          shell. */}
      {showCreateMonitor && createBackendType === 'prometheus' ? (
        <CreateMetricsMonitor
          onCancel={() => {
            setShowCreateMonitor(false);
            setCreateBackendType(null);
          }}
          onSave={handleMetricsRuleSaved}
          datasources={datasources.filter((d) => d.type === 'prometheus')}
          isNameTaken={isNameTakenForCreate}
          showBuildInMetricsLink
          http={coreRefs.http}
          addToast={(title, color, text) => addToast(title, color, text)}
        />
      ) : showCreateMonitor ? (
        <CreateMonitor
          onSave={handleCreateMonitor}
          onCancel={() => {
            setShowCreateMonitor(false);
            setCreateBackendType(null);
            setPplSubmitError(null);
          }}
          datasources={datasources}
          selectedDsIds={selectedDsIds}
          initialBackendType={createBackendType ?? undefined}
          isNameTaken={isNameTakenForCreate}
          submitError={pplSubmitError ? { pplMessage: pplSubmitError } : undefined}
          onClearPplSubmitError={() => setPplSubmitError(null)}
        />
      ) : null}
      {createAdRuleType && (
        <CreateAdRuleFlyout
          ruleType={createAdRuleType}
          datasources={datasources}
          selectedDsIds={selectedDsIds}
          onCancel={() => setCreateAdRuleType(null)}
          onCreated={() => {
            setCreateAdRuleType(null);
            refetchRules();
          }}
        />
      )}
      {editAdTarget && (
        <CreateAdRuleFlyout
          mode="edit"
          ruleType={editAdTarget.ruleType}
          editTarget={editAdTarget}
          datasources={datasources}
          selectedDsIds={selectedDsIds}
          onCancel={() => setEditAdTarget(null)}
          onUpdated={() => {
            setEditAdTarget(null);
            refetchRules();
          }}
        />
      )}
      {editTarget && (
        <EditMonitor
          dsId={editTarget.dsId}
          ruleId={editTarget.ruleId}
          onCancel={() => {
            setEditTarget(null);
            setPplSubmitError(null);
          }}
          onSave={handleEditMonitor}
          datasources={datasources}
          selectedDsIds={selectedDsIds}
          isNameTaken={buildIsNameTakenForEdit(editTarget.ruleId)}
          submitError={pplSubmitError ? { pplMessage: pplSubmitError } : undefined}
          onClearPplSubmitError={() => setPplSubmitError(null)}
        />
      )}
      {selectedAlert && selectedAlert.alertKind === 'anomaly' && (
        <AnomalyDetailFlyout
          anomaly={selectedAlert}
          datasources={datasources}
          allAlerts={alerts}
          onClose={() => setSelectedAlert(null)}
          onNavigateToDetectorResults={handleNavigateToDetectorResults}
        />
      )}
      {selectedAlert && selectedAlert.alertKind !== 'anomaly' && selectedAlert.cloudWatch && (
        <CloudWatchAlarmDetailFlyout
          rule={selectedAlert}
          datasource={datasources.find((d) => d.id === selectedAlert.datasourceId)}
          onClose={() => setSelectedAlert(null)}
        />
      )}
      {selectedAlert && selectedAlert.alertKind !== 'anomaly' && !selectedAlert.cloudWatch && (
        <AlertDetailFlyout
          alert={selectedAlert}
          datasources={datasources}
          allAlerts={alerts}
          sourceRuleStatus={selectedAlertRuleStatus}
          onClose={() => setSelectedAlert(null)}
          onAcknowledge={(id) => {
            handleAcknowledgeAlert(id);
          }}
        />
      )}
    </div>
  );
};
