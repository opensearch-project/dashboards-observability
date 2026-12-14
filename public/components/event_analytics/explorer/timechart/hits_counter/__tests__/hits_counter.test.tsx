/*
 * Copyright OpenSearch Contributors
 * SPDX-License-Identifier: Apache-2.0
 */

import { render, screen, waitFor } from '@testing-library/react';
import React from 'react';
import { HitsCounter } from '../hits_counter';

describe('Hits counter component', () => {
  it('Renders hits counter', async () => {
    const onResetQuery = jest.fn();

    render(<HitsCounter hits={815} showResetButton={false} onResetQuery={onResetQuery} />);

    await waitFor(() => {
      expect(document.body).toMatchSnapshot();
    });
  });

  it('shows a partial-result icon beside the count only when the query came back partial', () => {
    const partial = {
      type: 'PARTIAL_RESULT',
      message: 'Results are partial: 2 of 11 shards did not return data.',
    };
    const { rerender } = render(
      <HitsCounter hits={5} showResetButton={false} onResetQuery={jest.fn()} warnings={[partial]} />
    );
    expect(screen.getByTestId('obsPartialResultIcon')).toBeInTheDocument();

    rerender(
      <HitsCounter hits={5} showResetButton={false} onResetQuery={jest.fn()} warnings={[]} />
    );
    expect(screen.queryByTestId('obsPartialResultIcon')).not.toBeInTheDocument();
  });
});
