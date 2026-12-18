/*
 * Copyright OpenSearch Contributors
 * SPDX-License-Identifier: Apache-2.0
 */

import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { TruncatedName } from '../truncated_name';

const LONG = 'POST /donauservice/v2_0/IDonauService/StreamLiveScoreboardUpdates';

describe('TruncatedName', () => {
  it('renders on one line with an ellipsis style', () => {
    render(<TruncatedName name="a-long-service-name" bold />);
    expect(screen.getByTestId('apmTruncatedName')).toHaveStyle({
      whiteSpace: 'nowrap',
      textOverflow: 'ellipsis',
      fontWeight: 700,
    });
  });

  it('is a link only when clickable', () => {
    const onClick = jest.fn();
    const { rerender } = render(<TruncatedName name="svc" />);
    expect(screen.getByTestId('apmTruncatedName').tagName).toBe('SPAN');
    rerender(<TruncatedName name="svc" onClick={onClick} />);
    fireEvent.click(screen.getByTestId('apmTruncatedName'));
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  describe('middle', () => {
    it('keeps the end of a long name in its own span that never shrinks', () => {
      render(<TruncatedName name={LONG} middle tailChars={14} />);
      const visible = document.querySelector('[aria-hidden="true"]') as HTMLElement;
      const [head, tail] = Array.from(visible.children) as HTMLElement[];
      expect(head.textContent + tail.textContent).toBe(LONG);
      expect(tail.textContent).toBe(LONG.slice(-14));
      expect(tail).toHaveStyle({ flex: 'none' });
      expect(head).toHaveStyle({ textOverflow: 'ellipsis' });
    });

    it('keeps the full name for screen readers', () => {
      render(<TruncatedName name={LONG} middle />);
      expect(screen.getByText(LONG)).toBeInTheDocument();
    });

    it('leaves short names whole', () => {
      render(<TruncatedName name="Health" middle />);
      expect(document.querySelector('[aria-hidden="true"]')).not.toBeInTheDocument();
      expect(screen.getByText('Health')).toBeInTheDocument();
    });
  });

  it('shows the full name in a tooltip on hover', async () => {
    render(<TruncatedName name="a-long-service-name" />);
    fireEvent.mouseOver(screen.getByTestId('apmTruncatedName').parentElement as HTMLElement);
    await screen.findByText('a-long-service-name', { selector: '.euiToolTipPopover *' });
  });
});
