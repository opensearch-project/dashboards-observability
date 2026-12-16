/*
 * Copyright OpenSearch Contributors
 * SPDX-License-Identifier: Apache-2.0
 */

import { useEffect, useState, RefObject } from 'react';

/**
 * Width of the OSD page header (`.euiHeader`) that contains `ref`'s element, kept current as the
 * header resizes: window resize, a side panel opening, the nav pinning. Null until measured or
 * when the element is not inside a header. Depends only on the page width, never on the element's
 * own size, so a component can switch layout from it without feeding back.
 */
const MAX_ATTACH_ATTEMPTS = 20;

export const useHeaderWidth = (ref: RefObject<HTMLElement | null>): number | null => {
  const [width, setWidth] = useState<number | null>(null);

  useEffect(() => {
    let frame = 0;
    let attempts = 0;
    let cleanup: (() => void) | undefined;
    // The element can mount before OSD has attached it to the header; look again for a few frames.
    const attach = () => {
      const header = ref.current?.closest('.euiHeader') as HTMLElement | null | undefined;
      if (!header) {
        if (attempts++ < MAX_ATTACH_ATTEMPTS) frame = requestAnimationFrame(attach);
        return;
      }
      const update = () => setWidth(Math.round(header.getBoundingClientRect().width));
      update();
      window.addEventListener('resize', update);
      const observer = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(update) : null;
      observer?.observe(header);
      cleanup = () => {
        window.removeEventListener('resize', update);
        observer?.disconnect();
      };
    };
    attach();
    return () => {
      if (frame) cancelAnimationFrame(frame);
      cleanup?.();
    };
  }, [ref]);

  return width;
};
