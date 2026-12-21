/*
 * Copyright OpenSearch Contributors
 * SPDX-License-Identifier: Apache-2.0
 */

import {
  navigateToServiceMap,
  navigateToExploreTraces,
  navigateToSpanDetails,
  navigateToExploreLogs,
  navigateToDatasetCorrelations,
  navigateToSloSuggest,
  navigateToExploreMetrics,
  openCorrelatedDashboard,
  openApmSettings,
  navigateToServiceDetails,
  navigateToAgentTraces,
  navigateToAgentTraceDetails,
  subscribeAgentTracesAvailable,
} from '../navigation_utils';
import { BehaviorSubject } from 'rxjs';
import rison from 'rison-node';
import { parse as parseUrl } from 'url';
import { buildHttpStatusPplWhere } from '../format_utils';
import { coreRefs } from '../../../../../framework/core_refs';

// Mock coreRefs
jest.mock('../../../../../framework/core_refs', () => ({
  coreRefs: {
    http: {
      basePath: {
        prepend: jest.fn((path: string) => `/base${path}`),
      },
    },
  },
}));

describe('navigation_utils', () => {
  let windowOpenSpy: jest.SpyInstance;

  beforeEach(() => {
    jest.clearAllMocks();
    windowOpenSpy = jest.spyOn(window, 'open').mockImplementation();

    // window.location is mocked globally by jest-location-mock; reset it to the
    // default test origin before each test so href assertions start clean.
    window.location.assign('http://localhost:5601/');
  });

  afterEach(() => {
    windowOpenSpy.mockRestore();
  });

  describe('navigateToServiceMap', () => {
    it('should be a placeholder function that does nothing', () => {
      // This is a TODO function - just ensure it doesn't throw
      expect(() => navigateToServiceMap('test-service', 'production')).not.toThrow();
    });
  });

  describe('navigateToExploreTraces', () => {
    const defaultParams = {
      datasetId: 'test-dataset',
      datasetTitle: 'Test Dataset',
      serviceName: 'test-service',
      timeRange: { from: 'now-1h', to: 'now' },
      dataSourceId: 'ds-123',
      dataSourceTitle: 'Test DataSource',
    };

    it('should open traces URL in new tab', () => {
      navigateToExploreTraces(
        defaultParams.datasetId,
        defaultParams.datasetTitle,
        defaultParams.serviceName,
        defaultParams.timeRange,
        defaultParams.dataSourceId,
        defaultParams.dataSourceTitle
      );

      expect(windowOpenSpy).toHaveBeenCalledTimes(1);
      expect(windowOpenSpy).toHaveBeenCalledWith(expect.any(String), '_blank');
    });

    it('should use basePath.prepend for URL construction', () => {
      navigateToExploreTraces(
        defaultParams.datasetId,
        defaultParams.datasetTitle,
        defaultParams.serviceName,
        defaultParams.timeRange,
        defaultParams.dataSourceId,
        defaultParams.dataSourceTitle
      );

      expect(coreRefs.http?.basePath.prepend).toHaveBeenCalled();
      const url = windowOpenSpy.mock.calls[0][0];
      expect(url).toContain('/base/app/explore/traces/');
    });

    it('should include service name in PPL query', () => {
      navigateToExploreTraces(
        defaultParams.datasetId,
        defaultParams.datasetTitle,
        defaultParams.serviceName,
        defaultParams.timeRange,
        defaultParams.dataSourceId,
        defaultParams.dataSourceTitle
      );

      const url = windowOpenSpy.mock.calls[0][0];
      // PPL query is URL encoded
      expect(url).toContain(encodeURIComponent('| where serviceName = "test-service"'));
    });

    it('should include time range in URL', () => {
      navigateToExploreTraces(
        defaultParams.datasetId,
        defaultParams.datasetTitle,
        defaultParams.serviceName,
        defaultParams.timeRange,
        defaultParams.dataSourceId,
        defaultParams.dataSourceTitle
      );

      const url = windowOpenSpy.mock.calls[0][0];
      expect(url).toContain('from:now-1h');
      expect(url).toContain('to:now');
    });

    it('rison-quotes + encodes absolute ISO timestamps in _g (colons must not break rison)', () => {
      navigateToExploreTraces(
        defaultParams.datasetId,
        defaultParams.datasetTitle,
        defaultParams.serviceName,
        { from: '2026-09-18T18:11:01.655Z', to: '2026-09-18T20:00:00.000Z' },
        defaultParams.dataSourceId,
        defaultParams.dataSourceTitle
      );

      const url = windowOpenSpy.mock.calls[0][0];
      expect(url).toContain(
        "time:(from:'2026-09-18T18%3A11%3A01.655Z',to:'2026-09-18T20%3A00%3A00.000Z')"
      );
    });

    it('encodes a relative-future to value so + does not decode to a space', () => {
      navigateToExploreTraces(
        defaultParams.datasetId,
        defaultParams.datasetTitle,
        defaultParams.serviceName,
        { from: 'now-1h', to: 'now+1h' },
        defaultParams.dataSourceId,
        defaultParams.dataSourceTitle
      );

      const url = windowOpenSpy.mock.calls[0][0];
      expect(url).toContain('to:now%2B1h');
      expect(url).not.toContain('to:now 1h');
      expect(url).not.toContain('to:now+1h');
    });

    it('should handle datasetId with existing :: prefix', () => {
      navigateToExploreTraces(
        'ds-123::existing-dataset',
        defaultParams.datasetTitle,
        defaultParams.serviceName,
        defaultParams.timeRange,
        defaultParams.dataSourceId,
        defaultParams.dataSourceTitle
      );

      const url = windowOpenSpy.mock.calls[0][0];
      // Should not double-prefix the datasetId
      expect(decodeURIComponent(url)).toContain("id:'ds-123::existing-dataset'");
      expect(decodeURIComponent(url)).not.toContain('::ds-123::existing-dataset');
    });

    it('should use datasetId as-is without adding prefix', () => {
      navigateToExploreTraces(
        'test-dataset',
        defaultParams.datasetTitle,
        defaultParams.serviceName,
        defaultParams.timeRange,
        'ds-456',
        defaultParams.dataSourceTitle
      );

      const url = windowOpenSpy.mock.calls[0][0];
      // datasetId should be used as-is (already in correct format from APM config)
      expect(url).toContain("id:'test-dataset'");
    });

    it('should handle missing dataSourceTitle', () => {
      navigateToExploreTraces(
        defaultParams.datasetId,
        defaultParams.datasetTitle,
        defaultParams.serviceName,
        defaultParams.timeRange,
        defaultParams.dataSourceId,
        undefined
      );

      const url = windowOpenSpy.mock.calls[0][0];
      expect(url).toContain("title:''");
    });
  });

  describe('navigateToSpanDetails', () => {
    const defaultParams = {
      datasetId: 'test-dataset',
      datasetTitle: 'Test Dataset',
      spanId: 'span-123',
      traceId: 'trace-456',
      dataSourceId: 'ds-123',
      dataSourceTitle: 'Test DataSource',
    };

    it('should open span details URL in new tab', () => {
      navigateToSpanDetails(
        defaultParams.datasetId,
        defaultParams.datasetTitle,
        defaultParams.spanId,
        defaultParams.traceId,
        defaultParams.dataSourceId,
        defaultParams.dataSourceTitle
      );

      expect(windowOpenSpy).toHaveBeenCalledTimes(1);
      expect(windowOpenSpy).toHaveBeenCalledWith(expect.any(String), '_blank');
    });

    it('should include spanId and traceId in URL', () => {
      navigateToSpanDetails(
        defaultParams.datasetId,
        defaultParams.datasetTitle,
        defaultParams.spanId,
        defaultParams.traceId,
        defaultParams.dataSourceId,
        defaultParams.dataSourceTitle
      );

      const url = windowOpenSpy.mock.calls[0][0];
      expect(url).toContain("spanId:'span-123'");
      expect(url).toContain("traceId:'trace-456'");
    });

    it('should use basePath.prepend for URL construction', () => {
      navigateToSpanDetails(
        defaultParams.datasetId,
        defaultParams.datasetTitle,
        defaultParams.spanId,
        defaultParams.traceId,
        defaultParams.dataSourceId,
        defaultParams.dataSourceTitle
      );

      expect(coreRefs.http?.basePath.prepend).toHaveBeenCalled();
      const url = windowOpenSpy.mock.calls[0][0];
      expect(url).toContain('/base/app/explore/traces/traceDetails');
    });

    it('should handle datasetId with existing :: prefix', () => {
      navigateToSpanDetails(
        'ds-123::existing-dataset',
        defaultParams.datasetTitle,
        defaultParams.spanId,
        defaultParams.traceId,
        defaultParams.dataSourceId,
        defaultParams.dataSourceTitle
      );

      const url = windowOpenSpy.mock.calls[0][0];
      // datasetId should be used as-is
      expect(decodeURIComponent(url)).toContain("id:'ds-123::existing-dataset'");
      expect(decodeURIComponent(url)).not.toContain('::ds-123::existing-dataset');
    });

    it('should use datasetId as-is without adding prefix', () => {
      navigateToSpanDetails(
        'test-dataset',
        defaultParams.datasetTitle,
        defaultParams.spanId,
        defaultParams.traceId,
        'ds-456',
        defaultParams.dataSourceTitle
      );

      const url = windowOpenSpy.mock.calls[0][0];
      // datasetId should be used as-is (no dataSourceId:: prefix added)
      expect(url).toContain("id:'test-dataset'");
      expect(url).not.toContain("id:'ds-456::test-dataset'");
    });

    // Read `_a` the way the trace details page does (osdUrlStateStorage: url.parse on the hash,
    // then rison), so a value that leaks out of `_a` or is decoded differently fails here.
    const openedState = (): any => {
      const url = windowOpenSpy.mock.calls[0][0] as string;
      const hash = parseUrl(url, true).hash as string;
      const query = parseUrl(hash.slice(1), true).query;
      expect(Object.keys(query)).toEqual(['_a']);
      return rison.decode(query._a as string);
    };

    it('reads back ordinary ids and titles unchanged', () => {
      navigateToSpanDetails(
        'ds-1::0f9e8d7c-aaaa-bbbb-cccc-123456789abc',
        'otel-v1-apm-span-*',
        '00f067aa0ba902b7',
        '4bf92f3577b34da6a3ce929d0e0e4736',
        'ds-1',
        'Local Cluster'
      );
      expect(openedState()).toEqual({
        dataset: {
          id: 'ds-1::0f9e8d7c-aaaa-bbbb-cccc-123456789abc',
          title: 'otel-v1-apm-span-*',
          type: 'INDEX_PATTERN',
          timeFieldName: 'startTime',
          dataSource: { id: 'ds-1', title: 'Local Cluster', type: 'OpenSearch' },
        },
        spanId: '00f067aa0ba902b7',
        traceId: '4bf92f3577b34da6a3ce929d0e0e4736',
      });
    });

    it.each([
      ["a'b!c"],
      ["t',x:'y&z=1#w"],
      ['a+b c%20d'],
      ['100%'],
      ['(a,b):c'],
      ['übér-spañ-✓'],
      [''],
    ])('keeps span and trace id %p intact in the link state', (id) => {
      navigateToSpanDetails(
        defaultParams.datasetId,
        defaultParams.datasetTitle,
        id,
        id,
        defaultParams.dataSourceId,
        defaultParams.dataSourceTitle
      );
      const state = openedState();
      expect(state.spanId).toBe(id);
      expect(state.traceId).toBe(id);
      expect(state.dataset.id).toBe(defaultParams.datasetId);
    });

    it('keeps dataset and data source names with &, # or % intact in the link state', () => {
      navigateToSpanDetails('ds-1::a&b', 'spans #1 & 100%', 'span', 'trace', 'ds&1', 'A&B #2');
      const state = openedState();
      expect(state.dataset.id).toBe('ds-1::a&b');
      expect(state.dataset.title).toBe('spans #1 & 100%');
      expect(state.dataset.dataSource).toEqual({ id: 'ds&1', title: 'A&B #2', type: 'OpenSearch' });
      expect(state.spanId).toBe('span');
    });

    it('keeps an empty data source title and id decodable', () => {
      navigateToSpanDetails('ds', 'title', 'span', 'trace');
      const state = openedState();
      expect(state.dataset.dataSource).toEqual({ id: '', title: '', type: 'OpenSearch' });
    });

    it('keeps span and trace ids with quotes, ! or & intact in the link state', () => {
      navigateToSpanDetails(
        defaultParams.datasetId,
        defaultParams.datasetTitle,
        "a'b!c",
        "t',x:'y&z=1#w",
        defaultParams.dataSourceId,
        defaultParams.dataSourceTitle
      );

      const state = openedState();
      expect(state.spanId).toBe("a'b!c");
      expect(state.traceId).toBe("t',x:'y&z=1#w");
      expect(state.x).toBeUndefined();
      expect(state.dataset.id).toBe(defaultParams.datasetId);
    });

    it('keeps dataset and data source names with quotes intact in the link state', () => {
      navigateToSpanDetails(
        "ds-1::it's",
        "spans 'prod'",
        defaultParams.spanId,
        defaultParams.traceId,
        'ds-1',
        "Bob's cluster!"
      );

      const state = openedState();
      expect(state.dataset.id).toBe("ds-1::it's");
      expect(state.dataset.title).toBe("spans 'prod'");
      expect(state.dataset.dataSource.title).toBe("Bob's cluster!");
      expect(state.spanId).toBe(defaultParams.spanId);
      expect(state.traceId).toBe(defaultParams.traceId);
    });
  });

  describe('navigateToExploreLogs', () => {
    const defaultParams = {
      datasetId: 'logs-dataset',
      datasetTitle: 'Logs Dataset',
      serviceName: 'test-service',
      serviceNameField: 'resource.attributes.service.name',
      timeRange: { from: 'now-1h', to: 'now' },
      dataSourceId: 'ds-123',
      dataSourceTitle: 'Test DataSource',
    };

    it('should open logs URL in new tab', () => {
      navigateToExploreLogs(
        defaultParams.datasetId,
        defaultParams.datasetTitle,
        defaultParams.serviceName,
        defaultParams.serviceNameField,
        defaultParams.timeRange,
        defaultParams.dataSourceId,
        defaultParams.dataSourceTitle
      );

      expect(windowOpenSpy).toHaveBeenCalledTimes(1);
      expect(windowOpenSpy).toHaveBeenCalledWith(expect.any(String), '_blank');
    });

    it('should use basePath.prepend for URL construction', () => {
      navigateToExploreLogs(
        defaultParams.datasetId,
        defaultParams.datasetTitle,
        defaultParams.serviceName,
        defaultParams.serviceNameField,
        defaultParams.timeRange,
        defaultParams.dataSourceId,
        defaultParams.dataSourceTitle
      );

      expect(coreRefs.http?.basePath.prepend).toHaveBeenCalled();
      const url = windowOpenSpy.mock.calls[0][0];
      expect(url).toContain('/base/app/explore/logs/');
    });

    it('should include service name filter in PPL query', () => {
      navigateToExploreLogs(
        defaultParams.datasetId,
        defaultParams.datasetTitle,
        defaultParams.serviceName,
        defaultParams.serviceNameField,
        defaultParams.timeRange,
        defaultParams.dataSourceId,
        defaultParams.dataSourceTitle
      );

      const url = windowOpenSpy.mock.calls[0][0];
      // PPL query uses backticks for field name and is URL encoded
      expect(url).toContain(
        encodeURIComponent('| where `resource.attributes.service.name` = "test-service"')
      );
    });

    it('should include time range in URL', () => {
      navigateToExploreLogs(
        defaultParams.datasetId,
        defaultParams.datasetTitle,
        defaultParams.serviceName,
        defaultParams.serviceNameField,
        defaultParams.timeRange,
        defaultParams.dataSourceId,
        defaultParams.dataSourceTitle
      );

      const url = windowOpenSpy.mock.calls[0][0];
      expect(url).toContain('from:now-1h');
      expect(url).toContain('to:now');
    });

    it('rison-quotes + encodes absolute ISO timestamps in _g', () => {
      navigateToExploreLogs(
        defaultParams.datasetId,
        defaultParams.datasetTitle,
        defaultParams.serviceName,
        defaultParams.serviceNameField,
        { from: '2026-09-18T18:11:01.655Z', to: '2026-09-18T20:00:00.000Z' },
        defaultParams.dataSourceId,
        defaultParams.dataSourceTitle
      );

      const url = windowOpenSpy.mock.calls[0][0];
      expect(url).toContain(
        "time:(from:'2026-09-18T18%3A11%3A01.655Z',to:'2026-09-18T20%3A00%3A00.000Z')"
      );
    });

    it('encodes a relative-future to value so + does not decode to a space', () => {
      navigateToExploreLogs(
        defaultParams.datasetId,
        defaultParams.datasetTitle,
        defaultParams.serviceName,
        defaultParams.serviceNameField,
        { from: 'now-1h', to: 'now+1h' },
        defaultParams.dataSourceId,
        defaultParams.dataSourceTitle
      );

      const url = windowOpenSpy.mock.calls[0][0];
      expect(url).toContain('to:now%2B1h');
      expect(url).not.toContain('to:now 1h');
    });

    it('should handle datasetId with existing :: prefix', () => {
      navigateToExploreLogs(
        'ds-123::existing-logs',
        defaultParams.datasetTitle,
        defaultParams.serviceName,
        defaultParams.serviceNameField,
        defaultParams.timeRange,
        defaultParams.dataSourceId,
        defaultParams.dataSourceTitle
      );

      const url = windowOpenSpy.mock.calls[0][0];
      expect(decodeURIComponent(url)).toContain("id:'ds-123::existing-logs'");
      expect(decodeURIComponent(url)).not.toContain('::ds-123::existing-logs');
    });
  });

  describe('navigateToDatasetCorrelations', () => {
    it('should navigate in same tab using window.location.href', () => {
      navigateToDatasetCorrelations('test-dataset');

      expect(window.location.href).toContain('/base/app/datasets/patterns/');
      expect(windowOpenSpy).not.toHaveBeenCalled();
    });

    it('should use basePath.prepend for URL construction', () => {
      navigateToDatasetCorrelations('test-dataset');

      expect(coreRefs.http?.basePath.prepend).toHaveBeenCalled();
    });

    it('should encode datasetId in URL', () => {
      navigateToDatasetCorrelations('ds-123::test-dataset');

      expect(window.location.href).toContain(encodeURIComponent('ds-123::test-dataset'));
    });

    it('should navigate to correlatedDatasets tab', () => {
      navigateToDatasetCorrelations('test-dataset');

      expect(window.location.href).toContain('tab:correlatedDatasets');
    });
  });

  describe('navigateToSloSuggest', () => {
    const navigateToAppMock = jest.fn();
    let dispatchSpy: jest.SpyInstance;

    beforeEach(() => {
      (coreRefs as any).application = { navigateToApp: navigateToAppMock };
      dispatchSpy = jest.spyOn(window, 'dispatchEvent').mockImplementation(() => true);
    });

    afterEach(() => {
      dispatchSpy.mockRestore();
      delete (coreRefs as any).application;
    });

    const getPath = () => navigateToAppMock.mock.calls[0][1].path as string;

    it('builds a path with source=apm and the services csv', () => {
      navigateToSloSuggest(['checkout', 'cart']);

      expect(navigateToAppMock).toHaveBeenCalledTimes(1);
      const path = getPath();
      expect(path).toContain('source=apm');
      expect(path).toContain('services=checkout%2Ccart');
    });

    it('omits the services param when the list is empty', () => {
      navigateToSloSuggest([]);

      expect(getPath()).not.toContain('services=');
    });

    it('includes from/to when a time range is provided', () => {
      navigateToSloSuggest(['checkout'], { from: 'now-24h', to: 'now' });

      const path = getPath();
      expect(path).toContain('from=now-24h');
      expect(path).toContain('to=now');
    });

    it('omits from/to when no time range is provided', () => {
      navigateToSloSuggest(['checkout']);

      const path = getPath();
      expect(path).not.toContain('from=');
      expect(path).not.toContain('to=');
    });

    it('dispatches a hashchange event so the HashRouter picks up the path', () => {
      navigateToSloSuggest(['checkout'], { from: 'now-1h', to: 'now' });

      expect(dispatchSpy).toHaveBeenCalledWith(expect.any(HashChangeEvent));
    });
  });
});

describe('openCorrelatedDashboard (correlated dashboards, experimental)', () => {
  let windowOpenSpy: jest.SpyInstance;

  beforeEach(() => {
    jest.clearAllMocks();
    windowOpenSpy = jest.spyOn(window, 'open').mockImplementation();
  });

  afterEach(() => {
    windowOpenSpy.mockRestore();
  });

  it('opens the dashboard in a new tab with the time range in _g', () => {
    openCorrelatedDashboard('dash-1', { from: 'now-15m', to: 'now' });

    expect(windowOpenSpy).toHaveBeenCalledTimes(1);
    const [url, target, features] = windowOpenSpy.mock.calls[0];
    expect(url).toContain('/app/dashboards#/view/dash-1');
    expect(url).toContain('_g=(');
    expect(url).toContain('time:(from:now-15m,to:now)');
    expect(target).toBe('_blank');
    expect(features).toBe('noopener,noreferrer');
  });

  it('uses basePath.prepend so workspace context is preserved', () => {
    openCorrelatedDashboard('dash-1', { from: 'now-1h', to: 'now' });

    // Mock prepends "/base" — the final URL must include it.
    const [url] = windowOpenSpy.mock.calls[0];
    expect(url.startsWith('/base/app/dashboards#/view/dash-1')).toBe(true);
  });

  it('percent-encodes dashboard ids with special characters', () => {
    openCorrelatedDashboard('with/slash and space', { from: 'now-15m', to: 'now' });

    const [url] = windowOpenSpy.mock.calls[0];
    expect(url).toContain('#/view/with%2Fslash%20and%20space');
  });

  it('omits _g when no time range is provided', () => {
    openCorrelatedDashboard('dash-2');

    const [url] = windowOpenSpy.mock.calls[0];
    expect(url).toContain('#/view/dash-2');
    expect(url).not.toContain('_g=');
  });

  it('rison-quotes + encodes absolute ISO timestamps so the redirect keeps its time range', () => {
    openCorrelatedDashboard('dash-1', {
      from: '2026-09-18T18:11:01.655Z',
      to: '2026-09-18T20:00:00.000Z',
    });

    const [url] = windowOpenSpy.mock.calls[0];
    expect(url).toContain('_g=(');
    expect(url).toContain(
      "time:(from:'2026-09-18T18%3A11%3A01.655Z',to:'2026-09-18T20%3A00%3A00.000Z')"
    );
  });

  it('encodes a relative-future timestamp so + does not decode to a space', () => {
    openCorrelatedDashboard('dash-1', { from: 'now-1h', to: 'now+1h' });

    const [url] = windowOpenSpy.mock.calls[0];
    expect(url).toContain('time:(from:now-1h,to:now%2B1h)');
    expect(url).not.toContain('to:now 1h');
    expect(url).not.toContain('to:now+1h');
  });
});

describe('navigateToExploreMetrics (open in Metrics)', () => {
  let windowOpenSpy: jest.SpyInstance;

  beforeEach(() => {
    jest.clearAllMocks();
    windowOpenSpy = jest.spyOn(window, 'open').mockImplementation();
  });

  afterEach(() => {
    windowOpenSpy.mockRestore();
  });

  it('opens the Explore metrics query view with the PromQL, datasource and time range', () => {
    navigateToExploreMetrics('up', 'conn-1', { from: 'now-15m', to: 'now' });

    expect(windowOpenSpy).toHaveBeenCalledTimes(1);
    const url = windowOpenSpy.mock.calls[0][0];
    expect(url).toContain('/app/explore/metrics/#?');
    expect(url).toContain('signalType:metrics');
    expect(url).toContain('metricsPageMode:query');
    expect(url).toContain('time:(from:now-15m,to:now)');
  });

  it('sends only the UI mode in _a, so Explore uses its defaults for the tab and legacy state', () => {
    navigateToExploreMetrics('up', 'conn-1', { from: 'now-15m', to: 'now' });

    const url = windowOpenSpy.mock.calls[0][0];
    expect(url).toContain('&_a=(ui:(metricsPageMode:query))');
    // An empty section replaces Explore's defaults wholesale (tab.patterns undefined -> crash).
    expect(url).not.toContain('tab:()');
    expect(url).not.toContain('legacy:()');
  });

  it('rison-quotes + encodes absolute ISO timestamps in _g', () => {
    navigateToExploreMetrics('up', 'conn-1', {
      from: '2026-09-18T18:11:01.655Z',
      to: '2026-09-18T20:00:00.000Z',
    });

    const url = windowOpenSpy.mock.calls[0][0];
    expect(url).toContain(
      "time:(from:'2026-09-18T18%3A11%3A01.655Z',to:'2026-09-18T20%3A00%3A00.000Z')"
    );
  });

  it('encodes a relative-future timestamp so + does not decode to a space', () => {
    navigateToExploreMetrics('up', 'conn-1', { from: 'now-1h', to: 'now+1h' });

    const url = windowOpenSpy.mock.calls[0][0];
    expect(url).toContain('to:now%2B1h');
    expect(url).not.toContain('to:now 1h');
  });

  it('rison-escapes a PromQL matcher containing ! so the query is not dropped', () => {
    navigateToExploreMetrics('sum(rate(x{a!="b"}[5m]))', 'conn-1', { from: 'now-15m', to: 'now' });

    const url = windowOpenSpy.mock.calls[0][0];
    // `!` must be rison-escaped to `!!` (URL-encoding leaves `!` raw, and rison
    // treats a lone `!` as an escape char → dropped query).
    expect(url).toContain(encodeURIComponent('a!!='));
  });

  it("rison-escapes a connectionId containing ! and ' so the dataset is not dropped", () => {
    navigateToExploreMetrics('up', "conn!'1", { from: 'now-15m', to: 'now' });

    const url = windowOpenSpy.mock.calls[0][0];
    // `!`→`!!` then `'`→`!'`; the id/title live in single-quoted rison strings, so
    // an unescaped `'` would terminate the string early and Explore drops the dataset.
    expect(url).toContain("id:'conn!!!'1'");
    expect(url).toContain("title:'conn!!!'1'");
  });

  it('URL-encodes a connectionId containing URL-significant characters', () => {
    navigateToExploreMetrics('up', 'my conn&x#1%', { from: 'now-15m', to: 'now' });

    const url = windowOpenSpy.mock.calls[0][0];
    expect(url).toContain("id:'my%20conn%26x%231%25'");
    expect(url).toContain("title:'my%20conn%26x%231%25'");
    expect(url).not.toContain('my conn');
  });
});

describe('openApmSettings (correlated dashboards, experimental)', () => {
  let dispatchSpy: jest.SpyInstance;

  beforeEach(() => {
    dispatchSpy = jest.spyOn(window, 'dispatchEvent');
  });

  afterEach(() => {
    dispatchSpy.mockRestore();
  });

  it('sets the _apmSettings=true hash marker while preserving path + params', () => {
    window.location.hash = '#/service-details/checkout/env-a?tab=overview';
    openApmSettings();
    expect(window.location.hash).toContain('/service-details/checkout/env-a');
    expect(window.location.hash).toContain('tab=overview');
    expect(window.location.hash).toContain('_apmSettings=true');
  });

  it('leaves other query params intact', () => {
    window.location.hash = '#/services?searchQuery=foo';
    openApmSettings();
    expect(window.location.hash).toContain('searchQuery=foo');
    expect(window.location.hash).toContain('_apmSettings=true');
  });

  it('does not percent-encode existing rison _g params', () => {
    window.location.hash = '#/services?_g=(time:(from:now-15m,to:now))';
    openApmSettings();
    // The rison must survive verbatim (no %28/%29 churn).
    expect(window.location.hash).toContain('_g=(time:(from:now-15m,to:now))');
    expect(window.location.hash).toContain('_apmSettings=true');
  });

  it('does not duplicate the marker when already present', () => {
    window.location.hash = '#/services?_apmSettings=true';
    openApmSettings();
    expect(window.location.hash.match(/_apmSettings=true/g)).toHaveLength(1);
  });

  it('adds the correlated-dashboards focus hint only when requested', () => {
    window.location.hash = '#/services';
    openApmSettings();
    expect(window.location.hash).not.toContain('_apmSettingsFocus');

    window.location.hash = '#/services';
    openApmSettings(true);
    expect(window.location.hash).toContain('_apmSettingsFocus=correlatedDashboards');
    expect(window.location.hash).toContain('_apmSettings=true');
  });

  it('defaults the path to / when the hash is empty (never emits #?...)', () => {
    window.location.hash = '';
    openApmSettings();
    expect(window.location.hash).toContain('#/?');
    expect(window.location.hash).not.toContain('#?');
    expect(window.location.hash).toContain('_apmSettings=true');
  });

  it('dispatches a hashchange event so the marker hook reacts even on a same-value hash', () => {
    window.location.hash = '#/services';
    openApmSettings();
    expect(dispatchSpy).toHaveBeenCalledWith(expect.any(HashChangeEvent));
  });
});

describe('navigateToServiceDetails nodeType param', () => {
  const navigateToApp = jest.fn();

  beforeEach(() => {
    navigateToApp.mockReset();
    (coreRefs as any).application = { navigateToApp };
  });

  const pathFor = (nodeType?: string) => {
    navigateToServiceDetails('svc', 'generic:default', { nodeType });
    return navigateToApp.mock.calls[0][1].path as string;
  };

  it('adds the node type for dependencies', () => {
    expect(pathFor('Database')).toContain('nodeType=database');
  });

  it('leaves service links without a node type', () => {
    expect(pathFor('service')).not.toContain('nodeType');
    expect(pathFor('Service')).not.toContain('nodeType');
    expect(pathFor(undefined)).not.toContain('nodeType');
  });
});

describe('Agent Traces navigation', () => {
  let windowOpenSpy: jest.SpyInstance;
  beforeEach(() => {
    jest.clearAllMocks();
    windowOpenSpy = jest.spyOn(window, 'open').mockImplementation();
  });
  afterEach(() => windowOpenSpy.mockRestore());

  const decodedUrl = () => decodeURIComponent(windowOpenSpy.mock.calls[0][0]);

  it('opens the service in the Agent Traces spans tab', () => {
    navigateToAgentTraces('ds::traces', 'otel-v1-apm-span*', 'travel-planner', {
      from: 'now-1h',
      to: 'now',
    });
    const url = decodedUrl();
    expect(windowOpenSpy).toHaveBeenCalledWith(expect.any(String), '_blank');
    expect(url).toContain('/base/app/agentTraces/spans#?_g=');
    expect(url).toContain('query:\'| where serviceName = "travel-planner"\'');
    expect(url).toContain('activeTabId:spans,showHistogram:!t');
    expect(url).toContain("id:'ds::traces'");
    expect(url).toContain('signalType:traces');
  });

  it('opens an operation in the spans tab and escapes values', () => {
    navigateToAgentTraces(
      'ds::traces',
      'spans',
      'o\'brien "svc"',
      { from: 'now-1h', to: 'now' },
      'ds',
      "Bob's cluster",
      'chat gpt-4o'
    );
    const url = decodedUrl();
    expect(url).toContain('/base/app/agentTraces/spans#');
    expect(url).toContain('activeTabId:spans');
    // PPL escapes the double quotes; rison escapes the single quotes.
    expect(url).toContain(
      'query:\'| where serviceName = "o!\'brien \\"svc\\"" | where name = "chat gpt-4o"\''
    );
    expect(url).toContain("title:'Bob!'s cluster'");
  });

  it('rison-escapes the dataset id, title and data source id', () => {
    navigateToAgentTraces(
      "ds'1::traces",
      "Bob's spans",
      'svc',
      { from: 'now-1h', to: 'now' },
      "src'1"
    );
    const url = decodedUrl();
    expect(url).toContain("id:'ds!'1::traces'");
    expect(url).toContain("title:'Bob!'s spans'");
    expect(url).toContain("dataSource:(id:'src!'1'");
  });

  it('opens a trace by id', () => {
    navigateToAgentTraceDetails('ds::traces', 'spans', 'abc123', { from: 'now-1h', to: 'now' });
    expect(decodedUrl()).toContain('/base/app/agentTraces/spans#');
    expect(decodedUrl()).toContain('query:\'| where traceId = "abc123"\'');
  });

  describe('subscribeAgentTracesAvailable', () => {
    const refs = coreRefs as { application?: unknown; workspaces?: unknown };
    const setup = ({
      app = { status: 0, navLinkStatus: 1 } as { status: number; navLinkStatus?: number } | null,
      enabled = true as boolean | undefined,
      features = ['use-case-observability'] as string[] | null,
    } = {}) => {
      refs.application = {
        applications$: new BehaviorSubject(new Map(app ? [['agentTraces', app]] : [])),
        capabilities: { agentTraces: { agentTracesEnabled: enabled } },
      };
      refs.workspaces = { currentWorkspace$: new BehaviorSubject(features ? { features } : null) };
      const callback = jest.fn();
      subscribeAgentTracesAvailable(callback)();
      return callback.mock.calls[callback.mock.calls.length - 1][0];
    };
    afterEach(() => {
      refs.application = undefined;
      refs.workspaces = undefined;
    });

    it('is available when enabled, accessible and in an observability workspace', () => {
      expect(setup()).toBe(true);
      expect(setup({ features: ['use-case-all'] })).toBe(true);
    });

    it('is unavailable when the feature flag is off', () => {
      expect(setup({ enabled: false })).toBe(false);
      expect(setup({ app: { status: 0, navLinkStatus: 3 } })).toBe(false);
    });

    it('is unavailable outside an observability workspace or without workspaces', () => {
      expect(setup({ features: ['use-case-search'] })).toBe(false);
      expect(setup({ features: null })).toBe(false);
    });

    it('is unavailable when the app is missing or inaccessible', () => {
      expect(setup({ app: null })).toBe(false);
      expect(setup({ app: { status: 1 } })).toBe(false);
      refs.application = undefined;
      const callback = jest.fn();
      subscribeAgentTracesAvailable(callback);
      expect(callback).toHaveBeenCalledWith(false);
    });
  });
});

describe('Explore/Agent Traces/Logs links carry the flyout filters', () => {
  let openSpy: jest.SpyInstance;
  const range = { from: 'now-1h', to: 'now' };

  beforeEach(() => {
    openSpy = jest.spyOn(window, 'open').mockImplementation();
  });
  afterEach(() => openSpy.mockRestore());

  // Read the opened URL's `_q` as Explore does (osdUrlStateStorage: url.parse on the hash, then
  // rison). A value that corrupts the rison (e.g. an unescaped `!` or `'`) throws here, and one
  // that leaks out of `_q` (an unencoded `&` or `#`) shows up as an extra parameter.
  const openedQuery = (): { query: string; dataset: any } => {
    const url = openSpy.mock.calls[0][0] as string;
    const hash = parseUrl(url, true).hash as string;
    const params = parseUrl(hash.slice(1), true).query;
    expect(Object.keys(params).sort()).toEqual(['_a', '_g', '_q']);
    const q = rison.decode(params._q as string) as { query: string; dataset: any };
    return { query: q.query, dataset: q.dataset };
  };

  it('adds the status filter to the Explore traces query', () => {
    navigateToExploreTraces(
      'id',
      'title',
      'flagd',
      range,
      undefined,
      undefined,
      'op',
      ' | where `status.code` = 2'
    );
    expect(openedQuery().query).toBe(
      '| where serviceName = "flagd" | where name = "op" | where `status.code` = 2'
    );
  });

  it('keeps the "unset" filter (contains !=) decodable as rison', () => {
    navigateToExploreTraces(
      'id',
      'title',
      'flagd',
      range,
      undefined,
      undefined,
      undefined,
      ' | where `status.code` != 0 AND `status.code` != 2'
    );
    expect(openedQuery().query).toBe(
      '| where serviceName = "flagd" | where `status.code` != 0 AND `status.code` != 2'
    );
  });

  it('keeps single-quoted literals in the Explore logs filter decodable as rison', () => {
    navigateToExploreLogs(
      'id',
      'title',
      'flagd',
      'serviceName',
      range,
      undefined,
      undefined,
      undefined,
      undefined,
      " | where LOWER(`severityText`) LIKE '%error%'"
    );
    expect(openedQuery().query).toBe(
      '| where `serviceName` = "flagd" | where LOWER(`severityText`) LIKE \'%error%\''
    );
  });

  it('keeps the filter decodable on the HTTP-status (coalesce) bucket', () => {
    const where = buildHttpStatusPplWhere('http-5xx');
    navigateToExploreTraces('id', 'title', 'flagd', range, undefined, undefined, undefined, where);
    expect(openedQuery().query).toBe(`| where serviceName = "flagd"${where}`);
  });

  it('adds the status filter to the Agent Traces query', () => {
    navigateToAgentTraces(
      'id',
      'title',
      'flagd',
      range,
      undefined,
      undefined,
      undefined,
      ' | where `status.code` != 0 AND `status.code` != 2'
    );
    expect(openedQuery().query).toBe(
      '| where serviceName = "flagd" | where `status.code` != 0 AND `status.code` != 2'
    );
  });

  it('leaves the query unchanged when no filter is given', () => {
    navigateToExploreTraces('id', 'title', 'flagd', range);
    expect(openedQuery().query).toBe('| where serviceName = "flagd"');
  });

  it('quotes a data source title containing spaces so the rison still decodes', () => {
    navigateToExploreTraces('id', 'title', 'flagd', range, 'ds-1', 'Local Cluster');
    expect(openedQuery().dataset.dataSource.title).toBe('Local Cluster');
    openSpy.mockClear();
    navigateToExploreLogs('id', 'title', 'flagd', 'serviceName', range, 'ds-1', 'Local Cluster');
    expect(openedQuery().dataset.dataSource.title).toBe('Local Cluster');
  });

  it('escapes quotes and backslashes in names carried to Explore traces and logs', () => {
    navigateToExploreTraces('id', 'title', 'a"b\\c', range, undefined, undefined, 'op"x');
    expect(openedQuery().query).toBe('| where serviceName = "a\\"b\\\\c" | where name = "op\\"x"');
    openSpy.mockClear();
    navigateToExploreLogs(
      'id',
      'title',
      'a"b',
      'serviceName',
      range,
      undefined,
      undefined,
      ['t"1'],
      'traceId'
    );
    expect(openedQuery().query).toBe(
      '| where `serviceName` = "a\\"b" | where `traceId` IN ("t\\"1")'
    );
  });

  it('keeps dataset and data source names with &, # or % intact in Explore traces and logs links', () => {
    navigateToExploreTraces('ds-1::a&b', 'spans #1 & 100%', 'flagd', range, 'ds&1', 'A&B #2');
    let { dataset, query } = openedQuery();
    expect(dataset.id).toBe('ds-1::a&b');
    expect(dataset.title).toBe('spans #1 & 100%');
    expect(dataset.dataSource).toEqual({ id: 'ds&1', title: 'A&B #2', type: 'OpenSearch' });
    expect(query).toBe('| where serviceName = "flagd"');
    openSpy.mockClear();
    navigateToExploreLogs(
      'ds-1::a&b',
      'logs #1 & 100%',
      'flagd',
      'serviceName',
      range,
      'ds&1',
      'A&B #2'
    );
    ({ dataset, query } = openedQuery());
    expect(dataset.id).toBe('ds-1::a&b');
    expect(dataset.title).toBe('logs #1 & 100%');
    expect(dataset.dataSource).toEqual({ id: 'ds&1', title: 'A&B #2', type: 'OpenSearch' });
    expect(query).toBe('| where `serviceName` = "flagd"');
  });

  it('keeps dataset ids and titles with quotes intact in Explore traces and logs links', () => {
    navigateToExploreTraces("ds-1::it's", "spans 'prod'!", 'flagd', range, "ds'1");
    let { dataset } = openedQuery();
    expect(dataset.id).toBe("ds-1::it's");
    expect(dataset.title).toBe("spans 'prod'!");
    expect(dataset.dataSource.id).toBe("ds'1");
    openSpy.mockClear();
    navigateToExploreLogs("ds-1::it's", "logs 'prod'!", 'flagd', 'serviceName', range, "ds'1");
    ({ dataset } = openedQuery());
    expect(dataset.id).toBe("ds-1::it's");
    expect(dataset.title).toBe("logs 'prod'!");
    expect(dataset.dataSource.id).toBe("ds'1");
  });
});
