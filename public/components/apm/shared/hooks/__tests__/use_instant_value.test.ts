/*
 * Copyright OpenSearch Contributors
 * SPDX-License-Identifier: Apache-2.0
 */

import { renderHook, waitFor } from '@testing-library/react';
import { useInstantValue, extractInstantValue } from '../use_instant_value';

const mockExecuteInstantQuery = jest.fn();
jest.mock('../../../query_services/promql_search_service', () => ({
  PromQLSearchService: jest.fn().mockImplementation(() => ({
    executeInstantQuery: mockExecuteInstantQuery,
  })),
}));
const mockConfig = { config: { prometheusDataSource: { meta: {} } } };
jest.mock('../../../config/apm_config_context', () => ({
  useApmConfig: () => mockConfig,
}));

describe('extractInstantValue', () => {
  it('reads the first row of a data frame response', () => {
    expect(extractInstantValue({ meta: { instantData: { rows: [{ Value: '13.95' }] } } })).toBe(
      13.95
    );
  });

  it('reads a Prometheus result', () => {
    expect(extractInstantValue({ data: { result: [{ value: [1, '2.5'] }] } })).toBe(2.5);
  });

  it('is null for empty or non-numeric responses', () => {
    expect(extractInstantValue(undefined)).toBeNull();
    expect(extractInstantValue({ meta: { instantData: { rows: [{ Value: 'NaN' }] } } })).toBeNull();
    expect(extractInstantValue({ data: { result: [] } })).toBeNull();
  });
});

describe('useInstantValue', () => {
  const base = {
    timeRange: { from: '2024-01-01T00:00:00Z', to: '2024-01-01T01:00:00Z' },
    prometheusConnectionId: 'prom',
  };
  beforeEach(() => jest.clearAllMocks());

  it('does not query without a query', () => {
    const { result } = renderHook(() => useInstantValue({ ...base, query: undefined }));
    expect(result.current).toEqual({ value: null, isLoading: false, error: null });
    expect(mockExecuteInstantQuery).not.toHaveBeenCalled();
  });

  it('evaluates the query at the end of the range and returns the value', async () => {
    mockExecuteInstantQuery.mockResolvedValue({
      meta: { instantData: { rows: [{ Value: '8.7' }] } },
    });
    const { result } = renderHook(() => useInstantValue({ ...base, query: 'q' }));
    await waitFor(() => expect(result.current.isLoading).toBe(false));
    expect(result.current.value).toBe(8.7);
    expect(mockExecuteInstantQuery).toHaveBeenCalledWith(
      expect.objectContaining({
        query: 'q',
        time: Math.floor(Date.parse(base.timeRange.to) / 1000),
      })
    );
  });

  it('reports a failure as an error with no value', async () => {
    mockExecuteInstantQuery.mockRejectedValue(new Error('boom'));
    const { result } = renderHook(() => useInstantValue({ ...base, query: 'q' }));
    await waitFor(() => expect(result.current.isLoading).toBe(false));
    expect(result.current.value).toBeNull();
    expect(result.current.error?.message).toBe('boom');
  });
});
