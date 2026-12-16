/*
 * Copyright OpenSearch Contributors
 * SPDX-License-Identifier: Apache-2.0
 */

/** One retry is enough for a dropped connection; more would pile load onto an overloaded backend. */
export const UNAVAILABLE_RETRY_DELAY_MS = 1000;

/**
 * Whether a failed query looks like the backend being briefly unreachable (HTTP 503, e.g. the
 * data source reporting "No Living connections"), as opposed to a bad query or an abort.
 */
export const isUnavailableError = (error: unknown): boolean => {
  const e = error as {
    name?: string;
    message?: string;
    response?: { status?: number };
    body?: { statusCode?: number; message?: string };
  } | null;
  if (!e || e.name === 'AbortError') return false;
  if (e.response?.status === 503 || e.body?.statusCode === 503) return true;
  return /\b503\b|Service Unavailable|No Living connections/i.test(
    `${e.message ?? ''} ${e.body?.message ?? ''}`
  );
};

/**
 * Run `fn`; if it fails with a 503-style error, wait briefly and run it once more. Aborting
 * `signal` during the wait rejects with an AbortError instead of retrying.
 */
export async function retryOnceIfUnavailable<T>(
  fn: () => Promise<T>,
  signal?: AbortSignal,
  delayMs: number = UNAVAILABLE_RETRY_DELAY_MS
): Promise<T> {
  try {
    return await fn();
  } catch (error) {
    if (!isUnavailableError(error) || signal?.aborted) throw error;
    await new Promise<void>((resolve, reject) => {
      const onAbort = () => {
        clearTimeout(timer);
        const err = new Error('Retry aborted');
        err.name = 'AbortError';
        reject(err);
      };
      const timer = setTimeout(() => {
        signal?.removeEventListener('abort', onAbort);
        resolve();
      }, delayMs);
      signal?.addEventListener('abort', onAbort, { once: true });
    });
    return fn();
  }
}
