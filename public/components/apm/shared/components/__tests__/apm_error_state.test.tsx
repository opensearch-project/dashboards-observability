/*
 * Copyright OpenSearch Contributors
 * SPDX-License-Identifier: Apache-2.0
 */

import React from 'react';
import { render, screen, fireEvent } from '@testing-library/react';
import { ApmErrorState, APM_ERROR_CAUSES } from '../apm_error_state';
import { ApmErrorKind } from '../../../common/apm_errors';

const httpError = (statusCode: number, message: string) =>
  Object.assign(new Error(message), { body: { statusCode, error: 'x', message } });

describe('ApmErrorState', () => {
  const title = 'Couldn’t load services';

  it('leads with what failed, then the likely cause, and keeps the raw message out of the headline', () => {
    const raw = 'Data Source Error: Saved object [data-source/abc123] not found';
    render(<ApmErrorState title={title} error={httpError(404, raw)} onRetry={jest.fn()} />);
    expect(screen.getByText(title)).toBeInTheDocument();
    expect(screen.getByTestId('apmErrorCause')).toHaveTextContent(
      'The data source this APM dataset uses (abc123) can no longer be found'
    );
    // The raw backend message is only behind "Show details".
    expect(screen.getByTestId('apmErrorRaw')).toHaveTextContent(raw);
    expect(screen.getByText('Show details')).toBeInTheDocument();
  });

  it('offers open settings and retry for a missing data source, and they work', () => {
    const onRetry = jest.fn();
    const onOpenSettings = jest.fn();
    render(
      <ApmErrorState
        title={title}
        error={httpError(404, 'Data Source Error: Saved object [data-source/x] not found')}
        onRetry={onRetry}
        onOpenSettings={onOpenSettings}
      />
    );
    fireEvent.click(screen.getByTestId('apmErrorOpenSettings'));
    fireEvent.click(screen.getByTestId('apmErrorRetry'));
    expect(onOpenSettings).toHaveBeenCalledTimes(1);
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it('only shows actions it can perform', () => {
    render(<ApmErrorState title={title} error={new Error('boom')} />);
    expect(screen.queryByTestId('apmErrorOpenSettings')).not.toBeInTheDocument();
    expect(screen.queryByTestId('apmErrorRetry')).not.toBeInTheDocument();
    // Copy details is always available.
    expect(screen.getByTestId('apmErrorCopyDetails')).toBeInTheDocument();
  });

  it('shows the failing part of a rejected query and lets the user view the query', () => {
    const message = JSON.stringify({
      error: {
        reason: 'Invalid Query',
        details: "[by] is not a valid term at this part of the query: 'count( by' <-- HERE.",
        type: 'SyntaxCheckException',
      },
      status: 400,
    });
    render(
      <ApmErrorState
        title="Couldn’t run the query"
        error={httpError(400, message)}
        query="source = idx | stats count( by"
      />
    );
    expect(screen.getByTestId('apmErrorCause')).toHaveTextContent(
      'rejected the query at “count( by”'
    );
    expect(screen.queryByTestId('apmErrorQuery')).not.toBeInTheDocument();
    fireEvent.click(screen.getByTestId('apmErrorViewQuery'));
    expect(screen.getByTestId('apmErrorQuery')).toHaveTextContent('source = idx | stats count( by');
    fireEvent.click(screen.getByTestId('apmErrorViewQuery'));
    expect(screen.queryByTestId('apmErrorQuery')).not.toBeInTheDocument();
  });

  it('names the missing index', () => {
    const message = JSON.stringify({
      error: {
        code: 'INDEX_NOT_FOUND',
        reason: 'no such index [spans-*]',
        context: { index_name: 'spans-*' },
      },
    });
    render(<ApmErrorState title={title} error={httpError(404, message)} />);
    expect(screen.getByTestId('apmErrorCause')).toHaveTextContent(
      'The index “spans-*” doesn’t exist'
    );
  });

  it('has a cause and at least one action for every kind of error it can tell apart', () => {
    (Object.keys(APM_ERROR_CAUSES) as ApmErrorKind[]).forEach((kind) => {
      const entry = APM_ERROR_CAUSES[kind];
      expect(entry.cause({ kind, raw: 'x' }).length).toBeGreaterThan(20);
      expect(entry.actions.length).toBeGreaterThan(0);
    });
  });

  describe('panel appearance', () => {
    it('is a grey empty state with the same copy and actions, not a callout', () => {
      const onRetry = jest.fn();
      const { container } = render(
        <ApmErrorState
          appearance="panel"
          title={title}
          error={httpError(503, 'No Living connections')}
          onRetry={onRetry}
        />
      );
      expect(container.querySelector('.euiCallOut')).not.toBeInTheDocument();
      expect(container.querySelector('.apmErrorPanel')).toBeInTheDocument();
      expect(screen.getByText(title)).toBeInTheDocument();
      expect(screen.getByTestId('apmErrorCause')).toHaveTextContent('isn’t responding');
      fireEvent.click(screen.getByTestId('apmErrorRetry'));
      expect(onRetry).toHaveBeenCalledTimes(1);
      expect(screen.getByTestId('apmErrorRaw')).toHaveTextContent('No Living connections');
    });

    it('compact drops Copy details and Show details (for charts)', () => {
      render(
        <ApmErrorState
          appearance="panel"
          compact
          title={title}
          error={new Error('x')}
          onRetry={jest.fn()}
        />
      );
      expect(screen.queryByTestId('apmErrorCopyDetails')).not.toBeInTheDocument();
      expect(screen.queryByTestId('apmErrorDetails')).not.toBeInTheDocument();
      expect(screen.getByTestId('apmErrorRetry')).toBeInTheDocument();
    });
  });
});
