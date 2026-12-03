/*
 * Copyright OpenSearch Contributors
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * Pure helpers extracted from `alarms_page.tsx`. Kept in a `.ts` file (no
 * JSX) so they can be unit-tested in isolation and the page component
 * stays focused on orchestration / state.
 *
 * Contents:
 *   - localStorage / sessionStorage round-trippers for selection and
 *     time-range (graceful when storage is unavailable).
 *   - `resolveDatasourceTokens` — case-insensitive lookup of user-supplied
 *     names/ids against the loaded datasource list.
 *   - `isAlertingConfigMissingError` — pattern match for the
 *     `.opendistro-alerting-config` index-not-found error.
 *   - `formStateToRule` — pure transform from a create-monitor form state
 *     to a UnifiedRule, used for optimistic insertion into the rules list.
 *   - `extractServerErrorMessage` — prefers the parsed response body's
 *     `message` (where OSD/our route_utils place actionable text) over the
 *     bare `Error.message` (which is the HTTP status text like "Bad
 *     Request"). Used by toast handlers to surface real error detail.
 *
 * Constants are exported so the page can import them by name.
 */
import type { CloudWatchTargets, Datasource, UnifiedRule } from '../../../common/types/alerting';
import type { MonitorFormState } from './create_monitor';

// =========================================================================
// Selection persistence
// =========================================================================

export const ALERT_MANAGER_SELECTED_DS_STORAGE_KEY_DEFAULT = 'AlertManagerSelectedDatasources';

export function loadPersistedSelection(storageKey: string): string[] {
  try {
    const raw = window.localStorage.getItem(storageKey);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((v): v is string => typeof v === 'string');
  } catch (_e) {
    return [];
  }
}

export function persistSelection(storageKey: string, names: string[]) {
  try {
    window.localStorage.setItem(storageKey, JSON.stringify(names));
  } catch (_e) {
    // localStorage can be unavailable (private mode / quota). Not fatal.
  }
}

// =========================================================================
// Time-range persistence
// =========================================================================
//
// Keyed in sessionStorage (not localStorage) so each tab keeps its own
// picked range — mirrors APM's precedent. Falls back to the default
// (`now-24h` → `now`) when the key is absent or the underlying storage
// throws (SSR, private mode, quota exceeded).

export const ALERT_MANAGER_START_TIME_KEY = 'AlertManagerStartTime';
export const ALERT_MANAGER_END_TIME_KEY = 'AlertManagerEndTime';
/** The Rules tab's own window (CloudWatch state and history), separate from the Alerts tab's. */
export const RULES_START_TIME_KEY = 'AlertManagerRulesStartTime';
export const RULES_END_TIME_KEY = 'AlertManagerRulesEndTime';
export const DEFAULT_START_TIME = 'now-24h';
export const DEFAULT_END_TIME = 'now';

/** Whether this session has a persisted Alerts range (i.e. the user, or we, already set one). */
export function hasPersistedTimeRange(key: string = ALERT_MANAGER_START_TIME_KEY): boolean {
  try {
    return window.sessionStorage.getItem(key) !== null;
  } catch (_e) {
    return false;
  }
}

/**
 * The default range to open the Alerts tab on so its oldest active alert is in view, e.g.
 * `now-65d` for an alarm active for 63 days. Undefined when every active alert started inside
 * the default 24h, so the default stays.
 */
export function rangeCoveringActiveAlerts(
  alerts: Array<{ state: string; startTime: string }>,
  nowMs: number = Date.now()
): string | undefined {
  const DAY_MS = 24 * 60 * 60 * 1000;
  let oldest = nowMs;
  for (const alert of alerts) {
    if (alert.state !== 'active') continue;
    const t = new Date(alert.startTime).getTime();
    if (Number.isFinite(t) && t < oldest) oldest = t;
  }
  if (nowMs - oldest <= DAY_MS) return undefined;
  // Whole days, plus one so the alert's start isn't on the chart's left edge.
  return `now-${Math.ceil((nowMs - oldest) / DAY_MS) + 1}d`;
}

export function loadPersistedStartTime(key: string = ALERT_MANAGER_START_TIME_KEY): string {
  try {
    return window.sessionStorage.getItem(key) || DEFAULT_START_TIME;
  } catch (_e) {
    return DEFAULT_START_TIME;
  }
}

export function loadPersistedEndTime(key: string = ALERT_MANAGER_END_TIME_KEY): string {
  try {
    return window.sessionStorage.getItem(key) || DEFAULT_END_TIME;
  } catch (_e) {
    return DEFAULT_END_TIME;
  }
}

export function persistTimeRange(
  start: string,
  end: string,
  startKey: string = ALERT_MANAGER_START_TIME_KEY,
  endKey: string = ALERT_MANAGER_END_TIME_KEY
) {
  try {
    window.sessionStorage.setItem(startKey, start);
    window.sessionStorage.setItem(endKey, end);
  } catch (_e) {
    // sessionStorage can be unavailable (SSR / private mode / quota). Not fatal.
  }
}

// =========================================================================
// Datasource token resolution
// =========================================================================

/**
 * Resolve an array of user-supplied tokens (names or ids) against the loaded
 * datasource list, returning the matched datasource ids in input order, with
 * duplicates removed. Unknown tokens are dropped silently — the setting
 * accepts free strings, so typos shouldn't block the page.
 *
 * Matching is case-insensitive and probes every stable handle we expose
 * on a Datasource: id (ds-N, churns across discovery passes — accepted
 * for in-session compatibility but not reliable across restarts), name,
 * directQueryName (stable SQL-plugin connection name for Prom), and
 * mdsId (stable saved-object id for MDS OpenSearch datasources).
 */
export function resolveDatasourceTokens(tokens: string[], datasources: Datasource[]): string[] {
  const lookup = new Map<string, string>();
  const add = (key: string | undefined, id: string) => {
    if (!key) return;
    const k = key.toLowerCase();
    if (!lookup.has(k)) lookup.set(k, id);
  };
  for (const d of datasources) {
    add(d.id, d.id);
    add(d.name, d.id);
    add(d.directQueryName, d.id);
    add(d.mdsId, d.id);
  }
  const seen = new Set<string>();
  const out: string[] = [];
  for (const t of tokens) {
    if (typeof t !== 'string') continue;
    const id = lookup.get(t.trim().toLowerCase());
    if (id && !seen.has(id)) {
      seen.add(id);
      out.push(id);
    }
  }
  return out;
}

/**
 * Items per CloudWatch region: an item counts toward the region of its CloudWatch datasource
 * (the source's default region when the datasource has none). Other items are left out.
 */
export function countCloudWatchItemsByRegion(
  items: Array<{ datasourceId: string }>,
  datasources: Datasource[],
  targets?: CloudWatchTargets
): Record<string, number> {
  const regionById = new Map<string, string>();
  for (const ds of datasources) {
    if (ds.type !== 'cloudwatch') continue;
    const region = ds.region ?? targets?.defaultRegion;
    if (region) regionById.set(ds.id, region);
  }
  const counts: Record<string, number> = {};
  for (const item of items) {
    const region = regionById.get(item.datasourceId);
    if (region) counts[region] = (counts[region] ?? 0) + 1;
  }
  return counts;
}

/**
 * The selected CloudWatch regions whose read failed: every selected CloudWatch datasource in
 * the region has an issue. `unread` lists them all, so their rows show no count. `errors` gives
 * the error text for those with a failure other than missing permissions; like the account rows,
 * a region the caller may not read stays quiet (it just contributes no rows).
 */
export function cloudWatchRegionIssues<
  I extends { datasourceId: string; errorDetail?: { category?: string } },
>(
  selectedDsIds: string[],
  datasources: Datasource[],
  targets: CloudWatchTargets | undefined,
  issues: I[],
  issueText: (issue: I) => string
): { errors: Record<string, string>; unread: string[] } {
  const issueById = new Map(issues.map((i) => [i.datasourceId, i]));
  const selected = new Set(selectedDsIds);
  const idsByRegion = new Map<string, string[]>();
  for (const ds of datasources) {
    if (ds.type !== 'cloudwatch' || !selected.has(ds.id)) continue;
    const region = ds.region ?? targets?.defaultRegion;
    if (!region) continue;
    idsByRegion.set(region, [...(idsByRegion.get(region) ?? []), ds.id]);
  }
  const errors: Record<string, string> = {};
  const unread: string[] = [];
  idsByRegion.forEach((ids, region) => {
    const regionIssues = ids.map((id) => issueById.get(id));
    if (regionIssues.some((i) => !i)) return;
    unread.push(region);
    const shown = (regionIssues as I[]).filter(
      (i) => i.errorDetail?.category !== 'PERMISSION_DENIED'
    );
    if (shown.length > 0) errors[region] = Array.from(new Set(shown.map(issueText))).join('\n');
  });
  return { errors, unread };
}

// =========================================================================
// Error classification
// =========================================================================

/**
 * Pattern match for the alerting plugin's "config index missing" first-run
 * state. The plugin lazily creates `.opendistro-alerting-config` on the
 * first monitor save; until then any list call yields an
 * `index_not_found_exception` whose message we normalize for the empty
 * state in the Rules tab.
 */
export const isAlertingConfigMissingError = (err: string | undefined): boolean => {
  if (!err) return false;
  return (
    err.includes('.opendistro-alerting-config') &&
    (err.includes('index_not_found') ||
      err.includes('IndexNotFoundException') ||
      err.includes('alerting_exception'))
  );
};

// =========================================================================
// Form-state → UnifiedRule transform (optimistic insert)
// =========================================================================

/**
 * Pure transform from a create-monitor form to a `UnifiedRule` shape, used
 * to optimistically insert a row at the top of the Rules table while the
 * server PUT is in flight. The optimistic row is replaced once
 * `fetchRules` round-trips with the canonical server-assigned id.
 *
 * `fallbackDsId` is consulted when the form state didn't carry an explicit
 * `datasourceId` — typically the first selected datasource.
 */
export function formStateToRule(
  formState: MonitorFormState,
  fallbackDsId: string,
  index = 0
): UnifiedRule {
  const now = new Date().toISOString();

  if (formState.datasourceType === 'prometheus') {
    const labelsObj: Record<string, string> = {};
    for (const l of formState.labels) {
      if (l.key && l.value) labelsObj[l.key] = l.value;
    }
    const annotationsObj: Record<string, string> = {};
    for (const a of formState.annotations) {
      if (a.key && a.value) annotationsObj[a.key] = a.value;
    }
    return {
      id: `new-${Date.now()}-${index}`,
      datasourceId: formState.datasourceId || fallbackDsId,
      datasourceType: 'prometheus',
      name: formState.name,
      enabled: formState.enabled,
      severity: formState.severity,
      query: formState.query,
      condition: `${formState.threshold.operator} ${formState.threshold.value}${formState.threshold.unit}`,
      labels: labelsObj,
      annotations: annotationsObj,
      monitorType: 'metric',
      status: formState.enabled ? 'active' : 'disabled',
      healthStatus: 'healthy',
      createdBy: 'current-user',
      createdAt: now,
      lastModified: now,
      notificationDestinations: [],
      description: annotationsObj.description || '',
      evaluationInterval: formState.evaluationInterval,
      pendingPeriod: formState.pendingPeriod,
      firingPeriod: formState.firingPeriod,
      threshold: {
        operator: formState.threshold.operator,
        value: formState.threshold.value,
        unit: formState.threshold.unit,
      },
      alertHistory: [],
      conditionPreviewData: [],
      // eslint-disable-next-line @typescript-eslint/no-explicit-any -- raw field is empty for new monitors
      raw: {} as any,
    };
  }

  // OpenSearch PPL monitor — DSL/cluster-metrics aren't authored in this UI.
  const indices = formState.indices.map((s) => s.trim()).filter(Boolean);

  const labelsObj: Record<string, string> = {};
  const annotationsObj: Record<string, string> = {};
  for (const l of formState.labels) {
    if (l.key && l.value) labelsObj[l.key] = l.value;
  }
  for (const a of formState.annotations) {
    if (a.key && a.value) annotationsObj[a.key] = a.value;
  }
  if (indices.length > 0) labelsObj.indices = indices.join(', ');
  // monitorType already lives on UnifiedRule as a top-level field — emitting
  // it as a label too would leak into the Labels facet.

  return {
    id: `new-${Date.now()}-${index}`,
    datasourceId: formState.datasourceId || fallbackDsId,
    datasourceType: 'opensearch',
    name: formState.name,
    enabled: formState.enabled,
    severity: formState.severity,
    query: formState.query,
    condition: `${formState.threshold.operator} ${formState.threshold.value}${formState.threshold.unit}`,
    labels: labelsObj,
    annotations: annotationsObj,
    monitorType: 'ppl',
    status: formState.enabled ? 'active' : 'disabled',
    healthStatus: 'healthy',
    createdBy: 'current-user',
    createdAt: now,
    lastModified: now,
    notificationDestinations: [],
    description: `OpenSearch PPL monitor${indices.length > 0 ? ` on ${indices.join(', ')}` : ''}`,
    evaluationInterval: formState.evaluationInterval,
    pendingPeriod: formState.pendingPeriod,
    threshold: {
      operator: formState.threshold.operator,
      value: formState.threshold.value,
      unit: formState.threshold.unit,
    },
    alertHistory: [],
    conditionPreviewData: [],
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- raw field is empty for new monitors
    raw: {} as any,
  };
}

// =========================================================================
// Error message extraction
// =========================================================================

/**
 * Substring fingerprint emitted by the OS alerting plugin when PPL fails
 * to parse — e.g. "alerting_exception: ... Reason: PPL Query validation
 * failed: [INVALID_KEYWORD] is not a valid term ... <-- HERE. Expecting
 * one of N possible tokens. ...". The `Reason:` prefix is the same shape
 * `route_utils.toHandlerResult` produces for any 400 PPL error, so a
 * substring check is enough for routing the message to the inline editor
 * surface (BUG-4). Returns the message stripped of the `alerting_exception`
 * wrapper so the editor's small footprint shows just the actionable detail.
 */
export function extractPplValidationError(message: string): string | null {
  if (!message) return null;
  const validation = message.match(/PPL Query validation failed:\s*(.*)$/);
  if (validation) return `PPL Query validation failed: ${validation[1].trim()}`;
  // The backend is authoritative for the query-length cap
  // (`plugins.alerting.ppl_monitor_max_query_length`, default 2000; a cluster
  // may set it higher). Its message names the ACTUAL configured limit, e.g.
  // "PPL Query length must be at most 2000 but was 2923" — surface it verbatim
  // inline so users who raised the setting aren't blocked by a stale client cap.
  const length = message.match(/PPL Query length must be at most \d+ but was \d+/i);
  if (length) return length[0];
  return null;
}

/**
 * OSD's `IHttpFetchError` has both `message` (HTTP status text, e.g. "Bad
 * Request") and `body` (the parsed response payload). Our server route util
 * `toHandlerResult` (and OSD core's CustomHttpResponseOptions) puts the
 * actionable detail under `body.message` — e.g. "alerting_exception: PPL
 * Query validation failed: [INVALID_KEYWORD] is not a valid term…".
 *
 * `Error.message` alone is useless for users when the real signal lives
 * one level deeper. Prefer `body.message` and fall back through a few
 * other shapes before settling on the bare message.
 */
/**
 * The HTTP status of a failed request, when the error carries one. OSD's
 * `HttpFetchError` exposes `response.status`; some paths surface
 * `body.statusCode`. Returns `undefined` when neither is present.
 */
export function extractServerErrorStatus(e: unknown): number | undefined {
  if (e == null || typeof e !== 'object') return undefined;
  const errorish = e as { response?: { status?: unknown }; body?: { statusCode?: unknown } };
  const status = errorish.response?.status ?? errorish.body?.statusCode;
  return typeof status === 'number' ? status : undefined;
}

export function extractServerErrorMessage(e: unknown): string {
  if (e == null) return 'Unknown error';
  if (typeof e === 'string') return e;
  if (typeof e !== 'object') return String(e);
  const errorish = e as {
    body?: unknown;
    message?: unknown;
  };
  const body = errorish.body;
  if (body && typeof body === 'object') {
    const b = body as { message?: unknown; error?: unknown };
    if (typeof b.message === 'string' && b.message.length > 0) return b.message;
    if (typeof b.error === 'string' && b.error.length > 0) return b.error;
  }
  if (typeof errorish.message === 'string' && errorish.message.length > 0) {
    return errorish.message;
  }
  return String(e);
}
