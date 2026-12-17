/*
 * Copyright OpenSearch Contributors
 * SPDX-License-Identifier: Apache-2.0
 */

import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { DependencyCell } from '../dependency_cell';

describe('DependencyCell', () => {
  it('keeps the name on one line with an ellipsis', () => {
    render(<DependencyCell name="postgresql:postgresql" />);
    const cell = screen.getByTestId('apmDependencyCell');
    expect(cell).toHaveTextContent('postgresql:postgresql');
    expect(cell).toHaveStyle({ whiteSpace: 'nowrap', textOverflow: 'ellipsis' });
  });

  it('shows the full name in a tooltip on hover', async () => {
    render(<DependencyCell name="postgresql:postgresql" />);
    fireEvent.mouseOver(screen.getByTestId('apmDependencyCell').parentElement as HTMLElement);
    await waitFor(() =>
      expect(document.querySelector('.euiToolTipPopover')).toHaveTextContent(
        'postgresql:postgresql'
      )
    );
  });

  it('calls onClick', () => {
    const onClick = jest.fn();
    render(<DependencyCell name="db" onClick={onClick} />);
    fireEvent.click(screen.getByTestId('apmDependencyCell'));
    expect(onClick).toHaveBeenCalledTimes(1);
  });
});
