/*
 * Copyright OpenSearch Contributors
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * Cross-backend / neutral Alert Manager types.
 *
 * This file holds types that are not specific to either the OpenSearch
 * Alerting plugin or Prometheus/Alertmanager — shared datasource shapes,
 * pagination, unified (UI-facing) summaries, service interfaces, and
 * progressive-loading primitives used across both backends.
 */

import type { OSAlert, OSMonitor } from './opensearch_types';
import type { PromAlert, PromAlertingRule } from './prometheus_types';
import type { CloudWatchAlarmState, CloudWatchAlarmType } from './cloudwatch_types';
import type { ClassifiedError } from '../../error';

/**
 * Known fallback reasons a backend may surface through
 * `DatasourceFetchResult.fallback`. String-literal union (not `string`) so
 * the UI can exhaustively switch on the value and a new reason requires a
 * type-level declaration.
 *
 * Today's only member: Prometheus historical reconstruction returned an
 * empty matrix on a `now`-relative range, and the backend fell back to
 * `/api/v1/alerts` (current-active only).
 */
export type DatasourceFetchFallback = 'prometheus-alerts-current-only';

export interface ADDetector {
  id: string;
  name?: string;
  description?: string;
  enabled?: boolean;
  curState?: MonitorStatus;
  cur_state?: MonitorStatus;
  taskState?: MonitorStatus;
  task_state?: MonitorStatus;
  detector_type?: string;
  indices?: string[];
  time_field?: string;
  last_update_time?: number;
  detection_interval?: { period?: { interval?: number; unit?: string } };
  window_delay?: { period?: { interval?: number; unit?: string } };
  feature_attributes?: Array<{
    feature_id?: string;
    feature_name?: string;
    feature_enabled?: boolean;
    aggregation_query?: Record<string, unknown>;
  }>;
  user?: { name?: string };
  [key: string]: unknown;
}

export interface ADForecaster {
  id: string;
  name?: string;
  description?: string;
  enabled?: boolean;
  curState?: MonitorStatus;
  cur_state?: MonitorStatus;
  taskState?: MonitorStatus;
  task_state?: MonitorStatus;
  indices?: string[];
  time_field?: string;
  timeField?: string;
  last_update_time?: number;
  lastUpdateTime?: number;
  forecast_interval?: { period?: { interval?: number; unit?: string } };
  forecastInterval?: { period?: { interval?: number; unit?: string } };
  window_delay?: { period?: { interval?: number; unit?: string } };
  windowDelay?: { period?: { interval?: number; unit?: string } };
  feature_attributes?: Array<{
    feature_id?: string;
    featureId?: string;
    feature_name?: string;
    featureName?: string;
    feature_enabled?: boolean;
    featureEnabled?: boolean;
    aggregation_query?: Record<string, unknown>;
    aggregationQuery?: Record<string, unknown>;
  }>;
  featureAttributes?: Array<{
    feature_id?: string;
    featureId?: string;
    feature_name?: string;
    featureName?: string;
    feature_enabled?: boolean;
    featureEnabled?: boolean;
    aggregation_query?: Record<string, unknown>;
    aggregationQuery?: Record<string, unknown>;
  }>;
  user?: { name?: string };
  [key: string]: unknown;
}

export interface ADAnomalyResult {
  id: string;
  detector_id?: string;
  anomaly_grade?: number;
  anomaly_score?: number;
  confidence?: number;
  threshold?: number;
  data_start_time?: number;
  data_end_time?: number;
  execution_start_time?: number;
  execution_end_time?: number;
  entity?: Array<{ name?: string; value?: string }>;
  feature_data?: Array<{ feature_id?: string; feature_name?: string; data?: number }>;
  [key: string]: unknown;
}

// ============================================================================
// OSD scoped client — structural shape of the subset we use
// ============================================================================

/**
 * Structural subset of OSD's `OpenSearchClient` (the `asCurrentUser` /
 * MDS-resolved scoped client). We declare it here instead of importing from
 * `opensearch-dashboards/server` so this file stays importable from the
 * browser bundle. The shape must stay compatible with
 * `src/core/server/opensearch/client/types.ts#OpenSearchClient`.
 *
 * Lives in `unified_types` because both the OpenSearch and Prometheus
 * backends accept this client — OSD routes Prometheus calls through the
 * same scoped OS client for auth / MDS resolution.
 */
export interface AlertingOSClient {
  transport: {
    request: <TBody = unknown>(
      params: {
        method: 'GET' | 'POST' | 'PUT' | 'DELETE' | 'HEAD';
        path: string;
        body?: unknown;
        querystring?: Record<string, string | number | boolean>;
      },
      options?: {
        // opensearch-js client honors `requestTimeout` and aborts the
        // underlying HTTP request when it elapses. Plumbed through as a
        // second-arg pass-through so callers (probe-sli, status aggregator)
        // can bound how long an upstream Prometheus query holds a socket.
        requestTimeout?: number;
      }
    ) => Promise<{ statusCode: number; body: TBody; headers?: Record<string, string> }>;
  };
}

// ============================================================================
// Datasource
// ============================================================================

export type DatasourceType = 'opensearch' | 'prometheus' | 'cloudwatch';

export interface Datasource {
  id: string;
  name: string;
  type: DatasourceType;
  url: string;
  enabled: boolean;
  /**
   * AWS region for a CloudWatch (virtual) datasource: `observability.cloudwatch.defaultRegion`
   * when set, else undefined so the CloudWatch source uses its own default. Unused by
   * OpenSearch/Prometheus datasources.
   */
  region?: string;
  /**
   * AWS account id backing a CloudWatch (virtual) datasource. Reported by the
   * CloudWatch source for the caller's credentials — never configured.
   */
  accountId?: string;
  /**
   * For a CloudWatch datasource: the account scope id it reads through (`forScope`). Absent:
   * the source's default scope.
   */
  cloudWatchScope?: string;
  /** For a CloudWatch datasource: the account scope's display label. */
  cloudWatchScopeLabel?: string;
  /** For Prometheus datasources decomposed into workspaces */
  workspaceId?: string;
  workspaceName?: string;
  /** The parent datasource ID if this is a workspace-derived entry */
  parentDatasourceId?: string;
  /**
   * Name of this datasource as registered in the OpenSearch SQL plugin.
   * Used by DirectQueryPrometheusBackend to route API calls through:
   *   /_plugins/_directquery/_resources/{directQueryName}/...
   */
  directQueryName?: string;
  /** OSD Multi-Data-Source saved object ID — when set, use context.dataSource.opensearch.getClient(mdsId) */
  mdsId?: string;
  /** OpenSearch data-source metadata used to gate datasource-specific creation flows. */
  engineType?: string;
  auth?: {
    type: 'basic' | 'apikey' | 'sigv4';
    credentials?: Record<string, string>;
  };
  tls?: {
    rejectUnauthorized?: boolean;
  };
}

// ============================================================================
// Pagination
// ============================================================================

export interface DatasourceWarning {
  datasourceId: string;
  datasourceName: string;
  datasourceType: DatasourceType;
  error: string;
  /**
   * Structured classification of the failure (client-safe payload), when the
   * error-classification layer recognized it. Lets the UI name the failure
   * class (e.g. expired AWS session) with remediation instead of echoing the
   * raw message. Absent for unclassified (UNKNOWN) failures.
   */
  errorDetail?: ClassifiedError;
}

export interface PaginatedResponse<T> {
  results: T[];
  total: number;
  page: number;
  pageSize: number;
  hasMore: boolean;
  /** Per-datasource errors for partially-failed fetches. Absent when all succeed. */
  warnings?: DatasourceWarning[];
}

// ============================================================================
// Datasource service interface
// ============================================================================

export interface DatasourceListOptions {
  /**
   * Whether to include the CloudWatch datasources (default true). False skips the CloudWatch
   * targets read, for requests that name no CloudWatch datasource.
   */
  includeCloudWatch?: boolean;
}

export interface DatasourceService {
  list(options?: DatasourceListOptions): Promise<Datasource[]>;
  get(id: string): Promise<Datasource | null>;
  create(input: Omit<Datasource, 'id'>): Promise<Datasource>;
  update(id: string, input: Partial<Datasource>): Promise<Datasource | null>;
  delete(id: string): Promise<boolean>;
  testConnection(
    client: AlertingOSClient,
    id: string
  ): Promise<{ success: boolean; message: string }>;
  /** List workspaces for a Prometheus datasource, returning them as selectable datasource entries */
  listWorkspaces(client: AlertingOSClient, dsId: string): Promise<Datasource[]>;
}

// ============================================================================
// Unified view types (for the UI to consume across backends)
// ============================================================================

export type UnifiedAlertSeverity = 'critical' | 'high' | 'medium' | 'low' | 'info';
/**
 * `deleted` is an alert whose monitor (or trigger) was deleted while the alert
 * was still open. The backend keeps it for history, but nothing can act on it:
 * it no longer fires, can't be acknowledged and has no rule to open.
 */
export type UnifiedAlertState =
  | 'active'
  | 'pending'
  | 'insufficient_data'
  | 'acknowledged'
  | 'silenced'
  | 'resolved'
  | 'error'
  | 'deleted';
export type UnifiedAlertKind = 'alert' | 'anomaly';

/** Lightweight alert representation for list views and tables. */
export interface UnifiedAlertSummary {
  id: string;
  datasourceId: string;
  datasourceType: DatasourceType;
  /** Row-level kind in the Alerts table. Defaults to `alert`. */
  alertKind?: UnifiedAlertKind;
  name: string;
  state: UnifiedAlertState;
  severity: UnifiedAlertSeverity;
  message?: string;
  startTime: string;
  lastUpdated: string;
  labels: Record<string, string>;
  annotations: Record<string, string>;
  /**
   * AD anomaly result associated with this alert. Present when an Alerting
   * monitor is backed by anomaly detector results; the table shows the alert
   * row and the flyout can display the triggering anomaly context without
   * also listing the same anomaly as a standalone row.
   */
  relatedAnomaly?: UnifiedAlertSummary;
  /**
   * Owning monitor/rule id. OS alerts always have one; Prom alerts have no
   * monitor concept and leave it undefined. The detail flyout forwards this
   * to scope `getAlertDetail` to one monitor's alerts (avoids full-scan).
   */
  monitorId?: string;
  /** CloudWatch-specific row metadata; present only for CloudWatch alarms. */
  cloudWatch?: UnifiedCloudWatchMeta;
}

/** Full alert with backend-specific raw data. Use for detail views only. */
export interface UnifiedAlert extends UnifiedAlertSummary {
  raw: OSAlert | PromAlert | ADAnomalyResult;
}

export type MonitorType =
  | 'metric'
  | 'log'
  | 'apm'
  | 'composite'
  | 'infrastructure'
  | 'synthetics'
  | 'cluster_metrics'
  | 'ppl'
  | 'anomaly_detector_monitor'
  | 'detector'
  | 'forecaster';
export type MonitorStatus =
  | 'active'
  | 'pending'
  | 'insufficient_data'
  /** A CloudWatch alarm in its OK state: evaluating and not firing (not user-muted). */
  | 'ok'
  | 'muted'
  | 'disabled'
  | 'Running'
  | 'Stopped'
  | 'Initializing'
  | 'Finished'
  | 'Feature required'
  | 'Initialization failure'
  | 'Unexpected failure'
  | 'Failed'
  | 'Inactive stopped'
  | 'Inactive not started'
  | 'Awaiting data to init'
  | 'Awaiting data to restart'
  | 'Initializing test'
  | 'Initializing forecast'
  | 'Test complete'
  | 'Init forecast failure'
  | 'Forecast failure'
  | 'Init test failure';
export type MonitorHealthStatus = 'healthy' | 'failing' | 'no_data';
export type UnifiedDefinitionType =
  'monitor' | 'prometheus_rule' | 'detector' | 'forecaster' | 'cloudwatch_alarm';

/**
 * CloudWatch-specific fields carried on a unified rule/alert row. Present only
 * when the row originates from a CloudWatch datasource; drives the `CW: <state>`
 * badge, the `account · region` Datasource cell, and the alarm flyout dispatch.
 */
export interface UnifiedCloudWatchMeta {
  /** The alarm's name (the row `id` is region/account-qualified). */
  alarmName?: string;
  state: CloudWatchAlarmState;
  alarmType: CloudWatchAlarmType;
  accountId?: string;
  region?: string;
  namespace?: string;
  metricName?: string;
  alarmArn?: string;
  /** Some detail (e.g. history) is unreadable with the current IAM role. */
  partialAccess?: boolean;
}

export interface AlertHistoryEntry {
  timestamp: string;
  state: UnifiedAlertState;
  value?: string;
  message?: string;
}

/** Lightweight rule representation for list views and tables. */
export interface UnifiedRuleSummary {
  id: string;
  datasourceId: string;
  datasourceType: DatasourceType;
  /** Row-level kind in the unified monitors/detectors table. Defaults to `monitor`. */
  definitionType?: UnifiedDefinitionType;
  name: string;
  enabled: boolean;
  severity: UnifiedAlertSeverity;
  query: string;
  condition: string;
  group?: string;
  labels: Record<string, string>;
  annotations: Record<string, string>;
  monitorType: MonitorType;
  status: MonitorStatus;
  healthStatus: MonitorHealthStatus;
  createdBy: string;
  /** Unset when the backend doesn't report it (e.g. CloudWatch alarms). */
  createdAt?: string;
  lastModified?: string;
  lastTriggered?: string;
  notificationDestinations: string[];
  evaluationInterval: string;
  pendingPeriod: string;
  threshold?: { operator: string; value: number; unit?: string };
  /** CloudWatch-specific row metadata; present only for CloudWatch alarms. */
  cloudWatch?: UnifiedCloudWatchMeta;
}

/**
 * One notification an OpenSearch monitor sends: an action of one of its triggers. The message
 * template's `{{ctx.*}}` placeholders are filled when the notification is sent.
 */
export interface UnifiedRuleNotification {
  triggerName: string;
  actionName: string;
  /** The notification channel the action sends to (its config id). */
  destinationId?: string;
  /** The subject template, when the action has one. */
  subject?: string;
  messageTemplate: string;
}

/** Full rule with detail-view fields. Use for single-item detail views only. */
export interface UnifiedRule extends UnifiedRuleSummary {
  description: string;
  /** Every trigger's actions, in trigger then action order (OpenSearch monitors). */
  notifications?: UnifiedRuleNotification[];
  firingPeriod?: string;
  lookbackPeriod?: string;
  alertHistory: AlertHistoryEntry[];
  conditionPreviewData: Array<{ timestamp: number; value: number }>;
  raw: OSMonitor | PromAlertingRule | ADDetector | ADForecaster;
}

// ============================================================================
// Progressive Loading Types
// ============================================================================

export type DatasourceFetchStatus = 'pending' | 'loading' | 'success' | 'error' | 'timeout';

export interface DatasourceFetchResult<T> {
  datasourceId: string;
  datasourceName: string;
  datasourceType: DatasourceType;
  status: DatasourceFetchStatus;
  data: T[];
  error?: string;
  /** Structured failure classification (client-safe). See DatasourceWarning. */
  errorDetail?: ClassifiedError;
  durationMs: number;
  /**
   * Set by the OpenSearch backend when the post-fetch time-range filter
   * stopped paginating after hitting the 1000-alert cap. UI renders an
   * `EuiCallOut` prompting the user to narrow the range.
   */
  truncated?: boolean;
  /**
   * Set by the Prometheus backend when the historical range query returned
   * an empty matrix AND the range included `now`, so the backend fell back
   * to the legacy `/api/v1/alerts` (active-only) endpoint. UI renders a
   * per-datasource banner explaining the coverage limit.
   */
  fallback?: DatasourceFetchFallback;
}

export interface ProgressiveResponse<T> {
  results: T[];
  datasourceStatus: Array<DatasourceFetchResult<T>>;
  totalDatasources: number;
  completedDatasources: number;
  fetchedAt: string;
}

export interface UnifiedFetchOptions {
  /** Only fetch from these datasource IDs. If empty/undefined, fetch from all enabled. */
  dsIds?: string[];
  /** Per-datasource timeout in ms. Defaults to 10000. */
  timeoutMs?: number;
  /** Called as each datasource completes, for progressive UI updates. */
  onProgress?: (result: DatasourceFetchResult<unknown>) => void;
  /** Maximum total results to return. Defaults to 5000. Prevents unbounded responses. */
  maxResults?: number;
  /**
   * Start of the time window as a date-math string (e.g. `"now-1h"`).
   * When both `startTime` and `endTime` are provided, backends scope
   * results to alerts whose active interval overlaps the window.
   * When omitted, legacy "no range" behavior is preserved.
   */
  startTime?: string;
  /**
   * End of the time window as a date-math string (e.g. `"now"`). See
   * {@link UnifiedFetchOptions.startTime} for semantics.
   */
  endTime?: string;
}

// ============================================================================
// Logger
// ============================================================================

export interface Logger {
  info(msg: string): void;
  warn(msg: string): void;
  error(msg: string): void;
  debug(msg: string): void;
}
