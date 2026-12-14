/*
 * Copyright OpenSearch Contributors
 * SPDX-License-Identifier: Apache-2.0
 */

import { render, waitFor } from '@testing-library/react';
import PPLService from '../../../../../services/requests/ppl';
import React from 'react';
import { VisualizationContainer } from '../visualization_container';

import httpClientMock from '../../../../../../test/__mocks__/httpClientMock';
import { HttpResponse } from '../../../../../../../../src/core/public';
import {
  sampleSavedVisualization,
  samplePPLResponse,
} from '../../../../../../test/panels_constants';
import { createStore } from '@reduxjs/toolkit';
import { rootReducer } from '../../../../../framework/redux/reducers';
import { Provider } from 'react-redux';

const mockRenderSavedVisualization = jest.fn();
jest.mock('../../../helpers/utils', () => ({
  ...jest.requireActual('../../../helpers/utils'),
  renderSavedVisualization: (args: unknown) => mockRenderSavedVisualization(args),
}));

describe('Visualization Container Component', () => {
  it('renders add visualization container', async () => {
    httpClientMock.get = jest.fn(() =>
      Promise.resolve(sampleSavedVisualization as unknown as HttpResponse)
    );

    httpClientMock.post = jest.fn(() =>
      Promise.resolve(samplePPLResponse as unknown as HttpResponse)
    );

    const store = createStore(rootReducer);

    const editMode = true;
    const visualizationId = 'panel_viz_9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d';
    const savedVisualizationId = 'oiuccXwBYVazWqOO1e06';
    const fromTime = 'now-15m';
    const toTime = 'now';
    const onRefresh = true;
    const cloneVisualization = jest.fn();
    const pplFilterValue = 'where Carrier = "OpenSearch-Air"';
    const showFlyout = jest.fn();
    const removeVisualization = jest.fn();
    const pplService = new PPLService(httpClientMock);
    const onEditClick = (savedVisId: string) => {
      window.location.assign(`#/event_analytics/explorer/${savedVisId}`);
    };

    render(
      <Provider store={store}>
        <VisualizationContainer
          http={httpClientMock}
          editMode={editMode}
          visualizationId={visualizationId}
          savedVisualizationId={savedVisualizationId}
          pplService={pplService}
          fromTime={fromTime}
          toTime={toTime}
          onRefresh={onRefresh}
          cloneVisualization={cloneVisualization}
          pplFilterValue={pplFilterValue}
          showFlyout={showFlyout}
          removeVisualization={removeVisualization}
          onEditClick={onEditClick}
          contextMenuId="visualization"
        />
      </Provider>
    );

    await waitFor(() => {
      expect(document.body).toMatchSnapshot();
    });
  });

  describe('partial-result warnings', () => {
    const partial = {
      type: 'PARTIAL_RESULT',
      message: 'Results are partial: 1 of 4 shards did not return data.',
      detail: '_shards: total 4, successful 3, skipped 0, failed 0',
    };

    // The query layer is covered elsewhere; here the panel gets a result with the given warnings.
    const renderPanel = (warnings: unknown[]) => {
      mockRenderSavedVisualization.mockImplementation(async (args: any) => {
        args.setVisualizationTitle('Flight Count by Origin');
        args.setVisualizationType('bar');
        args.setVisualizationData({ ...samplePPLResponse, warnings });
        args.setIsLoading(false);
      });
      return render(
        <Provider store={createStore(rootReducer)}>
          <VisualizationContainer
            http={httpClientMock}
            editMode={false}
            visualizationId="panel_viz_9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d"
            savedVisualizationId=""
            inputMetaData={sampleSavedVisualization.visualization}
            pplService={new PPLService(httpClientMock)}
            fromTime="now-15m"
            toTime="now"
            onRefresh={true}
            cloneVisualization={jest.fn()}
            pplFilterValue=""
            showFlyout={jest.fn()}
            removeVisualization={jest.fn()}
            onEditClick={jest.fn()}
            contextMenuId="visualization"
          />
        </Provider>
      );
    };
    const icon = () => document.querySelector('[data-test-subj="obsPartialResultIcon"]');
    const title = () => document.querySelector('[data-test-subj="visualizationHeader"]');

    it('puts the icon next to the title when the result is partial', async () => {
      renderPanel([partial]);
      await waitFor(() => expect(icon()).not.toBeNull());
    });

    it('shows no icon for a complete result', async () => {
      renderPanel([]);
      await waitFor(() => expect(title()?.textContent).toBe('Flight Count by Origin'));
      expect(icon()).toBeNull();
    });

    it('shows no icon for a warning that is not a partial result', async () => {
      renderPanel([{ type: 'DEPRECATION', message: 'old' }]);
      await waitFor(() => expect(title()?.textContent).toBe('Flight Count by Origin'));
      expect(icon()).toBeNull();
    });
  });
});
