/*
 * Copyright OpenSearch Contributors
 * SPDX-License-Identifier: Apache-2.0
 */

import { renderHook, act } from '@testing-library/react';
import { useLoadingPhase, SLOW_AFTER_MS, TIMEOUT_AFTER_MS } from '../use_loading_phase';

describe('useLoadingPhase', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  it('is idle when nothing is loading', () => {
    const { result } = renderHook(() => useLoadingPhase(false));
    expect(result.current).toBe('idle');
  });

  it('goes loading -> slow (10s) -> timeout (30s)', () => {
    const { result } = renderHook(() => useLoadingPhase(true));
    expect(result.current).toBe('loading');
    act(() => {
      jest.advanceTimersByTime(SLOW_AFTER_MS - 1);
    });
    expect(result.current).toBe('loading');
    act(() => {
      jest.advanceTimersByTime(1);
    });
    expect(result.current).toBe('slow');
    act(() => {
      jest.advanceTimersByTime(TIMEOUT_AFTER_MS - SLOW_AFTER_MS);
    });
    expect(result.current).toBe('timeout');
  });

  it('returns to idle as soon as loading finishes, even after a timeout', () => {
    const { result, rerender } = renderHook(({ loading }) => useLoadingPhase(loading), {
      initialProps: { loading: true },
    });
    act(() => {
      jest.advanceTimersByTime(TIMEOUT_AFTER_MS);
    });
    expect(result.current).toBe('timeout');
    rerender({ loading: false });
    expect(result.current).toBe('idle');
  });

  it('restarts the clock when the reset key changes (Retry)', () => {
    const { result, rerender } = renderHook(({ key }) => useLoadingPhase(true, key), {
      initialProps: { key: 0 },
    });
    act(() => {
      jest.advanceTimersByTime(SLOW_AFTER_MS);
    });
    expect(result.current).toBe('slow');
    rerender({ key: 1 });
    expect(result.current).toBe('loading');
    act(() => {
      jest.advanceTimersByTime(SLOW_AFTER_MS);
    });
    expect(result.current).toBe('slow');
  });

  it('starts a new load from loading, not from the previous phase', () => {
    const { result, rerender } = renderHook(({ loading }) => useLoadingPhase(loading), {
      initialProps: { loading: true },
    });
    act(() => {
      jest.advanceTimersByTime(SLOW_AFTER_MS);
    });
    rerender({ loading: false });
    rerender({ loading: true });
    expect(result.current).toBe('loading');
  });
});
