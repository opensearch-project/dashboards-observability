/*
 * Copyright OpenSearch Contributors
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * Real OpenSearch Alerting backend — talks to _plugins/_alerting REST APIs.
 *
 * API reference: https://opensearch.org/docs/latest/observing-your-data/alerting/api/
 */
import {
  AlertingOSClient,
  Logger,
  OpenSearchBackend,
  OSAction,
  OSMonitor,
  OSAlert,
  OSDestination,
  OSPPLConditionType,
  OSPPLNumResultsOperator,
  OSPPLTrigger,
  OSPPLTriggerBody,
  OSTrigger,
  OSSearchResponse,
  OSGetMonitorResponse,
  OSCreateMonitorResponse,
  OSAlertsApiResponse,
  OSAlertRaw,
  OSMonitorSource,
  OSRawPPLTrigger,
  OSRawTrigger,
  OSRawAction,
  OSDestinationsResult,
  OSNotificationChannelRaw,
  OSNotificationChannelsApiResponse,
} from '../../../common/types/alerting';
import { createConflictError, createInternalError, isStatusCode } from './errors';

/**
 * Tail-cap on `_cat/indices` and `_cat/aliases` discovery responses fed to
 * the index-picker combobox.
 *
 * The picker already pushes the user's input to the cluster — the typeahead
 * sends `_cat/indices/{prefix}*` so the cluster does the filtering, not the
 * browser. This cap is a safety net for the case where that prefix still
 * matches a very large slice (e.g. a user types `l` against a cluster with
 * tens of thousands of `logs-*` indices): without it, parsing a 50k-row
 * `_cat/indices` JSON response on the main thread would freeze the picker
 * for seconds. The combobox doesn't paginate — items past the cap are
 * unreachable until the user narrows their prefix further.
 *
 * Mirrors the `MAX_RESULTS = 200` pattern in `metadata_handlers.ts`. The
 * value is conservative on purpose; OSD's typical non-paginated cap is
 * 10000 (e.g. `getRuleGroups`) but for an interactive picker, more
 * suggestions don't help — they just slow down rendering.
 */
const MAX_DISCOVERY_RESULTS = 200;

/**
 * Plugin-owned monitor keys whose values OSD MUST preserve verbatim across
 * an update, regardless of what the caller's request body contains. These
 * are the alerting plugin's internal bookkeeping fields — tenant scoping
 * (`data_sources`), execution state (`last_run_context`, `enabled_time`),
 * and ownership (`owner`). The OSD UI never edits any of them; allowing a
 * client to clobber them via PUT would re-introduce the same class of
 * regression that F5 (the typed-projection strip) fixed, just through a
 * different door.
 */
const PLUGIN_OWNED_KEYS = ['data_sources', 'last_run_context', 'owner', 'enabled_time'] as const;

export class HttpOpenSearchBackend implements OpenSearchBackend {
  readonly type = 'opensearch' as const;

  constructor(private readonly logger: Logger) {}

  // =========================================================================
  // Plugin probe
  // =========================================================================
  //
  // Cheap "is the alerting plugin installed?" probe used by the Alerts page
  // to render a single user-friendly callout instead of N noisy errors when
  // a cluster doesn't have `opensearch-alerting`. We hit the alerting plugin's
  // own `monitors/_search` endpoint so we exercise the exact REST handler the
  // rest of the UI depends on — a probe against `_plugins/_notifications/...`
  // would only confirm a different plugin (`opensearch-notifications`).
  //
  // `terminate_after: 1` lets a non-empty alerting index short-circuit on the
  // first segment per shard; `size: 0` drops the response payload. A missing
  // plugin returns `no handler found for uri ...` with status 400 from the
  // HTTP layer, which surfaces as a transport error here — we let it
  // propagate so the route can report 502 and the UI shows the callout.

  async probe(client: AlertingOSClient): Promise<void> {
    await this.req(client, 'POST', '/_plugins/_alerting/monitors/_search', {
      size: 0,
      terminate_after: 1,
      query: { match_all: {} },
    });
  }

  // =========================================================================
  // Monitors
  // =========================================================================

  async getMonitors(client: AlertingOSClient): Promise<OSMonitor[]> {
    const PAGE_SIZE = 100;
    const monitors: OSMonitor[] = [];
    let searchAfter: unknown[] | undefined;

    // Use search_after pagination to retrieve all monitors
    while (true) {
      const body: Record<string, unknown> = {
        query: { match_all: {} },
        size: PAGE_SIZE,
        sort: [{ _id: 'asc' }],
      };
      if (searchAfter) {
        body.search_after = searchAfter;
      }

      const resp = await this.req<OSSearchResponse>(
        client,
        'POST',
        '/_plugins/_alerting/monitors/_search',
        body
      );
      const hits = resp.body?.hits?.hits ?? [];
      if (hits.length === 0) break;

      for (const hit of hits) {
        monitors.push(this.mapMonitor(hit._id, hit._source));
      }

      if (hits.length < PAGE_SIZE) break;
      searchAfter = hits[hits.length - 1].sort;
    }

    return monitors;
  }

  async getMonitor(client: AlertingOSClient, monitorId: string): Promise<OSMonitor | null> {
    try {
      const resp = await this.req<OSGetMonitorResponse>(
        client,
        'GET',
        `/_plugins/_alerting/monitors/${encodeURIComponent(monitorId)}`
      );
      return this.mapMonitor(resp.body._id, resp.body.monitor);
    } catch (err) {
      if (this.is404(err)) return null;
      throw err;
    }
  }

  /**
   * Like {@link getMonitor}, but also returns the FAITHFUL upstream monitor
   * document alongside the narrowed {@link OSMonitor} projection.
   *
   * `mapMonitor` is lossy by design — it coerces `monitor_type` to a small
   * union (so `cluster_metrics_monitor` becomes `query_level_monitor`) and
   * FLATTENS each type-specific trigger wrapper (`bucket_level_trigger`,
   * `document_level_trigger`, …) into a bare trigger, dropping wrapper-only
   * fields like a bucket trigger's `parent_bucket_path` / `buckets_path`. That
   * projection is right for list/summary rendering, but callers that need to
   * faithfully RE-CREATE the monitor (clone) must have the untouched document
   * — otherwise the re-POST is rejected ("Incompatible trigger for monitor
   * type …") or silently mistyped. `source` is that document with the
   * OpenSearch `_id` attached for parity with the projection.
   *
   * SECURITY: the upstream document also carries the RBAC/tenant principal
   * (`user.name` / `user.backend_roles` / `user.roles`, `owner`, and
   * `data_sources.tenant`). `source` is surfaced to the browser as
   * `UnifiedRule.raw`, and the clone flow does NOT need those fields (it
   * re-creates the monitor under the caller's own auth context). Strip them
   * HERE so RBAC role assignments are never transmitted to the frontend —
   * closing the information-disclosure surface that shipping the full document
   * would otherwise open. (The client also drops them before the clone re-POST;
   * this server-side removal is the authoritative guard.)
   */
  async getMonitorWithSource(
    client: AlertingOSClient,
    monitorId: string
  ): Promise<{ monitor: OSMonitor; source: Record<string, unknown> } | null> {
    try {
      const resp = await this.req<OSGetMonitorResponse>(
        client,
        'GET',
        `/_plugins/_alerting/monitors/${encodeURIComponent(monitorId)}`
      );
      const {
        user: _user,
        owner: _owner,
        data_sources: _dataSources,
        ...safeMonitor
      } = resp.body.monitor as Record<string, unknown>;
      const source: Record<string, unknown> = { ...safeMonitor, id: resp.body._id };
      // Build BOTH returned values from the sanitized body so neither can carry
      // the principal fields. `mapMonitor` is a fixed-field projection today
      // (it doesn't read user/owner/data_sources), so this is defensive — it
      // keeps the "server-side removal is authoritative" guarantee true even if
      // `mapMonitor` ever starts spreading unknown keys.
      const monitor = this.mapMonitor(resp.body._id, safeMonitor as unknown as OSMonitorSource);
      return { monitor, source };
    } catch (err) {
      if (this.is404(err)) return null;
      throw err;
    }
  }

  async createMonitor(
    client: AlertingOSClient,
    monitor: Omit<OSMonitor, 'id'>
  ): Promise<OSMonitor> {
    // Pass the body as-is (already has `type: "monitor"` from the client).
    // Don't re-spread — preserves the exact shape the alerting plugin expects.
    const resp = await this.req<OSCreateMonitorResponse>(
      client,
      'POST',
      '/_plugins/_alerting/monitors',
      monitor
    );
    return this.mapMonitor(resp.body._id, resp.body.monitor);
  }

  async updateMonitor(
    client: AlertingOSClient,
    monitorId: string,
    input: Partial<OSMonitor>
  ): Promise<OSMonitor | null> {
    const encodedMonitorId = encodeURIComponent(monitorId);

    // Fetch the current monitor with version info for optimistic concurrency.
    // Splitting the GET and PUT lets us distinguish a missing monitor (return
    // null) from a conflict on write (throw typed conflict).
    let getResp: { body: OSGetMonitorResponse };
    try {
      getResp = await this.req<OSGetMonitorResponse>(
        client,
        'GET',
        `/_plugins/_alerting/monitors/${encodedMonitorId}`
      );
    } catch (err) {
      if (this.is404(err)) return null;
      throw err;
    }

    const seqNo = getResp.body._seq_no;
    const primaryTerm = getResp.body._primary_term;
    // Optimistic concurrency control requires both values. If either is
    // missing, fail hard rather than silently downgrade to a non-CAS write —
    // that would allow concurrent writers to clobber each other.
    if (seqNo === undefined || primaryTerm === undefined) {
      throw createInternalError(
        'OpenSearch Alerting GET monitor response missing _seq_no or _primary_term; refusing non-CAS update'
      );
    }

    // Merge into the RAW upstream document, not the typed-and-narrowed
    // `mapMonitor` projection. `mapMonitor` only emits the fields modelled
    // in `OSMonitor`; merging onto its output would silently strip plugin
    // fields the OSD layer doesn't know about (e.g. `data_sources`,
    // `last_run_context`, `owner`, `enabled_time`, future schema additions),
    // and the round-trip PUT would lose them.
    //
    // We also have to *preserve* those plugin-owned keys against the
    // caller's input — `monitorMutationBodySchema` uses `unknowns: 'allow'`
    // so a hostile (or just confused) client could PUT
    // `{ data_sources: [...] }` and clobber the upstream value via the
    // `...input` spread. Re-spreading the originals from `rawUpstream`
    // after `input` makes the precedence explicit: client cannot edit
    // these fields through this route.
    const rawUpstream = getResp.body.monitor as unknown as Record<string, unknown>;
    const preserved: Record<string, unknown> = {};
    for (const key of PLUGIN_OWNED_KEYS) {
      if (key in rawUpstream) preserved[key] = rawUpstream[key];
    }
    const merged = {
      ...rawUpstream,
      ...input,
      ...preserved,
      last_update_time: Date.now(),
    };

    const putPath =
      `/_plugins/_alerting/monitors/${encodedMonitorId}` +
      `?if_seq_no=${seqNo}&if_primary_term=${primaryTerm}`;

    try {
      const resp = await this.req<OSCreateMonitorResponse>(client, 'PUT', putPath, {
        ...merged,
        type: 'monitor',
      });
      return this.mapMonitor(resp.body._id, resp.body.monitor);
    } catch (err) {
      if (this.is404(err)) return null;
      if (isStatusCode(err, 409)) {
        throw createConflictError(
          `Monitor ${monitorId} was modified by another writer; re-fetch and retry`,
          monitorId
        );
      }
      throw err;
    }
  }

  async deleteMonitor(client: AlertingOSClient, monitorId: string): Promise<boolean> {
    try {
      await this.req(
        client,
        'DELETE',
        `/_plugins/_alerting/monitors/${encodeURIComponent(monitorId)}`
      );
      return true;
    } catch (err) {
      if (this.is404(err)) return false;
      throw err;
    }
  }

  async runMonitor(
    client: AlertingOSClient,
    monitorId: string,
    dryRun?: boolean
  ): Promise<unknown> {
    const resp = await this.req<unknown>(
      client,
      'POST',
      `/_plugins/_alerting/monitors/${encodeURIComponent(monitorId)}/_execute`,
      {
        dryrun: dryRun ?? false,
      }
    );
    return resp.body;
  }

  async searchQuery(
    client: AlertingOSClient,
    indices: string[],
    body: Record<string, unknown>
  ): Promise<unknown> {
    const indexPattern = indices.join(',');
    const resp = await this.req<unknown>(client, 'POST', `/${indexPattern}/_search`, body);
    return resp.body;
  }

  // =========================================================================
  // Alerts
  // =========================================================================

  async getAlerts(
    client: AlertingOSClient,
    options?: {
      startMs?: number;
      endMs?: number;
      monitorId?: string;
      limit?: number;
      sortString?: string;
      sortOrder?: 'asc' | 'desc';
      findAlertId?: string;
    }
  ): Promise<{ alerts: OSAlert[]; totalAlerts: number; truncated: boolean }> {
    // When the caller asks for a bounded set (e.g. rule flyout's "last N
    // alerts"), shrink page size to that cap so the upstream returns at
    // most `limit` rows in one request. Without this, even a tiny
    // `.slice(0, 20)` consumer pays for a full 100-row page and drives
    // pagination loops on busy monitors.
    const requestedLimit =
      options?.limit !== undefined && options.limit > 0 ? options.limit : undefined;
    const PAGE_SIZE = requestedLimit !== undefined ? Math.min(requestedLimit, 100) : 100;
    /**
     * Cap applied only when a time window is supplied. OpenSearch Alerting's
     * `GET monitors/alerts` endpoint has no documented server-side time
     * filter (as of 2.x), so we post-fetch and then paginate-stop once the
     * filtered collection reaches this limit. The UI surfaces `truncated`
     * as an `EuiCallOut` prompting the user to narrow the range.
     *
     * Scope: this cap is PER-DATASOURCE. The unified service aggregates
     * results across N datasources and forwards any `truncated: true` to
     * the UI, but does not sum alert counts — so the unified view can show
     * up to `N * FILTER_CAP` rows with no `truncated` flag if no single
     * datasource individually exceeds the cap.
     */
    const FILTER_CAP = 1000;
    // Hard ceiling on rows we'll page through, regardless of `FILTER_CAP`.
    // Without this, a cluster with 100k+ alerts where almost none fall
    // inside the window forces us to issue 1000+ sequential requests before
    // the post-filter cap can stop us. 10k rows = at most 100 pages of 100
    // — bounded worst-case latency, and any genuinely-larger backlog should
    // already be hitting `FILTER_CAP` (which assumes the filter matches).
    const SCAN_CAP = 10_000;
    const hasRange = options?.startMs !== undefined && options?.endMs !== undefined;
    const windowStart = options?.startMs ?? 0;
    const windowEnd = options?.endMs ?? Number.POSITIVE_INFINITY;
    const monitorIdParam = options?.monitorId
      ? `&monitorId=${encodeURIComponent(options.monitorId)}`
      : '';
    // `sortString` / `sortOrder` are exposed by `RestGetAlertsAction` on
    // the upstream and let bounded callers (e.g. rule flyout's "last N
    // alerts") request a deterministic, semantically-correct slice
    // instead of relying on shard-order-dependent default ordering.
    //
    // Note: the upstream REST handler does NOT accept `&alertIds=...` —
    // only the internal transport-client API path does — so callers
    // that want a single alert by id must paginate (`findAlertId` below
    // short-circuits the loop on first match).
    const sortStringParam = options?.sortString
      ? `&sortString=${encodeURIComponent(options.sortString)}`
      : '';
    const sortOrderParam = options?.sortOrder ? `&sortOrder=${options.sortOrder}` : '';
    const findAlertId = options?.findAlertId;

    const allAlerts: OSAlert[] = [];
    let startIndex = 0;
    let totalAlerts = 0;
    let truncated = false;

    // Paginate through all alerts
    while (true) {
      const resp = await this.req<OSAlertsApiResponse>(
        client,
        'GET',
        `/_plugins/_alerting/monitors/alerts?size=${PAGE_SIZE}&startIndex=${startIndex}${monitorIdParam}${sortStringParam}${sortOrderParam}`
      );
      totalAlerts = resp.body.totalAlerts ?? 0;
      const pageAlerts: OSAlert[] = (resp.body.alerts ?? []).map((a: OSAlertRaw) =>
        this.mapAlert(a)
      );

      // Single-alert lookup: short-circuit as soon as the target id
      // appears on a page, then trim the result to that one row. This
      // is the path used by `getAlertDetail` — without the early exit
      // we'd page through the entire monitor history just to `.find()`
      // one row.
      if (findAlertId) {
        const hit = pageAlerts.find((a) => a.id === findAlertId);
        if (hit) {
          return { alerts: [hit], totalAlerts: totalAlerts || 1, truncated: false };
        }
      }

      if (hasRange) {
        for (const a of pageAlerts) {
          // Active alerts have no end_time — treat as "still ongoing through
          // the window end". Using `windowEnd` (the range resolved ONCE at
          // the service entry) rather than a fresh `Date.now()` keeps the
          // filter deterministic across multi-page scans: a pagination pass
          // that spans several seconds won't let `now` drift past each
          // page's comparisons and change which alerts the filter accepts.
          //
          // This gives us a standard interval-overlap predicate:
          //   alert.start_time <= windowEnd  AND  effectiveEnd >= windowStart
          // which INCLUDES alerts that started before the window and are
          // still active, and EXCLUDES alerts that resolved before the
          // window opened or started after it closed.
          const effectiveEnd = a.end_time ?? windowEnd;
          if (a.start_time <= windowEnd && effectiveEnd >= windowStart) {
            allAlerts.push(a);
            if (allAlerts.length >= FILTER_CAP) {
              truncated = true;
              break;
            }
          }
        }
        if (truncated) break;
      } else {
        allAlerts.push(...pageAlerts);
      }

      if (requestedLimit !== undefined && allAlerts.length >= requestedLimit) {
        // Hit the caller's cap before exhausting upstream pages. We only
        // mark truncated when upstream genuinely has more rows than we
        // collected — a page that happens to be exactly `limit` long with
        // no further upstream rows is complete, not truncated.
        //
        //  - Non-range mode: `totalAlerts` from the upstream is the
        //    authoritative count of rows the index would yield, so an
        //    overshoot proves there's at least one row we didn't fetch.
        //  - Range mode: there is no upstream filtered count, so a full
        //    page is the only "more available" signal we have. Accept the
        //    false positive on exact page-multiples.
        if (!hasRange) {
          if (allAlerts.length < totalAlerts) truncated = true;
        } else if (pageAlerts.length === PAGE_SIZE) {
          truncated = true;
        }
        break;
      }
      if (pageAlerts.length < PAGE_SIZE) break;
      if (!hasRange && allAlerts.length >= totalAlerts) break;
      // We intentionally do NOT early-exit on `startIndex + PAGE_SIZE >=
      // totalAlerts` when filtering — `totalAlerts` is the server's raw
      // index count, not the filtered count. If the upstream total is
      // stale (a common thing during heavy ingest) or differs from the
      // actual number of alerts we'd see paginating, cutting the loop
      // based on it can terminate BEFORE we've seen the real last page,
      // dropping matches silently. `pageAlerts.length < PAGE_SIZE` is the
      // authoritative end-of-stream signal; worst case we make one extra
      // empty request on an exact PAGE_SIZE multiple, which is cheap.
      startIndex += PAGE_SIZE;
      if (startIndex >= SCAN_CAP) {
        truncated = true;
        break;
      }
    }

    // findAlertId fell through every page without a match.
    if (findAlertId) {
      return { alerts: [], totalAlerts: 0, truncated: false };
    }

    const finalAlerts =
      requestedLimit !== undefined ? allAlerts.slice(0, requestedLimit) : allAlerts;

    // When filtering, `totalAlerts` on the return object reflects the
    // filtered-and-capped count (what the caller actually received); the
    // raw index total is no longer a useful number for a post-filtered
    // payload and would confuse UI consumers.
    return {
      alerts: finalAlerts,
      totalAlerts: hasRange ? finalAlerts.length : totalAlerts,
      truncated,
    };
  }

  async acknowledgeAlerts(
    client: AlertingOSClient,
    monitorId: string,
    alertIds: string[]
  ): Promise<unknown> {
    const resp = await this.req<unknown>(
      client,
      'POST',
      `/_plugins/_alerting/monitors/${encodeURIComponent(monitorId)}/_acknowledge/alerts`,
      { alerts: alertIds }
    );
    return resp.body;
  }

  // =========================================================================
  // Notification channels
  // =========================================================================
  //
  // The legacy `_plugins/_alerting/destinations` API is deprecated; the
  // OpenSearch Notifications plugin's `_plugins/_notifications/channels`
  // endpoint is the canonical source for the picker. The IDs returned here
  // are interchangeable with the `actions[].destination_id` field the
  // alerting plugin still consumes when sending alerts.
  //
  // We use `/channels` (not `/configs`) because it returns the lightweight
  // identity/type triple the picker needs — `/configs` wraps each item in
  // a per-type config payload (slack url, smtp host, etc.) the OSD layer
  // doesn't render.

  async getDestinations(client: AlertingOSClient): Promise<OSDestinationsResult> {
    const resp = await this.req<OSNotificationChannelsApiResponse>(
      client,
      'GET',
      '/_plugins/_notifications/channels'
    );
    const destinations = (resp.body.channel_list ?? []).map((c: OSNotificationChannelRaw) =>
      this.mapChannel(c)
    );
    const totalDestinations = resp.body.total_hits ?? destinations.length;
    return {
      destinations,
      totalDestinations,
      truncated: totalDestinations > destinations.length,
    };
  }

  // =========================================================================
  // Index discovery — feeds the Create/Edit flyout's "Define index" picker
  // and the timestamp-field selector. Wraps `_cat/indices`, `_cat/aliases`,
  // and `_mapping`. Mirrors alerting-dashboards-plugin's OpensearchService
  // shapes so existing UX patterns transfer cleanly.
  // =========================================================================

  /** `GET /_cat/indices/{search}?format=json&h=health,index,status` */
  async getIndices(
    client: AlertingOSClient,
    search: string
  ): Promise<Array<{ index: string; status?: string; health?: string }>> {
    const safe = encodeURIComponent(search.trim() || '*');
    try {
      const resp = await this.req<Array<{ index: string; status?: string; health?: string }>>(
        client,
        'GET',
        `/_cat/indices/${safe}?format=json&h=health,index,status`
      );
      // Cap the list before it reaches the combobox. A cluster with tens of
      // thousands of indices matching `*` would freeze the UI thread; the
      // combobox surfaces a typeahead anyway, so trimming the discovery
      // page costs nothing UX-wise.
      return (resp.body ?? []).slice(0, MAX_DISCOVERY_RESULTS);
    } catch (err) {
      // Treat index-not-found as empty so partial wildcards return cleanly.
      if (this.is404(err)) return [];
      throw err;
    }
  }

  /** `GET /_cat/aliases/{search}?format=json&h=alias,index` */
  async getAliases(
    client: AlertingOSClient,
    search: string
  ): Promise<Array<{ alias: string; index: string }>> {
    const safe = encodeURIComponent(search.trim() || '*');
    try {
      const resp = await this.req<Array<{ alias: string; index: string }>>(
        client,
        'GET',
        `/_cat/aliases/${safe}?format=json&h=alias,index`
      );
      return (resp.body ?? []).slice(0, MAX_DISCOVERY_RESULTS);
    } catch (err) {
      if (this.is404(err)) return [];
      throw err;
    }
  }

  /**
   * `GET /{indices}/_mapping` — flattens nested properties into dotted paths
   * grouped by data type. Returns `{ date: ['@timestamp', ...], keyword: [...], ... }`
   * matching alerting-dashboards-plugin's `getPathsPerDataType` shape.
   */
  async getFieldsByType(
    client: AlertingOSClient,
    indices: string[]
  ): Promise<Record<string, string[]>> {
    if (indices.length === 0) return {};
    const path = `/${indices.map(encodeURIComponent).join(',')}/_mapping`;
    let raw: Record<string, { mappings?: { properties?: Record<string, unknown> } }> = {};
    try {
      const resp = await this.req<typeof raw>(client, 'GET', path);
      raw = resp.body ?? {};
    } catch (err) {
      if (this.is404(err)) return {};
      throw err;
    }
    const acc: Record<string, Set<string>> = {};
    for (const idxBlob of Object.values(raw)) {
      const props = idxBlob?.mappings?.properties;
      if (!props) continue;
      collectFieldPaths(props, '', acc);
    }
    const out: Record<string, string[]> = {};
    for (const [type, set] of Object.entries(acc)) {
      out[type] = Array.from(set).sort();
    }
    return out;
  }

  // =========================================================================
  // Helpers
  // =========================================================================

  private async req<T = unknown>(
    client: AlertingOSClient,
    method: 'GET' | 'POST' | 'PUT' | 'DELETE',
    path: string,
    body?: unknown
  ): Promise<{ body: T }> {
    const resp = await client.transport.request({
      method,
      path,
      body: body || undefined,
    });
    return { body: resp.body as T };
  }

  private mapMonitor(id: string, source: OSMonitorSource): OSMonitor {
    const rawType = source.monitor_type;
    const monitorType: OSMonitor['monitor_type'] =
      rawType === 'query_level_monitor' ||
      rawType === 'bucket_level_monitor' ||
      rawType === 'doc_level_monitor' ||
      rawType === 'ppl_monitor'
        ? rawType
        : 'query_level_monitor';

    const isPpl = monitorType === 'ppl_monitor';
    return {
      id,
      type: (source.type as OSMonitor['type']) || 'monitor',
      monitor_type: monitorType,
      name: source.name || '',
      enabled: source.enabled ?? true,
      schedule: source.schedule || { period: { interval: 5, unit: 'MINUTES' } },
      inputs: source.inputs || [],
      triggers: (source.triggers || []).map((t: OSRawTrigger) =>
        isPpl || t.ppl_trigger ? this.mapPplTrigger(t) : this.mapTrigger(t)
      ),
      last_update_time: source.last_update_time || Date.now(),
      schema_version: source.schema_version,
    };
  }

  private mapTrigger(t: OSRawTrigger): OSTrigger {
    // OpenSearch returns triggers in different formats depending on monitor_type
    // For query_level_monitor: { query_level_trigger: { ... } }
    // For bucket_level_monitor: { bucket_level_trigger: { ... } }
    // For doc_level_monitor: { document_level_trigger: { ... } }
    // Normalize to flat trigger format
    const inner = (t.query_level_trigger ||
      t.bucket_level_trigger ||
      t.document_level_trigger ||
      t.doc_level_trigger ||
      t) as OSRawTrigger;
    return {
      id: inner.id || '',
      name: inner.name || '',
      severity: String(inner.severity || '3') as OSTrigger['severity'],
      condition: {
        script: {
          source: inner.condition?.script?.source || '',
          lang: inner.condition?.script?.lang || 'painless',
        },
      },
      actions: (inner.actions || []).map((a: OSRawAction) => this.mapAction(a)),
    };
  }

  private mapPplTrigger(t: OSRawTrigger): OSPPLTrigger {
    const inner = (t.ppl_trigger || t) as OSRawPPLTrigger;
    const conditionType: OSPPLConditionType =
      inner.type === 'custom' ? 'custom' : 'number_of_results';
    return {
      ppl_trigger: {
        id: inner.id || '',
        name: inner.name || '',
        severity: String(inner.severity || '3') as OSPPLTriggerBody['severity'],
        actions: (inner.actions || []).map((a: OSRawAction) => this.mapAction(a)),
        type: conditionType,
        num_results_condition: inner.num_results_condition as OSPPLNumResultsOperator | undefined,
        num_results_value: inner.num_results_value,
        custom_condition: inner.custom_condition,
      },
    };
  }

  private mapAction(a: OSRawAction): OSAction {
    return {
      id: a.id || '',
      name: a.name || '',
      destination_id: a.destination_id || '',
      message_template: { source: a.message_template?.source || '' },
      subject_template: a.subject_template
        ? { source: a.subject_template.source || '' }
        : undefined,
      throttle_enabled: a.throttle_enabled ?? false,
      throttle: a.throttle as OSAction['throttle'],
    };
  }

  private mapAlert(a: OSAlertRaw): OSAlert {
    return {
      id: a.id || a.alert_id || '',
      version: a.version ?? 1,
      monitor_id: a.monitor_id || '',
      monitor_name: a.monitor_name || '',
      monitor_version: a.monitor_version ?? 1,
      trigger_id: a.trigger_id || '',
      trigger_name: a.trigger_name || '',
      state: (a.state || 'ACTIVE') as OSAlert['state'],
      severity: String(a.severity || '3') as OSAlert['severity'],
      error_message: a.error_message || null,
      start_time: a.start_time || Date.now(),
      last_notification_time: a.last_notification_time || Date.now(),
      end_time: a.end_time || null,
      acknowledged_time: a.acknowledged_time || null,
      action_execution_results: (a.action_execution_results ||
        []) as OSAlert['action_execution_results'],
    };
  }

  private mapChannel(c: OSNotificationChannelRaw): OSDestination {
    return {
      id: c.config_id || '',
      type: c.config_type || 'custom_webhook',
      name: c.name || '',
    };
  }

  private is404(err: unknown): boolean {
    return isStatusCode(err, 404);
  }
}

// ============================================================================
// Mapping flattener
// ============================================================================

interface MappingNode {
  type?: string;
  enabled?: boolean;
  index?: boolean;
  properties?: Record<string, unknown>;
  fields?: Record<string, { type?: string }>;
}

/**
 * Walk a `_mapping` properties object and collect dotted field paths grouped
 * by leaf type. Mirrors alerting-dashboards-plugin's traversal:
 *   - skips `enabled: false` and `index: false`
 *   - skips `nested` types (UI doesn't surface them)
 *   - emits `<path>.keyword` when a multifield keyword is declared
 */
function collectFieldPaths(
  properties: Record<string, unknown>,
  parentPath: string,
  acc: Record<string, Set<string>>
): void {
  for (const [field, raw] of Object.entries(properties)) {
    const node = raw as MappingNode;
    if (!node || typeof node !== 'object') continue;
    if (node.enabled === false || node.index === false || node.type === 'nested') continue;

    const path = parentPath ? `${parentPath}.${field}` : field;

    if (node.properties) {
      collectFieldPaths(node.properties, path, acc);
      continue;
    }

    const type = node.type;
    if (type) {
      if (!acc[type]) acc[type] = new Set();
      acc[type].add(path);
    }

    if (node.fields?.keyword) {
      if (!acc.keyword) acc.keyword = new Set();
      acc.keyword.add(`${path}.keyword`);
    }
  }
}
