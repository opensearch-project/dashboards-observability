/*
 * Copyright OpenSearch Contributors
 * SPDX-License-Identifier: Apache-2.0
 */

import { useEffect, useState } from 'react';

/** Loading shows a "still loading" notice with Retry after this long. */
export const SLOW_AFTER_MS = 10_000;
/** After this long loading is reported as a timeout (eng to confirm the final value). */
export const TIMEOUT_AFTER_MS = 30_000;

export type LoadingPhase = 'idle' | 'loading' | 'slow' | 'timeout';

/**
 * How long a load has been going, as a phase: `loading`, then `slow` (still loading, offer Retry)
 * and `timeout` (switch to the error state). `idle` when nothing is loading. Changing `resetKey`
 * (a Retry) restarts the clock. A timeout is a message, not an abort: if the data arrives later
 * the caller stops loading and shows it.
 */
export const useLoadingPhase = (
  isLoading: boolean,
  resetKey: number = 0,
  slowAfterMs: number = SLOW_AFTER_MS,
  timeoutAfterMs: number = TIMEOUT_AFTER_MS
): LoadingPhase => {
  const [phase, setPhase] = useState<LoadingPhase>(isLoading ? 'loading' : 'idle');

  useEffect(() => {
    if (!isLoading) {
      setPhase('idle');
      return;
    }
    setPhase('loading');
    const slow = setTimeout(() => setPhase('slow'), slowAfterMs);
    const timeout = setTimeout(() => setPhase('timeout'), timeoutAfterMs);
    return () => {
      clearTimeout(slow);
      clearTimeout(timeout);
    };
  }, [isLoading, resetKey, slowAfterMs, timeoutAfterMs]);

  // Report `loading` on the very first render of a load, before the effect has run.
  return isLoading && phase === 'idle' ? 'loading' : phase;
};
