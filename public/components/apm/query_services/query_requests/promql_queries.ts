/*
 * Copyright OpenSearch Contributors
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * PromQL queries for APM metrics
 *
 * Metrics available from Prometheus:
 * - error: Error count metric (gauge)
 * - request: Request count metric (gauge)
 * - fault: Fault count metric (gauge)
 * - latency_seconds_bucket: Histogram buckets for latency
 * - latency_seconds_count: Count of latency observations
 * - latency_seconds_sum: Sum of latency values
 * - latency_seconds_max: Maximum latency
 * - latency_seconds_min: Minimum latency
 *
 * Common labels: service, environment, operation, remoteService
 *
 * Span kind distinction (from Data Prepper ApmServiceMapMetricsUtil):
 * - SERVER span metrics: namespace, environment, service, operation (remoteService absent/empty)
 * - CLIENT span metrics: all above + remoteEnvironment, remoteService, remoteOperation
 *
 * Node-level queries filter with remoteService="" to select only SERVER (incoming) span metrics,
 * showing the load a service handles rather than the calls it makes.
 * Edge/dependency queries filter with remoteService!="" or remoteService="target" for CLIENT spans.
 */

import { escapePromQLLabel, escapePromQLRegex } from './escape_utils';
import { SERIES_NAMES } from '../../common/metric_definitions';

/**
 * Build the SERVER-span label selector for services-home node metrics.
 * Omits the service filter when empty so query length stays constant regardless
 * of fleet size; per-service results still come from the `sum by (service)` grouping.
 */
const buildServicesNodeSelector = (serviceFilter: string): string =>
  [serviceFilter, 'remoteService=""', 'namespace="span_derived"'].filter(Boolean).join(', ');

// ============================================================================
// SERVICES HOME PAGE QUERIES
// ============================================================================

/**
 * Services throughput over time — grouped by service
 * @param serviceFilter - Service filter regex (e.g., service=~"svc1|svc2")
 * @page Services Home — Throughput sparkline column
 */
export const getQueryServicesThroughput = (serviceFilter: string = ''): string =>
  `
sum by (environment, service) (
  request{${buildServicesNodeSelector(serviceFilter)}}
)
`.trim();

/**
 * Services total request count over a time range — grouped by service
 * Uses sum_over_time to count actual TSDB samples (immune to stale lookback inflation).
 * @param serviceFilter - Service filter regex (e.g., service=~"svc1|svc2")
 * @param timeRange - Prometheus duration string (e.g., "15m", "1h")
 * @page Services Home — avgThroughput calculation
 */
export const getQueryServicesThroughputTotal = (
  serviceFilter: string = '',
  timeRange: string
): string =>
  `
sum by (environment, service) (
  sum_over_time(request{${buildServicesNodeSelector(serviceFilter)}}[${timeRange}])
)
`.trim();

/**
 * Services fault rate over time (5xx) — fault / request * 100, per step. The sparkline behind
 * the Fault rate column (the column value itself is `getQueryServicesFaultRateTotal`).
 * @param serviceFilter - Service filter regex (e.g., service=~"svc1|svc2")
 * @page Services Home — Fault rate sparkline column
 */
export const getQueryServicesFaultRate = (serviceFilter: string = ''): string => {
  const selector = buildServicesNodeSelector(serviceFilter);
  return `
sum by (environment, service) (fault{${selector}})
/
clamp_min(sum by (environment, service) (request{${selector}}), 1)
* 100
`.trim();
};

/**
 * Services fault rate (5xx) as a single windowed value — ratio of summed totals over the range:
 * Σfault / Σrequest * 100. Unbiased vs averaging the per-step ratio (a low-traffic step should
 * not weigh the same as a busy one). This is the one definition of "fault rate" every widget
 * uses (catalog, top lists, Overview cards, Operations / Dependencies tables), so the same
 * window gives the same number; client errors (4xx) are a separate measure, "client error rate".
 * @page Services Home — Fault rate column value
 */
export const getQueryServicesFaultRateTotal = (
  serviceFilter: string = '',
  timeRange: string
): string => {
  const selector = buildServicesNodeSelector(serviceFilter);
  return `
sum by (environment, service) (sum_over_time(fault{${selector}}[${timeRange}]))
/
clamp_min(sum by (environment, service) (sum_over_time(request{${selector}}[${timeRange}])), 1)
* 100
`.trim();
};

/**
 * Services latency percentile over time — grouped by service
 * @param serviceFilter - Service filter regex (e.g., service=~"svc1|svc2")
 * @param percentile - Percentile value (0.5, 0.9, 0.99)
 * @page Services Home — Latency sparkline column
 */
export const getQueryServicesLatency = (serviceFilter: string = '', percentile: number): string =>
  `
histogram_quantile(${percentile},
  sum by (environment, service, le) (
    latency_seconds_bucket{${buildServicesNodeSelector(serviceFilter)}}
  )
) * 1000
`.trim();

/**
 * Service Latency Percentile (Instant) — true percentile over full time range
 * Uses sum_over_time to aggregate histogram buckets before computing histogram_quantile.
 * Returns milliseconds.
 * @page Services Home — Latency column single value
 */
export const getQueryServicesLatencyInstant = (
  serviceFilter: string = '',
  percentile: number,
  timeRange: string
): string =>
  `histogram_quantile(${percentile},
  sum by (environment, service, le) (
    sum_over_time(latency_seconds_bucket{${buildServicesNodeSelector(serviceFilter)}}[${timeRange}])
  )
) * 1000`.trim();

/**
 * Top Operations by Volume (Request Count) - for specific service
 * Returns top K operations by request count for a given service
 * @param environment - Environment filter
 * @param serviceName - Service name to filter
 * @param limit - Number of top operations to return (default: 5)
 * @page Service Overview — Top operations chart
 */
export const getQueryTopOperationsByVolume = (
  environment: string,
  serviceName: string,
  limit: number = 5,
  window?: string
): string => {
  const metric = window
    ? `sum_over_time(request{environment="${escapePromQLLabel(environment)}",service="${escapePromQLLabel(serviceName)}",remoteService="",namespace="span_derived"}[${window}])`
    : `request{environment="${escapePromQLLabel(environment)}",service="${escapePromQLLabel(serviceName)}",remoteService="",namespace="span_derived"}`;
  return `
topk(${limit},
  sum by (operation) (
    ${metric}
  )
)
or
label_replace(
  sum(${metric}),
  "operation",
  "overall",
  "",
  ""
)
`;
};

/**
 * Top Dependencies by Latency - for specific service
 * Returns top K service dependencies by specified percentile latency
 * Note: latency_seconds_bucket is a gauge, so we don't use rate()
 * Returns milliseconds
 * @param environment - Environment filter
 * @param serviceName - Service name to filter
 * @param percentile - Latency percentile (default: 0.95)
 * @param limit - Number of top dependencies to return (default: 5)
 * @page Service Overview — Top dependencies by latency chart
 */
export const getQueryTopDependenciesByLatency = (
  environment: string,
  serviceName: string,
  percentile: number = 0.95,
  limit: number = 5
): string => `
topk(${limit},
  histogram_quantile(${percentile},
    sum by (remoteService, le) (
      latency_seconds_bucket{environment="${escapePromQLLabel(environment)}",service="${escapePromQLLabel(serviceName)}",namespace="span_derived",remoteService!=""}
    )
  ) * 1000
)
or
label_replace(
  histogram_quantile(${percentile},
    sum by (le) (
      latency_seconds_bucket{environment="${escapePromQLLabel(environment)}",service="${escapePromQLLabel(serviceName)}",namespace="span_derived"}
    )
  ) * 1000,
  "remoteService",
  "overall",
  "",
  ""
)
`;

/**
 * Top Services by Fault Rate over time range
 * Uses sum_over_time for accurate total rate calculation
 * @param timeRange - Time range (e.g., "1h", "24h")
 * @param limit - Number of top services (default: 5)
 * @param serviceFilter - Optional selector fragment bounding the services (see buildScopeFilters)
 * @page Services Home — Top Services by Fault Rate widget
 * @page Service Overview — Top Services by Fault Rate widget
 */
export const getQueryTopServicesByFaultRateAvg = (
  timeRange: string,
  limit: number = 5,
  serviceFilter: string = ''
): string => {
  const sel = [serviceFilter, 'remoteService=""', 'namespace="span_derived"']
    .filter(Boolean)
    .join(',');
  return `
topk(${limit},
  (
    sum by (environment, service) (sum_over_time(fault{${sel}}[${timeRange}]))
    /
    clamp_min(sum by (environment, service) (sum_over_time(request{${sel}}[${timeRange}])), 1)
  ) * 100
)
`;
};

/**
 * Top Dependencies by Fault Rate over time range - Global view
 * @param timeRange - Time range (e.g., "1h", "24h")
 * @param limit - Number of top dependencies (default: 5)
 * @param callerFilter - Optional selector fragment bounding the calling services
 * @param remoteFilter - Target selector (default every target, `remoteService!=""`)
 * @page Services Home — Top Dependencies by Fault Rate widget
 * @page Service Overview — Top Dependencies by Fault Rate widget
 */
export const getQueryTopDependenciesByFaultRateAvg = (
  timeRange: string,
  limit: number = 5,
  callerFilter: string = '',
  remoteFilter: string = 'remoteService!=""'
): string => {
  const sel = [callerFilter, remoteFilter, 'namespace="span_derived"'].filter(Boolean).join(',');
  return `
topk(${limit},
  (
    sum by (environment, service, remoteService) (sum_over_time(fault{${sel}}[${timeRange}]))
    /
    clamp_min(sum by (environment, service, remoteService) (sum_over_time(request{${sel}}[${timeRange}])), 1)
  ) * 100
)
`;
};

/**
 * Top Dependencies by Fault Rate - Service-specific
 * @param environment - Environment filter
 * @param serviceName - Service name
 * @param timeRange - Time range (e.g., "1h", "24h")
 * @page Services Home — Service Dependencies by Fault Rate widget
 * @page Service Overview — Service Dependencies by Fault Rate widget
 */
export const getQueryServiceDependenciesByFaultRateAvg = (
  environment: string,
  serviceName: string,
  timeRange: string,
  limit: number = 5
): string => `
topk(${limit},
  (
    sum by (remoteService) (sum_over_time(fault{environment="${escapePromQLLabel(environment)}",service="${escapePromQLLabel(serviceName)}",remoteService!="",namespace="span_derived"}[${timeRange}]))
    /
    clamp_min(sum by (remoteService) (sum_over_time(request{environment="${escapePromQLLabel(environment)}",service="${escapePromQLLabel(serviceName)}",remoteService!="",namespace="span_derived"}[${timeRange}])), 1)
  ) * 100
)
`;

// ============================================================================
// SERVICE DETAILS PAGE QUERIES
// ============================================================================

/**
 * Service Requests (total count)
 * For metric card display
 * @page Service Overview — Requests metric card
 * @page App Map Node Flyout — Requests chart
 */
export const getQueryServiceRequests = (
  environment: string,
  serviceName: string,
  window?: string
): string =>
  window
    ? `sum(sum_over_time(request{environment="${escapePromQLLabel(environment)}",service="${escapePromQLLabel(serviceName)}",remoteService="",namespace="span_derived"}[${window}]))`
    : `sum(request{environment="${escapePromQLLabel(environment)}",service="${escapePromQLLabel(serviceName)}",remoteService="",namespace="span_derived"})`;

/**
 * Service Faults (5xx errors)
 * For metric card display
 * @page App Map Node Flyout — Faults chart
 */
export const getQueryServiceFaults = (
  environment: string,
  serviceName: string,
  window?: string
): string =>
  window
    ? `sum(sum_over_time(fault{environment="${escapePromQLLabel(environment)}",service="${escapePromQLLabel(serviceName)}",remoteService="",namespace="span_derived"}[${window}]))`
    : `sum(fault{environment="${escapePromQLLabel(environment)}",service="${escapePromQLLabel(serviceName)}",remoteService="",namespace="span_derived"})`;

/**
 * Service Errors (4xx errors)
 * For metric card display
 * @page App Map Node Flyout — Errors chart
 */
export const getQueryServiceErrors = (
  environment: string,
  serviceName: string,
  window?: string
): string =>
  window
    ? `sum(sum_over_time(error{environment="${escapePromQLLabel(environment)}",service="${escapePromQLLabel(serviceName)}",remoteService="",namespace="span_derived"}[${window}]))`
    : `sum(error{environment="${escapePromQLLabel(environment)}",service="${escapePromQLLabel(serviceName)}",remoteService="",namespace="span_derived"})`;

/**
 * Dependency-node flyout metrics. A dependency node (database / messaging / external)
 * has no SERVER-span series; its RED lives in the callers' CLIENT spans labeled
 * remoteService="{node name}" / remoteEnvironment="{node env}". These mirror the
 * getQueryService* builders but filter by the remote target instead.
 * @page App Map Node Flyout — Requests/Faults/Errors charts (dependency nodes)
 */
/**
 * Label filter that keeps the calls INTO a dependency. data-prepper tags messaging series with
 * `spanKind="PRODUCER"|"CONSUMER"`; excluding consumers makes a broker's throughput, latency and
 * failures reflect publishes, so each message counts once. Database / external series and series
 * from a data-prepper without the label have no `spanKind`, so they still match.
 */
export const DEPENDENCY_CALLS_FILTER = 'spanKind!="CONSUMER"';

/** Consumer-side broker series, used only for brokers with no publish-side series. */
const CONSUMER_CALLS_FILTER = 'spanKind="CONSUMER"';

/**
 * Evaluate a dependency expression on the publish side, falling back to the consumer side for
 * targets with no publish-side series: a broker whose producers are not instrumented (an external
 * system publishes) would otherwise show zero while its consumers process messages. `or` keeps the
 * left-hand series and adds right-hand ones only for label sets the left lacks, so brokers with
 * instrumented producers, databases and external targets (no `spanKind="CONSUMER"` series) are
 * unchanged.
 */
const withConsumerFallback = (build: (callsFilter: string) => string): string =>
  `(${build(DEPENDENCY_CALLS_FILTER)}) or (${build(CONSUMER_CALLS_FILTER)})`;

const remoteTargetSelector = (environment: string, remoteService: string): string =>
  `remoteService="${escapePromQLLabel(remoteService)}",remoteEnvironment="${escapePromQLLabel(
    environment
  )}",namespace="span_derived"`;

const dependencySelector = (
  environment: string,
  remoteService: string,
  callsFilter: string = DEPENDENCY_CALLS_FILTER
): string => `${remoteTargetSelector(environment, remoteService)},${callsFilter}`;

const dependencyCount = (
  metric: string,
  environment: string,
  remoteService: string,
  window?: string
): string =>
  withConsumerFallback((f) => {
    const sel = dependencySelector(environment, remoteService, f);
    return window ? `sum(sum_over_time(${metric}{${sel}}[${window}]))` : `sum(${metric}{${sel}})`;
  });

export const getQueryDependencyRequests = (
  environment: string,
  remoteService: string,
  window?: string
): string => dependencyCount('request', environment, remoteService, window);

export const getQueryDependencyFaults = (
  environment: string,
  remoteService: string,
  window?: string
): string => dependencyCount('fault', environment, remoteService, window);

export const getQueryDependencyErrors = (
  environment: string,
  remoteService: string,
  window?: string
): string => dependencyCount('error', environment, remoteService, window);

/**
 * Dependency-node latency percentiles (P99/P90/P50, milliseconds), keyed by the remote target.
 * @page App Map Node Flyout — Latency chart (dependency nodes)
 */
export const getQueryDependencyLatency = (environment: string, remoteService: string): string => {
  const q = (p: number, label: string) => `
label_replace(
  (${withConsumerFallback(
    (f) =>
      `histogram_quantile(${p}, sum by (le) (latency_seconds_bucket{${dependencySelector(
        environment,
        remoteService,
        f
      )}}))`
  )}) * 1000,
  "percentile", "${label}", "", ""
)`;
  return `${q(0.99, 'p99')}\nor${q(0.9, 'p90')}\nor${q(0.5, 'p50')}`.trim();
};

const dependencyRateCard = (metric: string, environment: string, remoteService: string): string =>
  withConsumerFallback((f) => {
    const sel = dependencySelector(environment, remoteService, f);
    return `(sum(${metric}{${sel}}) / clamp_min(sum(request{${sel}}), 1)) * 100`;
  });

/**
 * Dependency fault rate (5xx) card — (faults / requests) * 100, keyed by remote target.
 */
export const getQueryDependencyFaultRateCard = (
  environment: string,
  remoteService: string
): string => dependencyRateCard('fault', environment, remoteService);

/**
 * Dependency error rate (4xx) card — (errors / requests) * 100, keyed by remote target.
 */
export const getQueryDependencyErrorRateCard = (
  environment: string,
  remoteService: string
): string => dependencyRateCard('error', environment, remoteService);

/**
 * Dependency latency P99 card (milliseconds), keyed by remote target.
 */
export const getQueryDependencyLatencyP99Card = (
  environment: string,
  remoteService: string,
  window?: string
): string =>
  withConsumerFallback((f) => {
    const selector = `latency_seconds_bucket{${dependencySelector(environment, remoteService, f)}}`;
    const buckets = window ? `sum_over_time(${selector}[${window}])` : selector;
    return `histogram_quantile(0.99, sum by (le) (${buckets})) * 1000`;
  });

/** Most rows the Callers table fetches; a shared dependency can have many callers. */
export const DEPENDENCY_CALLERS_LIMIT = 100;

/**
 * Dependency callers — services (and their operations) that call this dependency,
 * with total request counts over the range. Powers the dependency page "Callers" table.
 * Keeps both messaging directions and groups by `spanKind`, so a broker's producers and
 * consumers are listed separately (the label is absent for non-messaging series).
 * Capped at the DEPENDENCY_CALLERS_LIMIT busiest rows.
 */
export const getQueryDependencyCallers = (
  environment: string,
  remoteService: string,
  timeRange: string
): string => {
  const sel = remoteTargetSelector(environment, remoteService);
  return `topk(${DEPENDENCY_CALLERS_LIMIT}, sum by (service, remoteOperation, spanKind) (sum_over_time(request{${sel}}[${timeRange}])))`;
};

/**
 * Service Availability (percentage of non-faulty requests)
 * For metric card display - single aggregated value
 * Formula: (1 - (faults / requests)) * 100
 * @page Service Overview — Availability metric card
 */
export const getQueryServiceAvailability = (environment: string, serviceName: string): string => `
(1 - (sum(fault{environment="${escapePromQLLabel(environment)}",service="${escapePromQLLabel(serviceName)}",remoteService="",namespace="span_derived"}) / clamp_min(sum(request{environment="${escapePromQLLabel(environment)}",service="${escapePromQLLabel(serviceName)}",remoteService="",namespace="span_derived"}), 1))) * 100
`;

/**
 * Service Fault Rate (5xx) as percentage
 * For metric card display
 * Formula: (faults / requests) * 100
 * @page Service Overview — Fault rate metric card
 */
export const getQueryServiceFaultRateCard = (environment: string, serviceName: string): string => `
(
  sum(fault{environment="${escapePromQLLabel(environment)}",service="${escapePromQLLabel(serviceName)}",remoteService="",namespace="span_derived"})
  /
  clamp_min(sum(request{environment="${escapePromQLLabel(environment)}",service="${escapePromQLLabel(serviceName)}",remoteService="",namespace="span_derived"}), 1)
) * 100
`;

/**
 * Service Error Rate (4xx) as percentage
 * For metric card display
 * Formula: (errors / requests) * 100
 * @page Service Overview — Error rate metric card
 */
export const getQueryServiceErrorRateCard = (environment: string, serviceName: string): string => `
(
  sum(error{environment="${escapePromQLLabel(environment)}",service="${escapePromQLLabel(serviceName)}",remoteService="",namespace="span_derived"})
  /
  clamp_min(sum(request{environment="${escapePromQLLabel(environment)}",service="${escapePromQLLabel(serviceName)}",remoteService="",namespace="span_derived"}), 1)
) * 100
`;

/**
 * Windowed values for the Overview cards — the same ratio of sums over the same window and
 * selector as the catalog and top lists (`getQueryServicesFaultRateTotal`), for one service, so the
 * card, the catalog row and the top list agree for the same window. The cards' sparklines stay
 * per-step; only the headline number uses these.
 * @page Service Overview — Fault rate / Error rate / Availability card headline value
 */
const serviceWindowSelector = (environment: string, serviceName: string): string =>
  `environment="${escapePromQLLabel(environment)}",service="${escapePromQLLabel(
    serviceName
  )}",remoteService="",namespace="span_derived"`;

const serviceWindowRatio = (
  numerator: 'fault' | 'error',
  environment: string,
  serviceName: string,
  window: string
): string => {
  const sel = serviceWindowSelector(environment, serviceName);
  return `sum(sum_over_time(${numerator}{${sel}}[${window}])) / clamp_min(sum(sum_over_time(request{${sel}}[${window}])), 1) * 100`;
};

export const getQueryServiceFaultRateWindow = (
  environment: string,
  serviceName: string,
  window: string
): string => serviceWindowRatio('fault', environment, serviceName, window);

export const getQueryServiceErrorRateWindow = (
  environment: string,
  serviceName: string,
  window: string
): string => serviceWindowRatio('error', environment, serviceName, window);

/** Availability = 100% - fault rate (client errors do not reduce it). */
export const getQueryServiceAvailabilityWindow = (
  environment: string,
  serviceName: string,
  window: string
): string => `100 - (${serviceWindowRatio('fault', environment, serviceName, window)})`;

/**
 * Service Latency P99
 * For metric card display
 * Returns milliseconds
 * @page Service Overview — P99 latency metric card
 */
export const getQueryServiceLatencyP99Card = (
  environment: string,
  serviceName: string,
  window?: string
): string => {
  const selector = `latency_seconds_bucket{environment="${escapePromQLLabel(
    environment
  )}",service="${escapePromQLLabel(serviceName)}",remoteService="",namespace="span_derived"}`;
  // Windowed over the selected range so the value is the P99 across the whole
  // range (not a single scrape), matching the catalog's instant P99.
  const buckets = window ? `sum_over_time(${selector}[${window}])` : selector;
  return `
histogram_quantile(0.99,
  sum by (le) (
    ${buckets}
  )
) * 1000
`;
};

/**
 * Service Fault Rate Over Time by Operations
 * For line chart display showing fault rate per operation (top K)
 * @param environment - Environment filter
 * @param serviceName - Service name to filter
 * @param limit - Number of top operations to return (default: 5)
 * @page Service Overview — Fault rate over time chart
 */
export const getQueryServiceFaultRate = (
  environment: string,
  serviceName: string,
  limit: number = 5
): string => `
topk(${limit},
  sum by (environment, service, operation) (fault{environment="${escapePromQLLabel(environment)}",service="${escapePromQLLabel(serviceName)}",remoteService="",namespace="span_derived"})
  /
  clamp_min(sum by (environment, service, operation) (request{environment="${escapePromQLLabel(environment)}",service="${escapePromQLLabel(serviceName)}",remoteService="",namespace="span_derived"}), 1)
  * 100
)
or
label_replace(
  sum(fault{environment="${escapePromQLLabel(environment)}",service="${escapePromQLLabel(serviceName)}",remoteService="",namespace="span_derived"})
  /
  clamp_min(sum(request{environment="${escapePromQLLabel(environment)}",service="${escapePromQLLabel(serviceName)}",remoteService="",namespace="span_derived"}), 1)
  * 100,
  "operation",
  "overall",
  "",
  ""
)
`;

/**
 * Service Error Rate Over Time by Operations
 * For line chart display showing error rate per operation (top K)
 * @param environment - Environment filter
 * @param serviceName - Service name to filter
 * @param limit - Number of top operations to return (default: 5)
 * @page Service Overview — Error rate over time chart
 */
export const getQueryServiceErrorRateOverTime = (
  environment: string,
  serviceName: string,
  limit: number = 5
): string => `
topk(${limit},
  sum by (environment, service, operation) (error{environment="${escapePromQLLabel(environment)}",service="${escapePromQLLabel(serviceName)}",remoteService="",namespace="span_derived"})
  /
  clamp_min(sum by (environment, service, operation) (request{environment="${escapePromQLLabel(environment)}",service="${escapePromQLLabel(serviceName)}",remoteService="",namespace="span_derived"}), 1)
  * 100
)
or
label_replace(
  sum(error{environment="${escapePromQLLabel(environment)}",service="${escapePromQLLabel(serviceName)}",remoteService="",namespace="span_derived"})
  /
  clamp_min(sum(request{environment="${escapePromQLLabel(environment)}",service="${escapePromQLLabel(serviceName)}",remoteService="",namespace="span_derived"}), 1)
  * 100,
  "operation",
  "overall",
  "",
  ""
)
`;

/**
 * Service Availability by Operations Over Time
 * For line chart display showing availability per operation (bottom K - worst availability)
 * @param environment - Environment filter
 * @param serviceName - Service name to filter
 * @param limit - Number of operations to return (default: 5)
 * @page Service Overview — Availability by operations chart
 */
export const getQueryServiceAvailabilityByOperations = (
  environment: string,
  serviceName: string,
  limit: number = 5
): string => `
bottomk(${limit},
  (1 - (
    sum by (environment, service, operation) (fault{environment="${escapePromQLLabel(environment)}",service="${escapePromQLLabel(serviceName)}",remoteService="",namespace="span_derived"})
    /
    clamp_min(sum by (environment, service, operation) (request{environment="${escapePromQLLabel(environment)}",service="${escapePromQLLabel(serviceName)}",remoteService="",namespace="span_derived"}), 1)
  )) * 100
)
or
label_replace(
  (1 - (
    sum(fault{environment="${escapePromQLLabel(environment)}",service="${escapePromQLLabel(serviceName)}",remoteService="",namespace="span_derived"})
    /
    clamp_min(sum(request{environment="${escapePromQLLabel(environment)}",service="${escapePromQLLabel(serviceName)}",remoteService="",namespace="span_derived"}), 1)
  )) * 100,
  "operation",
  "overall",
  "",
  ""
)
`;

// ============================================================================
// OPERATION QUERIES (for Operations Tab)
// ============================================================================

/**
 * CONSOLIDATED: Get all operations' total request counts over time range
 * Uses sum_over_time for true total count
 * @page Service Operations — Operations table request count column (via useOperationMetrics hook)
 */
export const getQueryAllOperationsRequestCountTotal = (
  environment: string,
  serviceName: string,
  timeRange: string
): string => `
sum by (operation) (
  sum_over_time(request{environment="${escapePromQLLabel(environment)}",service="${escapePromQLLabel(serviceName)}",remoteService="",namespace="span_derived"}[${timeRange}])
)
`;

/**
 * CONSOLIDATED: Get all operations' error rate over time range
 * Uses sum_over_time for accurate total rate calculation
 * @page Service Operations — Operations table error rate column (via useOperationMetrics hook)
 */
export const getQueryAllOperationsErrorRateAvg = (
  environment: string,
  serviceName: string,
  timeRange: string
): string => `
(
  sum by (operation) (sum_over_time(error{environment="${escapePromQLLabel(environment)}",service="${escapePromQLLabel(serviceName)}",remoteService="",namespace="span_derived"}[${timeRange}]))
  /
  clamp_min(sum by (operation) (sum_over_time(request{environment="${escapePromQLLabel(environment)}",service="${escapePromQLLabel(serviceName)}",remoteService="",namespace="span_derived"}[${timeRange}])), 1)
) * 100
`;

/**
 * CONSOLIDATED: Get all operations' fault rate (5xx) over the time range — Σfault / Σrequest * 100.
 * Same ratio of sums as every other fault-rate widget, so the same window gives the same number.
 * @page Service Operations — Operations table fault rate column (via useOperationMetrics hook)
 */
export const getQueryAllOperationsFaultRateAvg = (
  environment: string,
  serviceName: string,
  timeRange: string
): string => `
(
  sum by (operation) (sum_over_time(fault{environment="${escapePromQLLabel(environment)}",service="${escapePromQLLabel(serviceName)}",remoteService="",namespace="span_derived"}[${timeRange}]))
  /
  clamp_min(sum by (operation) (sum_over_time(request{environment="${escapePromQLLabel(environment)}",service="${escapePromQLLabel(serviceName)}",remoteService="",namespace="span_derived"}[${timeRange}])), 1)
) * 100
`;

/**
 * CONSOLIDATED: Get all operations' availability over time range
 * Uses sum_over_time for accurate total rate calculation
 * @page Service Operations — Operations table availability column (via useOperationMetrics hook)
 */
export const getQueryAllOperationsAvailabilityAvg = (
  environment: string,
  serviceName: string,
  timeRange: string
): string => `
(1 - (
  sum by (operation) (sum_over_time(fault{environment="${escapePromQLLabel(environment)}",service="${escapePromQLLabel(serviceName)}",remoteService="",namespace="span_derived"}[${timeRange}]))
  /
  clamp_min(sum by (operation) (sum_over_time(request{environment="${escapePromQLLabel(environment)}",service="${escapePromQLLabel(serviceName)}",remoteService="",namespace="span_derived"}[${timeRange}])), 1)
)) * 100
`;

/**
 * CONSOLIDATED: Get all operations' latency percentiles (P50, P90, P99) for a service
 * Aggregates buckets with sum_over_time first, then computes histogram_quantile once per percentile.
 * Returns milliseconds. Results are labeled with a "percentile" label (p50, p90, p99).
 * @page Service Operations — Operations table P50/P90/P99 columns (via useOperationMetrics hook)
 */
export const getQueryAllOperationsLatencyPercentiles = (
  environment: string,
  serviceName: string,
  timeRange: string
): string => `
label_replace(
  histogram_quantile(0.50,
    sum by (operation, le) (
      sum_over_time(latency_seconds_bucket{environment="${escapePromQLLabel(environment)}",service="${escapePromQLLabel(serviceName)}",remoteService="",namespace="span_derived"}[${timeRange}])
    )
  ) * 1000,
  "percentile", "p50", "", ""
)
or
label_replace(
  histogram_quantile(0.90,
    sum by (operation, le) (
      sum_over_time(latency_seconds_bucket{environment="${escapePromQLLabel(environment)}",service="${escapePromQLLabel(serviceName)}",remoteService="",namespace="span_derived"}[${timeRange}])
    )
  ) * 1000,
  "percentile", "p90", "", ""
)
or
label_replace(
  histogram_quantile(0.99,
    sum by (operation, le) (
      sum_over_time(latency_seconds_bucket{environment="${escapePromQLLabel(environment)}",service="${escapePromQLLabel(serviceName)}",remoteService="",namespace="span_derived"}[${timeRange}])
    )
  ) * 1000,
  "percentile", "p99", "", ""
)
`;

/**
 * Operation Requests Over Time
 * For expandable row charts
 * @page Service Operations — Expandable row requests chart
 */
export const getQueryOperationRequestsOverTime = (
  environment: string,
  serviceName: string,
  operation: string,
  window?: string
): string =>
  window
    ? `sum(sum_over_time(request{environment="${escapePromQLLabel(environment)}",service="${escapePromQLLabel(serviceName)}",operation="${escapePromQLLabel(operation)}",remoteService="",namespace="span_derived"}[${window}]))`
    : `sum(request{environment="${escapePromQLLabel(environment)}",service="${escapePromQLLabel(serviceName)}",operation="${escapePromQLLabel(operation)}",remoteService="",namespace="span_derived"})`;

/**
 * COMBINED: Operation Faults and Errors Over Time
 * For expandable row charts
 * @page Service Operations — Expandable row faults/errors chart
 */
export const getQueryOperationFaultsAndErrorsOverTime = (
  environment: string,
  serviceName: string,
  operation: string
): string => `
label_replace(
  (
    sum(fault{environment="${escapePromQLLabel(environment)}",service="${escapePromQLLabel(serviceName)}",operation="${escapePromQLLabel(operation)}",remoteService="",namespace="span_derived"})
    /
    clamp_min(sum(request{environment="${escapePromQLLabel(environment)}",service="${escapePromQLLabel(serviceName)}",operation="${escapePromQLLabel(operation)}",remoteService="",namespace="span_derived"}), 1)
  ) * 100,
  "rate_type", "${SERIES_NAMES.fault}", "", ""
)
or
label_replace(
  (
    sum(error{environment="${escapePromQLLabel(environment)}",service="${escapePromQLLabel(serviceName)}",operation="${escapePromQLLabel(operation)}",remoteService="",namespace="span_derived"})
    /
    clamp_min(sum(request{environment="${escapePromQLLabel(environment)}",service="${escapePromQLLabel(serviceName)}",operation="${escapePromQLLabel(operation)}",remoteService="",namespace="span_derived"}), 1)
  ) * 100,
  "rate_type", "${SERIES_NAMES.error}", "", ""
)
`;

/**
 * COMBINED: Operation Latency Percentiles Over Time
 * For expandable row charts
 * Returns milliseconds
 * @page Service Operations — Expandable row latency chart
 */
export const getQueryOperationLatencyPercentilesOverTime = (
  environment: string,
  serviceName: string,
  operation: string
): string => `
label_replace(
  histogram_quantile(0.50,
    sum by (le) (
      latency_seconds_bucket{environment="${escapePromQLLabel(environment)}",service="${escapePromQLLabel(serviceName)}",operation="${escapePromQLLabel(operation)}",remoteService="",namespace="span_derived"}
    )
  ) * 1000,
  "percentile",
  "p50",
  "",
  ""
)
or
label_replace(
  histogram_quantile(0.90,
    sum by (le) (
      latency_seconds_bucket{environment="${escapePromQLLabel(environment)}",service="${escapePromQLLabel(serviceName)}",operation="${escapePromQLLabel(operation)}",remoteService="",namespace="span_derived"}
    )
  ) * 1000,
  "percentile",
  "p90",
  "",
  ""
)
or
label_replace(
  histogram_quantile(0.99,
    sum by (le) (
      latency_seconds_bucket{environment="${escapePromQLLabel(environment)}",service="${escapePromQLLabel(serviceName)}",operation="${escapePromQLLabel(operation)}",remoteService="",namespace="span_derived"}
    )
  ) * 1000,
  "percentile",
  "p99",
  "",
  ""
)
`;

// ============================================================================
// DEPENDENCY QUERIES (for Dependencies Tab)
// ============================================================================

/**
 * CONSOLIDATED: Get all dependencies' latency percentiles (P50, P90, P99) for a service
 * Aggregates buckets with sum_over_time first, then computes histogram_quantile once per percentile.
 * Returns milliseconds. Results are labeled with a "percentile" label (p50, p90, p99).
 * @page Service Dependencies — Dependencies table P50/P90/P99 columns (via useDependencyMetrics hook)
 */
export const getQueryAllDependenciesLatencyPercentiles = (
  environment: string,
  serviceName: string,
  timeRange: string
): string => `
label_replace(
  histogram_quantile(0.50,
    sum by (remoteService, operation, remoteOperation, le) (
      sum_over_time(latency_seconds_bucket{environment="${escapePromQLLabel(environment)}",service="${escapePromQLLabel(serviceName)}",namespace="span_derived",remoteService!=""}[${timeRange}])
    )
  ) * 1000,
  "percentile", "p50", "", ""
)
or
label_replace(
  histogram_quantile(0.90,
    sum by (remoteService, operation, remoteOperation, le) (
      sum_over_time(latency_seconds_bucket{environment="${escapePromQLLabel(environment)}",service="${escapePromQLLabel(serviceName)}",namespace="span_derived",remoteService!=""}[${timeRange}])
    )
  ) * 1000,
  "percentile", "p90", "", ""
)
or
label_replace(
  histogram_quantile(0.99,
    sum by (remoteService, operation, remoteOperation, le) (
      sum_over_time(latency_seconds_bucket{environment="${escapePromQLLabel(environment)}",service="${escapePromQLLabel(serviceName)}",namespace="span_derived",remoteService!=""}[${timeRange}])
    )
  ) * 1000,
  "percentile", "p99", "", ""
)
`;

/**
 * CONSOLIDATED: Get all dependencies' total request counts over time range
 * Uses sum_over_time for true total count
 * @page Service Dependencies — Dependencies table request count column (via useDependencyMetrics hook)
 */
export const getQueryAllDependenciesRequestCountTotal = (
  environment: string,
  serviceName: string,
  timeRange: string
): string => `
sum by (remoteService, remoteOperation) (
  sum_over_time(request{environment="${escapePromQLLabel(environment)}",service="${escapePromQLLabel(serviceName)}",remoteService!="",namespace="span_derived"}[${timeRange}])
)
`;

/**
 * CONSOLIDATED: Get all dependencies' error rate over time range
 * Uses sum_over_time for accurate total rate calculation
 * @page Service Dependencies — Dependencies table error rate column (via useDependencyMetrics hook)
 */
export const getQueryAllDependenciesErrorRateAvg = (
  environment: string,
  serviceName: string,
  timeRange: string
): string => `
(
  sum by (remoteService, remoteOperation) (sum_over_time(error{environment="${escapePromQLLabel(environment)}",service="${escapePromQLLabel(serviceName)}",remoteService!="",namespace="span_derived"}[${timeRange}]))
  /
  clamp_min(sum by (remoteService, remoteOperation) (sum_over_time(request{environment="${escapePromQLLabel(environment)}",service="${escapePromQLLabel(serviceName)}",remoteService!="",namespace="span_derived"}[${timeRange}])), 1)
) * 100
`;

/**
 * CONSOLIDATED: Get all dependencies' fault rate (5xx) over the time range — Σfault / Σrequest * 100.
 * @page Service Dependencies — Dependencies table fault rate column (via useDependencyMetrics hook)
 */
export const getQueryAllDependenciesFaultRateAvg = (
  environment: string,
  serviceName: string,
  timeRange: string
): string => `
(
  sum by (remoteService, remoteOperation) (sum_over_time(fault{environment="${escapePromQLLabel(environment)}",service="${escapePromQLLabel(serviceName)}",remoteService!="",namespace="span_derived"}[${timeRange}]))
  /
  clamp_min(sum by (remoteService, remoteOperation) (sum_over_time(request{environment="${escapePromQLLabel(environment)}",service="${escapePromQLLabel(serviceName)}",remoteService!="",namespace="span_derived"}[${timeRange}])), 1)
) * 100
`;

/**
 * CONSOLIDATED: Get all dependencies' availability over time range
 * Uses sum_over_time for accurate total rate calculation
 * @page Service Dependencies — Dependencies table availability column (via useDependencyMetrics hook)
 */
export const getQueryAllDependenciesAvailabilityAvg = (
  environment: string,
  serviceName: string,
  timeRange: string
): string => `
(1 - (
  sum by (remoteService, remoteOperation) (sum_over_time(fault{environment="${escapePromQLLabel(environment)}",service="${escapePromQLLabel(serviceName)}",remoteService!="",namespace="span_derived"}[${timeRange}]))
  /
  clamp_min(sum by (remoteService, remoteOperation) (sum_over_time(request{environment="${escapePromQLLabel(environment)}",service="${escapePromQLLabel(serviceName)}",remoteService!="",namespace="span_derived"}[${timeRange}])), 1)
)) * 100
`;

// ============================================================================
// APPLICATION-LEVEL QUERIES (aggregated across all services)
// ============================================================================

/**
 * Application-level total requests (aggregated across all services)
 * For Topology Map root node
 * @page App Map Node Flyout — Application root requests chart
 */
export const getQueryApplicationRequests = (): string => `
sum(request{remoteService="",namespace="span_derived"})
`;

/**
 * Application-level total faults (5xx) (aggregated across all services)
 * For Topology Map root node
 * @page App Map Node Flyout — Application root faults chart
 */
export const getQueryApplicationFaults = (): string => `
sum(fault{remoteService="",namespace="span_derived"})
`;

/**
 * Application-level total errors (4xx) (aggregated across all services)
 * For Topology Map root node
 * @page App Map Node Flyout — Application root errors chart
 */
export const getQueryApplicationErrors = (): string => `
sum(error{remoteService="",namespace="span_derived"})
`;

/**
 * Application-level combined latency percentiles (aggregated across all services)
 * Returns P99, P90, P50 in milliseconds
 * For Topology Map root node latency chart
 * @page App Map Node Flyout — Application root latency chart
 */
export const getQueryApplicationLatency = (): string => `
label_replace(
  histogram_quantile(0.99,
    sum by (le) (
      latency_seconds_bucket{remoteService="",namespace="span_derived"}
    )
  ) * 1000,
  "percentile", "p99", "", ""
)
or
label_replace(
  histogram_quantile(0.90,
    sum by (le) (
      latency_seconds_bucket{remoteService="",namespace="span_derived"}
    )
  ) * 1000,
  "percentile", "p90", "", ""
)
or
label_replace(
  histogram_quantile(0.50,
    sum by (le) (
      latency_seconds_bucket{remoteService="",namespace="span_derived"}
    )
  ) * 1000,
  "percentile", "p50", "", ""
)
`;

// ============================================================================
// EDGE METRICS QUERIES (for Edge Flyout)
// ============================================================================

/**
 * Options for edge queries.
 * `consumerEdge`: the edge runs broker -> consumer. Its series belong to the consumer
 * (`service=<consumer>, remoteService=<broker>`), so callers pass the consumer as `service`
 * and the broker as `remoteService`; producer series of that pair are excluded.
 * `producerEdge`: the edge runs producer -> broker, so consumer series of that pair (a service
 * that also consumes the destination it publishes to) are excluded.
 * Series from a data-prepper without the `spanKind` label still match.
 */
export interface EdgeQueryOptions {
  consumerEdge?: boolean;
  producerEdge?: boolean;
}

const edgeDirectionFilter = (options: EdgeQueryOptions): string =>
  options.consumerEdge
    ? ',spanKind!="PRODUCER"'
    : options.producerEdge
      ? ',spanKind!="CONSUMER"'
      : '';

/**
 * Get request count for a specific edge (service-to-service connection)
 * Uses sum_over_time to aggregate over the selected time range
 * @param service - Source service name
 * @param environment - Source environment
 * @param remoteService - Target service name
 * @param timeRange - Time range string (e.g., "3600s")
 * @page App Map Edge Flyout — Edge requests metric (via useSelectedEdgeMetrics hook)
 */
export const getQueryEdgeRequests = (
  service: string,
  environment: string,
  remoteService: string,
  timeRange: string,
  options: EdgeQueryOptions = {}
): string => `
sum(sum_over_time(request{namespace="span_derived",service="${escapePromQLLabel(service)}",environment="${escapePromQLLabel(environment)}",remoteService="${escapePromQLLabel(remoteService)}"${edgeDirectionFilter(options)}}[${timeRange}]))
`;

/**
 * Get P99 latency for a specific edge
 * Aggregates buckets with sum_over_time first, then computes histogram_quantile once.
 * Returns latency in milliseconds
 * @param service - Source service name
 * @param environment - Source environment
 * @param remoteService - Target service name
 * @param timeRange - Time range string (e.g., "3600s")
 * @page App Map Edge Flyout — Edge P99 latency metric (via useSelectedEdgeMetrics hook)
 */
export const getQueryEdgeLatencyP99 = (
  service: string,
  environment: string,
  remoteService: string,
  timeRange: string,
  options: EdgeQueryOptions = {}
): string => `
histogram_quantile(0.99,
  sum by (le) (
    sum_over_time(latency_seconds_bucket{namespace="span_derived",service="${escapePromQLLabel(service)}",environment="${escapePromQLLabel(environment)}",remoteService="${escapePromQLLabel(remoteService)}"${edgeDirectionFilter(options)}}[${timeRange}])
  )
) * 1000
`;

/**
 * Get fault count (5xx errors) for a specific edge
 * Uses sum_over_time to aggregate over the selected time range
 * @param service - Source service name
 * @param environment - Source environment
 * @param remoteService - Target service name
 * @param timeRange - Time range string (e.g., "3600s")
 * @page App Map Edge Flyout — Edge faults metric (via useSelectedEdgeMetrics hook)
 */
export const getQueryEdgeFaults = (
  service: string,
  environment: string,
  remoteService: string,
  timeRange: string,
  options: EdgeQueryOptions = {}
): string => `
sum(sum_over_time(fault{namespace="span_derived",service="${escapePromQLLabel(service)}",environment="${escapePromQLLabel(environment)}",remoteService="${escapePromQLLabel(remoteService)}"${edgeDirectionFilter(options)}}[${timeRange}]))
`;

/**
 * Get error count (4xx errors) for a specific edge
 * Uses sum_over_time to aggregate over the selected time range
 * @param service - Source service name
 * @param environment - Source environment
 * @param remoteService - Target service name
 * @param timeRange - Time range string (e.g., "3600s")
 * @page App Map Edge Flyout — Edge errors metric (via useSelectedEdgeMetrics hook)
 */
export const getQueryEdgeErrors = (
  service: string,
  environment: string,
  remoteService: string,
  timeRange: string,
  options: EdgeQueryOptions = {}
): string => `
sum(sum_over_time(error{namespace="span_derived",service="${escapePromQLLabel(service)}",environment="${escapePromQLLabel(environment)}",remoteService="${escapePromQLLabel(remoteService)}"${edgeDirectionFilter(options)}}[${timeRange}]))
`;

// ============================================================================
// DEPENDENCY CHART QUERIES
// ============================================================================

/**
 * Dependency Requests Over Time
 * For expandable row charts
 * @page Service Dependencies — Expandable row requests chart
 */
export const getQueryDependencyRequestsOverTime = (
  environment: string,
  serviceName: string,
  remoteService: string,
  remoteOperation: string,
  window?: string
): string =>
  window
    ? `sum(sum_over_time(request{environment="${escapePromQLLabel(environment)}",service="${escapePromQLLabel(serviceName)}",remoteService="${escapePromQLLabel(remoteService)}",remoteOperation="${escapePromQLLabel(remoteOperation)}",namespace="span_derived"}[${window}]))`
    : `sum(request{environment="${escapePromQLLabel(environment)}",service="${escapePromQLLabel(serviceName)}",remoteService="${escapePromQLLabel(remoteService)}",remoteOperation="${escapePromQLLabel(remoteOperation)}",namespace="span_derived"})`;

/**
 * Get faults and errors over time for a specific dependency
 * For expandable row charts
 * @page Service Dependencies — Expandable row faults/errors chart
 */
export const getQueryDependencyFaultsAndErrorsOverTime = (
  environment: string,
  serviceName: string,
  remoteService: string,
  remoteOperation: string
): string => `
label_replace(
  (
    sum(fault{environment="${escapePromQLLabel(environment)}",service="${escapePromQLLabel(serviceName)}",remoteService="${escapePromQLLabel(remoteService)}",remoteOperation="${escapePromQLLabel(remoteOperation)}",namespace="span_derived"})
    /
    clamp_min(sum(request{environment="${escapePromQLLabel(environment)}",service="${escapePromQLLabel(serviceName)}",remoteService="${escapePromQLLabel(remoteService)}",remoteOperation="${escapePromQLLabel(remoteOperation)}",namespace="span_derived"}), 1)
  ) * 100,
  "metric", "${SERIES_NAMES.fault}", "", ""
)
or
label_replace(
  (
    sum(error{environment="${escapePromQLLabel(environment)}",service="${escapePromQLLabel(serviceName)}",remoteService="${escapePromQLLabel(remoteService)}",remoteOperation="${escapePromQLLabel(remoteOperation)}",namespace="span_derived"})
    /
    clamp_min(sum(request{environment="${escapePromQLLabel(environment)}",service="${escapePromQLLabel(serviceName)}",remoteService="${escapePromQLLabel(remoteService)}",remoteOperation="${escapePromQLLabel(remoteOperation)}",namespace="span_derived"}), 1)
  ) * 100,
  "metric", "${SERIES_NAMES.error}", "", ""
)
`;

/**
 * Get latency percentiles over time for a specific dependency
 * For expandable row charts
 * @page Service Dependencies — Expandable row latency chart
 */
export const getQueryDependencyLatencyPercentilesOverTime = (
  environment: string,
  serviceName: string,
  remoteService: string,
  remoteOperation: string
): string => `
label_replace(
  histogram_quantile(0.50,
    sum by (le) (
      latency_seconds_bucket{environment="${escapePromQLLabel(environment)}",service="${escapePromQLLabel(serviceName)}",remoteService="${escapePromQLLabel(remoteService)}",remoteOperation="${escapePromQLLabel(remoteOperation)}",namespace="span_derived"}
    )
  ) * 1000,
  "metric", "p50", "", ""
)
or
label_replace(
  histogram_quantile(0.90,
    sum by (le) (
      latency_seconds_bucket{environment="${escapePromQLLabel(environment)}",service="${escapePromQLLabel(serviceName)}",remoteService="${escapePromQLLabel(remoteService)}",remoteOperation="${escapePromQLLabel(remoteOperation)}",namespace="span_derived"}
    )
  ) * 1000,
  "metric", "p90", "", ""
)
or
label_replace(
  histogram_quantile(0.99,
    sum by (le) (
      latency_seconds_bucket{environment="${escapePromQLLabel(environment)}",service="${escapePromQLLabel(serviceName)}",remoteService="${escapePromQLLabel(remoteService)}",remoteOperation="${escapePromQLLabel(remoteOperation)}",namespace="span_derived"}
    )
  ) * 1000,
  "metric", "p99", "", ""
)
`;

// ============================================================================
// SERVICE MAP NODE METRICS
// ============================================================================

/**
 * Service Map Node Throughput - aggregate requests by service
 * Uses sum_over_time to aggregate over the selected time range
 * @param serviceFilter - Service filter regex (e.g., service=~"svc1|svc2")
 * @param timeRange - Time range string (e.g., "3600s")
 * @page Topology Map — Node throughput metric (via useServiceMapMetrics hook)
 */
export const getQueryServiceMapThroughput = (serviceFilter: string, timeRange: string): string =>
  `
sum by (environment, service) (
  sum_over_time(request{${buildServicesNodeSelector(serviceFilter)}}[${timeRange}])
)
`.trim();

/**
 * Service Map Node Faults - aggregate faults by service
 * Uses sum_over_time to aggregate over the selected time range
 * @param serviceFilter - Service filter regex (e.g., service=~"svc1|svc2")
 * @param timeRange - Time range string (e.g., "3600s")
 * @page Topology Map — Node fault metric (via useServiceMapMetrics hook)
 */
export const getQueryServiceMapFaults = (serviceFilter: string, timeRange: string): string =>
  `
sum by (environment, service) (
  sum_over_time(fault{${buildServicesNodeSelector(serviceFilter)}}[${timeRange}])
)
`.trim();

/**
 * Service Map Node Errors - aggregate errors by service
 * Uses sum_over_time to aggregate over the selected time range
 * @param serviceFilter - Service filter regex (e.g., service=~"svc1|svc2")
 * @param timeRange - Time range string (e.g., "3600s")
 * @page Topology Map — Node error metric (via useServiceMapMetrics hook)
 */
export const getQueryServiceMapErrors = (serviceFilter: string, timeRange: string): string =>
  `
sum by (environment, service) (
  sum_over_time(error{${buildServicesNodeSelector(serviceFilter)}}[${timeRange}])
)
`.trim();

// ============================================================================
// DEPENDENCY-NODE METRICS (database / messaging / external targets)
// ----------------------------------------------------------------------------
// Dependency nodes have no SERVER-span metrics of their own; their RED lives in
// the CLIENT-span series of the callers, labeled remoteService/remoteEnvironment.
// These queries aggregate that client-side series by the target and relabel
// remoteService->service and remoteEnvironment->environment so the existing
// per-node extractor (matching service/environment) and the nodeId key
// `${name}::${environment}` resolve dependency nodes unchanged.
// ============================================================================

const relabelRemoteToService = (inner: string): string =>
  `
label_replace(
  label_replace(
    ${inner},
    "service", "$1", "remoteService", "(.*)"
  ),
  "environment", "$1", "remoteEnvironment", "(.*)"
)
`.trim();

/**
 * Selector for caller-derived dependency series aggregated by target. `remoteFilter` bounds the
 * targets (e.g. `remoteService=~"a|b"` for the visible page); by default every remote target.
 */
const serviceMapDependencySelector = (
  callsFilter: string,
  remoteFilter: string = 'remoteService!=""'
): string => `${remoteFilter},${callsFilter},namespace="span_derived"`;

const BY_TARGET = 'sum by (remoteEnvironment, remoteService)';

/**
 * Bounded target filter for the dependency queries: `remoteService=~"<names>"`, with each name
 * escaped for the regex and then for the PromQL string literal.
 */
export const dependencyNamesFilter = (names: string[]): string =>
  `remoteService=~"${names.map(escapePromQLRegex).join('|')}"`;

/**
 * Dependency-node throughput — client-side request count aggregated by target.
 * `remoteFilter` optionally bounds the targets (see dependencyNamesFilter).
 * @page Topology Map — dependency node/edge metric (via useServiceMapMetrics hook)
 */
export const getQueryServiceMapDependencyThroughput = (
  timeRange: string,
  remoteFilter?: string
): string =>
  relabelRemoteToService(
    withConsumerFallback(
      (f) =>
        `${BY_TARGET} (sum_over_time(request{${serviceMapDependencySelector(
          f,
          remoteFilter
        )}}[${timeRange}]))`
    )
  );

/**
 * Dependency-node faults — client-side fault count aggregated by target.
 * `remoteFilter` optionally bounds the targets (see dependencyNamesFilter).
 */
export const getQueryServiceMapDependencyFaults = (
  timeRange: string,
  remoteFilter?: string
): string =>
  relabelRemoteToService(
    withConsumerFallback(
      (f) =>
        `${BY_TARGET} (sum_over_time(fault{${serviceMapDependencySelector(
          f,
          remoteFilter
        )}}[${timeRange}]))`
    )
  );

/**
 * Dependency-node errors — client-side error count aggregated by target.
 * `remoteFilter` optionally bounds the targets (see dependencyNamesFilter).
 */
export const getQueryServiceMapDependencyErrors = (
  timeRange: string,
  remoteFilter?: string
): string =>
  relabelRemoteToService(
    withConsumerFallback(
      (f) =>
        `${BY_TARGET} (sum_over_time(error{${serviceMapDependencySelector(
          f,
          remoteFilter
        )}}[${timeRange}]))`
    )
  );

/**
 * Dependency-node fault rate (%) over the range (5xx), aggregated by target and relabeled to
 * service/environment for the catalog's per-node extractor. Σfault / Σrequest * 100.
 */
export const getQueryServiceMapDependencyFaultRateTotal = (
  timeRange: string,
  remoteFilter?: string
): string =>
  relabelRemoteToService(
    withConsumerFallback((f) => {
      const sel = serviceMapDependencySelector(f, remoteFilter);
      return `${BY_TARGET} (sum_over_time(fault{${sel}}[${timeRange}]))
    /
    clamp_min(${BY_TARGET} (sum_over_time(request{${sel}}[${timeRange}])), 1)
    * 100`;
    })
  );

/**
 * Dependency-node latency percentile (milliseconds) over the range, aggregated by
 * target and relabeled to service/environment for the catalog's per-node extractor.
 */
export const getQueryServiceMapDependencyLatencyInstant = (
  percentile: number,
  timeRange: string,
  remoteFilter?: string
): string =>
  relabelRemoteToService(
    withConsumerFallback(
      (f) => `histogram_quantile(${percentile},
      sum by (remoteEnvironment, remoteService, le) (
        sum_over_time(latency_seconds_bucket{${serviceMapDependencySelector(
          f,
          remoteFilter
        )}}[${timeRange}])
      )
    ) * 1000`
    )
  );

// ----------------------------------------------------------------------------
// Dependency-node SPARKLINES (per-step range). Mirror the service sparkline
// builders but aggregate the callers' CLIENT-span series by the target
// (remoteEnvironment/remoteService) and relabel to environment/service so the
// per-node extractor and nodeId key resolve dependency nodes unchanged.
// `remoteFilter` bounds them to the visible page's dependencies (see
// dependencyNamesFilter), as the service batch is bounded by `service=~`.
// ----------------------------------------------------------------------------

/**
 * Dependency-node throughput over time (sparkline) — client-side request count
 * aggregated by target.
 * @page Services Home — dependency-row Throughput sparkline
 */
export const getQueryServiceMapDependencyThroughputRange = (remoteFilter?: string): string =>
  relabelRemoteToService(
    withConsumerFallback(
      (f) => `${BY_TARGET} (request{${serviceMapDependencySelector(f, remoteFilter)}})`
    )
  );

/**
 * Dependency-node fault rate over time (sparkline, 5xx) — fault / request * 100, aggregated by
 * target.
 * @page Services Home — dependency-row Fault rate sparkline
 */
export const getQueryServiceMapDependencyFaultRateRange = (remoteFilter?: string): string =>
  relabelRemoteToService(
    withConsumerFallback((f) => {
      const sel = serviceMapDependencySelector(f, remoteFilter);
      return `${BY_TARGET} (fault{${sel}})
    /
    clamp_min(${BY_TARGET} (request{${sel}}), 1)
    * 100`;
    })
  );

/**
 * Dependency-node latency percentile over time (sparkline, milliseconds),
 * aggregated by target.
 * @page Services Home — dependency-row Latency sparkline
 */
export const getQueryServiceMapDependencyLatencyRange = (
  percentile: number,
  remoteFilter?: string
): string =>
  relabelRemoteToService(
    withConsumerFallback(
      (f) => `histogram_quantile(${percentile},
      sum by (remoteEnvironment, remoteService, le) (
        latency_seconds_bucket{${serviceMapDependencySelector(f, remoteFilter)}}
      )
    ) * 1000`
    )
  );

// ============================================================================
// GROUP METRICS (for Topology Map Group By feature)
// ============================================================================

/**
 * Map group totals: request / fault / error counts over the range for every group at once,
 * `sum by (<label>)` (or one total with no label), from SERVER-span series. One series per
 * group, so the grouped map's cards need three small queries instead of per-node metrics for
 * every service in the workspace.
 * @param metric - `request`, `fault` or `error`
 * @param groupLabel - Prometheus label to group by (e.g. `environment`), or null for one total
 * @page Topology Map — Application / group node totals (via useMapGroupTotals hook)
 */
export const getQueryMapGroupTotals = (
  metric: 'request' | 'fault' | 'error',
  groupLabel: string | null,
  timeRange: string
): string =>
  `${groupLabel ? `sum by (${groupLabel})` : 'sum'} (sum_over_time(${metric}{${buildServicesNodeSelector(
    ''
  )}}[${timeRange}]))`;

/**
 * Group aggregated throughput
 * Aggregates requests across all services with the specified label filter
 * @param labelFilter - Label filter (e.g., telemetry_sdk_language="cpp",namespace="span_derived")
 * @param timeRange - Time range string (e.g., "3600s")
 * @page Topology Map — Group node throughput (via useGroupMetrics hook)
 */
export const getQueryGroupThroughput = (labelFilter: string, timeRange: string): string =>
  `
sum(sum_over_time(request{${labelFilter}}[${timeRange}]))
`.trim();

/**
 * Group aggregated faults
 * Aggregates faults across all services with the specified label filter
 * @param labelFilter - Label filter (e.g., telemetry_sdk_language="cpp",namespace="span_derived")
 * @param timeRange - Time range string (e.g., "3600s")
 * @page Topology Map — Group node faults (via useGroupMetrics hook)
 */
export const getQueryGroupFaults = (labelFilter: string, timeRange: string): string =>
  `
sum(sum_over_time(fault{${labelFilter}}[${timeRange}]))
`.trim();

/**
 * Group aggregated errors
 * Aggregates errors across all services with the specified label filter
 * @param labelFilter - Label filter (e.g., telemetry_sdk_language="cpp",namespace="span_derived")
 * @param timeRange - Time range string (e.g., "3600s")
 * @page Topology Map — Group node errors (via useGroupMetrics hook)
 */
export const getQueryGroupErrors = (labelFilter: string, timeRange: string): string =>
  `
sum(sum_over_time(error{${labelFilter}}[${timeRange}]))
`.trim();

/**
 * Group latency percentile
 * Calculates latency percentile aggregated across all services with the specified label filter
 * @param labelFilter - Label filter (e.g., telemetry_sdk_language="cpp",namespace="span_derived")
 * @param percentile - Percentile value (0.50, 0.90, 0.99)
 * @param timeRange - Time range string (e.g., "3600s")
 * @returns Latency in milliseconds
 * @page Topology Map — Group node latency (via useGroupMetrics hook)
 */
export const getQueryGroupLatencyPercentile = (
  labelFilter: string,
  percentile: number,
  timeRange: string
): string =>
  `
histogram_quantile(${percentile}, sum by (le) (sum_over_time(latency_seconds_bucket{${labelFilter}}[${timeRange}]))) * 1000
`.trim();
