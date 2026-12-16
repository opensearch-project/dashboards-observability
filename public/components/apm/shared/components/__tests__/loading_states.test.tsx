/*
 * Copyright OpenSearch Contributors
 * SPDX-License-Identifier: Apache-2.0
 */

import React from 'react';
import { render, screen, fireEvent, act } from '@testing-library/react';
import { ExpandedRowEmpty, KpiLoading, LoadingPanel, SlowLoadingBanner } from '../loading_states';
import { SLOW_AFTER_MS, TIMEOUT_AFTER_MS } from '../../hooks/use_loading_phase';

const advance = (ms: number) =>
  act(() => {
    jest.advanceTimersByTime(ms);
  });

describe('LoadingPanel', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());
  const props = { variant: 'list' as const, timeoutTitle: 'Couldn’t load the top services' };

  it('shows a skeleton with no notice at first', () => {
    render(<LoadingPanel {...props} onRetry={jest.fn()} />);
    expect(screen.getByTestId('apmLoadingPanel')).toHaveAttribute('aria-busy', 'true');
    expect(document.querySelectorAll('.apmSkeleton').length).toBeGreaterThan(0);
    expect(screen.queryByTestId('apmLoadingSlow')).not.toBeInTheDocument();
  });

  it('says it is still loading after 10s and offers Retry, which restarts the wait', () => {
    const onRetry = jest.fn();
    render(<LoadingPanel {...props} onRetry={onRetry} />);
    advance(SLOW_AFTER_MS);
    expect(screen.getByTestId('apmLoadingSlow')).toHaveTextContent('Still loading');
    fireEvent.click(screen.getByTestId('apmLoadingRetry'));
    expect(onRetry).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId('apmLoadingSlow')).not.toBeInTheDocument();
  });

  it('switches to the timeout error state after 30s, with a cause and Retry', () => {
    const onRetry = jest.fn();
    render(<LoadingPanel {...props} onRetry={onRetry} />);
    advance(TIMEOUT_AFTER_MS);
    expect(screen.getByText('Couldn’t load the top services')).toBeInTheDocument();
    expect(screen.getByTestId('apmErrorCause')).toHaveTextContent('took too long');
    fireEvent.click(screen.getByTestId('apmErrorRetry'));
    expect(onRetry).toHaveBeenCalledTimes(1);
    // Retry went back to loading.
    expect(screen.getByTestId('apmLoadingPanel')).toBeInTheDocument();
  });

  it('uses a compact grey state for small panels on timeout, never a callout', () => {
    const { container } = render(<LoadingPanel {...props} compact onRetry={jest.fn()} />);
    advance(TIMEOUT_AFTER_MS);
    expect(screen.getByTestId('apmLoadingPanelTimeout')).toHaveTextContent('took too long');
    expect(screen.queryByTestId('apmErrorDetails')).not.toBeInTheDocument();
    expect(container.querySelector('.euiCallOut')).not.toBeInTheDocument();
    expect(container.querySelector('.apmErrorPanel--compact')).toBeInTheDocument();
  });

  it('shows the timeout as a grey empty state with Retry and details, not a red callout', () => {
    const { container } = render(<LoadingPanel {...props} onRetry={jest.fn()} />);
    advance(TIMEOUT_AFTER_MS);
    expect(container.querySelector('.euiCallOut')).not.toBeInTheDocument();
    expect(container.querySelector('.apmErrorPanel')).toBeInTheDocument();
    expect(screen.getByTestId('apmErrorRetry')).toBeInTheDocument();
    expect(screen.getByTestId('apmErrorDetails')).toBeInTheDocument();
  });

  it('renders a skeleton for every variant', () => {
    (['chart', 'table', 'list', 'kpi'] as const).forEach((variant) => {
      const { unmount } = render(<LoadingPanel variant={variant} timeoutTitle="x" />);
      expect(document.querySelectorAll('.apmSkeleton').length).toBeGreaterThan(0);
      unmount();
    });
  });
});

describe('SlowLoadingBanner', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  it('stays out of the way while loading is quick or finished', () => {
    const { rerender } = render(<SlowLoadingBanner isLoading />);
    expect(screen.queryByTestId('apmSlowLoadingBanner')).not.toBeInTheDocument();
    rerender(<SlowLoadingBanner isLoading={false} />);
    advance(TIMEOUT_AFTER_MS);
    expect(screen.queryByTestId('apmSlowLoadingBanner')).not.toBeInTheDocument();
  });

  it('says it is still loading after 10s, then that it is slow after 30s, with Retry', () => {
    const onRetry = jest.fn();
    render(<SlowLoadingBanner isLoading onRetry={onRetry} />);
    advance(SLOW_AFTER_MS);
    expect(screen.getByTestId('apmSlowLoadingBanner')).toHaveTextContent('Still loading');
    advance(TIMEOUT_AFTER_MS - SLOW_AFTER_MS);
    expect(screen.getByTestId('apmSlowLoadingBanner')).toHaveTextContent(
      'taking longer than expected'
    );
    fireEvent.click(screen.getByTestId('apmLoadingRetry'));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it('disappears when the data arrives, even after a timeout', () => {
    const { rerender } = render(<SlowLoadingBanner isLoading />);
    advance(TIMEOUT_AFTER_MS);
    rerender(<SlowLoadingBanner isLoading={false} />);
    expect(screen.queryByTestId('apmSlowLoadingBanner')).not.toBeInTheDocument();
  });
});

describe('KpiLoading', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  it('shows a skeleton, then a dash that says it timed out', () => {
    render(<KpiLoading />);
    expect(screen.getByTestId('apmKpiLoading')).toBeInTheDocument();
    advance(TIMEOUT_AFTER_MS);
    expect(screen.queryByTestId('apmKpiLoading')).not.toBeInTheDocument();
    expect(screen.getByTestId('apmKpiTimedOut')).toHaveAttribute(
      'aria-label',
      'Timed out. Try a shorter time range.'
    );
  });
});

describe('ExpandedRowEmpty', () => {
  it('says why the row is empty, once', () => {
    render(<ExpandedRowEmpty subject="operation" />);
    expect(screen.getByTestId('apmExpandedRowEmpty')).toHaveTextContent(
      'No requests for this operation in the selected time range'
    );
    expect(screen.getByTestId('apmExpandedRowEmpty')).toHaveTextContent('longer time range');
  });
});
