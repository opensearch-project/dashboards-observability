/*
 * Copyright OpenSearch Contributors
 * SPDX-License-Identifier: Apache-2.0
 */

import { isUnavailableError, retryOnceIfUnavailable } from '../retry_unavailable';

const unavailable = () =>
  Object.assign(new Error('Service Unavailable'), { body: { statusCode: 503 } });

describe('isUnavailableError', () => {
  it('recognises 503 shapes', () => {
    expect(isUnavailableError(unavailable())).toBe(true);
    expect(isUnavailableError({ response: { status: 503 } })).toBe(true);
    expect(isUnavailableError(new Error('details: No Living connections'))).toBe(true);
  });

  it('ignores other failures and aborts', () => {
    expect(isUnavailableError(new Error('PromQL parse error'))).toBe(false);
    expect(isUnavailableError(Object.assign(new Error('x'), { name: 'AbortError' }))).toBe(false);
    expect(isUnavailableError(null)).toBe(false);
  });
});

describe('retryOnceIfUnavailable', () => {
  it('returns the first result without retrying', async () => {
    const fn = jest.fn().mockResolvedValue('ok');
    await expect(retryOnceIfUnavailable(fn, undefined, 0)).resolves.toBe('ok');
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it('retries once after a 503 and returns the second result', async () => {
    const fn = jest.fn().mockRejectedValueOnce(unavailable()).mockResolvedValue('ok');
    await expect(retryOnceIfUnavailable(fn, undefined, 0)).resolves.toBe('ok');
    expect(fn).toHaveBeenCalledTimes(2);
  });

  it('gives up after one retry', async () => {
    const fn = jest.fn().mockRejectedValue(unavailable());
    await expect(retryOnceIfUnavailable(fn, undefined, 0)).rejects.toThrow('Service Unavailable');
    expect(fn).toHaveBeenCalledTimes(2);
  });

  it('does not retry other errors', async () => {
    const fn = jest.fn().mockRejectedValue(new Error('bad query'));
    await expect(retryOnceIfUnavailable(fn, undefined, 0)).rejects.toThrow('bad query');
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it('does not retry when aborted during the wait', async () => {
    const controller = new AbortController();
    const fn = jest.fn().mockRejectedValue(unavailable());
    const promise = retryOnceIfUnavailable(fn, controller.signal, 10_000);
    await Promise.resolve();
    controller.abort();
    await expect(promise).rejects.toMatchObject({ name: 'AbortError' });
    expect(fn).toHaveBeenCalledTimes(1);
  });
});
