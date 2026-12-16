/*
 * Copyright OpenSearch Contributors
 * SPDX-License-Identifier: Apache-2.0
 */

import { useEffect, useMemo, useState } from 'react';
import { PromQLSearchService } from '../../query_services/promql_search_service';
import { useApmConfig } from '../../config/apm_config_context';
import { TimeRange } from '../../common/types/service_details_types';
import { getTimeInSeconds, parseTimeRange } from '../utils/time_utils';

export interface UseInstantValueParams {
  /** Empty or undefined: nothing is fetched. */
  query?: string;
  timeRange: TimeRange;
  prometheusConnectionId: string;
  refreshTrigger?: number;
}

export interface UseInstantValueResult {
  value: number | null;
  isLoading: boolean;
  error: Error | null;
}

/** First numeric value of an instant-query response (data frame, or Prometheus result). */
export const extractInstantValue = (response: any): number | null => {
  const rows = response?.meta?.instantData?.rows;
  if (Array.isArray(rows) && rows.length > 0) {
    const value = parseFloat(rows[0].Value);
    return isNaN(value) ? null : value;
  }
  const result = response?.body?.data?.result || response?.data?.result || response?.result;
  if (Array.isArray(result) && result.length > 0) {
    const raw = result[0]?.value?.[1];
    const value = parseFloat(raw);
    return isNaN(value) ? null : value;
  }
  return null;
};

/**
 * One instant value evaluated at the end of the time range. Used for headline numbers that must
 * be the same ratio-of-sums over the window as the catalog and top lists.
 */
export const useInstantValue = ({
  query,
  timeRange,
  prometheusConnectionId,
  refreshTrigger,
}: UseInstantValueParams): UseInstantValueResult => {
  const { config } = useApmConfig();
  const meta = config?.prometheusDataSource?.meta;
  const service = useMemo(
    () => (prometheusConnectionId ? new PromQLSearchService(prometheusConnectionId, meta) : null),
    [prometheusConnectionId, meta]
  );
  const [state, setState] = useState<UseInstantValueResult>({
    value: null,
    isLoading: Boolean(query),
    error: null,
  });

  useEffect(() => {
    if (!query || !service) {
      // Keep the same state object when nothing changes, so a caller whose config identity is
      // not stable cannot re-render in a loop.
      setState((prev) =>
        prev.value === null && !prev.isLoading && prev.error === null
          ? prev
          : { value: null, isLoading: false, error: null }
      );
      return;
    }
    const controller = new AbortController();
    setState((prev) => ({ ...prev, isLoading: true, error: null }));
    let time: number;
    try {
      time = getTimeInSeconds(parseTimeRange(timeRange).endTime);
    } catch (e) {
      setState({ value: null, isLoading: false, error: e as Error });
      return;
    }
    service
      .executeInstantQuery({ query, time, signal: controller.signal })
      .then((response) => {
        if (controller.signal.aborted) return;
        setState({ value: extractInstantValue(response), isLoading: false, error: null });
      })
      .catch((e) => {
        if (controller.signal.aborted) return;
        setState({
          value: null,
          isLoading: false,
          error: e instanceof Error ? e : new Error('Failed to load value'),
        });
      });
    return () => controller.abort();
  }, [query, service, timeRange, refreshTrigger]);

  return state;
};
