/*
 * Copyright OpenSearch Contributors
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * AlertingOpenSearchService — frontend transport for OpenSearch alerting reads.
 *
 * Pattern mirrors APM's PPLSearchService: no-arg constructor, uses `coreRefs.http`,
 * each method encapsulates a single request-response shape. Components consume
 * this through hooks, never directly.
 */
import { coreRefs } from '../../../framework/core_refs';
import type {
  CloudWatchAlarmDetail,
  CloudWatchAlarmHistoryItem,
  CloudWatchRelationshipGraph,
  CloudWatchStatesAt,
  CloudWatchTargets,
  ProgressiveResponse,
  UnifiedAlert,
  UnifiedAlertSummary,
  UnifiedDefinitionType,
  UnifiedRule,
  UnifiedRuleSummary,
} from '../../../../common/types/alerting';

export interface ListAlertsParams {
  dsIds: string[];
  /** Optional per-datasource timeout in ms. */
  timeout?: number;
  /** Optional cap on the total number of results returned across all datasources. */
  maxResults?: number;
  /** Date-math string (e.g. "now-1h"). */
  startTime?: string;
  /** Date-math string (e.g. "now"). */
  endTime?: string;
  /** Optional AbortSignal — when triggered, cancels the in-flight HTTP request. */
  signal?: AbortSignal;
}

export interface ListRulesParams {
  dsIds: string[];
  timeout?: number;
  maxResults?: number;
  signal?: AbortSignal;
}

export class AlertingOpenSearchService {
  private requireHttp() {
    const http = coreRefs.http;
    if (!http) throw new Error('HTTP client not available');
    return http;
  }

  private buildQuery(params: ListAlertsParams | ListRulesParams): Record<string, string> {
    const q: Record<string, string> = { dsIds: params.dsIds.join(',') };
    if (params.timeout !== undefined) q.timeout = String(params.timeout);
    if (params.maxResults !== undefined) q.maxResults = String(params.maxResults);
    // Time-range fields are defined on ListAlertsParams only. Check via
    // `in` operator rather than type narrowing because ListRulesParams
    // (the other arm of the union) intentionally does not carry them.
    if ('startTime' in params && params.startTime !== undefined) q.startTime = params.startTime;
    if ('endTime' in params && params.endTime !== undefined) q.endTime = params.endTime;
    return q;
  }

  /**
   * Unified alerts list across selected datasources.
   * Returns a `ProgressiveResponse` with `results` + per-datasource status.
   */
  async listAlerts(params: ListAlertsParams): Promise<ProgressiveResponse<UnifiedAlertSummary>> {
    return (await this.requireHttp().get('/api/alerting/unified/alerts', {
      query: this.buildQuery(params),
      signal: params.signal,
    })) as ProgressiveResponse<UnifiedAlertSummary>;
  }

  /**
   * Unified rules/monitors list across selected datasources.
   * Returns a `ProgressiveResponse` with `results` + per-datasource status.
   */
  async listRules(params: ListRulesParams): Promise<ProgressiveResponse<UnifiedRuleSummary>> {
    return (await this.requireHttp().get('/api/alerting/unified/rules', {
      query: this.buildQuery(params),
      signal: params.signal,
    })) as ProgressiveResponse<UnifiedRuleSummary>;
  }

  /** Single alert detail for the flyout. */
  async getAlertDetail(dsId: string, alertId: string, monitorId?: string): Promise<UnifiedAlert> {
    return (await this.requireHttp().get(
      `/api/alerting/alerts/${encodeURIComponent(dsId)}/${encodeURIComponent(alertId)}`,
      monitorId ? { query: { monitorId } } : undefined
    )) as UnifiedAlert;
  }

  /** Single rule detail for the flyout. */
  async getRuleDetail(
    dsId: string,
    ruleId: string,
    definitionType?: UnifiedDefinitionType
  ): Promise<UnifiedRule> {
    return (await this.requireHttp().get(
      `/api/alerting/rules/${encodeURIComponent(dsId)}/${encodeURIComponent(ruleId)}`,
      definitionType ? { query: { definitionType } } : undefined
    )) as UnifiedRule;
  }

  /**
   * Full CloudWatch alarm detail (metadata + summary + history + metric
   * preview + relationships) for the alarm flyout. `signal` cancels the
   * request when the flyout closes before it resolves.
   */
  async getCloudWatchAlarmDetail(
    dsId: string,
    alarmName: string,
    opts?: { startTime?: string; endTime?: string; signal?: AbortSignal }
  ): Promise<CloudWatchAlarmDetail> {
    // The name is a query value (alarm names may contain `/`); the client encodes it.
    const query: Record<string, string> = { name: alarmName };
    if (opts?.startTime) query.startTime = opts.startTime;
    if (opts?.endTime) query.endTime = opts.endTime;
    return (await this.requireHttp().get(
      `/api/alerting/cloudwatch/${encodeURIComponent(dsId)}/alarm`,
      { query, signal: opts?.signal }
    )) as CloudWatchAlarmDetail;
  }

  /**
   * CloudWatch alarm states at `at` (date-math or ISO): only the alarms that changed since;
   * the rest are in their current state.
   */
  async getCloudWatchStatesAt(
    dsId: string,
    at: string,
    signal?: AbortSignal
  ): Promise<CloudWatchStatesAt> {
    return (await this.requireHttp().get(
      `/api/alerting/cloudwatch/${encodeURIComponent(dsId)}/alarm-states`,
      { query: { at }, signal }
    )) as CloudWatchStatesAt;
  }

  /** The account scopes and regions the CloudWatch source offers. */
  async getCloudWatchTargets(signal?: AbortSignal): Promise<CloudWatchTargets> {
    return (await this.requireHttp().get('/api/alerting/cloudwatch/targets', {
      signal,
    })) as CloudWatchTargets;
  }

  /** CloudWatch alarm history (partial-permission aware). */
  async getCloudWatchAlarmHistory(
    dsId: string,
    alarmName: string,
    signal?: AbortSignal
  ): Promise<{ items: CloudWatchAlarmHistoryItem[]; accessDenied: boolean }> {
    return (await this.requireHttp().get(
      `/api/alerting/cloudwatch/${encodeURIComponent(dsId)}/alarm/history`,
      { query: { name: alarmName }, signal }
    )) as { items: CloudWatchAlarmHistoryItem[]; accessDenied: boolean };
  }

  /** CloudWatch composite-alarm relationships graph (deeper levels on demand). */
  async getCloudWatchAlarmRelationships(
    dsId: string,
    alarmName: string,
    depth?: number,
    signal?: AbortSignal
  ): Promise<CloudWatchRelationshipGraph> {
    return (await this.requireHttp().get(
      `/api/alerting/cloudwatch/${encodeURIComponent(dsId)}/alarm/relationships`,
      {
        query: { name: alarmName, ...(depth !== undefined ? { depth: String(depth) } : {}) },
        signal,
      }
    )) as CloudWatchRelationshipGraph;
  }

  /**
   * List notification channel configs for a datasource. Used by the
   * create/edit flyout to populate the action channel picker. Returns a thin
   * summary — id, name, and type are all the picker needs.
   *
   * Calls `/api/notifications/get_configs` — the notifications-dashboards
   * plugin's own route (the same one alerting-dashboards-plugin uses for its
   * channel picker). It carries the correct per-environment client routing
   * (MDS-aware). The legacy alerting destinations APIs were removed in the
   * 3.0 release and are intentionally not used here.
   *
   * With `ids`, only those channels are read (`config_id_list`), e.g. to name the channels
   * of one rule; without, every channel (up to 5000) for the picker and the routing tab.
   */
  async getNotificationConfigs(dsId: string, ids?: string[]): Promise<DestinationsListResult> {
    const configTypes = ['slack', 'chime', 'webhook', 'email', 'sns', 'microsoft_teams'];
    // The synthetic local-cluster ids aren't MDS data-source saved objects;
    // the notifications route addresses the local cluster by omitting the
    // dataSourceId param entirely.
    const isLocalCluster = dsId === 'local-cluster' || dsId === 'local_cluster';
    const query: Record<string, string | string[]> = {
      ...(isLocalCluster ? {} : { dataSourceId: dsId }),
      from_index: '0',
      max_items: ids?.length ? String(ids.length) : '5000',
      sort_field: 'name',
      sort_order: 'asc',
      config_type: configTypes,
      ...(ids?.length ? { config_id_list: ids } : {}),
    };
    const resp = (await this.requireHttp().get('/api/notifications/get_configs', {
      query,
    })) as {
      config_list?: Array<{
        config_id: string;
        config?: { name?: string; config_type?: string; is_enabled?: boolean };
      }>;
      total_hits?: number;
    };
    const destinations: DestinationSummary[] = (resp.config_list || []).map((item) => ({
      id: item.config_id || '',
      name: item.config?.name || '',
      type: item.config?.config_type || 'custom_webhook',
    }));
    return {
      destinations,
      totalDestinations: resp.total_hits ?? destinations.length,
      truncated: (resp.total_hits ?? 0) > destinations.length,
    };
  }

  /**
   * Resolve concrete indices for a wildcard pattern via `_cat/indices`.
   * Empty `search` returns the cluster-wide list. Pass the search string
   * through the `query` option so OSD's HTTP client URL-encodes it as a
   * proper query param instead of folding `?` into the path segment.
   */
  async listIndices(dsId: string, search: string): Promise<IndexSummary[]> {
    const resp = (await this.requireHttp().get(
      `/api/alerting/opensearch/${encodeURIComponent(dsId)}/indices`,
      search ? { query: { search } } : undefined
    )) as { indices: IndexSummary[] };
    return resp.indices || [];
  }

  /** Resolve aliases for a wildcard pattern via `_cat/aliases`. */
  async listAliases(dsId: string, search: string): Promise<AliasSummary[]> {
    const resp = (await this.requireHttp().get(
      `/api/alerting/opensearch/${encodeURIComponent(dsId)}/aliases`,
      search ? { query: { search } } : undefined
    )) as { aliases: AliasSummary[] };
    return resp.aliases || [];
  }

  /**
   * Fetch fields-by-type from `_mapping` for one or more indices/aliases.
   * Returns `{ date: ['@timestamp', ...], keyword: [...], ... }`.
   */
  async getFieldsByType(dsId: string, indices: string[]): Promise<Record<string, string[]>> {
    if (indices.length === 0) return {};
    const resp = (await this.requireHttp().post(
      `/api/alerting/opensearch/${encodeURIComponent(dsId)}/mappings`,
      { body: JSON.stringify({ indices }) }
    )) as { fieldsByType: Record<string, string[]> };
    return resp.fieldsByType || {};
  }
}

export interface DestinationSummary {
  id: string;
  name: string;
  type: string;
}

export interface DestinationsListResult {
  destinations: DestinationSummary[];
  totalDestinations: number;
  truncated: boolean;
}

export interface IndexSummary {
  index: string;
  status?: string;
  health?: string;
}

export interface AliasSummary {
  alias: string;
  index: string;
}
