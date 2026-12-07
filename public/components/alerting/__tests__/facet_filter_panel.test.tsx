/*
 * Copyright OpenSearch Contributors
 * SPDX-License-Identifier: Apache-2.0
 */

import React from 'react';
import { act, render, fireEvent, within } from '@testing-library/react';
import { FacetFilterGroup, FacetFilterGroupProps, useFacetCollapse } from '../facet_filter_panel';

const defaultProps: FacetFilterGroupProps = {
  id: 'status',
  label: 'Status',
  options: ['active', 'error', 'pending'],
  selected: [],
  onChange: jest.fn(),
  counts: { active: 5, error: 2, pending: 1 },
  isCollapsed: false,
  onToggleCollapse: jest.fn(),
};

describe('FacetFilterGroup', () => {
  beforeEach(() => jest.clearAllMocks());

  it('renders options with counts', () => {
    const { getByText } = render(<FacetFilterGroup {...defaultProps} />);
    expect(getByText('active')).toBeInTheDocument();
    expect(getByText('(5)')).toBeInTheDocument();
    expect(getByText('error')).toBeInTheDocument();
  });

  it('calls onChange when a checkbox is clicked', () => {
    const onChange = jest.fn();
    const { getByLabelText } = render(<FacetFilterGroup {...defaultProps} onChange={onChange} />);
    fireEvent.click(getByLabelText(/active/));
    expect(onChange).toHaveBeenCalledWith(['active']);
  });

  it('fires onCapReached instead of selecting when maxSelected is reached', () => {
    const onCapReached = jest.fn();
    const onChange = jest.fn();
    const { getByLabelText, queryByTestId } = render(
      <FacetFilterGroup
        {...defaultProps}
        selected={['active']}
        maxSelected={1}
        onChange={onChange}
        onCapReached={onCapReached}
      />
    );
    // Click an unchecked option while at cap
    fireEvent.click(getByLabelText(/error/));
    expect(onCapReached).toHaveBeenCalledTimes(1);
    expect(onChange).not.toHaveBeenCalled();
    // "Maximum N" helper text should be suppressed when onCapReached is provided
    expect(queryByTestId('facetGroup-status-cap-helper')).not.toBeInTheDocument();
  });

  it('renders a per-facet Clear link when there is an active selection and clears on click', () => {
    const onChange = jest.fn();
    const { getByTestId, queryByTestId, rerender } = render(
      <FacetFilterGroup {...defaultProps} selected={['active']} onChange={onChange} />
    );
    const clearLink = getByTestId('facetGroup-status-clear');
    expect(clearLink).toBeInTheDocument();
    fireEvent.click(clearLink);
    expect(onChange).toHaveBeenCalledWith([]);
    // After the parent applies the empty selection, the link disappears
    rerender(<FacetFilterGroup {...defaultProps} selected={[]} onChange={onChange} />);
    expect(queryByTestId('facetGroup-status-clear')).not.toBeInTheDocument();
  });

  it('renders an error indicator next to affected options and reveals the message on click', () => {
    const { getByTestId, queryByTestId } = render(
      <FacetFilterGroup {...defaultProps} errorMap={{ active: 'Cluster unreachable (timeout)' }} />
    );
    // The alert-icon button is only present for options in errorMap
    expect(getByTestId('facetGroup-status-error-active')).toBeInTheDocument();
    expect(queryByTestId('facetGroup-status-error-pending')).not.toBeInTheDocument();
    // Popover content is not in the DOM until the icon is clicked
    expect(queryByTestId('facetGroup-status-error-active-popover')).not.toBeInTheDocument();
    fireEvent.click(getByTestId('facetGroup-status-error-active'));
    expect(getByTestId('facetGroup-status-error-active-popover')).toHaveTextContent(
      'Cluster unreachable (timeout)'
    );
  });

  it('caps rendered options at initialVisible and toggles "+N more" / "Show less"', () => {
    const props: FacetFilterGroupProps = {
      ...defaultProps,
      options: ['a', 'b', 'c', 'd', 'e'],
      counts: { a: 1, b: 2, c: 3, d: 4, e: 5 },
      initialVisible: 2,
    };
    const { getByTestId, getByText, queryByText } = render(<FacetFilterGroup {...props} />);
    // Only first 2 rendered
    expect(getByText('a')).toBeInTheDocument();
    expect(getByText('b')).toBeInTheDocument();
    expect(queryByText('c')).not.toBeInTheDocument();
    // "+3 more" toggle visible
    const toggle = getByTestId('facetGroup-status-showMore');
    expect(toggle).toHaveTextContent('+3 more');
    fireEvent.click(toggle);
    expect(getByText('c')).toBeInTheDocument();
    expect(getByTestId('facetGroup-status-showMore')).toHaveTextContent('Show less');
  });
});

describe('FacetFilterGroup — accessibility (no nested interactive controls)', () => {
  beforeEach(() => jest.clearAllMocks());

  it('renders the error indicator OUTSIDE the checkbox label (not a nested interactive control)', () => {
    const { getByTestId } = render(
      <FacetFilterGroup {...defaultProps} errorMap={{ active: 'Cluster unreachable (timeout)' }} />
    );
    const errorButton = getByTestId('facetGroup-status-error-active');
    // The interactive error button must not be nested inside a <label> element.
    expect(errorButton.closest('label')).toBeNull();
    // And it must not live inside the option's checkbox label wrapper.
    const checkboxLabel = document.querySelector('label[for="status-active"]');
    expect(checkboxLabel).not.toBeNull();
    expect(checkboxLabel?.contains(errorButton)).toBe(false);
  });

  it('exposes aria-expanded on the header toggle button reflecting the open state', () => {
    const { getByTestId, rerender } = render(
      <FacetFilterGroup {...defaultProps} isCollapsed={false} />
    );
    const toggle = getByTestId('facetGroup-status-toggle');
    // A real <button> element, not a div with role="button".
    expect(toggle.tagName.toLowerCase()).toBe('button');
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    rerender(<FacetFilterGroup {...defaultProps} isCollapsed={true} />);
    expect(getByTestId('facetGroup-status-toggle')).toHaveAttribute('aria-expanded', 'false');
  });

  it('wires aria-controls on the toggle to the id/role="region" of the options region', () => {
    const { getByTestId, container } = render(
      <FacetFilterGroup {...defaultProps} isCollapsed={false} />
    );
    const toggle = getByTestId('facetGroup-status-toggle');
    const controls = toggle.getAttribute('aria-controls');
    expect(controls).toBe('facetGroup-status-region');
    const region = container.querySelector(`#${controls}`);
    expect(region).not.toBeNull();
    expect(region).toHaveAttribute('role', 'region');
    expect(region).toHaveAttribute('aria-label', 'Status');
  });

  it('drops aria-controls while collapsed so it never dangles at an unmounted region', () => {
    const { getByTestId, container } = render(
      <FacetFilterGroup {...defaultProps} isCollapsed={true} />
    );
    const toggle = getByTestId('facetGroup-status-toggle');
    // Collapsed: the region is not rendered, so the toggle must not reference it
    // (axe aria-valid-attr-value). aria-expanded conveys the state instead.
    expect(toggle).not.toHaveAttribute('aria-controls');
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(container.querySelector('#facetGroup-status-region')).toBeNull();
  });

  it('gives the per-option error button a >=24px target via the shared class', () => {
    const { getByTestId } = render(
      <FacetFilterGroup {...defaultProps} errorMap={{ active: 'Cluster unreachable (timeout)' }} />
    );
    // The 24px hit-target rule lives in the shared `.altFacetTarget` SCSS class
    // (jsdom doesn't apply stylesheets, so we assert the class is present).
    expect(getByTestId('facetGroup-status-error-active').className).toContain('altFacetTarget');
  });

  it('toggles the accordion when the header toggle button is clicked', () => {
    const onToggleCollapse = jest.fn();
    const { getByTestId } = render(
      <FacetFilterGroup {...defaultProps} onToggleCollapse={onToggleCollapse} />
    );
    fireEvent.click(getByTestId('facetGroup-status-toggle'));
    expect(onToggleCollapse).toHaveBeenCalledWith('status');
  });

  it('clears the selection without toggling the accordion when Clear is clicked', () => {
    const onChange = jest.fn();
    const onToggleCollapse = jest.fn();
    const { getByTestId } = render(
      <FacetFilterGroup
        {...defaultProps}
        selected={['active']}
        onChange={onChange}
        onToggleCollapse={onToggleCollapse}
      />
    );
    // Clear must be a sibling of the toggle, so activating it never expands/collapses.
    fireEvent.click(getByTestId('facetGroup-status-clear'));
    expect(onChange).toHaveBeenCalledWith([]);
    expect(onToggleCollapse).not.toHaveBeenCalled();
  });
});

describe('useFacetCollapse', () => {
  it('honors per-call defaultCollapsed when no override is set, then persists toggles', () => {
    let snapshot: ReturnType<typeof useFacetCollapse> | null = null;
    const Probe: React.FC = () => {
      snapshot = useFacetCollapse();
      return null;
    };
    render(<Probe />);

    // No override yet → both reads honor their per-call defaults
    expect(snapshot!.isCollapsed('static-facet')).toBe(false);
    expect(snapshot!.isCollapsed('dynamic-facet', true)).toBe(true);

    // Toggling a dynamic-default-collapsed facet flips it to expanded (override = false)
    act(() => snapshot!.toggleFacetCollapse('dynamic-facet', true));
    expect(snapshot!.isCollapsed('dynamic-facet', true)).toBe(false);

    // Toggling again returns to collapsed
    act(() => snapshot!.toggleFacetCollapse('dynamic-facet', true));
    expect(snapshot!.isCollapsed('dynamic-facet', true)).toBe(true);
  });
});

describe('FacetFilterGroup — header title alignment and inline group count', () => {
  beforeEach(() => jest.clearAllMocks());

  // Regression: the facet header title used to render centered (EuiButtonEmpty
  // defaults to text-align:center and its text span was display:block), and the
  // group `(N)` count wrapped onto the line below the title. The fix switches
  // the button's text span to a left-aligned flex row so the title pins
  // flush-left and the count sits inline. jsdom does not apply stylesheets, but
  // it preserves inline styles — which is exactly where these load-bearing
  // props live — so we assert them directly on the DOM.
  const getTextSpan = (toggle: HTMLElement) =>
    toggle.querySelector<HTMLElement>('.euiButtonEmpty__text');

  it('left-aligns the header title via a flex row (not a centered block span)', () => {
    const { getByTestId } = render(<FacetFilterGroup {...defaultProps} />);
    const textSpan = getTextSpan(getByTestId('facetGroup-status-toggle'));
    expect(textSpan).not.toBeNull();
    // Load-bearing for left alignment: a flex row + start alignment, NOT a
    // display:block span that would let EuiButtonEmpty's text-align:center
    // center the inline title.
    expect(textSpan!.style.display).toBe('flex');
    expect(textSpan!.style.textAlign).toBe('start');
    expect(textSpan!.style.display).not.toBe('block');
  });

  it('lets the title <strong> flex-grow so it pins flush-left and truncates', () => {
    const { getByTestId } = render(<FacetFilterGroup {...defaultProps} />);
    const textSpan = getTextSpan(getByTestId('facetGroup-status-toggle'));
    const strong = textSpan!.querySelector<HTMLElement>('strong');
    expect(strong).not.toBeNull();
    // `flex: 1` makes the title consume the row and left-pin the count beside it.
    // The shorthand normalizes to `1 1 0%`, so assert the grow factor directly.
    expect(strong!.style.flexGrow).toBe('1');
    expect(strong!.style.minWidth).toBe('0');
  });

  it('keeps the group (N) count inline as a sibling of the title, not wrapped below', () => {
    const { getByTestId } = render(<FacetFilterGroup {...defaultProps} showOptionCount={true} />);
    const textSpan = getTextSpan(getByTestId('facetGroup-status-toggle'));
    const count = getByTestId('facetGroup-status-optionCount');
    // The count reflects the number of options and reads as `(N)`.
    expect(count).toHaveTextContent('(3)');
    // It must be a direct child of the flex text span (same row as the title),
    // sitting alongside the <strong> title rather than nested inside it.
    expect(count.parentElement).toBe(textSpan);
    expect(textSpan!.querySelector('strong')!.contains(count)).toBe(false);
    // The count's `flex-shrink: 0` (which keeps it a fixed-width sibling so the
    // truncating title yields to it instead of wrapping it below) lives in the
    // `.altFacetGroupCount` SCSS modifier. jsdom applies no stylesheets, so we
    // assert the class is present rather than the computed flex-shrink value.
    expect(count.className).toContain('altFacetGroupCount');
  });

  it('omits the group count when showOptionCount is false (default)', () => {
    const { queryByTestId } = render(<FacetFilterGroup {...defaultProps} />);
    expect(queryByTestId('facetGroup-status-optionCount')).not.toBeInTheDocument();
  });
});

describe('FacetFilterGroup — search matches both display label and raw value', () => {
  it('filters by raw option value when displayMap provides a different label', () => {
    const props: FacetFilterGroupProps = {
      ...defaultProps,
      options: ['field_a', 'field_b', 'field_c'],
      counts: { field_a: 3, field_b: 2, field_c: 1 },
      displayMap: { field_a: 'Alpha', field_b: 'Beta', field_c: 'Charlie' },
      searchable: true,
    };
    const { getByRole, queryByText, getByText } = render(<FacetFilterGroup {...props} />);
    const searchBox = getByRole('searchbox');

    // Search by display label — should match
    fireEvent.change(searchBox, { target: { value: 'Alpha' } });
    expect(getByText('Alpha')).toBeInTheDocument();
    expect(queryByText('Beta')).not.toBeInTheDocument();

    // Search by raw field name — should also match (the fix)
    fireEvent.change(searchBox, { target: { value: 'field_b' } });
    expect(getByText('Beta')).toBeInTheDocument();
    expect(queryByText('Alpha')).not.toBeInTheDocument();
  });
});

describe('FacetFilterGroup — color map', () => {
  it('renders the health dot for a colored option', () => {
    const { container } = render(
      <FacetFilterGroup {...defaultProps} colorMap={{ active: 'primary' }} />
    );
    expect(container.querySelector('.euiHealth')).not.toBeNull();
  });
});

describe('FacetFilterGroup optionGroups', () => {
  const props: FacetFilterGroupProps = {
    ...defaultProps,
    options: ['opensearch:active', 'cloudwatch:active', 'cloudwatch:resolved', 'anomaly'],
    displayMap: {
      'opensearch:active': 'Active',
      'cloudwatch:active': 'In alarm',
      'cloudwatch:resolved': 'OK',
      anomaly: 'Anomaly',
    },
    counts: {
      'opensearch:active': 1,
      'cloudwatch:active': 2,
      'cloudwatch:resolved': 3,
      anomaly: 4,
    },
    optionGroups: [
      { label: 'OpenSearch', options: ['opensearch:active'] },
      { label: 'Prometheus', options: [] },
      { label: 'CloudWatch', options: ['cloudwatch:active', 'cloudwatch:resolved'] },
    ],
  };

  it('heads each non-empty group and lists ungrouped options last, with no heading', () => {
    const { getAllByTestId, container } = render(<FacetFilterGroup {...props} />);
    expect(getAllByTestId('facetOptionGroupHeading').map((h) => h.textContent)).toEqual([
      'OpenSearch',
      'CloudWatch',
    ]);
    const order = Array.from(container.querySelectorAll('.euiCheckbox input')).map((i) => i.id);
    expect(order).toEqual([
      'status-opensearch:active',
      'status-cloudwatch:active',
      'status-cloudwatch:resolved',
      'status-anomaly',
    ]);
    const groups = getAllByTestId('facetGroup-status-optionGroup');
    expect(groups[1].textContent).toContain('In alarm');
    expect(groups.some((g) => g.textContent?.includes('Anomaly'))).toBe(false);
  });

  it('names each group by its heading, so a checkbox is heard with its data source', () => {
    const { getByRole } = render(<FacetFilterGroup {...props} />);
    const cloudWatch = getByRole('group', { name: 'CloudWatch' });
    expect(within(cloudWatch).getByRole('checkbox', { name: /OK/ })).toBeInTheDocument();
    expect(within(cloudWatch).getByRole('checkbox', { name: /In alarm/ })).toBeInTheDocument();
    const openSearch = getByRole('group', { name: 'OpenSearch' });
    expect(within(openSearch).getByRole('checkbox', { name: /Active/ })).toBeInTheDocument();
    expect(within(openSearch).queryByRole('checkbox', { name: /OK/ })).toBeNull();
  });

  it('keeps selection, counts and Clear working', () => {
    const onChange = jest.fn();
    const { getByLabelText, getByText, getByTestId } = render(
      <FacetFilterGroup {...props} selected={['anomaly']} onChange={onChange} />
    );
    expect(getByText('(2)')).toBeInTheDocument();
    fireEvent.click(getByLabelText(/In alarm/));
    expect(onChange).toHaveBeenLastCalledWith(['anomaly', 'cloudwatch:active']);
    fireEvent.click(getByTestId('facetGroup-status-clear'));
    expect(onChange).toHaveBeenLastCalledWith([]);
  });
});
