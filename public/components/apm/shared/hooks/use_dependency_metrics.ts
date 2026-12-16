/*
 * Copyright OpenSearch Contributors
 * SPDX-License-Identifier: Apache-2.0
 */

import { useState, useEffect, useMemo, useCallback } from 'react';
import { PromQLSearchService } from '../../query_services/promql_search_service';
import { useApmConfig } from '../../config/apm_config_context';
import { DependencyMetrics, GroupedDependency } from '../../common/types/service_details_types';
import { calculateTimeRangeDuration } from '../utils/time_utils';
import {
  getQueryAllDependenciesLatencyPercentiles,
  getQueryAllDependenciesErrorRateAvg,
  getQueryAllDependenciesFaultRateAvg,
  getQueryAllDependenciesAvailabilityAvg,
  getQueryAllDependenciesRequestCountTotal,
} from '../../query_services/query_requests/promql_queries';

export interface UseDependencyMetricsParams {
  dependencies: GroupedDependency[];
  serviceName: string;
  environment: string;
  startTime: Date;
  endTime: Date;
  prometheusConnectionId: string;
  refreshTrigger?: number;
}

export interface UseDependencyMetricsResult {
  metrics: Map<string, DependencyMetrics>; // Key: "remoteService:remoteOperation"
  isLoading: boolean;
  error: Error | null;
}

interface MetricResponses {
  latency: unknown;
  faultRate: unknown;
  errorRate: unknown;
  availability: unknown;
  requestCount: unknown;
}

/**
 * Hook for fetching Prometheus metrics for dependency table columns
 *
 * Fetches metrics for all dependencies in parallel:
 * - Latency percentiles (p50, p90, p99) from Prometheus
 * - Error rate from Prometheus
 * - Availability from Prometheus
 *
 * Uses the time range specified in params for querying.
 */
export const useDependencyMetrics = (
  params: UseDependencyMetricsParams
): UseDependencyMetricsResult => {
  // Raw PromQL responses. The queries depend only on the service and time
  // range, not on the dependencies list, so the list is joined in at render time (see
  // `metrics`): a list re-fetch (new array on every PPL response) does not
  // re-send the queries.
  const [responses, setResponses] = useState<MetricResponses | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<Error | null>(null);
  // Bumped by `refetch` so the metrics queries re-run even when no other dependency changed.
  const [retryCount, setRetryCount] = useState(0);
  const refetch = useCallback(() => setRetryCount((c) => c + 1), []);

  // Source the Prometheus connection meta from the APM config context, matching the
  // working pattern in useServiceMapMetrics.
  const { config } = useApmConfig();
  const prometheusConnectionMeta = config?.prometheusDataSource?.meta;

  const hasDependencies = (params.dependencies?.length ?? 0) > 0;

  const promqlService = useMemo(() => {
    if (!params.prometheusConnectionId) {
      return null;
    }
    return new PromQLSearchService(params.prometheusConnectionId, prometheusConnectionMeta);
  }, [params.prometheusConnectionId, prometheusConnectionMeta]);

  useEffect(() => {
    if (!hasDependencies || !promqlService) {
      setResponses(null);
      setIsLoading(false);
      return;
    }

    const abortController = new AbortController();

    const fetchMetrics = async () => {
      setIsLoading(true);
      setError(null);

      const timeRangeDuration = calculateTimeRangeDuration(params.startTime, params.endTime);
      const time = Math.floor(params.endTime.getTime() / 1000);

      // Settle each query independently so one failed query cannot blank every column.
      const [
        latencyResult,
        errorRateResult,
        availabilityResult,
        requestCountResult,
        faultRateResult,
      ] = await Promise.allSettled([
        promqlService.executeInstantQuery({
          query: getQueryAllDependenciesLatencyPercentiles(
            params.environment,
            params.serviceName,
            timeRangeDuration
          ),
          time,
          signal: abortController.signal,
        }),
        promqlService.executeInstantQuery({
          query: getQueryAllDependenciesErrorRateAvg(
            params.environment,
            params.serviceName,
            timeRangeDuration
          ),
          time,
          signal: abortController.signal,
        }),
        promqlService.executeInstantQuery({
          query: getQueryAllDependenciesAvailabilityAvg(
            params.environment,
            params.serviceName,
            timeRangeDuration
          ),
          time,
          signal: abortController.signal,
        }),
        promqlService.executeInstantQuery({
          query: getQueryAllDependenciesRequestCountTotal(
            params.environment,
            params.serviceName,
            timeRangeDuration
          ),
          time,
          signal: abortController.signal,
        }),
        promqlService.executeInstantQuery({
          query: getQueryAllDependenciesFaultRateAvg(
            params.environment,
            params.serviceName,
            timeRangeDuration
          ),
          time,
          signal: abortController.signal,
        }),
      ]);

      if (abortController.signal.aborted) return;

      const valueOf = (r: PromiseSettledResult<any>) =>
        r.status === 'fulfilled' ? r.value : undefined;

      // Missing (rejected) responses leave the defaulted 0 values in place.
      setResponses({
        latency: valueOf(latencyResult),
        faultRate: valueOf(faultRateResult),
        errorRate: valueOf(errorRateResult),
        availability: valueOf(availabilityResult),
        requestCount: valueOf(requestCountResult),
      });

      const firstRejection = [
        latencyResult,
        errorRateResult,
        availabilityResult,
        requestCountResult,
        faultRateResult,
      ].find((r): r is PromiseRejectedResult => r.status === 'rejected');
      if (firstRejection) {
        console.error(
          '[useDependencyMetrics] Partial failure fetching metrics:',
          firstRejection.reason
        );
        setError(
          firstRejection.reason instanceof Error
            ? firstRejection.reason
            : new Error('Failed to fetch some dependency metrics')
        );
      }
      setIsLoading(false);
    };

    fetchMetrics();

    return () => abortController.abort();
  }, [
    hasDependencies,
    params.serviceName,
    params.environment,
    params.startTime,
    params.endTime,
    params.prometheusConnectionId,
    params.refreshTrigger,
    retryCount,
    promqlService,
  ]);

  // Join the latest responses onto the current dependencies list.
  const metrics = useMemo(() => {
    const metricsMap = new Map<string, DependencyMetrics>();
    if (!responses) return metricsMap;
    (params.dependencies ?? []).forEach((dep) => {
      metricsMap.set(`${dep.serviceName}:${dep.remoteOperation}`, {
        p50Duration: 0,
        p90Duration: 0,
        p99Duration: 0,
        // A failed query leaves its columns undefined ("-"), never a false 0%.
        faultRate: responses.faultRate === undefined ? undefined : 0,
        errorRate: responses.errorRate === undefined ? undefined : 0,
        availability: responses.availability === undefined ? undefined : 0,
        requestCount: 0,
      });
    });
    extractPercentilesByDependency(responses.latency, metricsMap);
    extractMetricsByDependency(responses.faultRate, metricsMap, 'faultRate');
    extractMetricsByDependency(responses.errorRate, metricsMap, 'errorRate');
    extractMetricsByDependency(responses.availability, metricsMap, 'availability');
    extractMetricsByDependency(responses.requestCount, metricsMap, 'requestCount');
    return metricsMap;
  }, [params.dependencies, responses]);

  return { metrics, isLoading, error, refetch };
};

const PERCENTILE_FIELD_MAP: Record<string, keyof DependencyMetrics> = {
  p50: 'p50Duration',
  p90: 'p90Duration',
  p99: 'p99Duration',
};

/**
 * Extract latency percentiles from a combined PromQL response with "percentile" labels.
 * Each row/series has a "percentile" label (p50, p90, p99), "remoteService", and "remoteOperation" labels.
 */
function extractPercentilesByDependency(
  response: any,
  metricsMap: Map<string, DependencyMetrics>
): void {
  if (!response) return;
  try {
    if (response?.meta?.instantData?.rows) {
      const rows = response.meta.instantData.rows;
      if (!Array.isArray(rows)) return;

      rows.forEach((row: any) => {
        const remoteService = row.remoteService;
        const remoteOperation = row.remoteOperation || 'unknown';
        const percentile = row.percentile;
        const field = PERCENTILE_FIELD_MAP[percentile];
        if (!remoteService || !field) return;

        const key = `${remoteService}:${remoteOperation}`;
        const rawValue = parseFloat(row.Value);
        const value = isNaN(rawValue) ? 0 : rawValue;
        const metrics = metricsMap.get(key);
        if (metrics) {
          (metrics as any)[field] = value;
        }
      });
      return;
    }

    const results = response.body?.data?.result || response?.data?.result || response?.result || [];
    if (!Array.isArray(results)) return;

    results.forEach((series: any) => {
      const remoteService = series.metric?.remoteService;
      const remoteOperation = series.metric?.remoteOperation || 'unknown';
      const percentile = series.metric?.percentile;
      const field = PERCENTILE_FIELD_MAP[percentile];
      if (!remoteService || !field) return;

      const key = `${remoteService}:${remoteOperation}`;
      const values = series.values || [];
      if (values.length === 0) return;

      const lastValue = values[values.length - 1];
      const rawValue = parseFloat(lastValue[1]);
      const value = isNaN(rawValue) ? 0 : rawValue;
      const metrics = metricsMap.get(key);
      if (metrics) {
        (metrics as any)[field] = value;
      }
    });
  } catch (e) {
    console.error('[extractPercentilesByDependency] Failed to extract latency percentiles:', e);
  }
}

/**
 * Extract metrics from consolidated PromQL response and populate metrics map
 * Note: Unit conversions are done in PromQL queries, not here
 * @param response PromQL response with multiple time series (one per dependency)
 * @param metricsMap Map to populate with metrics (key: "remoteService:remoteOperation")
 * @param metricField Field name to set in DependencyMetrics
 */
function extractMetricsByDependency(
  response: any,
  metricsMap: Map<string, DependencyMetrics>,
  metricField: keyof DependencyMetrics
): void {
  if (!response) return;
  try {
    // Handle data frame format (query enhancements plugin response)
    // Response structure: { meta: { instantData: { rows: [{Time, remoteService, remoteOperation, Value}] } } }
    if (response?.meta?.instantData?.rows) {
      const rows = response.meta.instantData.rows;

      if (!Array.isArray(rows)) {
        console.warn(`[extractMetricsByDependency] Expected rows array, got:`, typeof rows);
        return;
      }

      rows.forEach((row: any) => {
        const remoteService = row.remoteService;
        const remoteOperation = row.remoteOperation || 'unknown';
        const rawValue = parseFloat(row.Value);

        if (!remoteService) {
          return;
        }

        const key = `${remoteService}:${remoteOperation}`;
        const value = isNaN(rawValue) ? 0 : rawValue;

        // Update metrics map
        const metrics = metricsMap.get(key);
        if (metrics) {
          (metrics as any)[metricField] = value;
        }
      });
      return;
    }

    // Fallback: Handle traditional Prometheus response format
    // Response structure: { data: { result: [{metric: {remoteService: "...", remoteOperation: "..."}, values: [...]}] } }
    const results = response.body?.data?.result || response?.data?.result || response?.result || [];

    if (!Array.isArray(results)) {
      console.warn(`[extractMetricsByDependency] Expected array, got:`, typeof results);
      return;
    }

    results.forEach((series: any) => {
      // Get dependency info from metric labels
      const remoteService = series.metric?.remoteService;
      const remoteOperation = series.metric?.remoteOperation || 'unknown';

      if (!remoteService) {
        return;
      }

      const key = `${remoteService}:${remoteOperation}`;

      // Get latest value from time series
      const values = series.values || [];
      if (values.length === 0) {
        return;
      }

      const lastValue = values[values.length - 1];
      const rawValue = parseFloat(lastValue[1]);
      const value = isNaN(rawValue) ? 0 : rawValue;

      // Update metrics map
      const metrics = metricsMap.get(key);
      if (metrics) {
        (metrics as any)[metricField] = value;
      }
    });
  } catch (e) {
    console.error(`[extractMetricsByDependency] Failed to extract ${metricField}:`, e);
  }
}
