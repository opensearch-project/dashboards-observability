/*
 * Copyright OpenSearch Contributors
 * SPDX-License-Identifier: Apache-2.0
 */

import type {
  PrometheusSli,
  SingleSli,
  SloCreateInput,
} from '../../../../../../common/slo/slo_types';
import type { PromRule, PromRuleGroup } from '../../../../../../common/types/alerting';
import {
  generateSuggestionsForServices,
  generateSuggestionsFromServices,
  generateSuggestionsWithSkips,
  latencyThresholdIssue,
  metricsToProbe,
} from '../suggest_engine';
import type { Suggestion } from '../suggest_engine';
import type { HistogramShape } from '../histogram_shape';
import { MAX_BUCKET_BOUNDS } from '../../../../../../common/slo/slo_types';
import { buildSliEventQueries } from '../../../../../../common/slo/slo_promql_generator';

function getPromSli(
  sli: SingleSli | { type: string; definition?: { backend: string } }
): PrometheusSli {
  if (
    'type' in sli &&
    sli.type === 'single' &&
    'definition' in sli &&
    sli.definition &&
    sli.definition.backend === 'prometheus'
  ) {
    return sli.definition as PrometheusSli;
  }
  throw new Error(`expected single + prometheus SLI, got ${JSON.stringify(sli)}`);
}

function getSpec(input: SloCreateInput) {
  return input.spec;
}

function makeRecordingRule(
  name: string,
  query: string,
  labels: Record<string, string> = {}
): PromRule {
  return { type: 'recording', name, query, labels, health: 'ok' };
}

function makeGroup(name: string, rules: PromRule[]): PromRuleGroup {
  return { name, file: 'slo-generated.yaml', interval: 60, rules };
}

describe('generateSuggestionsFromServices (back-compat alias)', () => {
  // The page's original call shape — only datasourceId + services. No OTel
  // metadata, so no OTel detectors fire.
  it('emits two drafts per service (availability + latency) with the expected keys', () => {
    const out = generateSuggestionsFromServices({
      datasourceId: 'ds-2',
      services: [
        { serviceName: 'checkout', environment: 'generic:default' },
        { serviceName: 'cart' },
      ],
    });
    expect(out).toHaveLength(4);
    expect(out.map((s) => s.key).sort()).toEqual([
      'apm-avail:cart',
      'apm-avail:checkout',
      'apm-lat:cart',
      'apm-lat:checkout',
    ]);
  });

  it('returns an empty list when there are no services', () => {
    expect(generateSuggestionsFromServices({ datasourceId: 'ds-2', services: [] })).toEqual([]);
  });

  it('skips entries with an empty serviceName', () => {
    const out = generateSuggestionsFromServices({
      datasourceId: 'ds-2',
      services: [{ serviceName: '' }, { serviceName: 'checkout' }],
    });
    expect(out).toHaveLength(2);
    expect(out.every((s) => s.input.spec.service === 'checkout')).toBe(true);
  });

  it('builds custom-PromQL SLIs with the service scoped to span-derived (server-side) metrics', () => {
    const [avail, latency] = generateSuggestionsFromServices({
      datasourceId: 'ds-2',
      services: [{ serviceName: 'checkout' }],
    });

    const availDef = getPromSli(avail.input.spec.sli);
    expect(availDef.type).toBe('custom');
    const availExpr =
      availDef.customExpr?.mode === 'events'
        ? availDef.customExpr
        : (undefined as never as { goodQuery: string; totalQuery: string });
    expect(availExpr.goodQuery).toContain('request{service="checkout"');
    expect(availExpr.goodQuery).toContain('fault{service="checkout"');
    expect(availExpr.goodQuery).toContain('remoteService=""');
    expect(availExpr.goodQuery).toContain('namespace="span_derived"');
    // Per-interval gauges: summed over each recording window, fault guarded.
    expect(availExpr.goodQuery).toContain('sum(sum_over_time(request{');
    expect(availExpr.goodQuery).toContain('[{{.window}}])) or vector(0))');
    expect(availExpr.totalQuery).toMatch(
      /^sum\(sum_over_time\(request\{.*\}\[\{\{\.window\}\}\]\)\)$/
    );

    // Latency draft uses the native latency_threshold SLI type; its
    // namespace="span_derived" dimension makes the generator treat the
    // histogram as delta (non-cumulative buckets summed over the window).
    const latDef = getPromSli(latency.input.spec.sli);
    expect(latDef.type).toBe('latency_threshold');
    expect(latDef.metric).toBe('latency_seconds_bucket');
    expect(latDef.latencyThresholdUnit).toBe('seconds');
    expect(latency.input.spec.objectives[0].latencyThreshold).toBe(0.5);
    expect(latency.input.spec.objectives[0].target).toBe(0.95);
    const dimsByName = Object.fromEntries(
      (latency.input.spec.sli.type === 'single' ? latency.input.spec.sli.dimensions : []).map(
        (d) => [d.name, d.value]
      )
    );
    expect(dimsByName.service).toBe('checkout');
    expect(dimsByName.namespace).toBe('span_derived');
    // remoteService="" scopes to server-side spans (Data Prepper convention).
    expect(dimsByName.remoteService).toBe('');
  });

  it('escapes the service name in the generated PromQL selectors', () => {
    const [avail] = generateSuggestionsFromServices({
      datasourceId: 'ds-2',
      services: [{ serviceName: 'we"ird\\svc' }],
    });
    const def = getPromSli(avail.input.spec.sli);
    const expr =
      def.customExpr?.mode === 'events'
        ? def.customExpr
        : (undefined as never as { goodQuery: string; totalQuery: string });
    expect(expr.totalQuery).toContain('service="we\\"ird\\\\svc"');
    expect(expr.goodQuery).toContain('service="we\\"ird\\\\svc"');
    // The raw name is still what `detected` reports.
    expect(avail.detected.service).toBe('we"ird\\svc');
  });

  it('propagates environment into the `detected` map when present', () => {
    const [avail] = generateSuggestionsFromServices({
      datasourceId: 'ds-2',
      services: [{ serviceName: 'checkout', environment: 'generic:default' }],
    });
    expect(avail.detected).toEqual({ service: 'checkout', environment: 'generic:default' });
  });

  it('omits environment from `detected` when the service has no environment', () => {
    const [avail] = generateSuggestionsFromServices({
      datasourceId: 'ds-2',
      services: [{ serviceName: 'checkout' }],
    });
    expect(avail.detected).toEqual({ service: 'checkout' });
  });

  it('defaults targets to 99% availability and 95% latency', () => {
    const [avail, latency] = generateSuggestionsFromServices({
      datasourceId: 'ds-2',
      services: [{ serviceName: 'checkout' }],
    });
    expect(avail.input.spec.objectives[0].target).toBeCloseTo(0.99, 5);
    expect(latency.input.spec.objectives[0].target).toBeCloseTo(0.95, 5);
  });
});

describe('generateSuggestionsForServices — OTel HTTP detector', () => {
  it('emits HTTP availability + latency drafts when the service_name label matches', () => {
    const out = generateSuggestionsForServices({
      datasourceId: 'ds-2',
      services: [{ serviceName: 'checkout' }],
      metricNames: [
        'http_server_request_duration_seconds_count',
        'http_server_request_duration_seconds_bucket',
      ],
      labelValuesByMetric: {
        http_server_request_duration_seconds_count: { service_name: ['checkout', 'cart'] },
        http_server_request_duration_seconds_bucket: { service_name: ['checkout', 'cart'] },
      },
    });
    const keys = out.map((s) => s.key).sort();
    expect(keys).toEqual([
      'apm-avail:checkout',
      'apm-lat:checkout',
      'http-avail:checkout',
      'http-lat:checkout',
    ]);

    const httpAvail = out.find((s) => s.key === 'http-avail:checkout')!;
    expect(httpAvail.kindId).toBe('http-availability');
    const httpAvailSli = getPromSli(httpAvail.input.spec.sli);
    expect(httpAvailSli.metric).toBe('http_server_request_duration_seconds_count');
    expect(httpAvailSli.goodEventsFilter).toContain('http_response_status_code');
    // Dimension should prefer service_name.
    expect(getSpec(httpAvail.input).sli).toMatchObject({
      dimensions: [{ name: 'service_name', value: 'checkout' }],
    });
  });

  it('falls back to the job label when service_name is not in the metric labels', () => {
    const out = generateSuggestionsForServices({
      datasourceId: 'ds-2',
      services: [{ serviceName: 'flagd' }],
      metricNames: ['http_server_request_duration_seconds_count'],
      labelValuesByMetric: {
        http_server_request_duration_seconds_count: {
          job: ['opentelemetry-demo/flagd', 'opentelemetry-demo/other'],
        },
      },
    });
    const httpAvail = out.find((s) => s.kindId === 'http-availability');
    expect(httpAvail).toBeDefined();
    expect(getSpec(httpAvail!.input).sli).toMatchObject({
      dimensions: [{ name: 'job', value: 'opentelemetry-demo/flagd' }],
    });
  });

  it('skips services that do not appear in the metric labels', () => {
    const out = generateSuggestionsForServices({
      datasourceId: 'ds-2',
      services: [{ serviceName: 'unused-service' }],
      metricNames: ['http_server_request_duration_seconds_count'],
      labelValuesByMetric: {
        http_server_request_duration_seconds_count: { service_name: ['checkout'] },
      },
    });
    // Still gets APM drafts, but no http drafts.
    expect(out.some((s) => s.kindId === 'http-availability')).toBe(false);
    expect(out.some((s) => s.kindId === 'apm-availability')).toBe(true);
  });

  it('no-ops when the HTTP metric family is absent', () => {
    const out = generateSuggestionsForServices({
      datasourceId: 'ds-2',
      services: [{ serviceName: 'checkout' }],
      metricNames: ['some_unrelated_metric'],
    });
    expect(out.some((s) => s.kindId === 'http-availability')).toBe(false);
    expect(out.some((s) => s.kindId === 'http-latency')).toBe(false);
  });
});

describe('generateSuggestionsForServices — OTel RPC detector', () => {
  it('emits RPC drafts only for services present in the rpc_service label', () => {
    const out = generateSuggestionsForServices({
      datasourceId: 'ds-2',
      services: [{ serviceName: 'checkout' }, { serviceName: 'cart' }],
      metricNames: ['rpc_server_duration_seconds_count', 'rpc_server_duration_seconds_bucket'],
      labelValuesByMetric: {
        rpc_server_duration_seconds_count: { rpc_service: ['checkout'] },
        rpc_server_duration_seconds_bucket: { rpc_service: ['checkout'] },
      },
    });
    const rpcKeys = out
      .filter((s) => s.kindId === 'rpc-availability' || s.kindId === 'rpc-latency')
      .map((s) => s.key)
      .sort();
    expect(rpcKeys).toEqual(['rpc-avail:checkout', 'rpc-lat:checkout']);

    const avail = out.find((s) => s.key === 'rpc-avail:checkout')!;
    const availSli = getPromSli(avail.input.spec.sli);
    expect(availSli.metric).toBe('rpc_server_duration_seconds_count');
    expect(availSli.goodEventsFilter).toContain('rpc_grpc_status_code');
  });
});

describe('generateSuggestionsForServices — OTel DB, messaging, GenAI detectors', () => {
  it('emits DB latency drafts keyed off the bucket metric', () => {
    const out = generateSuggestionsForServices({
      datasourceId: 'ds-2',
      services: [{ serviceName: 'checkout' }],
      metricNames: ['db_client_operation_duration_seconds_bucket'],
      labelValuesByMetric: {
        db_client_operation_duration_seconds_bucket: { service_name: ['checkout'] },
      },
    });
    const db = out.find((s) => s.kindId === 'db-latency');
    expect(db).toBeDefined();
    const sli = getPromSli(db!.input.spec.sli);
    expect(sli.metric).toBe('db_client_operation_duration_seconds_bucket');
    expect(db!.input.spec.objectives[0].latencyThreshold).toBeCloseTo(0.1, 5);
  });

  it('emits messaging latency drafts keyed off the bucket metric', () => {
    const out = generateSuggestionsForServices({
      datasourceId: 'ds-2',
      services: [{ serviceName: 'checkout' }],
      metricNames: ['messaging_process_duration_seconds_bucket'],
      labelValuesByMetric: {
        messaging_process_duration_seconds_bucket: { service_name: ['checkout'] },
      },
    });
    const msg = out.find((s) => s.kindId === 'messaging-latency');
    expect(msg).toBeDefined();
    expect(msg!.input.spec.objectives[0].latencyThreshold).toBeCloseTo(1, 5);
  });

  it('emits GenAI availability drafts keyed off the count metric', () => {
    const out = generateSuggestionsForServices({
      datasourceId: 'ds-2',
      services: [{ serviceName: 'llm-proxy' }],
      metricNames: ['gen_ai_client_operation_duration_seconds_count'],
      labelValuesByMetric: {
        gen_ai_client_operation_duration_seconds_count: { service_name: ['llm-proxy'] },
      },
    });
    const genai = out.find((s) => s.kindId === 'genai-availability');
    expect(genai).toBeDefined();
    expect(getPromSli(genai!.input.spec.sli).goodEventsFilter).toBe('error_type=""');
  });
});

describe('generateSuggestionsForServices — APM + OTel coexistence', () => {
  it('returns APM and OTel drafts side by side without deduping', () => {
    const out = generateSuggestionsForServices({
      datasourceId: 'ds-2',
      services: [{ serviceName: 'checkout' }],
      metricNames: [
        'http_server_request_duration_seconds_count',
        'http_server_request_duration_seconds_bucket',
      ],
      labelValuesByMetric: {
        http_server_request_duration_seconds_count: { service_name: ['checkout'] },
        http_server_request_duration_seconds_bucket: { service_name: ['checkout'] },
      },
    });
    expect(out.map((s) => s.kindId).sort()).toEqual([
      'apm-availability',
      'apm-latency',
      'http-availability',
      'http-latency',
    ]);
  });
});

describe('generateSuggestionsForServices — existing-rule reuse (category 1)', () => {
  it('flags drafts covered by a recording rule with matching slo_service label', () => {
    const existingRuleGroups: PromRuleGroup[] = [
      makeGroup('slo-checkout-availability', [
        makeRecordingRule(
          'slo:sli_error:ratio_rate_5m:checkout_availability',
          'sum(rate(http_server_request_duration_seconds_count{service_name="checkout"}[5m]))',
          { slo_id: 'slo-abc', slo_service: 'checkout' }
        ),
      ]),
    ];
    const out = generateSuggestionsForServices({
      datasourceId: 'ds-2',
      services: [{ serviceName: 'checkout' }],
      metricNames: ['http_server_request_duration_seconds_count'],
      labelValuesByMetric: {
        http_server_request_duration_seconds_count: { service_name: ['checkout'] },
      },
      existingRuleGroups,
    });

    const httpAvail = out.find((s) => s.key === 'http-avail:checkout')!;
    expect(httpAvail.existingRuleMatch).toEqual({
      groupName: 'slo-checkout-availability',
      ruleName: 'slo:sli_error:ratio_rate_5m:checkout_availability',
      sloId: 'slo-abc',
    });
  });

  it('does not flag drafts for services the existing rule does not cover', () => {
    const existingRuleGroups: PromRuleGroup[] = [
      makeGroup('other', [
        makeRecordingRule(
          'slo:sli_error:ratio_rate_5m:cart_availability',
          'sum(rate(http_server_request_duration_seconds_count{service_name="cart"}[5m]))',
          { slo_id: 'slo-xyz', slo_service: 'cart' }
        ),
      ]),
    ];
    const out = generateSuggestionsForServices({
      datasourceId: 'ds-2',
      services: [{ serviceName: 'checkout' }, { serviceName: 'cart' }],
      metricNames: ['http_server_request_duration_seconds_count'],
      labelValuesByMetric: {
        http_server_request_duration_seconds_count: { service_name: ['checkout', 'cart'] },
      },
      existingRuleGroups,
    });
    expect(out.find((s) => s.key === 'http-avail:cart')?.existingRuleMatch).toBeTruthy();
    expect(out.find((s) => s.key === 'http-avail:checkout')?.existingRuleMatch).toBeUndefined();
  });

  it('flags drafts using expression-based service extraction when labels are missing', () => {
    // A user-authored rule without slo_service — fallback regex picks up the
    // service="checkout" selector inside the PromQL. The rule computes an APM
    // availability signal (request + fault), so only apm-availability is flagged.
    const existingRuleGroups: PromRuleGroup[] = [
      makeGroup('hand-authored', [
        makeRecordingRule(
          'checkout:availability:ratio_rate_5m',
          '(sum(rate(request{service="checkout"}[5m])) - sum(rate(fault{service="checkout"}[5m]))) / sum(rate(request{service="checkout"}[5m]))'
        ),
      ]),
    ];
    const out = generateSuggestionsForServices({
      datasourceId: 'ds-2',
      services: [{ serviceName: 'checkout' }],
      existingRuleGroups,
    });
    expect(out.find((s) => s.key === 'apm-avail:checkout')?.existingRuleMatch).toBeTruthy();
    // APM latency uses latency_seconds_bucket, which the rule doesn't reference,
    // so it stays uncovered.
    expect(out.find((s) => s.key === 'apm-lat:checkout')?.existingRuleMatch).toBeUndefined();
  });

  it('distinguishes HTTP latency vs HTTP availability rules by their metric family', () => {
    const existingRuleGroups: PromRuleGroup[] = [
      makeGroup('latency-rules', [
        makeRecordingRule(
          'checkout:http_latency:p95',
          'histogram_quantile(0.95, sum by (le)(rate(http_server_request_duration_seconds_bucket{service_name="checkout"}[5m])))'
        ),
      ]),
    ];
    const out = generateSuggestionsForServices({
      datasourceId: 'ds-2',
      services: [{ serviceName: 'checkout' }],
      metricNames: [
        'http_server_request_duration_seconds_count',
        'http_server_request_duration_seconds_bucket',
      ],
      labelValuesByMetric: {
        http_server_request_duration_seconds_count: { service_name: ['checkout'] },
        http_server_request_duration_seconds_bucket: { service_name: ['checkout'] },
      },
      existingRuleGroups,
    });
    // Only http-latency should be marked covered; availability uses _count and
    // the existing rule only references _bucket.
    expect(out.find((s) => s.key === 'http-lat:checkout')?.existingRuleMatch).toBeTruthy();
    expect(out.find((s) => s.key === 'http-avail:checkout')?.existingRuleMatch).toBeUndefined();
  });

  it('ignores alerting rules — only recording rules count as reuse candidates', () => {
    const alertingRule: PromRule = {
      type: 'alerting',
      name: 'CheckoutErrorBudgetBurnFast',
      query: 'slo:sli_error:ratio_rate_5m{slo_service="checkout"} > 0.1',
      labels: { slo_service: 'checkout' },
      annotations: {},
      alerts: [],
      health: 'ok',
      state: 'inactive',
    } as PromRule;
    const existingRuleGroups: PromRuleGroup[] = [makeGroup('alerts', [alertingRule])];
    const out = generateSuggestionsForServices({
      datasourceId: 'ds-2',
      services: [{ serviceName: 'checkout' }],
      existingRuleGroups,
    });
    expect(out.find((s) => s.key === 'apm-avail:checkout')?.existingRuleMatch).toBeUndefined();
  });
});

describe('metricsToProbe', () => {
  it('returns no probes when none of the expected metric families are present', () => {
    expect(metricsToProbe(['unrelated_metric'])).toEqual([]);
  });

  it('emits probe entries for every OTel family actually present', () => {
    const probes = metricsToProbe([
      'http_server_request_duration_seconds_count',
      'rpc_server_duration_seconds_bucket',
      'db_client_operation_duration_seconds_bucket',
    ]);
    const metrics = probes.map((p) => p.metric).sort();
    expect(metrics).toEqual([
      'db_client_operation_duration_seconds_bucket',
      'http_server_request_duration_seconds_count',
      'rpc_server_duration_seconds_bucket',
    ]);
  });
});

describe('generateSuggestionsForServices — empty latency histograms', () => {
  const bucket = 'http_server_request_duration_seconds_bucket';
  const count = 'http_server_request_duration_seconds_count';
  const base = {
    datasourceId: 'prom-1',
    services: [{ serviceName: 'flagd' }, { serviceName: 'cart' }],
    metricNames: [bucket, count],
    labelValuesByMetric: {
      [bucket]: { service_name: ['flagd', 'cart'] },
      [count]: { service_name: ['flagd', 'cart'] },
    },
  };
  const keys = (s: ReturnType<typeof generateSuggestionsForServices>) => s.map((x) => x.key);

  it('skips HTTP latency drafts for services whose buckets recorded nothing', () => {
    const out = generateSuggestionsForServices({
      ...base,
      emptyHistograms: [{ metric: bucket, label: 'service_name', value: 'flagd' }],
    });
    expect(keys(out)).not.toContain('http-lat:flagd');
    expect(keys(out)).toContain('http-lat:cart');
    // Availability (from _count) and span-derived drafts are unaffected.
    expect(keys(out)).toContain('http-avail:flagd');
    expect(keys(out)).toContain('apm-lat:flagd');
  });

  it('keeps every draft when the probe found nothing', () => {
    expect(keys(generateSuggestionsForServices(base))).toContain('http-lat:flagd');
  });
});

describe('generateSuggestionsWithSkips — histogram bucket shapes', () => {
  const bucket = 'http_server_request_duration_seconds_bucket';
  const count = 'http_server_request_duration_seconds_count';
  const OTEL_MS_BOUNDS = [0, 5, 10, 25, 50, 75, 100, 250, 500, 750, 1000, 2500, 5000, 7500, 10000];
  const base = {
    datasourceId: 'prom-1',
    services: [{ serviceName: 'flagd' }, { serviceName: 'cart' }],
    metricNames: [bucket, count],
    labelValuesByMetric: {
      [bucket]: { service_name: ['flagd', 'cart'] },
      [count]: { service_name: ['flagd', 'cart'] },
    },
  };
  const shape = (value: string, extra: Partial<HistogramShape>): HistogramShape => ({
    metric: bucket,
    label: 'service_name',
    value,
    layout: 'cumulative',
    bounds: [0.1, 0.5, 1],
    unit: 'seconds',
    ...extra,
  });
  const draft = (out: ReturnType<typeof generateSuggestionsWithSkips>, key: string) =>
    out.suggestions.find((s) => s.key === key);

  it('skips a latency draft whose seconds bounds are too coarse, with a reason', () => {
    // The flagd shape: per-range, seconds, bounds 0, 5, 10 … — nothing under
    // 500 ms except the 0 bound.
    const out = generateSuggestionsWithSkips({
      ...base,
      histogramShapes: [
        shape('flagd', { layout: 'per_range', bounds: OTEL_MS_BOUNDS, unit: 'seconds' }),
      ],
    });
    expect(draft(out, 'http-lat:flagd')).toBeUndefined();
    expect(draft(out, 'http-avail:flagd')).toBeDefined();
    expect(out.skipped).toEqual([
      expect.objectContaining({
        key: 'http-lat:flagd',
        name: 'flagd — HTTP latency p95 < 500 ms',
        reason: expect.stringContaining("can't measure 500 ms"),
      }),
    ]);
    expect(out.skipped[0].reason).toContain('0, 5, 10 … 10000 s');
  });

  it('skips a per-range draft with more bounds than an SLI can carry', () => {
    const manyBounds = Array.from({ length: MAX_BUCKET_BOUNDS + 1 }, (_, i) => i * 10);
    const out = generateSuggestionsWithSkips({
      ...base,
      histogramShapes: [
        shape('flagd', { layout: 'per_range', bounds: manyBounds, unit: 'milliseconds' }),
      ],
    });
    expect(draft(out, 'http-lat:flagd')).toBeUndefined();
    expect(out.skipped).toEqual([
      expect.objectContaining({
        key: 'http-lat:flagd',
        reason: expect.stringContaining(`has ${MAX_BUCKET_BOUNDS + 1} bucket bounds`),
      }),
    ]);
    // At the limit it's still suggested, carrying every bound.
    const atLimit = generateSuggestionsWithSkips({
      ...base,
      histogramShapes: [
        shape('flagd', {
          layout: 'per_range',
          bounds: manyBounds.slice(0, MAX_BUCKET_BOUNDS),
          unit: 'milliseconds',
        }),
      ],
    });
    expect(
      getPromSli(getSpec(draft(atLimit, 'http-lat:flagd')!.input).sli).bucketBounds
    ).toHaveLength(MAX_BUCKET_BOUNDS);
  });

  it('builds a per-range draft when a bound at or under the threshold exists', () => {
    const out = generateSuggestionsWithSkips({
      ...base,
      histogramShapes: [
        shape('flagd', { layout: 'per_range', bounds: OTEL_MS_BOUNDS, unit: 'milliseconds' }),
      ],
    });
    const def = getPromSli(getSpec(draft(out, 'http-lat:flagd')!.input).sli);
    expect(def).toMatchObject({
      bucketLayout: 'per_range',
      bucketBounds: OTEL_MS_BOUNDS,
      bucketUnit: 'milliseconds',
    });
    expect(out.skipped).toEqual([]);
  });

  it('leaves a cumulative draft byte-identical when the threshold bucket exists', () => {
    const plain = generateSuggestionsForServices(base);
    const out = generateSuggestionsWithSkips({ ...base, histogramShapes: [shape('cart', {})] });
    // The create payload is unchanged; the draft only gains the probed shape.
    expect(draft(out, 'http-lat:cart')?.input).toEqual(
      plain.find((s) => s.key === 'http-lat:cart')?.input
    );
    expect(draft(out, 'http-lat:cart')?.histogramShape?.layout).toBe('cumulative');
  });

  it('pins bucketUnit on a cumulative millisecond draft so its threshold reads the ms bucket only', () => {
    const msBase = {
      ...base,
      services: [{ serviceName: 'cart' }],
    };
    const out = generateSuggestionsWithSkips({
      ...msBase,
      histogramShapes: [shape('cart', { bounds: OTEL_MS_BOUNDS, unit: 'milliseconds' })],
    });
    const d = draft(out, 'http-lat:cart')!;
    const def = getPromSli(getSpec(d.input).sli);
    expect(def.bucketUnit).toBe('milliseconds');
    // At 5 s, the good side must select le="5000" only — never le="5" (5 ms).
    const spec = getSpec(d.input);
    const q = buildSliEventQueries(
      spec.sli as SingleSli,
      { ...spec.objectives[0], latencyThreshold: 5 },
      '5m'
    ) as { good: string };
    expect(q.good).not.toContain(' or ');
    const re = new RegExp(`^(?:${q.good.match(/le=~"([^"]*)"/)![1].replace(/\\\\/g, '\\')})$`);
    expect(re.test('5000')).toBe(true);
    expect(re.test('5')).toBe(false);
  });

  it('leaves a cumulative seconds draft without bucketUnit (unchanged fingerprint)', () => {
    const out = generateSuggestionsWithSkips({ ...base, histogramShapes: [shape('cart', {})] });
    expect(getPromSli(getSpec(draft(out, 'http-lat:cart')!.input).sli).bucketUnit).toBeUndefined();
  });

  it('skips a cumulative draft with no bucket at the threshold', () => {
    const out = generateSuggestionsWithSkips({
      ...base,
      histogramShapes: [shape('cart', { bounds: [0.25, 1, 2.5] })],
    });
    expect(draft(out, 'http-lat:cart')).toBeUndefined();
    expect(out.skipped.map((s) => s.key)).toEqual(['http-lat:cart']);
  });

  it('re-checks an edited threshold against the probed buckets', () => {
    const withThreshold = (s: Suggestion, latencyThreshold: number): Suggestion => ({
      ...s,
      input: {
        ...s.input,
        spec: {
          ...s.input.spec,
          objectives: [{ ...s.input.spec.objectives[0], latencyThreshold }],
        },
      },
    });
    const out = generateSuggestionsWithSkips({
      ...base,
      histogramShapes: [
        shape('cart', {}),
        shape('flagd', { layout: 'per_range', bounds: OTEL_MS_BOUNDS, unit: 'milliseconds' }),
      ],
    });
    const cart = draft(out, 'http-lat:cart')!;
    const flagd = draft(out, 'http-lat:flagd')!;
    expect(latencyThresholdIssue(cart)).toBeNull();
    // Cumulative: 0.25 s falls between the 0.1 and 0.5 buckets.
    expect(latencyThresholdIssue(withThreshold(cart, 0.25))).toContain(
      'No histogram bucket at 250 ms'
    );
    expect(latencyThresholdIssue(withThreshold(cart, 1))).toBeNull();
    // Per-range: any threshold with a positive bound under it works; 2 ms doesn't.
    expect(latencyThresholdIssue(withThreshold(flagd, 0.3))).toBeNull();
    expect(latencyThresholdIssue(withThreshold(flagd, 0.002))).toContain('The smallest is 5 ms');
  });

  it('leaves drafts alone when the shape is unknown or missing', () => {
    const plain = generateSuggestionsForServices(base);
    const out = generateSuggestionsWithSkips({
      ...base,
      histogramShapes: [shape('flagd', { layout: 'unknown', bounds: [] })],
    });
    expect(out.suggestions).toEqual(plain);
    expect(out.skipped).toEqual([]);
  });
});

describe('generateSuggestionsForServices — services without span-derived metrics', () => {
  const base = {
    datasourceId: 'prom-1',
    services: [{ serviceName: 'checkout' }, { serviceName: 'load-generator' }],
  };
  const keys = (s: ReturnType<typeof generateSuggestionsForServices>) => s.map((x) => x.key);

  it('only drafts APM SLOs for services that report server-side span metrics', () => {
    const out = keys(
      generateSuggestionsForServices({ ...base, spanDerivedServices: ['checkout'] })
    );
    expect(out).toEqual(expect.arrayContaining(['apm-avail:checkout', 'apm-lat:checkout']));
    expect(out).not.toContain('apm-avail:load-generator');
    expect(out).not.toContain('apm-lat:load-generator');
  });

  it('drafts for every service when the probe result is unknown', () => {
    const out = keys(generateSuggestionsForServices(base));
    expect(out).toContain('apm-avail:load-generator');
  });
});
