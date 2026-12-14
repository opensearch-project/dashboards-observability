/*
 * Copyright OpenSearch Contributors
 * SPDX-License-Identifier: Apache-2.0
 */

import React from 'react';
import { render, screen, waitFor } from '@testing-library/react';
import { SavedObjectVisualization } from '../saved_object_visualization';

const mockFetch = jest.fn();
jest.mock('../../../../common/utils', () => ({
  ...jest.requireActual('../../../../common/utils'),
  getPPLService: () => ({ fetch: (...args: unknown[]) => mockFetch(...args) }),
}));
jest.mock('../charts/helpers', () => ({ getVizContainerProps: () => ({ vis: 'bar' }) }));
jest.mock('../visualization', () => ({
  Visualization: () => <div data-test-subj="mockVisualization" />,
}));
jest.mock('../../common/toast', () => ({ useToast: () => ({ setToast: jest.fn() }) }));

const partial = {
  type: 'PARTIAL_RESULT',
  message: 'Results are partial: 1 of 4 shards did not return data.',
  detail: '_shards: total 4, successful 3, skipped 0, failed 0',
};
const savedVisualization = {
  name: 'Logs by severity',
  query: 'source = logs | stats count() by severityText',
  type: 'bar',
  selected_timestamp: { name: '@timestamp', type: 'timestamp' },
  userConfigs: '{}',
} as any;

const renderVis = (props = {}) =>
  render(<SavedObjectVisualization savedVisualization={savedVisualization} {...props} />);
const icon = () => document.querySelector('[data-test-subj="obsPartialResultIcon"]');

describe('SavedObjectVisualization partial-result warnings', () => {
  beforeEach(() => jest.clearAllMocks());

  it('puts the icon over the chart when the result is partial', async () => {
    mockFetch.mockResolvedValue({ schema: [], datarows: [], warnings: [partial] });
    renderVis();
    await waitFor(() => expect(icon()).not.toBeNull());
    expect(screen.getByTestId('mockVisualization')).toBeInTheDocument();
  });

  it('renders the bare chart, with no wrapper or icon, for a complete result', async () => {
    mockFetch.mockResolvedValue({ schema: [], datarows: [], warnings: [] });
    const { container } = renderVis();
    await waitFor(() => expect(screen.getByTestId('mockVisualization')).toBeInTheDocument());
    expect(icon()).toBeNull();
    expect(container.querySelector('.obsSavedVisualization')).toBeNull();
  });

  it('shows no icon for a warning that is not a partial result', async () => {
    mockFetch.mockResolvedValue({
      schema: [],
      datarows: [],
      warnings: [{ type: 'DEPRECATION', message: 'old' }],
    });
    const { container } = renderVis();
    await waitFor(() => expect(screen.getByTestId('mockVisualization')).toBeInTheDocument());
    expect(icon()).toBeNull();
    expect(container.querySelector('.obsSavedVisualization')).toBeNull();
  });

  it('drops the icon when a refetch fails', async () => {
    mockFetch.mockResolvedValueOnce({ schema: [], datarows: [], warnings: [partial] });
    const { rerender } = renderVis();
    await waitFor(() => expect(icon()).not.toBeNull());

    mockFetch.mockRejectedValueOnce(new Error('down'));
    const consoleSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
    rerender(<SavedObjectVisualization savedVisualization={{ ...savedVisualization }} />);
    await waitFor(() => expect(icon()).toBeNull());
    consoleSpy.mockRestore();
  });
});
