/*
 * Copyright OpenSearch Contributors
 * SPDX-License-Identifier: Apache-2.0
 */

import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { TruncatedName, middleTruncate } from '../truncated_name';

describe('middleTruncate', () => {
  it('keeps short names whole', () => {
    expect(middleTruncate('Health', 32)).toBe('Health');
  });

  it('keeps the start and the end of long names within maxChars', () => {
    const name = 'POST /donauservice/v2_0/IDonauService/StreamLiveScoreboardUpdates';
    const out = middleTruncate(name, 32);
    expect(out).toHaveLength(32);
    expect(out.startsWith('POST /donau')).toBe(true);
    expect(out.endsWith('ScoreboardUpdates')).toBe(true);
    expect(out).toContain('…');
  });
});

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

  it('middle mode shows the shortened text and keeps the full name for screen readers', () => {
    const name = 'POST /donauservice/v2_0/IDonauService/StreamLiveScoreboardUpdates';
    render(<TruncatedName name={name} middle />);
    expect(screen.getByText(name)).toBeInTheDocument();
    expect(document.querySelector('[aria-hidden="true"]')?.textContent).toContain('…');
  });

  it('shows the full name in a tooltip on hover', async () => {
    render(<TruncatedName name="a-long-service-name" />);
    fireEvent.mouseOver(screen.getByTestId('apmTruncatedName').parentElement as HTMLElement);
    await screen.findByText('a-long-service-name', { selector: '.euiToolTipPopover *' });
  });
});
