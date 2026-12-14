/*
 * Copyright OpenSearch Contributors
 * SPDX-License-Identifier: Apache-2.0
 */

import React from 'react';
import { Provider } from 'react-redux';
import { legacy_createStore as createStore } from 'redux';
import { act, render, renderHook, screen } from '@testing-library/react';
import { rootReducer } from '../../../../framework/redux/reducers';
import { initialTabId } from '../../../../framework/redux/store/shared_state';
import { useFetchEvents, EVENT_EXPLORER_DISMISS_SCOPE } from '../use_fetch_events';
import { QueryWarningsCallout } from '../../../common/query_warnings';

const warning = {
  type: 'PARTIAL_RESULT',
  message: 'Results are partial: 1 of 4 shards did not return data.',
  detail: '_shards: total 4, successful 3, skipped 0, failed 0',
};

const setup = (response: unknown) => {
  const store = createStore(rootReducer);
  const pplService = { fetch: jest.fn().mockResolvedValue(response) };
  const wrapper = ({ children }: { children: React.ReactNode }) => (
    <Provider store={store}>{children}</Provider>
  );
  const { result } = renderHook(
    () =>
      useFetchEvents({ pplService: pplService as never, requestParams: { tabId: initialTabId } }),
    { wrapper }
  );
  const stored = () => (store.getState() as any).queryResults[initialTabId];
  return { result, stored, pplService, store };
};

describe('useFetchEvents partial-result warnings', () => {
  it('keeps the warnings of a result that has rows', async () => {
    const { result, stored } = setup({
      schema: [{ name: 'severityText', type: 'string' }],
      datarows: [['INFO']],
      // The server adds the rows keyed by column name to every jdbc result.
      jsonData: [{ severityText: 'INFO' }],
      total: 1,
      size: 1,
      warnings: [warning],
    });

    await act(async () => {
      await result.current.getEvents('source = logs | fields severityText');
    });

    expect(stored().jsonData).toEqual([{ severityText: 'INFO' }]);
    expect(stored().warnings).toEqual([warning]);
  });

  it('keeps the warnings of a partial result with no rows, so it does not read as "no results"', async () => {
    const { result, stored } = setup({
      schema: [{ name: 'severityText', type: 'string' }],
      datarows: [],
      total: 0,
      size: 0,
      warnings: [warning],
    });

    await act(async () => {
      await result.current.getEvents('source = logs | fields severityText');
    });

    expect(stored().warnings).toEqual([warning]);
    // Emptiness is decided from the rows, which are still absent.
    expect(stored().jsonData).toBeUndefined();
  });

  it('stores nothing for a complete result with no rows', async () => {
    const { result, stored } = setup({ schema: [], datarows: [], total: 0, size: 0 });

    await act(async () => {
      await result.current.getEvents('source = logs | fields x');
    });

    expect(stored().warnings).toBeUndefined();
  });

  it('brings back a closed warning line when it fetches again', async () => {
    const { result } = setup({ schema: [], datarows: [], total: 0, size: 0 });

    const first = render(
      <QueryWarningsCallout warnings={[warning]} dismissScope={EVENT_EXPLORER_DISMISS_SCOPE} />
    );
    screen.getByTestId('queryWarningsDismiss').click();
    first.unmount();

    // Still closed for the same result.
    const second = render(
      <QueryWarningsCallout warnings={[warning]} dismissScope={EVENT_EXPLORER_DISMISS_SCOPE} />
    );
    expect(screen.queryByTestId('queryWarningsCallout')).toBeNull();
    second.unmount();

    await act(async () => {
      await result.current.getEvents('source = logs | fields x');
    });

    render(
      <QueryWarningsCallout warnings={[warning]} dismissScope={EVENT_EXPLORER_DISMISS_SCOPE} />
    );
    expect(screen.getByTestId('queryWarningsCallout')).toBeTruthy();
  });
});
