/*
 * Copyright OpenSearch Contributors
 * SPDX-License-Identifier: Apache-2.0
 */

import React from 'react';
import { render, screen } from '@testing-library/react';
import {
  HEADER_COMPACT_BELOW,
  SERVICE_TITLE_MIN_WIDTH,
  ServiceHeaderTimePicker,
  ServiceTitle,
  isCompactHeader,
  titleMaxWidth,
} from '../service_header';

jest.mock('../time_filter', () => ({
  TimeRangePicker: () => <div data-test-subj="picker" />,
}));

describe('header layout rules', () => {
  it('is compact only below the threshold, and not before it is measured', () => {
    expect(isCompactHeader(null)).toBe(false);
    expect(isCompactHeader(HEADER_COMPACT_BELOW - 1)).toBe(true);
    expect(isCompactHeader(HEADER_COMPACT_BELOW)).toBe(false);
  });

  it('gives the title what the controls leave, never below the minimum', () => {
    expect(titleMaxWidth(null)).toBeUndefined();
    expect(titleMaxWidth(1392)).toBe(1392 - 780);
    expect(titleMaxWidth(500)).toBe(SERVICE_TITLE_MIN_WIDTH);
  });

  it('gives a compact header a wider title than the full controls would leave', () => {
    const just = HEADER_COMPACT_BELOW - 1;
    expect(titleMaxWidth(just)).toBeGreaterThan(titleMaxWidth(HEADER_COMPACT_BELOW) as number);
  });
});

describe('header components inside a page header', () => {
  const setWidth = (width: number) => {
    jest
      .spyOn(HTMLElement.prototype, 'getBoundingClientRect')
      .mockReturnValue({ width, height: 0, top: 0, left: 0, right: width, bottom: 0 } as DOMRect);
  };
  const inHeader = (ui: React.ReactElement) => (
    <div className="euiHeader" data-test-subj="hdr">
      {ui}
    </div>
  );
  afterEach(() => jest.restoreAllMocks());

  const longName = 'a-very-long-service-name-'.repeat(4);

  it('keeps the title on one line, truncated, with the full name on hover', () => {
    setWidth(1000);
    render(inHeader(<ServiceTitle name={longName} icon={<span />} />));
    const h1 = screen.getByRole('heading', { level: 1 });
    expect(h1).toHaveAttribute('title', longName);
    expect(h1).toHaveStyle({ whiteSpace: 'nowrap', textOverflow: 'ellipsis', overflow: 'hidden' });
    expect(screen.getByTestId('serviceDetailsTitle')).toHaveStyle({ maxWidth: '620px' }); // compact: 1000 - 380
  });

  it('caps the title to the space left by the full controls on a wide header', () => {
    setWidth(1400);
    render(inHeader(<ServiceTitle name="svc" icon={<span />} />));
    expect(screen.getByTestId('serviceDetailsTitle')).toHaveStyle({ maxWidth: '620px' }); // full: 1400 - 780
  });

  it('narrows the time picker when the header is narrow only', () => {
    setWidth(800);
    const { unmount } = render(
      inHeader(
        <ServiceHeaderTimePicker timeRange={{ from: 'now-15m', to: 'now' }} onChange={jest.fn()} />
      )
    );
    expect(screen.getByTestId('serviceHeaderTimePicker')).toHaveClass(
      'apmServiceHeaderPicker--compact'
    );
    unmount();
    setWidth(1400);
    render(
      inHeader(
        <ServiceHeaderTimePicker timeRange={{ from: 'now-15m', to: 'now' }} onChange={jest.fn()} />
      )
    );
    expect(screen.getByTestId('serviceHeaderTimePicker')).not.toHaveClass(
      'apmServiceHeaderPicker--compact'
    );
  });
});
