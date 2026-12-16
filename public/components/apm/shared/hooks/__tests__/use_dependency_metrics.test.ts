/*
 * Copyright OpenSearch Contributors
 * SPDX-License-Identifier: Apache-2.0
 */

import { act, renderHook, waitFor } from '@testing-library/react';
import { useDependencyMetrics } from '../use_dependency_metrics';
import { PromQLSearchService } from '../../../query_services/promql_search_service';
import { useApmConfig } from '../../../config/apm_config_context';
import { GroupedDependency } from '../../../common/types/service_details_types';

// Mock the PromQLSearchService
const mockExecuteInstantQuery = jest.fn();
jest.mock('../../../query_services/promql_search_service', () => ({
  PromQLSearchService: jest.fn().mockImplementation(() => ({
    executeInstantQuery: mockExecuteInstantQuery,
  })),
}));

// Mock the APM config context — the hook sources the Prometheus connection meta from it.
const mockConfigMeta = { key: 'context-meta-value' };
jest.mock('../../../config/apm_config_context', () => ({
  useApmConfig: jest.fn(() => ({
    config: { prometheusDataSource: { meta: mockConfigMeta } },
  })),
}));

// Mock the promql_queries functions
jest.mock('../../../query_services/query_requests/promql_queries', () => ({
  getQueryAllDependenciesLatencyPercentiles: jest.fn(() => 'mock_latency_percentiles_query'),
  getQueryAllDependenciesErrorRateAvg: jest.fn(() => 'mock_error_rate_avg_query'),
  getQueryAllDependenciesAvailabilityAvg: jest.fn(() => 'mock_availability_avg_query'),
  getQueryAllDependenciesRequestCountTotal: jest.fn(() => 'mock_request_count_total_query'),
  getQueryAllDependenciesFaultRateAvg: jest.fn(() => 'mock_fault_rate_avg_query'),
}));

describe('useDependencyMetrics', () => {
  const createDependency = (serviceName: string, remoteOperation: string): GroupedDependency => ({
    serviceName,
    remoteOperation,
    environment: 'production',
    serviceOperations: ['checkout'],
    callCount: 100,
    p50Duration: undefined,
    p90Duration: undefined,
    p99Duration: undefined,
    faultRate: undefined,
    errorRate: undefined,
    availability: undefined,
  });

  const defaultParams = {
    dependencies: [
      createDependency('cart', 'AddItem'),
      createDependency('payment', 'ProcessPayment'),
    ],
    serviceName: 'frontend',
    environment: 'production',
    startTime: new Date('2024-01-01T00:00:00Z'),
    endTime: new Date('2024-01-01T01:00:00Z'),
    prometheusConnectionId: 'prometheus-1',
  };

  // Create mock PromQL response (data frame format)
  const createMockResponse = (
    rows: Array<{
      remoteService: string;
      remoteOperation: string;
      Value: string;
      percentile?: string;
    }>
  ) => ({
    meta: {
      instantData: {
        rows: rows.map((row) => ({ Time: Date.now(), ...row })),
      },
    },
  });

  beforeEach(() => {
    jest.clearAllMocks();
  });

  describe('initial state', () => {
    it('should return empty metrics when no prometheusConnectionId', async () => {
      const { result } = renderHook(() =>
        useDependencyMetrics({
          ...defaultParams,
          prometheusConnectionId: '',
        })
      );

      await waitFor(() => {
        expect(result.current.isLoading).toBe(false);
      });
      expect(result.current.metrics.size).toBe(0);
      expect(result.current.error).toBeNull();
    });

    it('should return empty metrics when no dependencies', () => {
      const { result } = renderHook(() =>
        useDependencyMetrics({
          ...defaultParams,
          dependencies: [],
        })
      );

      expect(result.current.metrics.size).toBe(0);
    });
  });

  describe('successful fetch', () => {
    it('should fetch and populate metrics for dependencies (data frame format)', async () => {
      // Mock 4 parallel responses (latency percentiles combined into 1)
      // Note: PromQL queries now include unit conversions (* 1000 for latency, * 100 for rates)
      // so mock values represent the already-converted values
      mockExecuteInstantQuery
        .mockResolvedValueOnce(
          createMockResponse([
            { remoteService: 'cart', remoteOperation: 'AddItem', Value: '100', percentile: 'p50' },
            { remoteService: 'cart', remoteOperation: 'AddItem', Value: '200', percentile: 'p90' },
            { remoteService: 'cart', remoteOperation: 'AddItem', Value: '500', percentile: 'p99' },
          ])
        ) // latency percentiles
        .mockResolvedValueOnce(
          createMockResponse([{ remoteService: 'cart', remoteOperation: 'AddItem', Value: '2' }])
        ) // errorRate (percentage)
        .mockResolvedValueOnce(
          createMockResponse([{ remoteService: 'cart', remoteOperation: 'AddItem', Value: '99' }])
        ) // availability (percentage)
        .mockResolvedValueOnce(
          createMockResponse([{ remoteService: 'cart', remoteOperation: 'AddItem', Value: '1000' }])
        ); // requestCount

      const { result } = renderHook(() => useDependencyMetrics(defaultParams));

      expect(result.current.isLoading).toBe(true);

      await waitFor(() => {
        expect(result.current.isLoading).toBe(false);
      });

      expect(result.current.isLoading).toBe(false);
      expect(mockExecuteInstantQuery).toHaveBeenCalledTimes(5);

      // Key is "serviceName:remoteOperation"
      const metrics = result.current.metrics.get('cart:AddItem');
      expect(metrics).toBeDefined();
      expect(metrics?.p50Duration).toBe(100); // 100ms (no JS conversion)
      expect(metrics?.p90Duration).toBe(200);
      expect(metrics?.p99Duration).toBe(500);
      expect(metrics?.errorRate).toBe(2);
      expect(metrics?.availability).toBe(99); // 99% (no JS conversion)
      expect(metrics?.requestCount).toBe(1000);
    });

    it('should handle traditional Prometheus response format', async () => {
      // Combined latency percentiles response with percentile labels
      mockExecuteInstantQuery
        .mockResolvedValueOnce({
          data: {
            result: [
              {
                metric: { remoteService: 'cart', remoteOperation: 'AddItem', percentile: 'p50' },
                values: [[Date.now() / 1000, '150']],
              },
              {
                metric: { remoteService: 'cart', remoteOperation: 'AddItem', percentile: 'p90' },
                values: [[Date.now() / 1000, '300']],
              },
              {
                metric: { remoteService: 'cart', remoteOperation: 'AddItem', percentile: 'p99' },
                values: [[Date.now() / 1000, '600']],
              },
            ],
          },
        })
        .mockResolvedValue({ data: { result: [] } }); // Rest return empty

      const { result } = renderHook(() => useDependencyMetrics(defaultParams));

      await waitFor(() => {
        expect(result.current.isLoading).toBe(false);
      });

      const metrics = result.current.metrics.get('cart:AddItem');
      expect(metrics?.p50Duration).toBe(150);
      expect(metrics?.p90Duration).toBe(300);
      expect(metrics?.p99Duration).toBe(600);
    });

    it('should initialize metrics to default values when no data returned', async () => {
      mockExecuteInstantQuery.mockResolvedValue({ data: { result: [] } });

      const { result } = renderHook(() => useDependencyMetrics(defaultParams));

      await waitFor(() => {
        expect(result.current.isLoading).toBe(false);
      });

      // All dependencies should have default metrics
      expect(result.current.metrics.size).toBe(2);
      const metrics = result.current.metrics.get('cart:AddItem');
      expect(metrics?.p50Duration).toBe(0);
      expect(metrics?.p90Duration).toBe(0);
      expect(metrics?.p99Duration).toBe(0);
      expect(metrics?.errorRate).toBe(0);
      expect(metrics?.availability).toBe(0);
      expect(metrics?.requestCount).toBe(0);
    });

    it('should handle NaN values gracefully', async () => {
      mockExecuteInstantQuery.mockResolvedValue(
        createMockResponse([{ remoteService: 'cart', remoteOperation: 'AddItem', Value: 'NaN' }])
      );

      const { result } = renderHook(() => useDependencyMetrics(defaultParams));

      await waitFor(() => {
        expect(result.current.isLoading).toBe(false);
      });

      const metrics = result.current.metrics.get('cart:AddItem');
      expect(metrics?.p50Duration).toBe(0); // NaN converted to 0
    });

    it('should handle multiple dependencies', async () => {
      mockExecuteInstantQuery.mockResolvedValue(
        createMockResponse([
          { remoteService: 'cart', remoteOperation: 'AddItem', Value: '0.1' },
          { remoteService: 'payment', remoteOperation: 'ProcessPayment', Value: '0.2' },
        ])
      );

      const { result } = renderHook(() => useDependencyMetrics(defaultParams));

      await waitFor(() => {
        expect(result.current.isLoading).toBe(false);
      });

      expect(result.current.metrics.size).toBe(2);
      expect(result.current.metrics.has('cart:AddItem')).toBe(true);
      expect(result.current.metrics.has('payment:ProcessPayment')).toBe(true);
    });

    it('should default remoteOperation to unknown when missing', async () => {
      mockExecuteInstantQuery.mockResolvedValue(
        createMockResponse([{ remoteService: 'cart', remoteOperation: '', Value: '0.1' }])
      );

      const paramsWithUnknownOp = {
        ...defaultParams,
        dependencies: [createDependency('cart', 'unknown')],
      };

      const { result } = renderHook(() => useDependencyMetrics(paramsWithUnknownOp));

      await waitFor(() => {
        expect(result.current.isLoading).toBe(false);
      });

      // Response has empty remoteOperation which defaults to 'unknown'
      expect(result.current.metrics.has('cart:unknown')).toBe(true);
    });
  });

  describe('fault rate and failed queries', () => {
    const row = (Value: string) => ({ remoteService: 'cart', remoteOperation: 'AddItem', Value });

    it('returns the fault rate (5xx) separately from the error rate (4xx)', async () => {
      // Order: latency, error rate, availability, request count, fault rate.
      mockExecuteInstantQuery
        .mockResolvedValueOnce(createMockResponse([]))
        .mockResolvedValueOnce(createMockResponse([row('0')]))
        .mockResolvedValueOnce(createMockResponse([row('86')]))
        .mockResolvedValueOnce(createMockResponse([row('50')]))
        .mockResolvedValueOnce(createMockResponse([row('14')]));
      const { result } = renderHook(() => useDependencyMetrics(defaultParams));
      await waitFor(() => expect(result.current.isLoading).toBe(false));
      const m = result.current.metrics.get('cart:AddItem');
      expect(m?.errorRate).toBe(0);
      expect(m?.faultRate).toBe(14);
      expect(m?.availability).toBe(86);
    });

    it('leaves a column undefined (not 0%) when its query failed', async () => {
      jest.spyOn(console, 'error').mockImplementation(() => {});
      mockExecuteInstantQuery
        .mockResolvedValueOnce(createMockResponse([]))
        .mockResolvedValueOnce(createMockResponse([row('0')]))
        .mockRejectedValueOnce(new Error('availability query failed'))
        .mockResolvedValueOnce(createMockResponse([row('50')]))
        .mockResolvedValueOnce(createMockResponse([row('14')]));
      const { result } = renderHook(() => useDependencyMetrics(defaultParams));
      await waitFor(() => expect(result.current.isLoading).toBe(false));
      const m = result.current.metrics.get('cart:AddItem');
      expect(m?.availability).toBeUndefined();
      expect(m?.faultRate).toBe(14);
    });
  });

  describe('error handling', () => {
    it('should set error state on fetch failure', async () => {
      const mockError = new Error('PromQL query failed');
      mockExecuteInstantQuery.mockRejectedValue(mockError);

      const { result } = renderHook(() => useDependencyMetrics(defaultParams));

      await waitFor(() => {
        expect(result.current.isLoading).toBe(false);
      });

      expect(result.current.error).toEqual(mockError);
      expect(result.current.isLoading).toBe(false);
    });

    it('should wrap non-Error throws', async () => {
      mockExecuteInstantQuery.mockRejectedValue('string error');

      const { result } = renderHook(() => useDependencyMetrics(defaultParams));

      await waitFor(() => {
        expect(result.current.isLoading).toBe(false);
      });

      expect(result.current.error).toBeInstanceOf(Error);
      expect(result.current.error?.message).toBe('Failed to fetch some dependency metrics');
    });
  });

  describe('parameter changes', () => {
    it('joins a re-fetched dependencies list without re-sending the queries', async () => {
      mockExecuteInstantQuery.mockResolvedValue({ data: { result: [] } });

      const { result, rerender } = renderHook(({ params }) => useDependencyMetrics(params), {
        initialProps: { params: defaultParams },
      });

      await waitFor(() => {
        expect(result.current.isLoading).toBe(false);
      });

      const initialCallCount = mockExecuteInstantQuery.mock.calls.length;

      rerender({
        params: {
          ...defaultParams,
          dependencies: [createDependency('new-service', 'NewOperation')],
        },
      });

      await waitFor(() => {
        expect(result.current.isLoading).toBe(false);
      });

      // The queries depend only on service + time range; a new list (e.g. the PPL
      // response for a new range) is joined onto the existing responses.
      expect(mockExecuteInstantQuery.mock.calls.length).toBe(initialCallCount);
      expect(result.current.metrics.has('new-service:NewOperation')).toBe(true);
    });

    it('should refetch when refreshTrigger changes', async () => {
      mockExecuteInstantQuery.mockResolvedValue({ data: { result: [] } });

      const { result, rerender } = renderHook(({ params }) => useDependencyMetrics(params), {
        initialProps: { params: { ...defaultParams, refreshTrigger: 0 } },
      });

      await waitFor(() => {
        expect(result.current.isLoading).toBe(false);
      });

      const initialCallCount = mockExecuteInstantQuery.mock.calls.length;

      rerender({
        params: { ...defaultParams, refreshTrigger: 1 },
      });

      await waitFor(() => {
        expect(result.current.isLoading).toBe(false);
      });

      expect(mockExecuteInstantQuery.mock.calls.length).toBeGreaterThan(initialCallCount);
    });
  });

  describe('query parameters', () => {
    it('should use actual time range from params', async () => {
      mockExecuteInstantQuery.mockResolvedValue({ data: { result: [] } });

      const { result } = renderHook(() => useDependencyMetrics(defaultParams));

      await waitFor(() => {
        expect(result.current.isLoading).toBe(false);
      });

      // Check that queries use the end time from params (instant queries use time, not startTime/endTime)
      const call = mockExecuteInstantQuery.mock.calls[0][0];
      const expectedEndTime = Math.floor(defaultParams.endTime.getTime() / 1000);
      expect(call.time).toBe(expectedEndTime);
    });
  });

  describe('key generation', () => {
    it('should generate correct key from serviceName and remoteOperation', async () => {
      mockExecuteInstantQuery.mockResolvedValue({ data: { result: [] } });

      const { result } = renderHook(() => useDependencyMetrics(defaultParams));

      await waitFor(() => {
        expect(result.current.isLoading).toBe(false);
      });

      // Keys should be "serviceName:remoteOperation"
      expect(result.current.metrics.has('cart:AddItem')).toBe(true);
      expect(result.current.metrics.has('payment:ProcessPayment')).toBe(true);
    });
  });

  describe('prometheus connection meta', () => {
    it('should construct PromQLSearchService with meta sourced from APM config context', () => {
      renderHook(() => useDependencyMetrics(defaultParams));

      expect(PromQLSearchService).toHaveBeenCalledWith('prometheus-1', mockConfigMeta);
    });

    it('should pass undefined meta when the config has no connection meta', () => {
      (useApmConfig as jest.Mock).mockReturnValueOnce({ config: null });

      renderHook(() => useDependencyMetrics(defaultParams));

      expect(PromQLSearchService).toHaveBeenCalledWith('prometheus-1', undefined);
    });
  });

  describe('refetch', () => {
    it('re-runs the metrics queries even when no other input changed', async () => {
      mockExecuteInstantQuery.mockResolvedValue(createMockResponse([]));
      const { result } = renderHook(() => useDependencyMetrics(defaultParams));
      await waitFor(() => expect(result.current.isLoading).toBe(false));
      const callsAfterFirstLoad = mockExecuteInstantQuery.mock.calls.length;
      expect(callsAfterFirstLoad).toBe(5);

      act(() => result.current.refetch());
      await waitFor(() => expect(mockExecuteInstantQuery.mock.calls.length).toBe(10));
    });
  });
});
