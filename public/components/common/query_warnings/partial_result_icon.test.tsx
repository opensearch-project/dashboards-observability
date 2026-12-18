/*
 * Copyright OpenSearch Contributors
 * SPDX-License-Identifier: Apache-2.0
 */

import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { PartialResultIcon, hasPartialResult } from './partial_result_icon';

const partial = (message: string) => ({
  type: 'PARTIAL_RESULT',
  message,
  detail: '_shards: total 11, successful 9, skipped 0, failed 0',
});

describe('hasPartialResult', () => {
  it('is true only when a PARTIAL_RESULT warning is present', () => {
    expect(hasPartialResult([partial('x')])).toBe(true);
    expect(hasPartialResult([{ type: 'DEPRECATION', message: 'old' }])).toBe(false);
    expect(hasPartialResult([])).toBe(false);
    expect(hasPartialResult(undefined)).toBe(false);
  });
});

describe('PartialResultIcon', () => {
  it('renders nothing for a complete result or another warning type', () => {
    const { container, rerender } = render(<PartialResultIcon warnings={[]} />);
    expect(container).toBeEmptyDOMElement();
    rerender(<PartialResultIcon warnings={[{ type: 'DEPRECATION', message: 'old' }]} />);
    expect(container).toBeEmptyDOMElement();
    rerender(<PartialResultIcon />);
    expect(container).toBeEmptyDOMElement();
  });

  it('is a focusable icon that says what is wrong on hover, without the backend lead-in', async () => {
    render(
      <PartialResultIcon
        warnings={[partial('Results are partial: 2 of 11 shards did not return data.')]}
      />
    );
    const icon = screen.getByTestId('obsPartialResultIcon');
    expect(icon).toHaveAttribute('aria-label', 'Partial results');
    expect(icon).toHaveAttribute('tabindex', '0');

    fireEvent.mouseOver(icon);
    expect(await screen.findByText('2 of 11 shards did not return data.')).toBeInTheDocument();
    expect(screen.queryByText(/Results are partial/)).not.toBeInTheDocument();
  });

  it('lists a message once when the same shortfall was reported by several queries', async () => {
    const same = partial('Results are partial: 2 of 11 shards did not return data.');
    render(<PartialResultIcon warnings={[same, { ...same }]} />);
    fireEvent.mouseOver(screen.getByTestId('obsPartialResultIcon'));
    expect(await screen.findByText('2 of 11 shards did not return data.')).toBeInTheDocument();
  });
});
