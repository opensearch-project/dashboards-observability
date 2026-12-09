/*
 * Copyright OpenSearch Contributors
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * Alert service utilities — pure helper functions used by the alert service,
 * detail resolvers, and preview fetchers. These are standalone (no `this`
 * dependency) so they can be imported and unit-tested independently.
 *
 * Contents (query helpers):
 *   - `extractTimestampField` — find the timestamp field from a query's range filter
 *   - `stripRangeFilters` — remove range filters on a given field from a query
 *   - `substituteMustacheTemplates` — replace Mustache template variables with concrete values
 *   - `extractClusterMetricValue` — pull a meaningful numeric value from a cluster-metrics result
 *   - `requireDatasource` — validate a datasource id + type and backend registration
 *
 * Contents (mapping helpers — OS/Prom to unified shapes, moved here to break
 * a circular import between `alert_service.ts` and `alert_detail.ts`):
 *   - `osSeverityToUnified`, `osStateToUnified`
 *   - `promSeverityFromLabels`, `promStateToUnified`
 *   - `osAlertToUnified`, `promAlertToUnified`, `adAnomalyToUnified`
 *   - `detectMonitorKind`
 *   - `osMonitorToUnifiedRuleSummary`, `promRuleToUnified`, `adDetectorToUnifiedRuleSummary`
 *   - `inferUnitFromExpression`, `parseThreshold`
 */
import {
  ADAnomalyResult,
  ADDetector,
  ADForecaster,
  CloudWatchAlarm,
  CloudWatchAlarmState,
  Datasource,
  DatasourceService,
  MonitorHealthStatus,
  MonitorStatus,
  MonitorType,
  OpenSearchBackend,
  OSAlert,
  OSMonitor,
  PromAlert,
  PromAlertingRule,
  PrometheusBackend,
  UnifiedAlertSeverity,
  UnifiedAlertState,
  UnifiedAlertSummary,
  UnifiedCloudWatchMeta,
  UnifiedRuleNotification,
  UnifiedRuleSummary,
} from '../../../common/types/alerting';

// ============================================================================
// Preview helper functions (exported for testing)
// ============================================================================

/**
 * Strip a single trailing comparison (`> 0.5`, `>= 1e3`, `!= -2`, …) off a
 * PromQL alert expression so a preview can chart the underlying metric series
 * rather than the boolean 0/1 the full alert condition would produce.
 *
 * Best-effort by design: it only removes the LAST trailing comparison, so a
 * compound condition like `a > 1 and b > 2` is intentionally left unchanged
 * (the metric expression can't be safely recovered) rather than mangled into
 * `a > 1 and b`. Handles integers, decimals, scientific notation and negative
 * thresholds. Shared by the Prometheus preview route and the rule-detail
 * condition preview so both strip identically.
 */
export function stripTrailingComparison(query: string): string {
  const trimmed = (query || '').trim();
  const stripped = trimmed
    .replace(/\s*(>=|<=|!=|==|>|<)\s*-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?\s*$/, '')
    .trim();
  // No trailing comparison matched, or stripping emptied the query → leave as-is.
  if (!stripped || stripped === trimmed) return trimmed;
  // If the remainder still contains a comparison operator, the original was a
  // compound condition (e.g. `a > 1 and b > 2`) — stripping only the tail would
  // produce a nonsensical `a > 1 and b`, so preserve the original instead of
  // charting a mangled expression.
  if (/(>=|<=|!=|==|>|<)/.test(stripped)) return trimmed;
  return stripped;
}

/**
 * Extract the timestamp field name from a query's range filter.
 * Inspects `bool.filter` and `bool.must` arrays for a `range` clause.
 * Returns the field name if found, or undefined.
 */
export function extractTimestampField(query: Record<string, unknown>): string | undefined {
  const innerQuery = (query as Record<string, unknown>).query as
    Record<string, unknown> | undefined;
  const target = innerQuery || query;
  const bool = target?.bool as Record<string, unknown> | undefined;
  if (!bool) return undefined;

  // Check both `filter` and `must` arrays
  const clauses: unknown[] = [];
  if (Array.isArray(bool.filter)) clauses.push(...bool.filter);
  if (Array.isArray(bool.must)) clauses.push(...bool.must);

  for (const clause of clauses) {
    if (clause && typeof clause === 'object' && 'range' in (clause as Record<string, unknown>)) {
      const range = (clause as Record<string, unknown>).range as Record<string, unknown>;
      const fields = Object.keys(range);
      if (fields.length > 0) return fields[0];
    }
  }

  return undefined;
}

/**
 * Strip range filters on the given timestamp field from a query.
 * This prevents the monitor's narrow range (e.g., "now-5m") from conflicting
 * with the wider preview range (1 hour) we apply for the chart.
 */
export function stripRangeFilters(query: unknown, timestampField: string): unknown {
  if (!query || typeof query !== 'object') return query;
  const q = query as Record<string, unknown>;

  // If this is a range clause on the target field, replace with match_all
  if ('range' in q) {
    const range = q.range as Record<string, unknown>;
    if (timestampField in range) {
      return { match_all: {} };
    }
    return q;
  }

  // Recurse into bool clauses and strip range filters from arrays
  if ('bool' in q) {
    const bool = { ...(q.bool as Record<string, unknown>) };
    for (const key of ['must', 'filter', 'should']) {
      if (Array.isArray(bool[key])) {
        bool[key] = (bool[key] as unknown[])
          .map((clause) => stripRangeFilters(clause, timestampField))
          .filter(
            (clause) =>
              !(
                clause &&
                typeof clause === 'object' &&
                'match_all' in (clause as Record<string, unknown>)
              )
          );
      }
    }
    return { bool };
  }

  return q;
}

/**
 * Replace Mustache template variables (e.g., `{{period_end}}`) with concrete values.
 * This allows executing monitor queries that contain template variables for preview.
 */
export function substituteMustacheTemplates(query: unknown): unknown {
  if (query === null || query === undefined) return query;

  if (typeof query === 'string') {
    const now = Date.now();
    const oneHourAgo = now - 3600_000;
    let result = query;
    result = result.replace(/\{\{period_end\}\}/g, String(now));
    result = result.replace(/\{\{period_start\}\}/g, String(oneHourAgo));
    // Replace any remaining {{...}} patterns with current time as a safe default
    result = result.replace(/\{\{[^}]+\}\}/g, String(now));
    return result;
  }

  if (Array.isArray(query)) {
    return query.map((item) => substituteMustacheTemplates(item));
  }

  if (typeof query === 'object') {
    const result: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(query as Record<string, unknown>)) {
      result[key] = substituteMustacheTemplates(value);
    }
    return result;
  }

  return query;
}

/**
 * Extract a meaningful numeric value from a cluster metrics execution result.
 * Handles common API responses: cluster health, node stats, etc.
 */
export function extractClusterMetricValue(execResult: unknown): number {
  if (!execResult || typeof execResult !== 'object') return 0;
  const result = execResult as Record<string, unknown>;

  // Try input_results first (from _execute API response)
  const inputResults = result.input_results as Record<string, unknown> | undefined;
  if (inputResults) {
    const results = inputResults.results as Array<Record<string, unknown>> | undefined;
    if (results && results.length > 0) {
      const firstResult = results[0];
      // Cluster health: number_of_nodes, active_shards, unassigned_shards
      if (typeof firstResult.number_of_nodes === 'number') return firstResult.number_of_nodes;
      if (typeof firstResult.active_shards === 'number') return firstResult.active_shards;
      if (typeof firstResult.unassigned_shards === 'number') return firstResult.unassigned_shards;
      // Try to find any top-level numeric value
      for (const val of Object.values(firstResult)) {
        if (typeof val === 'number') return val;
      }
    }
  }

  // Direct numeric properties (if result itself is the API response)
  if (typeof result.number_of_nodes === 'number') return result.number_of_nodes;
  if (typeof result.active_shards === 'number') return result.active_shards;

  return 1; // Default to 1 to show something meaningful on the chart
}

/**
 * Validate a datasource id, its expected backend type, and that the matching
 * backend is registered. Returns the resolved `Datasource` on success, or
 * throws with a descriptive message. Standalone replacement for what was a
 * private method on `MultiBackendAlertService` — callers pass the datasource
 * service and backends explicitly instead of relying on `this`.
 */
export async function requireDatasource(
  datasourceService: DatasourceService,
  osBackend: OpenSearchBackend | undefined,
  promBackend: PrometheusBackend | undefined,
  dsId: string,
  expectedType: string
): Promise<Datasource> {
  const ds = await datasourceService.get(dsId);
  if (!ds) throw new Error(`Datasource not found: ${dsId}`);
  if (ds.type !== expectedType)
    throw new Error(`Datasource ${dsId} is ${ds.type}, expected ${expectedType}`);
  if (expectedType === 'opensearch' && !osBackend)
    throw new Error('No OpenSearch backend registered');
  if (expectedType === 'prometheus' && !promBackend)
    throw new Error('No Prometheus backend registered');
  return ds;
}

// ============================================================================
// Mapping helpers
// ============================================================================

export function osSeverityToUnified(sev: string): UnifiedAlertSeverity {
  switch (sev) {
    case '1':
      return 'critical';
    case '2':
      return 'high';
    case '3':
      return 'medium';
    case '4':
      return 'low';
    default:
      return 'info';
  }
}

export function osStateToUnified(state: string): UnifiedAlertState {
  switch (state) {
    case 'ACTIVE':
      return 'active';
    case 'ACKNOWLEDGED':
      return 'acknowledged';
    case 'COMPLETED':
      return 'resolved';
    case 'ERROR':
      return 'error';
    // The monitor or trigger behind the alert was deleted while it was open.
    // Not `active`: it no longer fires and can't be acknowledged.
    case 'DELETED':
      return 'deleted';
    default:
      return 'active';
  }
}

export function promSeverityFromLabels(labels: Record<string, string>): UnifiedAlertSeverity {
  // `severity` is the Prometheus convention. Rules generated for SLOs carry `slo_severity`
  // instead (critical / warning), so fall back to it rather than reading every SLO alert as info.
  const sev = labels.severity || labels.slo_severity || '';
  if (sev === 'critical' || sev === 'high' || sev === 'medium' || sev === 'low') return sev;
  if (sev === 'warning') return 'medium';
  if (sev === 'page') return 'critical';
  return 'info';
}

export function promStateToUnified(state: string): UnifiedAlertState {
  if (state === 'firing') return 'active';
  if (state === 'pending') return 'pending';
  return 'resolved';
}

export function osAlertToUnified(a: OSAlert, dsId: string): UnifiedAlertSummary {
  return {
    id: a.id,
    datasourceId: dsId,
    datasourceType: 'opensearch',
    alertKind: 'alert',
    name: `${a.monitor_name} — ${a.trigger_name}`,
    state: osStateToUnified(a.state),
    severity: osSeverityToUnified(a.severity),
    message: a.error_message || a.trigger_name || undefined,
    startTime: new Date(a.start_time).toISOString(),
    lastUpdated: new Date(a.last_notification_time).toISOString(),
    labels: {
      monitor_id: a.monitor_id,
      monitor_name: a.monitor_name,
      trigger_name: a.trigger_name,
    },
    annotations: {},
    monitorId: a.monitor_id || undefined,
  };
}

export function promAlertToUnified(a: PromAlert, dsId: string): UnifiedAlertSummary {
  return {
    // Prometheus identifies an alert by its full label set, so one rule fires one alert per
    // series. Hash every label (not just `instance`, which many rules don't emit) so each
    // series gets its own row id, as `promEpisodeToUnified` does.
    id: `${dsId}-${a.labels.alertname}-${hashLabels(a.labels)}`,
    datasourceId: dsId,
    datasourceType: 'prometheus',
    alertKind: 'alert',
    name: a.labels.alertname || 'Unknown',
    state: promStateToUnified(a.state),
    severity: promSeverityFromLabels(a.labels),
    message: a.annotations.summary || a.annotations.description,
    startTime: a.activeAt,
    lastUpdated: a.activeAt,
    labels: a.labels,
    annotations: a.annotations,
  };
}

function formatPeriod(period?: { period?: { interval?: number; unit?: string } }): string {
  const interval = period?.period?.interval;
  const unit = period?.period?.unit;
  if (interval === undefined || !unit) return '';
  return `${interval} ${unit.toLowerCase()}`;
}

const AD_RUNTIME_STATUS_BY_KEY: Record<string, MonitorStatus> = {
  DISABLED: 'Stopped',
  STOPPED: 'Stopped',
  CREATED: 'Initializing',
  INIT: 'Initializing',
  INITIALIZING: 'Initializing',
  RUNNING: 'Running',
  FINISHED: 'Finished',
  FEATURE_REQUIRED: 'Feature required',
  INIT_FAILURE: 'Initialization failure',
  INITIALIZATION_FAILURE: 'Initialization failure',
  UNEXPECTED_FAILURE: 'Unexpected failure',
  FAILED: 'Failed',
  INACTIVE_STOPPED: 'Inactive stopped',
  INACTIVE_NOT_STARTED: 'Inactive not started',
  AWAITING_DATA_TO_INIT: 'Awaiting data to init',
  AWAITING_DATA_TO_RESTART: 'Awaiting data to restart',
  INITIALIZING_TEST: 'Initializing test',
  INIT_TEST: 'Initializing test',
  INITIALIZING_FORECAST: 'Initializing forecast',
  TEST_COMPLETE: 'Test complete',
  INIT_FORECAST_FAILURE: 'Init forecast failure',
  FORECAST_FAILURE: 'Forecast failure',
  INIT_TEST_FAILURE: 'Init test failure',
};

const RUNTIME_FAILURE_STATUSES = new Set<MonitorStatus>([
  'Initialization failure',
  'Unexpected failure',
  'Failed',
  'Init forecast failure',
  'Forecast failure',
  'Init test failure',
]);

const RUNTIME_INACTIVE_STATUSES = new Set<MonitorStatus>([
  'Stopped',
  'Finished',
  'Inactive stopped',
  'Inactive not started',
]);

const asRecord = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' ? (value as Record<string, unknown>) : {};

const getField = (value: unknown, ...keys: string[]): unknown => {
  const record = asRecord(value);
  for (const key of keys) {
    if (record[key] !== undefined) return record[key];
  }
  return undefined;
};

const getNestedBoolean = (value: unknown, jobKey: string, field: string): boolean | undefined => {
  const rootValue = getField(value, field);
  if (typeof rootValue === 'boolean') return rootValue;

  const jobValue = getField(getField(value, jobKey), field);
  return typeof jobValue === 'boolean' ? jobValue : undefined;
};

export function runtimeStateToMonitorStatus(state: unknown): MonitorStatus | undefined {
  if (typeof state !== 'string') return undefined;

  const trimmed = state.trim();
  if (!trimmed) return undefined;

  const key = trimmed.replace(/[\s-]+/g, '_').toUpperCase();
  return AD_RUNTIME_STATUS_BY_KEY[key] || (trimmed as MonitorStatus);
}

function getRuntimeStatus(resource: unknown): MonitorStatus | undefined {
  return runtimeStateToMonitorStatus(
    getField(resource, 'curState', 'cur_state', 'state', 'taskState', 'task_state')
  );
}

function getADResourceEnabled(
  resource: unknown,
  jobKey: string,
  fallbackStatus: MonitorStatus
): boolean {
  const enabled = getNestedBoolean(resource, jobKey, 'enabled');
  if (enabled !== undefined) return enabled;
  return !RUNTIME_INACTIVE_STATUSES.has(fallbackStatus) && fallbackStatus !== 'disabled';
}

function getADResourceHealthStatus(status: MonitorStatus): 'healthy' | 'failing' | 'no_data' {
  if (RUNTIME_FAILURE_STATUSES.has(status)) return 'failing';
  if (RUNTIME_INACTIVE_STATUSES.has(status) || status === 'disabled') return 'no_data';
  return 'healthy';
}

function anomalySeverity(grade?: number, score?: number): UnifiedAlertSeverity {
  if ((grade ?? 0) >= 0.9 || (score ?? 0) >= 10) return 'critical';
  if ((grade ?? 0) >= 0.5 || (score ?? 0) >= 5) return 'high';
  if ((grade ?? 0) > 0 || (score ?? 0) > 0) return 'medium';
  return 'info';
}

function entityLabel(entity?: ADAnomalyResult['entity']): string | undefined {
  if (!entity || entity.length === 0) return undefined;
  return entity
    .map((part) => `${part.name ?? 'entity'}=${part.value ?? ''}`)
    .filter(Boolean)
    .join(', ');
}

export function adAnomalyToUnified(
  anomaly: ADAnomalyResult,
  dsId: string,
  detectorNameById: Record<string, string> = {}
): UnifiedAlertSummary {
  const detectorId = anomaly.detector_id || 'unknown-detector';
  const detectorName = detectorNameById[detectorId] || detectorId;
  const grade = anomaly.anomaly_grade ?? 0;
  const score = anomaly.anomaly_score ?? 0;
  const entity = entityLabel(anomaly.entity);
  const featureSummary = (anomaly.feature_data || [])
    .map((feature) => `${feature.feature_name || feature.feature_id || 'feature'}=${feature.data}`)
    .join(', ');
  return {
    id: `ad-${dsId}-${anomaly.id}`,
    datasourceId: dsId,
    datasourceType: 'opensearch',
    alertKind: 'anomaly',
    name: entity ? `${detectorName} - ${entity}` : detectorName,
    state: 'active',
    severity: anomalySeverity(grade, score),
    message: `Anomaly grade ${grade.toFixed(2)}, score ${score.toFixed(2)}${
      featureSummary ? ` (${featureSummary})` : ''
    }`,
    startTime: new Date(
      anomaly.data_start_time || anomaly.execution_start_time || Date.now()
    ).toISOString(),
    lastUpdated: new Date(
      anomaly.data_end_time || anomaly.execution_end_time || Date.now()
    ).toISOString(),
    labels: {
      source: 'anomaly_detection',
      anomaly_result_id: anomaly.id,
      detector_id: detectorId,
      detector_name: detectorName,
      ...(entity ? { entity } : {}),
    },
    annotations: {
      anomaly_grade: String(grade),
      anomaly_score: String(score),
      ...(anomaly.confidence !== undefined ? { confidence: String(anomaly.confidence) } : {}),
      ...(anomaly.threshold !== undefined ? { threshold: String(anomaly.threshold) } : {}),
      ...(featureSummary ? { feature_data: featureSummary } : {}),
    },
    monitorId: detectorId,
  };
}

/**
 * Reconstructed Prometheus alert episode — output of the
 * `queryRangeMatrix('ALERTS', ...)` run-scanner in
 * `DirectQueryPrometheusBackend.getHistoricalAlerts`. Represents a
 * contiguous window of `value === 1` samples from a single series.
 *
 * Flags:
 *   - `truncatedStart`: the series was already firing at the window's left
 *     edge (first sample in the matrix). The real firing time is earlier
 *     than `startMs`, which has been clamped to the window start. UI
 *     renders a badge so operators know the duration is a lower bound.
 *   - `stillActiveAtRangeEnd`: the series was still firing at the window's
 *     right edge (last sample in the matrix). Emits `state: 'active'`
 *     instead of `'resolved'`; `endMs` is the window end, not a real
 *     resolution time.
 */
export interface PromAlertEpisode {
  labels: Record<string, string>;
  startMs: number;
  endMs: number;
  truncatedStart?: boolean;
  stillActiveAtRangeEnd?: boolean;
}

/**
 * Map a reconstructed Prometheus alert episode to the UI's
 * `UnifiedAlertSummary` shape. Paralleling `promAlertToUnified` (which maps
 * the current-active `/api/v1/alerts` shape) but drives state from the
 * `stillActiveAtRangeEnd` flag rather than a Prometheus `state` string —
 * historical matrix data has no equivalent of `'firing'`/`'pending'` at a
 * point in time, we derive it from whether the firing run reached the
 * right edge of the window.
 *
 * Severity preference mirrors `promSeverityFromLabels` so an episode with
 * `severity: "critical"` sorts the same as a live alert with the same
 * label. Missing severity falls back to `'medium'` (not `'info'`) — the
 * plan specifically calls this out, rationale being that an alert that
 * fired at some point is more noteworthy than a raw metric query, so
 * unknown-severity shouldn't sink below all current active alerts in the
 * list view.
 *
 * `truncatedStart` surfaces as `annotations.truncatedStart = 'true'` so the
 * UI can render a badge without needing to extend `UnifiedAlertSummary`.
 */
export function promEpisodeToUnified(ep: PromAlertEpisode, dsId: string): UnifiedAlertSummary {
  const name = ep.labels.alertname || 'Unknown';
  // Historical episodes with no `labels.severity` (missing key OR empty
  // value) fall back to `'medium'` rather than `'info'` (the live-alert
  // default). When severity IS a non-empty string, defer to
  // `promSeverityFromLabels` so `warning` / `page` aliases stay consistent
  // with live alerts — an unrecognized non-empty severity still falls
  // through to `'info'` there, matching live-alert behavior.
  // `slo_severity` counts as a severity too (SLO-generated rules), so SLO episodes read like
  // their live alerts instead of falling back to medium.
  const finalSeverity =
    ep.labels.severity || ep.labels.slo_severity ? promSeverityFromLabels(ep.labels) : 'medium';
  const state: UnifiedAlertState = ep.stillActiveAtRangeEnd ? 'active' : 'resolved';

  const annotations: Record<string, string> = {};
  if (ep.truncatedStart) {
    annotations.truncatedStart = 'true';
  }

  return {
    // Include a stable hash of the full label map so two episodes of the
    // same rule with distinct labels — e.g. `service_name=cart` vs
    // `service_name=recommendation`, or `alertstate=firing` vs
    // `alertstate=pending` — produce distinct ids. Using just alertname +
    // instance + alertstate collides on rules that don't emit `instance`
    // but split along other labels (`job`, `service`, `container_id`, …),
    // which is typical for OTel-instrumented Prometheus rules.
    id: `${dsId}-${name}-${hashLabels(ep.labels)}-${ep.startMs}`,
    datasourceId: dsId,
    datasourceType: 'prometheus',
    alertKind: 'alert',
    name,
    state,
    severity: finalSeverity,
    startTime: new Date(ep.startMs).toISOString(),
    lastUpdated: new Date(ep.endMs).toISOString(),
    labels: ep.labels,
    annotations,
  };
}

/**
 * Stable 32-bit FNV-1a hash of a label map, rendered as 8 lower-case hex
 * chars. Sorted so key order doesn't change the hash, and the
 * `${key}\x00${value}\x01` separators are bytes that can't appear in
 * Prometheus label names / values so `{a: "b", c: "d"}` and
 * `{ab: "", cd: ""}` can't collide.
 *
 * Not cryptographic — we need a cheap deterministic discriminator for the
 * client-side `UnifiedAlertSummary.id` field, nothing more.
 */
/* eslint-disable no-bitwise -- FNV-1a is defined in terms of 32-bit XOR and
   shift operations; the whole function is bitwise by design. */
function hashLabels(labels: Record<string, string>): string {
  const entries = Object.entries(labels).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  let hash = 0x811c9dc5; // FNV-1a 32-bit offset basis
  for (const [k, v] of entries) {
    const segment = `${k}\x00${v}\x01`;
    for (let i = 0; i < segment.length; i++) {
      hash ^= segment.charCodeAt(i) & 0xff;
      // FNV-1a prime multiplication expressed as shifts — keeps the result
      // in 32-bit range without depending on BigInt. Matches the canonical
      // implementation (prime = 16777619 = (1<<24) + (1<<8) + (1<<7) + (1<<4) + (1<<1) + 1).
      hash = (hash + ((hash << 1) + (hash << 4) + (hash << 7) + (hash << 8) + (hash << 24))) >>> 0;
    }
  }
  return hash.toString(16).padStart(8, '0');
}
/* eslint-enable no-bitwise */

/**
 * Labels that identify the transport shape of a Prometheus alert sample
 * rather than the rule itself. Strip these before hashing so the hash
 * matches between the two places alerts come from:
 *   - `ALERTS{}` matrix series carry `__name__="ALERTS"` and an
 *     `alertstate` label set by Prometheus to `"firing"` or `"pending"`.
 *   - `/api/v1/alerts` responses carry neither of those; the rule
 *     identity is what's left (`alertname` + user-defined labels).
 *
 * Without stripping these, the dedupe set built from matrix episodes
 * would never match a live alert and we'd double-report every active
 * alert.
 */
const RULE_IDENTITY_STRIP_LABELS = new Set(['__name__', 'alertstate']);

// Anomaly-detector result index patterns — used to flag query monitors that
// alert on AD results so they surface as "Anomaly detector monitor" rather
// than a generic monitor.
const AD_RESULT_INDEX_PATTERNS = [
  '.opendistro-anomaly-results',
  '.opensearch-ad-plugin-result',
  'opensearch-ad-plugin-result',
] as const;

export function isAnomalyDetectorMonitor(input: OSMonitor['inputs'][number] | undefined): boolean {
  if (!input || !('search' in input)) return false;

  const indices = input.search.indices ?? [];
  const hasADResultIndex = indices.some((idx) => {
    const normalized = idx.toLowerCase();
    return AD_RESULT_INDEX_PATTERNS.some((pattern) => normalized.startsWith(pattern));
  });
  if (hasADResultIndex) return true;

  const queryText = JSON.stringify(input.search.query ?? {}).toLowerCase();
  return (
    queryText.includes('detector_id') ||
    queryText.includes('anomaly_grade') ||
    queryText.includes('anomaly_score')
  );
}

function collectDetectorIdValues(value: unknown, ids: Set<string>): void {
  if (typeof value === 'string' && value.trim()) {
    ids.add(value.trim());
    return;
  }
  if (Array.isArray(value)) {
    value.forEach((item) => collectDetectorIdValues(item, ids));
    return;
  }
  if (value && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    if ('value' in record) collectDetectorIdValues(record.value, ids);
  }
}

function visitDetectorQuery(value: unknown, ids: Set<string>): void {
  if (Array.isArray(value)) {
    value.forEach((item) => visitDetectorQuery(item, ids));
    return;
  }
  if (!value || typeof value !== 'object') return;

  for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
    const normalizedKey = key.toLowerCase();
    if (normalizedKey === 'detector_id' || normalizedKey.includes('detector_id.')) {
      collectDetectorIdValues(child, ids);
    }
    visitDetectorQuery(child, ids);
  }
}

function collectAnomalyResultIdValues(value: unknown, ids: Set<string>): void {
  if (typeof value === 'string' && value.trim()) {
    ids.add(value.trim());
    return;
  }
  if (Array.isArray(value)) {
    value.forEach((item) => collectAnomalyResultIdValues(item, ids));
    return;
  }
  if (value && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    if ('value' in record) collectAnomalyResultIdValues(record.value, ids);
    if ('values' in record) collectAnomalyResultIdValues(record.values, ids);
  }
}

function visitAnomalyResultQuery(value: unknown, ids: Set<string>): void {
  if (Array.isArray(value)) {
    value.forEach((item) => visitAnomalyResultQuery(item, ids));
    return;
  }
  if (!value || typeof value !== 'object') return;

  for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
    const normalizedKey = key.toLowerCase();
    if (
      normalizedKey === '_id' ||
      normalizedKey === 'anomaly_result_id' ||
      normalizedKey.includes('anomaly_result_id.')
    ) {
      collectAnomalyResultIdValues(child, ids);
    }
    visitAnomalyResultQuery(child, ids);
  }
}

export function extractADDetectorIdsFromMonitor(m: OSMonitor): string[] {
  const ids = new Set<string>();
  for (const input of m.inputs) {
    if (input && 'search' in input) {
      visitDetectorQuery(input.search.query, ids);
    }
  }
  return Array.from(ids);
}

export function extractADAnomalyResultIdsFromMonitor(m: OSMonitor): string[] {
  const ids = new Set<string>();
  for (const input of m.inputs) {
    if (input && 'search' in input) {
      visitAnomalyResultQuery(input.search.query, ids);
    }
  }
  return Array.from(ids);
}

/**
 * Hash of the labels that identify a Prometheus rule instance — the full
 * label set minus transport metadata (see `RULE_IDENTITY_STRIP_LABELS`).
 * Used as a dedupe key when merging historical episodes with live
 * `/api/v1/alerts` results.
 */
export function hashRuleIdentity(labels: Record<string, string>): string {
  const filtered: Record<string, string> = {};
  for (const [k, v] of Object.entries(labels)) {
    if (!RULE_IDENTITY_STRIP_LABELS.has(k)) filtered[k] = v;
  }
  return hashLabels(filtered);
}

/**
 * Detect the actual monitor kind from the OS monitor's inputs,
 * since cluster metrics monitors share monitor_type 'query_level_monitor'.
 */
export function detectMonitorKind(
  m: OSMonitor
): 'query' | 'bucket' | 'doc' | 'cluster_metrics' | 'ppl' | 'composite' {
  // Composite (workflow) monitors carry a `composite_input` and no
  // `monitor_type` on the wire, so mapMonitor coerces them to
  // `query_level_monitor`. Detect them structurally, before the query default,
  // so they are labeled + rendered as composites rather than metric monitors.
  if (m.inputs[0] && 'composite_input' in m.inputs[0]) return 'composite';
  if (m.monitor_type === 'ppl_monitor') return 'ppl';
  if (m.monitor_type === 'bucket_level_monitor') return 'bucket';
  if (m.monitor_type === 'doc_level_monitor') return 'doc';
  if (m.inputs[0] && 'uri' in m.inputs[0]) return 'cluster_metrics';
  return 'query';
}

function isPplTrigger(
  t: OSMonitor['triggers'][number]
): t is Extract<OSMonitor['triggers'][number], { ppl_trigger: unknown }> {
  return !!t && typeof t === 'object' && 'ppl_trigger' in t;
}

/**
 * Every notification a monitor sends: one entry per action of every trigger, in order. The
 * summary's `annotations.summary` holds only the first action's template.
 */
export function osMonitorNotifications(m: OSMonitor): UnifiedRuleNotification[] {
  const notifications: UnifiedRuleNotification[] = [];
  for (const t of m.triggers ?? []) {
    const body = isPplTrigger(t) ? t.ppl_trigger : t;
    for (const action of body?.actions ?? []) {
      notifications.push({
        triggerName: body.name ?? '',
        actionName: action.name ?? '',
        destinationId: action.destination_id || undefined,
        subject: action.subject_template?.source || undefined,
        messageTemplate: action.message_template?.source ?? '',
      });
    }
  }
  return notifications;
}

export function osMonitorToUnifiedRuleSummary(m: OSMonitor, dsId: string): UnifiedRuleSummary {
  const trigger = m.triggers[0];
  const isEnabled = m.enabled;
  const kind = detectMonitorKind(m);
  const input = m.inputs[0];

  // Derive labels from actual monitor metadata per input type
  const labels: Record<string, string> = {};
  if (input && 'search' in input) {
    const indices = input.search.indices ?? [];
    if (indices.length > 0) {
      labels.indices = indices.join(',');
    }
  } else if (input && 'uri' in input) {
    labels.api_type = input.uri.api_type;
    if (input.uri.clusters?.length > 0) {
      labels.clusters = input.uri.clusters.join(',');
    }
  } else if (input && 'doc_level_input' in input) {
    const indices = input.doc_level_input.indices ?? [];
    if (indices.length > 0) {
      labels.indices = indices.join(',');
    }
    labels.doc_queries = String(input.doc_level_input.queries?.length ?? 0);
  } else if (input && 'ppl_input' in input) {
    labels.query_language = input.ppl_input.query_language;
  } else if (input && 'composite_input' in input) {
    const delegates = input.composite_input.sequence?.delegates ?? [];
    if (delegates.length > 0) {
      // Ordered member monitor ids — the detail fetch can't resolve a workflow
      // via the monitors endpoint, so surface the sequence from the summary.
      labels.composite_delegates = delegates
        .slice()
        .sort((a, b) => a.order - b.order)
        .map((d) => d.monitor_id)
        .join(',');
    }
  }
  labels.monitor_type = m.monitor_type;
  labels.monitor_kind = kind;
  labels.datasource_id = dsId;

  let triggerSeverity: string | number | undefined;
  let conditionSource = '';
  let triggerActions: Array<{ name: string; message_template?: { source: string } }> = [];
  let pplBody:
    | {
        type?: 'number_of_results' | 'custom';
        num_results_condition?: string;
        num_results_value?: number;
        custom_condition?: string;
      }
    | undefined;

  if (trigger && isPplTrigger(trigger)) {
    const body = trigger.ppl_trigger;
    pplBody = body;
    triggerSeverity = body.severity;
    triggerActions = body.actions;
    if (body.type === 'custom') {
      conditionSource = body.custom_condition ?? '';
    } else if (body.num_results_condition && body.num_results_value !== undefined) {
      conditionSource = `count ${body.num_results_condition} ${body.num_results_value}`;
    }
  } else if (trigger) {
    triggerSeverity = trigger.severity;
    triggerActions = trigger.actions;
    conditionSource = trigger.condition?.script?.source ?? '';
  }

  const annotations: Record<string, string> = {};
  if (triggerActions[0]?.message_template?.source) {
    annotations.summary = triggerActions[0].message_template.source;
  }

  const severity = trigger ? osSeverityToUnified(String(triggerSeverity ?? '3')) : 'info';
  const status: MonitorStatus = !isEnabled ? 'disabled' : 'active';

  // Extract query string based on input type
  let query: string;
  if (input && 'uri' in input) {
    query = `${input.uri.api_type}: ${input.uri.path}`;
  } else if (input && 'doc_level_input' in input) {
    const docQueries = input.doc_level_input.queries ?? [];
    query = docQueries.map((q) => `${q.name}: ${q.query}`).join('; ') || '(no queries)';
  } else if (input && 'search' in input) {
    query = JSON.stringify(input.search.query ?? {});
  } else if (input && 'ppl_input' in input) {
    query = input.ppl_input.query;
  } else if (input && 'composite_input' in input) {
    const delegates = input.composite_input.sequence?.delegates ?? [];
    query = delegates.length
      ? delegates
          .slice()
          .sort((a, b) => a.order - b.order)
          .map((d) => d.monitor_id)
          .join(', ')
      : '(no member monitors)';
  } else {
    query = '{}';
  }

  // Derive the displayed monitor type from the detected kind. Composite and
  // cluster-metrics keep their own types; anomaly-detector-backed monitors are
  // flagged separately. Everything else — per-query, per-bucket, and
  // per-document monitors — is surfaced under a single "Log" type. (The type
  // column previously split query monitors into apm/log/metric by index-name
  // heuristics, which guessed a data domain rather than the monitor mechanism
  // and confused users; the flyout still renders the kind-specific detail.)
  let monitorType: MonitorType;
  if (kind === 'composite') {
    monitorType = 'composite';
  } else if (kind === 'ppl') {
    monitorType = 'ppl';
  } else if (kind === 'cluster_metrics') {
    monitorType = 'cluster_metrics';
  } else if (isAnomalyDetectorMonitor(input)) {
    monitorType = 'anomaly_detector_monitor';
  } else {
    monitorType = 'log';
  }

  const destNames = triggerActions.map((a) => a.name);
  const intervalUnit = m.schedule.period.unit;
  const intervalVal = m.schedule.period.interval;
  const evalInterval = `${intervalVal} ${intervalUnit.toLowerCase()}`;

  let threshold: UnifiedRuleSummary['threshold'];
  if (pplBody && pplBody.type === 'number_of_results') {
    threshold = {
      operator: pplBody.num_results_condition ?? '>',
      value: pplBody.num_results_value ?? 0,
      unit: '',
    };
  } else if (trigger && !isPplTrigger(trigger)) {
    const parsed = parseThreshold(conditionSource);
    threshold = {
      operator: parsed.operator,
      value: parsed.value,
      unit: inferUnitFromExpression(query),
    };
  }

  return {
    id: m.id,
    datasourceId: dsId,
    datasourceType: 'opensearch',
    definitionType: 'monitor',
    name: m.name,
    enabled: isEnabled,
    severity,
    query,
    condition: conditionSource,
    labels,
    annotations,
    monitorType,
    status,
    healthStatus: !isEnabled ? 'no_data' : 'healthy',
    createdBy: '',
    createdAt: new Date(m.last_update_time).toISOString(),
    lastModified: new Date(m.last_update_time).toISOString(),
    lastTriggered: undefined,
    notificationDestinations: destNames,
    evaluationInterval: evalInterval,
    pendingPeriod: evalInterval,
    threshold,
  };
}

export function adDetectorToUnifiedRuleSummary(
  detector: ADDetector,
  dsId: string
): UnifiedRuleSummary {
  const features = detector.feature_attributes || [];
  const indices = detector.indices || [];
  const evalInterval = formatPeriod(detector.detection_interval) || 'unknown interval';
  const windowDelay = formatPeriod(detector.window_delay) || 'none';
  const detectorJobEnabled =
    getNestedBoolean(detector, 'anomaly_detector_job', 'enabled') ?? detector.enabled;
  const fallbackStatus: MonitorStatus =
    detectorJobEnabled === true
      ? 'Running'
      : detectorJobEnabled === false
        ? 'Stopped'
        : 'Inactive not started';
  const status = getRuntimeStatus(detector) || fallbackStatus;
  const enabled = getADResourceEnabled(detector, 'anomaly_detector_job', status);
  const labels: Record<string, string> = {
    source: 'anomaly_detection',
    detector_type: detector.detector_type || 'detector',
    datasource_id: dsId,
  };
  if (indices.length > 0) labels.indices = indices.join(',');
  if (detector.time_field) labels.time_field = detector.time_field;

  return {
    id: detector.id,
    datasourceId: dsId,
    datasourceType: 'opensearch',
    definitionType: 'detector',
    name: detector.name || detector.id,
    enabled,
    severity: 'info',
    query: indices.length > 0 ? indices.join(', ') : '(no indices)',
    condition: `${features.length} feature${features.length === 1 ? '' : 's'} analyzed`,
    group: detector.detector_type,
    labels,
    annotations: {
      ...(detector.description ? { description: detector.description } : {}),
      ...(features.length > 0
        ? {
            features: features
              .map((feature) => feature.feature_name || feature.feature_id)
              .join(', '),
          }
        : {}),
    },
    monitorType: 'detector',
    status,
    healthStatus: getADResourceHealthStatus(status),
    createdBy: detector.user?.name || '',
    createdAt: new Date(detector.last_update_time || Date.now()).toISOString(),
    lastModified: new Date(detector.last_update_time || Date.now()).toISOString(),
    lastTriggered: undefined,
    notificationDestinations: [],
    evaluationInterval: evalInterval,
    pendingPeriod: windowDelay,
  };
}

export function adForecasterToUnifiedRuleSummary(
  forecaster: ADForecaster,
  dsId: string
): UnifiedRuleSummary {
  const features = forecaster.feature_attributes || forecaster.featureAttributes || [];
  const indices = forecaster.indices || [];
  const evalInterval =
    formatPeriod(forecaster.forecast_interval || forecaster.forecastInterval) || 'unknown interval';
  const windowDelay = formatPeriod(forecaster.window_delay || forecaster.windowDelay) || 'none';
  const lastUpdateTime = forecaster.last_update_time || forecaster.lastUpdateTime || Date.now();
  const timeField = forecaster.time_field || forecaster.timeField;
  const labels: Record<string, string> = {
    source: 'forecasting',
    forecaster_type: Array.isArray(forecaster.category_field || forecaster.categoryField)
      ? 'high_cardinality'
      : 'single_stream',
    datasource_id: dsId,
  };
  if (indices.length > 0) labels.indices = indices.join(',');
  if (timeField) labels.time_field = timeField;

  const featureNames = features
    .map(
      (feature) =>
        feature.feature_name || feature.featureName || feature.feature_id || feature.featureId
    )
    .filter((name): name is string => typeof name === 'string' && name.trim().length > 0);
  const fallbackStatus: MonitorStatus =
    forecaster.enabled === false ? 'Inactive stopped' : 'Running';
  const status = getRuntimeStatus(forecaster) || fallbackStatus;
  const enabled = getADResourceEnabled(forecaster, 'forecaster_job', status);

  return {
    id: forecaster.id,
    datasourceId: dsId,
    datasourceType: 'opensearch',
    definitionType: 'forecaster',
    name: forecaster.name || forecaster.id,
    enabled,
    severity: 'info',
    query: indices.length > 0 ? indices.join(', ') : '(no indices)',
    condition: `${features.length} feature${features.length === 1 ? '' : 's'} forecasted`,
    group: labels.forecaster_type,
    labels,
    annotations: {
      ...(forecaster.description ? { description: forecaster.description } : {}),
      ...(featureNames.length > 0 ? { features: featureNames.join(', ') } : {}),
    },
    monitorType: 'forecaster',
    status,
    healthStatus: getADResourceHealthStatus(status),
    createdBy: forecaster.user?.name || '',
    createdAt: new Date(lastUpdateTime).toISOString(),
    lastModified: new Date(lastUpdateTime).toISOString(),
    lastTriggered: undefined,
    notificationDestinations: [],
    evaluationInterval: evalInterval,
    pendingPeriod: windowDelay,
  };
}

/**
 * Infer a display unit from metric name suffixes in a PromQL expression or
 * query string. Falls back to empty string (no unit) rather than a wrong unit.
 */
export function inferUnitFromExpression(expr: string): string {
  if (/_seconds|_duration/.test(expr)) return 's';
  if (/_bytes/.test(expr)) return 'B';
  if (/_ratio|_percent/.test(expr)) return '%';
  if (/_total|_count/.test(expr)) return '';
  return '';
}

export function parseThreshold(conditionSource: string): { operator: string; value: number } {
  const match = conditionSource.match(/(>=|<=|!=|==|>|<)\s*([\d.]+)/);
  if (match) {
    return { operator: match[1], value: parseFloat(match[2]) };
  }
  return { operator: '>', value: 0 };
}

export function promRuleToUnified(
  r: PromAlertingRule,
  groupName: string,
  dsId: string,
  groupInterval?: number
): UnifiedRuleSummary {
  const state = r.state;
  const severity = promSeverityFromLabels(r.labels);
  const status: MonitorStatus =
    state === 'firing' ? 'active' : state === 'pending' ? 'pending' : 'muted';
  const destNames: string[] = [];

  return {
    id: `${dsId}-${groupName}-${r.name}`,
    datasourceId: dsId,
    datasourceType: 'prometheus',
    definitionType: 'prometheus_rule',
    name: r.name,
    enabled: true,
    severity,
    query: r.query,
    condition: `> threshold for ${r.duration}s`,
    group: groupName,
    labels: r.labels,
    annotations: r.annotations,
    monitorType: 'metric',
    status,
    healthStatus: r.health === 'ok' ? 'healthy' : r.health === 'err' ? 'failing' : 'no_data',
    createdBy: 'system',
    createdAt: r.lastEvaluation || new Date().toISOString(),
    lastModified: r.lastEvaluation || new Date().toISOString(),
    lastTriggered: r.alerts?.length > 0 ? r.alerts[0].activeAt : undefined,
    notificationDestinations: destNames,
    evaluationInterval: groupInterval ? `${groupInterval}s` : '60s',
    pendingPeriod: `${r.duration}s`,
    threshold: (() => {
      const parsed = parseThreshold(r.query);
      return {
        operator: parsed.operator,
        value: parsed.value,
        unit: inferUnitFromExpression(r.query),
      };
    })(),
  };
}

// ============================================================================
// CloudWatch → unified mappers
// ============================================================================

/** Map a CloudWatch alarm state to the unified monitor status used by rows. */
export function cloudWatchStateToMonitorStatus(state: CloudWatchAlarmState): MonitorStatus {
  if (state === 'ALARM') return 'active';
  // Distinct unified status (not `pending`): insufficient data means the alarm
  // cannot evaluate, which users filter for separately from Prom-style pending.
  if (state === 'INSUFFICIENT_DATA') return 'insufficient_data';
  // OK is a healthy, evaluating alarm, not a user-muted monitor: its own status.
  return 'ok';
}

/** Map a CloudWatch alarm state to a unified alert state (Alerts tab). */
export function cloudWatchStateToAlertState(state: CloudWatchAlarmState): UnifiedAlertState {
  if (state === 'ALARM') return 'active';
  if (state === 'INSUFFICIENT_DATA') return 'insufficient_data';
  return 'resolved';
}

/** CloudWatch alarm health: INSUFFICIENT_DATA reads as degraded (no data). */
export function cloudWatchHealthStatus(alarm: CloudWatchAlarm): MonitorHealthStatus {
  if (alarm.stateValue === 'INSUFFICIENT_DATA') return 'no_data';
  return 'healthy';
}

/**
 * Severity for a CloudWatch alarm. CloudWatch has no native severity, so it is a constant
 * default (`medium`) unless the alarm's name or description names one (critical / sev1 / p0 →
 * critical, warn → low). It doesn't depend on the alarm's state, so severity filters stay put
 * as alarms change state. A severity from alarm tags could later override it.
 */
export const CLOUDWATCH_DEFAULT_SEVERITY: UnifiedAlertSeverity = 'medium';

export function cloudWatchSeverity(alarm: CloudWatchAlarm): UnifiedAlertSeverity {
  const hint = `${alarm.alarmName} ${alarm.description || ''}`.toLowerCase();
  if (/\bcritical\b|\bsev-?1\b|\bp0\b/.test(hint)) return 'critical';
  if (/\bwarn(ing)?\b/.test(hint)) return 'low';
  return CLOUDWATCH_DEFAULT_SEVERITY;
}

/**
 * A row id that stays unique across regions and accounts: the alarm ARN, else the account,
 * region and name, so same-named alarms in two accounts don't collide. The alarm name itself
 * rides on `cloudWatch.alarmName`.
 */
export function cloudWatchRowId(alarm: CloudWatchAlarm): string {
  return alarm.alarmArn || `${alarm.accountId ?? ''}:${alarm.region ?? ''}:${alarm.alarmName}`;
}

function cloudWatchMeta(alarm: CloudWatchAlarm): UnifiedCloudWatchMeta {
  return {
    alarmName: alarm.alarmName,
    state: alarm.stateValue,
    alarmType: alarm.alarmType,
    accountId: alarm.accountId,
    region: alarm.region,
    namespace: alarm.namespace,
    metricName: alarm.metricName,
    alarmArn: alarm.alarmArn,
    partialAccess: alarm.partialAccess,
  };
}

function cloudWatchCondition(alarm: CloudWatchAlarm): string {
  if (alarm.alarmType === 'composite') return alarm.alarmRule || 'Composite alarm';
  const op = alarm.comparisonOperator || 'GreaterThanThreshold';
  const thr = alarm.threshold != null ? alarm.threshold : '';
  const dp =
    alarm.datapointsToAlarm && alarm.evaluationPeriods
      ? ` for ${alarm.datapointsToAlarm}/${alarm.evaluationPeriods} datapoints`
      : '';
  return `${op} ${thr}${dp}`.trim();
}

/**
 * CloudWatch alarm → unified rule row (Rules tab). The `cloudWatch` meta carries
 * everything the row/flyout dispatch needs; `monitorType` is `metric` /
 * `composite` so the existing Type column labels reuse cleanly.
 */
export function cloudWatchAlarmToUnifiedRuleSummary(
  alarm: CloudWatchAlarm,
  dsId: string
): UnifiedRuleSummary {
  const meta = cloudWatchMeta(alarm);
  return {
    id: cloudWatchRowId(alarm),
    datasourceId: dsId,
    datasourceType: 'cloudwatch',
    definitionType: 'cloudwatch_alarm',
    name: alarm.alarmName,
    enabled: alarm.actionsEnabled !== false,
    severity: cloudWatchSeverity(alarm),
    query:
      alarm.alarmType === 'composite'
        ? alarm.alarmRule || ''
        : `${alarm.namespace || ''} / ${alarm.metricName || ''}`,
    condition: cloudWatchCondition(alarm),
    labels: {
      ...(alarm.namespace ? { namespace: alarm.namespace } : {}),
      ...(alarm.metricName ? { metric: alarm.metricName } : {}),
      ...(alarm.accountId ? { account: alarm.accountId } : {}),
      ...(alarm.region ? { region: alarm.region } : {}),
    },
    annotations: alarm.description ? { description: alarm.description } : {},
    monitorType: alarm.alarmType, // 'metric' | 'composite'
    status: cloudWatchStateToMonitorStatus(alarm.stateValue),
    healthStatus: cloudWatchHealthStatus(alarm),
    createdBy: 'cloudwatch',
    // CloudWatch doesn't report when an alarm was created or last edited (the state-change time
    // is neither), so these stay unset rather than wrong.
    createdAt: undefined,
    lastModified: undefined,
    lastTriggered: alarm.stateValue === 'ALARM' ? alarm.stateUpdatedTimestamp : undefined,
    notificationDestinations: alarm.alarmActions || [],
    evaluationInterval: alarm.period ? `${alarm.period}s` : '—',
    pendingPeriod:
      alarm.datapointsToAlarm && alarm.period ? `${alarm.datapointsToAlarm * alarm.period}s` : '0s',
    threshold:
      alarm.threshold != null
        ? { operator: alarm.comparisonOperator || 'GreaterThanThreshold', value: alarm.threshold }
        : undefined,
    cloudWatch: meta,
  };
}

/** CloudWatch alarm (in ALARM) → unified alert row (Alerts tab). */
export function cloudWatchAlarmToUnifiedAlertSummary(
  alarm: CloudWatchAlarm,
  dsId: string
): UnifiedAlertSummary {
  return {
    id: cloudWatchRowId(alarm),
    datasourceId: dsId,
    datasourceType: 'cloudwatch',
    alertKind: 'alert',
    name: alarm.alarmName,
    state: cloudWatchStateToAlertState(alarm.stateValue),
    severity: cloudWatchSeverity(alarm),
    message: alarm.stateReason || alarm.description,
    startTime: alarm.stateUpdatedTimestamp || new Date().toISOString(),
    lastUpdated: alarm.stateUpdatedTimestamp || new Date().toISOString(),
    labels: {
      ...(alarm.namespace ? { namespace: alarm.namespace } : {}),
      ...(alarm.metricName ? { metric: alarm.metricName } : {}),
      ...(alarm.accountId ? { account: alarm.accountId } : {}),
      ...(alarm.region ? { region: alarm.region } : {}),
    },
    annotations: alarm.description ? { description: alarm.description } : {},
    monitorId: alarm.alarmName,
    cloudWatch: cloudWatchMeta(alarm),
  };
}
