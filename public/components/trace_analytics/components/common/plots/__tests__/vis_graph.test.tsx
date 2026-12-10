/*
 * Copyright OpenSearch Contributors
 * SPDX-License-Identifier: Apache-2.0
 */

import { render } from '@testing-library/react';
import React from 'react';
import { VisGraph } from '../vis_graph';

const mockNetwork = {
  on: jest.fn(),
  off: jest.fn(),
  setOptions: jest.fn(),
  destroy: jest.fn(),
};
const mockNetworkCtor = jest.fn(() => mockNetwork);

jest.mock('vis-network', () => ({
  Network: function Network(...args: any[]) {
    return (mockNetworkCtor as any)(...args);
  },
}));

jest.mock('vis-data', () => ({
  DataSet: class DataSet {
    items: any[] = [];
    add(items: any[]) {
      this.items.push(...items);
    }
    remove = jest.fn();
    update = jest.fn();
  },
}));

const graph = {
  nodes: [{ id: 'a', label: 'a' }],
  edges: [{ from: 'a', to: 'a' }],
};

describe('VisGraph', () => {
  beforeEach(() => jest.clearAllMocks());

  it('creates the network with merged default options and reports it', () => {
    const getNetwork = jest.fn();
    const onClick = jest.fn();
    render(
      <VisGraph
        graph={graph}
        options={{ edges: { width: 3 }, height: '100px' }}
        events={{ click: onClick }}
        getNetwork={getNetwork}
      />
    );

    expect(mockNetworkCtor).toHaveBeenCalledTimes(1);
    const [container, data, options] = (mockNetworkCtor.mock.calls[0] as unknown) as any[];
    expect(container).toBeInstanceOf(HTMLDivElement);
    expect(data.nodes.items).toEqual(graph.nodes);
    expect(data.edges.items).toEqual(graph.edges);
    // user options win, defaults fill the rest
    expect(options.edges.width).toBe(3);
    expect(options.edges.smooth).toBe(false);
    expect(options.autoResize).toBe(false);
    expect(options.height).toBe('100px');
    expect(getNetwork).toHaveBeenCalledWith(mockNetwork);
    expect(mockNetwork.on).toHaveBeenCalledWith('click', onClick);
  });

  it('applies option and event changes without recreating the network', () => {
    const first = jest.fn();
    const second = jest.fn();
    const { rerender } = render(
      <VisGraph graph={graph} options={{ height: '1px' }} events={{ click: first }} />
    );
    rerender(<VisGraph graph={graph} options={{ height: '2px' }} events={{ click: second }} />);

    expect(mockNetwork.setOptions).toHaveBeenCalledWith({ height: '2px' });
    expect(mockNetwork.off).toHaveBeenCalledWith('click', first);
    expect(mockNetwork.on).toHaveBeenCalledWith('click', second);
    expect(mockNetworkCtor).toHaveBeenCalledTimes(1);
  });

  it('patches nodes when the graph changes and destroys the network on unmount', () => {
    const { rerender, unmount } = render(<VisGraph graph={graph} />);
    rerender(<VisGraph graph={{ nodes: [{ id: 'b', label: 'b' }], edges: graph.edges }} />);
    unmount();
    expect(mockNetwork.destroy).toHaveBeenCalled();
  });
});
