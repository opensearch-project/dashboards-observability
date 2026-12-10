/*
 * Copyright OpenSearch Contributors
 * SPDX-License-Identifier: Apache-2.0
 */

import { defaultsDeep, differenceWith, isEqual } from 'lodash';
import React, { Component, createRef } from 'react';
import { DataSet } from 'vis-data';
import { Network } from 'vis-network';

/**
 * Minimal replacement for `react-graph-vis` (MIT, https://github.com/crubier/react-graph-vis).
 * That package depends on `uuid@2`, which is affected by CVE-2026-41907 and cannot be upgraded
 * to a patched release that the OpenSearch Dashboards 2.19 webpack build can bundle.
 * Behavior mirrors react-graph-vis 1.0.7 for the props used by the service map.
 */

interface GraphData {
  nodes: any[];
  edges: any[];
}

export interface VisGraphProps {
  graph: GraphData;
  options?: any;
  events?: Record<string, (...args: any[]) => void>;
  style?: React.CSSProperties;
  getNetwork?: (network: Network) => void;
  getNodes?: (nodes: DataSet<any>) => void;
  getEdges?: (edges: DataSet<any>) => void;
}

const DEFAULT_OPTIONS = {
  physics: {
    stabilization: false,
  },
  autoResize: false,
  edges: {
    smooth: false,
    color: '#000000',
    width: 0.5,
    arrows: {
      to: {
        enabled: true,
        scaleFactor: 0.5,
      },
    },
  },
};

const sameId = (a: any, b: any) => a.id === b.id;

export class VisGraph extends Component<VisGraphProps> {
  private container = createRef<HTMLDivElement>();
  private nodes!: DataSet<any>;
  private edges!: DataSet<any>;
  private network?: Network;

  componentDidMount() {
    this.edges = new DataSet();
    this.edges.add(this.props.graph.edges);
    this.nodes = new DataSet();
    this.nodes.add(this.props.graph.nodes);
    this.updateGraph();
  }

  // The network is updated imperatively, so React never needs to re-render this component.
  shouldComponentUpdate(nextProps: VisGraphProps) {
    const { graph, options, events } = this.props;

    if (!isEqual(graph.nodes, nextProps.graph.nodes)) {
      const nodesRemoved = differenceWith(graph.nodes, nextProps.graph.nodes, sameId);
      const nodesAdded = differenceWith(nextProps.graph.nodes, graph.nodes, sameId);
      const nodesChanged = differenceWith(
        differenceWith(nextProps.graph.nodes, graph.nodes, isEqual),
        nodesAdded
      );
      this.nodes.remove(nodesRemoved);
      this.nodes.add(nodesAdded);
      this.nodes.update(nodesChanged);
    }

    if (!isEqual(graph.edges, nextProps.graph.edges)) {
      const edgesRemoved = differenceWith(graph.edges, nextProps.graph.edges, isEqual);
      const edgesAdded = differenceWith(nextProps.graph.edges, graph.edges, isEqual);
      const edgesChanged = differenceWith(
        differenceWith(nextProps.graph.edges, graph.edges, isEqual),
        edgesAdded
      );
      this.edges.remove(edgesRemoved);
      this.edges.add(edgesAdded);
      this.edges.update(edgesChanged);
    }

    if (!isEqual(options, nextProps.options)) {
      this.network?.setOptions(nextProps.options);
    }

    if (!isEqual(events, nextProps.events)) {
      this.detachEvents(events);
      this.attachEvents(nextProps.events);
    }

    return false;
  }

  componentDidUpdate() {
    this.updateGraph();
  }

  componentWillUnmount() {
    this.network?.destroy();
  }

  private attachEvents(events: VisGraphProps['events'] = {}) {
    Object.keys(events).forEach((eventName) => {
      this.network?.on(eventName as any, events[eventName]);
    });
  }

  private detachEvents(events: VisGraphProps['events'] = {}) {
    Object.keys(events).forEach((eventName) => {
      this.network?.off(eventName as any, events[eventName]);
    });
  }

  private updateGraph() {
    const options = defaultsDeep({}, this.props.options, DEFAULT_OPTIONS);

    this.network = new Network(
      this.container.current as HTMLDivElement,
      { ...this.props.graph, edges: this.edges, nodes: this.nodes } as any,
      options
    );

    this.props.getNetwork?.(this.network);
    this.props.getNodes?.(this.nodes);
    this.props.getEdges?.(this.edges);

    this.attachEvents(this.props.events);
  }

  render() {
    return <div ref={this.container} style={this.props.style} />;
  }
}
