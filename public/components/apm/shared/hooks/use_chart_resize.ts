/*
 * Copyright OpenSearch Contributors
 * SPDX-License-Identifier: Apache-2.0
 */

import { useEffect, RefObject, MutableRefObject } from 'react';

/**
 * Resize an ECharts instance with its container: on window resize and whenever the container
 * itself changes size (left nav pinned / unpinned, a side panel opening, a grid reflow), none of
 * which fire a window resize. At most one resize per frame.
 *
 * `rebindKey` should change whenever the container element is mounted or unmounted (a chart div
 * that only renders once data is available), so the observer attaches to the element that exists.
 */
export const useChartResize = (
  chartInstance: MutableRefObject<{ resize: () => void } | null>,
  containerRef: RefObject<HTMLElement | null>,
  rebindKey: unknown = true
): void => {
  useEffect(() => {
    let frame = 0;
    const handleResize = () => {
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        chartInstance.current?.resize();
      });
    };
    window.addEventListener('resize', handleResize);
    const observer =
      typeof ResizeObserver !== 'undefined' && containerRef.current
        ? new ResizeObserver(handleResize)
        : null;
    if (observer && containerRef.current) observer.observe(containerRef.current);
    return () => {
      window.removeEventListener('resize', handleResize);
      observer?.disconnect();
      if (frame) cancelAnimationFrame(frame);
    };
  }, [chartInstance, containerRef, rebindKey]);
};
