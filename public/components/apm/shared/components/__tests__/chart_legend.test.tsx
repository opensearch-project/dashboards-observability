/*
 * Copyright OpenSearch Contributors
 * SPDX-License-Identifier: Apache-2.0
 */

import React from 'react';
import { render, screen, fireEvent } from '@testing-library/react';
import {
  ChartLegend,
  nextVisibleSeries,
  legendMaxHeightFor,
  LEGEND_MAX_HEIGHT,
  LEGEND_COMPACT_MAX_HEIGHT,
} from '../chart_legend';

const names = ['a', 'b', 'c', 'd'];

describe('nextVisibleSeries', () => {
  it('isolates the clicked series from the all-visible state', () => {
    expect(nextVisibleSeries(null, names, 'b', false)).toEqual(new Set(['b']));
  });

  it('restores all when the only isolated series is clicked again', () => {
    expect(nextVisibleSeries(new Set(['b']), names, 'b', false)).toBeNull();
  });

  it('switches the isolation to another series on a plain click', () => {
    expect(nextVisibleSeries(new Set(['b']), names, 'c', false)).toEqual(new Set(['c']));
  });

  it('adds and removes with shift-click, and restores all when empty or complete', () => {
    expect(nextVisibleSeries(new Set(['b']), names, 'c', true)).toEqual(new Set(['b', 'c']));
    expect(nextVisibleSeries(new Set(['b', 'c']), names, 'c', true)).toEqual(new Set(['b']));
    expect(nextVisibleSeries(new Set(['b']), names, 'b', true)).toBeNull();
    expect(nextVisibleSeries(new Set(['a', 'b', 'c']), names, 'd', true)).toBeNull();
  });

  it('treats shift-click from the all-visible state as an isolate', () => {
    expect(nextVisibleSeries(null, names, 'a', true)).toEqual(new Set(['a']));
  });
});

describe('ChartLegend', () => {
  const items = names.map((name, i) => ({ name, color: `#00000${i}` }));

  it('renders every item with its full name as the title, inside a bounded scroll area', () => {
    render(<ChartLegend items={items} visible={null} />);
    expect(screen.getAllByTestId('chartLegendItem')).toHaveLength(4);
    expect(screen.getByTestId('chartLegend')).toHaveStyle(`max-height: ${LEGEND_MAX_HEIGHT}px`);
    expect(screen.getAllByTestId('chartLegendItem')[2]).toHaveAttribute('title', 'c');
  });

  it('marks hidden series as not pressed', () => {
    render(<ChartLegend items={items} visible={new Set(['a'])} />);
    const pressed = screen
      .getAllByTestId('chartLegendItem')
      .map((e) => e.getAttribute('aria-pressed'));
    expect(pressed).toEqual(['true', 'false', 'false', 'false']);
  });

  it('reports click (with shift) and hover / focus', () => {
    const onSelect = jest.fn();
    const onHover = jest.fn();
    render(<ChartLegend items={items} visible={null} onSelect={onSelect} onHover={onHover} />);
    const item = screen.getAllByTestId('chartLegendItem')[1];
    fireEvent.click(item);
    fireEvent.click(item, { shiftKey: true });
    expect(onSelect).toHaveBeenNthCalledWith(1, 'b', false);
    expect(onSelect).toHaveBeenNthCalledWith(2, 'b', true);
    fireEvent.focus(item);
    expect(onHover).toHaveBeenLastCalledWith('b');
    fireEvent.blur(item);
    expect(onHover).toHaveBeenLastCalledWith(null);
  });
});

describe('legendMaxHeightFor', () => {
  it('uses a compact legend under short charts', () => {
    expect(legendMaxHeightFor(160)).toBe(LEGEND_COMPACT_MAX_HEIGHT);
    expect(legendMaxHeightFor(300)).toBe(LEGEND_MAX_HEIGHT);
  });
});
