/*
 * Copyright OpenSearch Contributors
 * SPDX-License-Identifier: Apache-2.0
 */

import { i18n } from '@osd/i18n';
import type {
  CloudWatchAlarmState,
  Datasource,
  MonitorHealthStatus,
  MonitorStatus,
  UnifiedAlertSummary,
  UnifiedRuleSummary,
} from '../../../common/types/alerting';

/**
 * Shared color maps, formatting utilities, and style constants
 * used across alert-manager components.
 *
 * Centralising these here avoids drift between components that
 * previously each defined their own (slightly different) copies.
 */

// ============================================================================
// Severity
// ============================================================================

/** Severity rank, most severe first. Unknown values sort after `info`. */
export const SEVERITY_SORT_ORDER: Record<string, number> = {
  critical: 0,
  high: 1,
  medium: 2,
  low: 3,
  info: 4,
};

/** Severities most severe first, so facets list Critical → Info rather than A → Z. */
export function sortBySeverity(values: string[]): string[] {
  return [...values].sort(
    (a, b) => (SEVERITY_SORT_ORDER[a] ?? 5) - (SEVERITY_SORT_ORDER[b] ?? 5) || a.localeCompare(b)
  );
}

/**
 * The non-color severity cue: an icon before the word for the two highest levels, so a long
 * list can be scanned by severity while red stays for the status. `SeverityTag` and the
 * Severity filters on both tabs use it.
 */
export const SEVERITY_ICONS: Readonly<Record<string, string>> = {
  critical: 'alert',
  high: 'warning',
};

// ============================================================================
// Breach rule
// ============================================================================

/**
 * Whether a status means "breached" (red means breached, for every data
 * source). An alert breaches when it is `active` (In alarm, Firing, Active). A
 * rule breaches when it is `active` on Prometheus or CloudWatch; an OpenSearch
 * rule's `active` only means enabled. Anomaly rows, errors and every other
 * state are never a breach. The red dot (`getRuleStatusColor`), the
 * `data-breached` marker and the Rules status sort (`ruleStatusSortRank`) all
 * use this rule.
 */
export function isBreachStatus(
  kind: 'alert' | 'rule',
  datasourceType: string | undefined,
  status?: string | null
): boolean {
  if (status !== 'active') return false;
  return kind === 'alert' || (!!datasourceType && datasourceType !== 'opensearch');
}

// ============================================================================
// Alert state
// ============================================================================

/**
 * Maps UnifiedAlertState values to OUI semantic Health / badge color names.
 * Usage: <EuiHealth color={STATE_COLORS[state]}>{state}</EuiHealth>
 */
export const STATE_COLORS: Record<string, string> = {
  active: 'danger',
  pending: 'warning',
  // Absence of data is neutral, never warning yellow.
  insufficient_data: 'subdued',
  acknowledged: 'primary',
  silenced: 'default',
  resolved: 'success',
  // A monitor that fails to run needs attention but is not a breach: the warning yellow
  // (shared with Pending), not red and not the neutral gray.
  error: 'warning',
  deleted: 'subdued',
};

/**
 * CloudWatch alarm states take the same palette slot as the unified alert
 * state they map to (ALARM → active, OK → resolved, INSUFFICIENT_DATA →
 * insufficient_data), so a CloudWatch row never introduces its own colors.
 * Labels stay CloudWatch's own ("In alarm", "OK", "Insufficient data").
 */
export const CLOUDWATCH_STATE_TO_UNIFIED: Record<CloudWatchAlarmState, string> = {
  ALARM: 'active',
  OK: 'resolved',
  INSUFFICIENT_DATA: 'insufficient_data',
};

/** `EuiHealth` color for a CloudWatch alarm state. */
export function getCloudWatchStateHealthColor(state?: CloudWatchAlarmState | null): string {
  return (state && STATE_COLORS[CLOUDWATCH_STATE_TO_UNIFIED[state]]) || 'subdued';
}

// ============================================================================
// Monitor status
// ============================================================================

/**
 * Maps MonitorStatus values to the status palette (OUI semantic Health names).
 * Red means an alarm condition only (see `getRuleStatusColor`): a rule that fails to
 * initialize or run gets the warning color, like an OpenSearch alert in `error`.
 * Yellow never means "no data": absence of data is neutral.
 */
export const STATUS_COLORS: Record<string, string> = {
  active: 'primary',
  pending: 'warning',
  insufficient_data: 'subdued',
  ok: 'success',
  muted: 'default',
  disabled: 'subdued',
  Running: 'success',
  Stopped: 'subdued',
  Initializing: 'primary',
  Finished: 'success',
  'Feature required': 'warning',
  'Initialization failure': 'warning',
  'Unexpected failure': 'warning',
  Failed: 'warning',
  'Inactive stopped': 'subdued',
  'Inactive not started': 'subdued',
  'Awaiting data to init': 'subdued',
  'Awaiting data to restart': 'subdued',
  'Initializing test': 'primary',
  'Initializing forecast': 'primary',
  'Test complete': 'success',
  'Init forecast failure': 'warning',
  'Forecast failure': 'warning',
  'Init test failure': 'warning',
};

/**
 * Rule status color. Red never means healthy or enabled, but it does mean an
 * alarm condition. `active` is both: an enabled OpenSearch monitor (healthy,
 * so primary), or a firing Prometheus rule / CloudWatch alarm in ALARM (an
 * alarm, so danger, as CloudWatch shows it; see `isBreachStatus`). Every other
 * status uses `STATUS_COLORS`. For `EuiHealth`.
 */
export function getRuleStatusColor(status?: string | null, datasourceType?: string): string {
  if (isBreachStatus('rule', datasourceType, status)) return 'danger';
  return (status && STATUS_COLORS[status]) || 'subdued';
}

/**
 * `getRuleStatusColor` for an `EuiBadge`. `subdued` is an `EuiHealth` color
 * but not a badge color, so badges use `default` for those statuses instead.
 */
export function getStatusBadgeColor(status?: string | null, datasourceType?: string): string {
  const color = getRuleStatusColor(status, datasourceType);
  return color === 'subdued' ? 'default' : color;
}

/**
 * `EuiHealth` color for an alert's state, keyed by the word the row shows
 * (`getNativeAlertStateLabel`), so one word has one color on both tabs: a resolved
 * Prometheus alert reads "Inactive", like an inactive Prometheus rule, and takes that
 * rule's color (`STATUS_COLORS.muted`), not the resolved green.
 */
export function getNativeAlertStateColor(
  datasourceType: string | undefined,
  state?: string | null
): string {
  if (!state) return 'subdued';
  if (datasourceType === 'prometheus' && state === 'resolved') return STATUS_COLORS.muted;
  return STATE_COLORS[state] || 'subdued';
}

// ============================================================================
// Status filter keys and status order (Alerts and Rules tabs)
// ============================================================================

/**
 * A Status filter option: `<datasourceType>:<state>`, so the same internal state reads in
 * each source's own word, and each word is its own option ("In alarm" selects only CloudWatch
 * rows; an OpenSearch rule's `active`, "Enabled", is not a Prometheus rule's "Firing").
 */
export function statusFilterKey(datasourceType: string, state: string): string {
  return `${datasourceType}:${state}`;
}

/**
 * The data source type and state of a `statusFilterKey` option. A key without `:` (the
 * Alerts tab's `anomaly` row kind) is a state with no data source type.
 */
export function splitStatusFilterKey(key: string): { datasourceType: string; status: string } {
  const sep = key.indexOf(':');
  if (sep < 0) return { datasourceType: '', status: key };
  return { datasourceType: key.slice(0, sep), status: key.slice(sep + 1) };
}

/**
 * The Alerts tab's status order: Firing, Pending, No data, then the ended states. Anomaly,
 * silenced, error, deleted and any other state sort last.
 */
const ALERT_STATUS_SORT_RANK: Readonly<Record<string, number>> = {
  active: 0,
  pending: 1,
  insufficient_data: 2,
  acknowledged: 3,
  resolved: 4,
};
export function alertStatusSortRank(state: string): number {
  return ALERT_STATUS_SORT_RANK[state] ?? 5;
}

/**
 * The Rules tab's status order, the Alerts tab's order in rule terms: breach first, then the
 * waiting and quiet states. Anything else sorts last.
 */
export const RULE_STATUS_ORDER: Readonly<Record<string, number>> = {
  active: 0,
  pending: 1,
  insufficient_data: 2,
  ok: 3,
  muted: 4,
  disabled: 5,
};
/**
 * A rule status's place in `RULE_STATUS_ORDER`. `active` sorts with the breaches only when it
 * is one (`isBreachStatus`): an OpenSearch rule's `active` ("Enabled") is healthy, so it
 * sorts with `ok`.
 */
export function ruleStatusSortRank(status: string, datasourceType?: string): number {
  if (status === 'active' && !isBreachStatus('rule', datasourceType, status)) {
    return RULE_STATUS_ORDER.ok;
  }
  return RULE_STATUS_ORDER[status] ?? 9;
}

// ============================================================================
// Monitor health
// ============================================================================

/**
 * Maps MonitorHealthStatus values to OUI semantic Health color names. A failing monitor needs
 * attention but is not a breach, so it takes the warning color like a failed status, not red.
 */
export const HEALTH_COLORS: Record<string, string> = {
  healthy: 'success',
  failing: 'warning',
  no_data: 'subdued',
};

// ============================================================================
// Monitor type display labels
// ============================================================================

/**
 * Human-readable labels for every MonitorType value, including
 * `cluster_metrics` which was missing in some component-local copies.
 */
export const TYPE_LABELS: Record<string, string> = {
  metric: 'Metric',
  log: 'Log',
  apm: 'APM',
  composite: 'Composite',
  infrastructure: 'Infrastructure',
  cluster_metrics: 'Cluster Metrics',
  synthetics: 'Synthetics',
  ppl: 'PPL',
  anomaly_detector_monitor: 'Anomaly detector monitor',
  detector: 'Anomaly Detector',
  forecaster: 'Forecaster',
};

/**
 * AD and Forecasting creation only support standard OpenSearch data sources.
 * The synthetic local cluster has no engine metadata and remains eligible.
 */
export const isStandardOpenSearchDatasource = (datasource: Datasource): boolean =>
  datasource.type === 'opensearch' &&
  (!datasource.engineType || datasource.engineType === 'OpenSearch');

// ============================================================================
// Anomaly detection / forecasting lifecycle helpers
// ============================================================================

/** The default CloudWatch datasource id (shared with the server). */
export { CLOUDWATCH_DATASOURCE_ID } from '../../../common/services/alerting/cloudwatch_datasource_id';

export const isCloudWatchRule = (rule: UnifiedRuleSummary): boolean =>
  rule.definitionType === 'cloudwatch_alarm' ||
  rule.datasourceType === 'cloudwatch' ||
  !!rule.cloudWatch;

/**
 * Rule status and health for a CloudWatch alarm state, as the server maps them
 * (`cloudWatchStateToMonitorStatus` / `cloudWatchHealthStatus`). Used to show a CloudWatch row
 * as it was at the end of the Rules tab's window.
 */
export function cloudWatchStateToStatus(state: CloudWatchAlarmState): MonitorStatus {
  if (state === 'ALARM') return 'active';
  if (state === 'INSUFFICIENT_DATA') return 'insufficient_data';
  return 'ok';
}
/** The inverse of `cloudWatchStateToStatus`: the alarm state a CloudWatch rule status stands for. */
export const CLOUDWATCH_STATE_FOR_RULE_STATUS: Readonly<Record<string, CloudWatchAlarmState>> = {
  active: 'ALARM',
  ok: 'OK',
  insufficient_data: 'INSUFFICIENT_DATA',
};
export function cloudWatchStateToHealth(state: CloudWatchAlarmState): MonitorHealthStatus {
  return state === 'INSUFFICIENT_DATA' ? 'no_data' : 'healthy';
}

/**
 * Whether an alert can be acknowledged here. Only OpenSearch alerting monitors have an
 * acknowledge API: Prometheus alerts are silenced in Alertmanager instead, and CloudWatch alarms
 * have no acknowledgement (an alarm stays in ALARM until its metric recovers). Anomaly and
 * forecast results aren't alerts.
 */
export const canAcknowledgeAlert = (alert: UnifiedAlertSummary): boolean =>
  alert.state === 'active' &&
  (alert.alertKind ?? 'alert') === 'alert' &&
  !alert.cloudWatch &&
  alert.datasourceType !== 'prometheus' &&
  alert.datasourceType !== 'cloudwatch';

export const isDetectorRule = (rule: UnifiedRuleSummary): boolean =>
  rule.definitionType === 'detector' || rule.monitorType === 'detector';

export const isForecasterRule = (rule: UnifiedRuleSummary): boolean =>
  rule.definitionType === 'forecaster' || rule.monitorType === 'forecaster';

export const isAdResourceRule = (rule: UnifiedRuleSummary): boolean =>
  isDetectorRule(rule) || isForecasterRule(rule);

const AD_RESOURCE_STOP_ACTION_STATUSES = new Set<MonitorStatus>([
  'Running',
  'Initializing',
  'Awaiting data to init',
  'Awaiting data to restart',
  'Initializing test',
  'Initializing forecast',
]);

const AD_RESOURCE_START_ACTION_STATUSES = new Set<MonitorStatus>([
  'Stopped',
  'Finished',
  'Inactive stopped',
  'Inactive not started',
  'Test complete',
  'Feature required',
  'Initialization failure',
  'Unexpected failure',
  'Failed',
  'Init forecast failure',
  'Forecast failure',
  'Init test failure',
]);

export const isAdResourceRunning = (rule: UnifiedRuleSummary): boolean => {
  if (!isAdResourceRule(rule)) return false;
  if (AD_RESOURCE_STOP_ACTION_STATUSES.has(rule.status)) return true;
  if (AD_RESOURCE_START_ACTION_STATUSES.has(rule.status)) return false;
  return rule.enabled;
};

// ============================================================================
// Formatting utilities
// ============================================================================

/**
 * Converts an ISO-8601 timestamp to a compact relative string such as
 * "5m ago", "2h ago", or "3d ago".  Returns "—" for falsy / unparseable input.
 */
export function formatRelativeTime(isoString: string): string {
  if (!isoString) return '—';

  const now = Date.now();
  const then = new Date(isoString).getTime();

  if (Number.isNaN(then)) return '—';

  const diffMs = now - then;

  // Future timestamps — show "just now" rather than negative durations.
  if (diffMs < 0) return 'just now';

  const seconds = Math.floor(diffMs / 1000);
  if (seconds < 60) return `${seconds}s ago`;

  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;

  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;

  const days = Math.floor(hours / 24);
  return `${days}d ago`;
}

/**
 * Returns a user-friendly display name for a DatasourceType value.
 *   "opensearch" → "OpenSearch"
 *   "prometheus" → "Prometheus"
 * Falls back to the raw string with a capitalised first letter for unknown types.
 */
export function formatDatasourceType(type: string): string {
  switch (type) {
    case 'opensearch':
      return 'OpenSearch';
    case 'prometheus':
      return 'Prometheus';
    case 'cloudwatch':
      return 'CloudWatch';
    default:
      return type.charAt(0).toUpperCase() + type.slice(1);
  }
}

// ============================================================================
// SLO status
// ============================================================================

/**
 * Human-readable labels for SLI types.
 */
export const SLI_TYPE_LABELS: Record<string, string> = {
  availability: i18n.translate('observability.alerting.sliTypeLabel.availability', {
    defaultMessage: 'Availability',
  }),
  latency_p99: i18n.translate('observability.alerting.sliTypeLabel.latencyP99', {
    defaultMessage: 'Latency (p99)',
  }),
  latency_p90: i18n.translate('observability.alerting.sliTypeLabel.latencyP90', {
    defaultMessage: 'Latency (p90)',
  }),
  latency_p50: i18n.translate('observability.alerting.sliTypeLabel.latencyP50', {
    defaultMessage: 'Latency (p50)',
  }),
};

/**
 * Short icon labels for SLI types (used in table type column).
 */
export const SLI_TYPE_ICONS: Record<string, string> = {
  availability: 'A',
  latency_p99: 'L',
  latency_p90: 'L',
  latency_p50: 'L',
};

/**
 * Icon background colors for SLI type badges.
 */
export const SLI_TYPE_ICON_COLORS: Record<string, { bg: string; color: string }> = {
  availability: { bg: '#E6F9F1', color: '#017D73' },
  latency_p99: { bg: '#e6f1fa', color: '#006BB4' },
  latency_p90: { bg: '#e6f1fa', color: '#006BB4' },
  latency_p50: { bg: '#e6f1fa', color: '#006BB4' },
};

/**
 * Format a decimal (e.g. 0.999) as a percentage string (e.g. "99.9%").
 * Handles edge cases like 1.0 (100%) and very small decimals.
 */
export function formatPercentage(decimal: number, decimals = 2): string {
  if (decimal === 0 || Number.isNaN(decimal)) return '—';
  return `${(decimal * 100).toFixed(decimals).replace(/\.?0+$/, '')}%`;
}

/**
 * Format error budget remaining as a display string.
 * Handles negative values (budget exhausted).
 */
export function formatErrorBudget(remaining: number): string {
  if (Number.isNaN(remaining)) return 'No data';
  const pct = Math.round(remaining * 100);
  if (pct < 0) return `${pct}%`;
  return `${pct}%`;
}

/**
 * Determine the text color for an error budget value.
 */
export function errorBudgetColor(remaining: number): string {
  if (remaining <= 0) return '#BD271E'; // danger
  if (remaining < 0.3) return '#F5A700'; // warning
  return '#017D73'; // success
}

/**
 * Determine the text color for an attainment value relative to target.
 */
export function attainmentColor(attainment: number, target: number): string {
  if (attainment === 0) return '#98A2B3'; // no data
  if (attainment < target) return '#BD271E'; // below target
  if (attainment < target + (1 - target) * 0.3) return '#F5A700'; // close to target
  return '#017D73'; // healthy
}

/**
 * Format latency in milliseconds or seconds depending on magnitude.
 */
export function formatLatency(seconds: number): string {
  if (seconds === 0 || Number.isNaN(seconds)) return '—';
  if (seconds < 1) return `${Math.round(seconds * 1000)}ms`;
  return `${seconds.toFixed(2)}s`;
}

// ============================================================================
// HTML escaping
// ============================================================================

/**
 * Escape HTML special characters to prevent XSS in ECharts tooltip formatters
 * and other contexts where user-supplied strings are rendered as HTML.
 *
 * **Required in ECharts tooltip `formatter` callbacks** whenever the returned
 * HTML string interpolates any of:
 *   - series `name` values
 *   - x-axis / category labels
 *   - datapoint `name` fields
 *   - any string that originated from the backend (alert names, label values,
 *     annotation text, datasource names).
 *
 * Currently safe (code-generated strings only, no interpolation needed):
 *   - `alerts_charts.tsx` — tooltip uses default formatter; axis labels are
 *     time strings from `new Date(...).toLocaleTimeString()`.
 *   - `create_metrics_monitor.tsx` — all tooltip data is mock preview data,
 *     thresholds are numbers.
 *
 * Used by:
 *   - `monitor_detail_flyout.tsx` — formatter interpolates `axisValue` (a
 *     timestamp) and `value` (numeric), both escaped as defense-in-depth.
 *
 * If you add a custom `formatter` that includes user-sourced strings, wrap
 * each interpolation with `escapeHtml` — e.g. `${escapeHtml(name)}` — since
 * ECharts renders the return value as raw HTML.
 */
export function escapeHtml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

// ============================================================================
// Collection utilities
// ============================================================================

/**
 * Count occurrences of items grouped by a key function.
 * Generic replacement for lodash.countBy — used by alerts dashboard and charts.
 */
export function countBy<T>(items: T[], key: (item: T) => string): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const item of items) {
    const k = key(item);
    counts[k] = (counts[k] || 0) + 1;
  }
  return counts;
}
