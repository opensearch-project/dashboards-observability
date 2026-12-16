/*
 * Copyright OpenSearch Contributors
 * SPDX-License-Identifier: Apache-2.0
 */

import {
  getQueryServiceMapThroughput,
  getQueryServiceMapFaults,
  getQueryServiceMapErrors,
  getQueryServicesThroughput,
  getQueryServicesThroughputTotal,
  getQueryServicesFaultRate,
  getQueryDependencyRequests,
  getQueryDependencyLatency,
  getQueryDependencyFaultRateCard,
  getQueryDependencyCallers,
  getQueryDependencyFaults,
  getQueryDependencyErrorRateCard,
  getQueryDependencyLatencyP99Card,
  dependencyNamesFilter,
  getQueryServiceMapDependencyThroughput,
  getQueryServiceMapDependencyFaultRateTotal,
  getQueryServicesFaultRateTotal,
  getQueryTopServicesByFaultRateAvg,
  getQueryServiceMapDependencyLatencyInstant,
  getQueryServiceMapDependencyThroughputRange,
  getQueryServiceMapDependencyFaultRateRange,
  getQueryServiceMapDependencyLatencyRange,
  getQueryEdgeRequests,
  getQueryEdgeLatencyP99,
  DEPENDENCY_CALLS_FILTER,
} from '../promql_queries';

// Regression guard: when the service filter is empty (the default now that the
// catalog and topology rely on `sum by (...)` grouping instead of a service=~
// list), the builders must not emit a leading comma such as `request{,...}`,
// which Prometheus rejects as a parse error.
describe('promql_queries selectors', () => {
  const mapBuilders = {
    getQueryServiceMapThroughput,
    getQueryServiceMapFaults,
    getQueryServiceMapErrors,
  };

  describe('service map node metrics', () => {
    Object.entries(mapBuilders).forEach(([name, build]) => {
      it(`${name} produces a valid selector with an empty filter`, () => {
        const q = build('', '3600s');
        expect(q).not.toContain('{,');
        expect(q).not.toContain('{ ,');
        expect(q).toContain('remoteService=""');
        expect(q).toContain('namespace="span_derived"');
      });

      it(`${name} includes the filter when provided`, () => {
        const q = build('service=~"a|b"', '3600s');
        expect(q).not.toContain('{,');
        expect(q).toContain('service=~"a|b"');
        expect(q).toContain('remoteService=""');
      });
    });
  });

  describe('services home node metrics', () => {
    const servicesBuilders: Array<[string, string]> = [
      ['getQueryServicesThroughput', getQueryServicesThroughput('')],
      ['getQueryServicesThroughputTotal', getQueryServicesThroughputTotal('', '15m')],
      ['getQueryServicesFaultRate', getQueryServicesFaultRate('')],
    ];

    servicesBuilders.forEach(([name, q]) => {
      it(`${name} produces no leading comma with an empty filter`, () => {
        expect(q).not.toContain('{,');
        expect(q).not.toContain('{ ,');
      });
    });
  });
});

// data-prepper tags messaging series with spanKind="PRODUCER"|"CONSUMER". Dependency views keep
// the calls INTO a dependency (spanKind!="CONSUMER"), so a broker counts each message once; the
// filter still matches database / external series and series without the label (older data).
describe('dependency queries and the spanKind label', () => {
  it('uses a negative filter so series without spanKind still match', () => {
    expect(DEPENDENCY_CALLS_FILTER).toBe('spanKind!="CONSUMER"');
  });

  it('dependency node metrics exclude consumer series', () => {
    [
      getQueryDependencyRequests('generic:default', 'kafka:orders', '1m'),
      getQueryDependencyLatency('generic:default', 'kafka:orders'),
      getQueryDependencyFaultRateCard('generic:default', 'kafka:orders'),
      getQueryServiceMapDependencyThroughput('15m'),
      getQueryServiceMapDependencyFaultRateTotal('15m'),
      getQueryServiceMapDependencyLatencyInstant(0.99, '15m'),
      getQueryServiceMapDependencyThroughputRange(),
      getQueryServiceMapDependencyFaultRateRange(),
      getQueryServiceMapDependencyLatencyRange(0.99),
    ].forEach((q) => {
      expect(q).toContain('spanKind!="CONSUMER"');
      expect(q).not.toContain('spanKind="PRODUCER"');
    });
  });

  it('dependency instant queries bound every selector to the given targets', () => {
    const filter = 'remoteService=~"redis"';
    [
      getQueryServiceMapDependencyThroughput('15m', filter),
      getQueryServiceMapDependencyFaultRateTotal('15m', filter),
      getQueryServiceMapDependencyLatencyInstant(0.99, '15m', filter),
    ].forEach((q) => {
      expect(q).not.toContain('remoteService!=""');
      const selectors = q.match(/\{[^}]*\}/g) || [];
      expect(selectors.length).toBeGreaterThan(0);
      selectors.forEach((sel) => expect(sel).toContain(filter));
    });
  });

  it('every selector is publish-side, or consumer-side only in the fallback', () => {
    const q = getQueryServiceMapDependencyFaultRateTotal('15m');
    const [publish, consumer] = q.split(') or (');
    const publishSelectors = publish.match(/\{remoteService!=""[^}]*\}/g) || [];
    const consumerSelectors = consumer.match(/\{remoteService!=""[^}]*\}/g) || [];
    expect(publishSelectors.length).toBe(2); // fault + request
    publishSelectors.forEach((sel) => expect(sel).toContain('spanKind!="CONSUMER"'));
    expect(consumerSelectors.length).toBe(2);
    consumerSelectors.forEach((sel) => expect(sel).toContain('spanKind="CONSUMER"'));
  });

  // A broker whose producers are not instrumented has only consumer series; the publish-side
  // expression is empty for it, so `or` takes the consumer side. Elsewhere the publish side wins.
  it('falls back to consumer series for brokers with no publish-side series', () => {
    [
      getQueryDependencyRequests('generic:default', 'kafka:orders', '1m'),
      getQueryDependencyFaults('generic:default', 'kafka:orders'),
      getQueryDependencyErrorRateCard('generic:default', 'kafka:orders'),
      getQueryDependencyLatencyP99Card('generic:default', 'kafka:orders', '1m'),
      getQueryServiceMapDependencyThroughput('15m'),
      getQueryServiceMapDependencyLatencyInstant(0.99, '15m'),
      getQueryServiceMapDependencyThroughputRange(),
    ].forEach((q) => {
      const [publish, consumer] = q.split(') or (');
      expect(publish).toContain('spanKind!="CONSUMER"');
      expect(consumer).toContain('spanKind="CONSUMER"');
    });
    expect(getQueryDependencyRequests('generic:default', 'kafka:orders', '1m')).toBe(
      '(sum(sum_over_time(request{remoteService="kafka:orders",remoteEnvironment="generic:default",namespace="span_derived",spanKind!="CONSUMER"}[1m]))) or ' +
        '(sum(sum_over_time(request{remoteService="kafka:orders",remoteEnvironment="generic:default",namespace="span_derived",spanKind="CONSUMER"}[1m])))'
    );
  });

  it('scales every latency percentile after the fallback', () => {
    const q = getQueryDependencyLatency('generic:default', 'kafka:orders');
    // `((publish) or (consumer)) * 1000`: the scale applies to whichever side is used.
    expect(q.match(/\)\) \* 1000/g)?.length).toBe(3);
  });

  it('bounds the dependency sparklines to the given targets', () => {
    const filter = dependencyNamesFilter(['api.openai.com:443', 'kafka:orders']);
    expect(filter).toBe('remoteService=~"api\\\\.openai\\\\.com:443|kafka:orders"');
    const q = getQueryServiceMapDependencyThroughputRange(filter);
    expect(q).toContain(`{${filter},spanKind!="CONSUMER",namespace="span_derived"}`);
    expect(q).not.toContain('remoteService!=""');
  });

  it('caps the callers table', () => {
    expect(getQueryDependencyCallers('generic:default', 'kafka:orders', '15m')).toMatch(
      /^topk\(100, sum by \(service, remoteOperation, spanKind\)/
    );
  });

  it('callers keep both directions and group by spanKind', () => {
    const q = getQueryDependencyCallers('generic:default', 'kafka:orders', '15m');
    expect(q).toContain('sum by (service, remoteOperation, spanKind)');
    expect(q).not.toContain('spanKind!=');
  });

  it('edge queries only add a direction filter for broker -> consumer edges', () => {
    expect(getQueryEdgeRequests('checkout', 'prod', 'cart', '15m')).not.toContain('spanKind');
    const consumer = getQueryEdgeRequests('shipping', 'prod', 'kafka:orders', '15m', {
      consumerEdge: true,
    });
    expect(consumer).toContain('service="shipping"');
    expect(consumer).toContain('remoteService="kafka:orders"');
    expect(consumer).toContain('spanKind!="PRODUCER"');
    expect(
      getQueryEdgeLatencyP99('shipping', 'prod', 'kafka:orders', '15m', { consumerEdge: true })
    ).toContain('spanKind!="PRODUCER"');
  });

  it('excludes consumer series on a producer -> broker edge', () => {
    const producer = getQueryEdgeRequests('checkout', 'prod', 'kafka:orders', '15m', {
      producerEdge: true,
    });
    expect(producer).toContain('service="checkout"');
    expect(producer).toContain('spanKind!="CONSUMER"');
    expect(producer).not.toContain('spanKind!="PRODUCER"');
  });
});

describe('one definition of fault rate', () => {
  it('the catalog fault rate is 5xx only: faults over requests, no 4xx errors', () => {
    const q = getQueryServicesFaultRateTotal('', '15m');
    expect(q).toContain('sum_over_time(fault{');
    expect(q).toContain('sum_over_time(request{');
    expect(q).not.toMatch(/\berror\{/);
  });

  it('matches the top-list ratio of sums over the same window', () => {
    // Same numerator, denominator and clamp as the top list (which adds only topk + selector).
    const strip = (q: string) => q.replace(/\s+/g, '').replace(/\{[^}]*\}/g, '{}');
    const catalog = strip(getQueryServicesFaultRateTotal('', '15m'));
    const top = strip(getQueryTopServicesByFaultRateAvg('15m', 5, ''));
    expect(top).toContain(catalog.replace('*100', ''));
  });
});
