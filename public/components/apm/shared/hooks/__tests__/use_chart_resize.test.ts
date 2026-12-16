/*
 * Copyright OpenSearch Contributors
 * SPDX-License-Identifier: Apache-2.0
 */

import { renderHook } from '@testing-library/react';
import { useChartResize } from '../use_chart_resize';

describe('useChartResize', () => {
  const OriginalRO = (global as any).ResizeObserver;
  let observers: Array<{ cb: () => void; observe: jest.Mock; disconnect: jest.Mock }>;

  beforeEach(() => {
    observers = [];
    (global as any).ResizeObserver = jest.fn().mockImplementation((cb: () => void) => {
      const o = { cb, observe: jest.fn(), disconnect: jest.fn() };
      observers.push(o);
      return o;
    });
    jest.spyOn(window, 'requestAnimationFrame').mockImplementation((fn: FrameRequestCallback) => {
      fn(0);
      return 1;
    });
  });

  afterEach(() => {
    (global as any).ResizeObserver = OriginalRO;
    jest.restoreAllMocks();
  });

  const setup = () => {
    const resize = jest.fn();
    const el = document.createElement('div');
    const hook = renderHook(() => useChartResize({ current: { resize } }, { current: el }));
    return { resize, el, ...hook };
  };

  it('resizes when the container changes size (no window resize)', () => {
    const { resize, el } = setup();
    expect(observers[0].observe).toHaveBeenCalledWith(el);
    observers[0].cb();
    expect(resize).toHaveBeenCalledTimes(1);
  });

  it('resizes on window resize', () => {
    const { resize } = setup();
    window.dispatchEvent(new Event('resize'));
    expect(resize).toHaveBeenCalledTimes(1);
  });

  it('stops observing and listening on unmount', () => {
    const { resize, unmount } = setup();
    unmount();
    expect(observers[0].disconnect).toHaveBeenCalled();
    window.dispatchEvent(new Event('resize'));
    expect(resize).not.toHaveBeenCalled();
  });

  it('attaches to the element once it mounts (rebindKey changes)', () => {
    const resize = jest.fn();
    const ref: { current: HTMLElement | null } = { current: null };
    const { rerender } = renderHook(
      ({ key }) => useChartResize({ current: { resize } }, ref, key),
      {
        initialProps: { key: false },
      }
    );
    // No element yet: nothing to observe.
    expect(observers).toHaveLength(0);
    ref.current = document.createElement('div');
    rerender({ key: true });
    expect(observers[observers.length - 1].observe).toHaveBeenCalledWith(ref.current);
    observers[observers.length - 1].cb();
    expect(resize).toHaveBeenCalledTimes(1);
  });

  it('works without ResizeObserver (window resize only)', () => {
    (global as any).ResizeObserver = undefined;
    const { resize } = setup();
    window.dispatchEvent(new Event('resize'));
    expect(resize).toHaveBeenCalledTimes(1);
  });
});
