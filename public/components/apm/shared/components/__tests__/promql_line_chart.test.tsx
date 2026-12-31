/*
 * Copyright OpenSearch Contributors
 * SPDX-License-Identifier: Apache-2.0
 */

import React from 'react';
import { render, screen, fireEvent } from '@testing-library/react';
import { formatCount } from '../../../common/format_utils';
import { PromQLLineChart, PromQLLineChartProps, findNearestPoint } from '../promql_line_chart';
import { ChartSeriesData } from '../../../common/types/service_details_types';
import { ApmCursorContext, createApmCursorBus } from '../../hooks/apm_cursor_context';
import { navigateToExploreMetrics } from '../../utils/navigation_utils';

// Mock ECharts — the instance exposes the full interaction API the component uses
// (getZr / on / off / dispatchAction / convert*/ getModel), plus graphic shapes.
const mockSetOption = jest.fn();
const mockShowLoading = jest.fn();
const mockHideLoading = jest.fn();
const mockDispose = jest.fn();
const mockResize = jest.fn();
const mockOn = jest.fn();
const mockOff = jest.fn();
const mockDispatchAction = jest.fn();
const mockConvertToPixel = jest.fn(() => [10, 10]);
const mockConvertFromPixel = jest.fn(() => 1704067230000);
const mockIsDisposed = jest.fn(() => false);
const mockZr = { on: jest.fn(), off: jest.fn(), add: jest.fn(), remove: jest.fn() };
const mockGetZr = jest.fn(() => mockZr);
const mockGetModel = jest.fn(() => ({
  getComponent: jest.fn(() => ({
    coordinateSystem: { getRect: () => ({ x: 0, y: 0, width: 200, height: 100 }) },
  })),
}));

jest.mock('echarts', () => ({
  init: jest.fn(() => ({
    setOption: mockSetOption,
    showLoading: mockShowLoading,
    hideLoading: mockHideLoading,
    dispose: mockDispose,
    resize: mockResize,
    getHeight: () => 300,
    on: mockOn,
    off: mockOff,
    dispatchAction: mockDispatchAction,
    getZr: mockGetZr,
    convertToPixel: mockConvertToPixel,
    convertFromPixel: mockConvertFromPixel,
    isDisposed: mockIsDisposed,
    getModel: mockGetModel,
  })),
  graphic: {
    LinearGradient: jest.fn(),
    Line: jest.fn(() => ({ attr: jest.fn() })),
    Circle: jest.fn(() => ({ attr: jest.fn() })),
  },
}));

// Mock the usePromQLChartData hook
const mockUsePromQLChartData = jest.fn();
jest.mock('../../hooks/use_promql_chart_data', () => ({
  usePromQLChartData: (params: any) => mockUsePromQLChartData(params),
  isResolutionExceededError: jest.fn(() => false),
  RESOLUTION_EXCEEDED_CODE: 'RESOLUTION_EXCEEDED',
}));

// Mock the deep-link helper so clicking the "Open in metrics" button is assertable
// without pulling in coreRefs/window.open.
jest.mock('../../utils/navigation_utils', () => ({
  navigateToExploreMetrics: jest.fn(),
}));

// Mock euiThemeVars
jest.mock('@osd/ui-shared-deps/theme', () => ({
  euiThemeVars: {
    euiColorDarkShade: '#69707d',
    euiColorEmptyShade: '#ffffff',
    euiColorLightShade: '#d3dae6',
    euiColorMediumShade: '#98a2b3',
    euiColorLightestShade: '#f5f7fa',
    euiColorPrimary: '#006bb4',
    euiTextColor: '#343741',
  },
}));

describe('PromQLLineChart', () => {
  const defaultProps: PromQLLineChartProps = {
    promqlQuery: 'rate(http_requests_total[5m])',
    timeRange: {
      from: 'now-1h',
      to: 'now',
    },
    prometheusConnectionId: 'prometheus-1',
  };

  const mockSeriesData: ChartSeriesData[] = [
    {
      name: 'frontend',
      data: [
        { timestamp: 1704067200000, value: 100 },
        { timestamp: 1704067260000, value: 120 },
        { timestamp: 1704067320000, value: 110 },
      ],
      color: '#54b399',
    },
  ];

  beforeEach(() => {
    jest.clearAllMocks();
    mockUsePromQLChartData.mockReturnValue({
      series: [],
      isLoading: false,
      error: null,
    });
  });

  describe('loading state', () => {
    it('should show loading state when data is being fetched', () => {
      mockUsePromQLChartData.mockReturnValue({
        series: [],
        isLoading: true,
        error: null,
      });

      render(<PromQLLineChart {...defaultProps} />);

      // Chart should initialize and show loading
      expect(mockShowLoading).toHaveBeenCalled();
    });

    it('should hide loading when data arrives', () => {
      mockUsePromQLChartData.mockReturnValue({
        series: mockSeriesData,
        isLoading: false,
        error: null,
      });

      render(<PromQLLineChart {...defaultProps} />);

      expect(mockHideLoading).toHaveBeenCalled();
    });
  });

  describe('error state', () => {
    it('should display error message when fetch fails', () => {
      mockUsePromQLChartData.mockReturnValue({
        series: [],
        isLoading: false,
        error: new Error('PromQL query failed'),
      });

      render(<PromQLLineChart {...defaultProps} title="Test Chart" />);

      expect(screen.getByText('Failed to load chart data')).toBeInTheDocument();
    });

    it('should show title in error state', () => {
      mockUsePromQLChartData.mockReturnValue({
        series: [],
        isLoading: false,
        error: new Error('PromQL query failed'),
      });

      render(<PromQLLineChart {...defaultProps} title="My Chart Title" />);

      expect(screen.getByText('My Chart Title')).toBeInTheDocument();
    });
  });

  describe('empty state', () => {
    it('should display no data message when series is empty', () => {
      mockUsePromQLChartData.mockReturnValue({
        series: [],
        isLoading: false,
        error: null,
      });

      render(<PromQLLineChart {...defaultProps} />);

      expect(screen.getByText('No data in this time range')).toBeInTheDocument();
    });

    it('should show title in empty state', () => {
      mockUsePromQLChartData.mockReturnValue({
        series: [],
        isLoading: false,
        error: null,
      });

      render(<PromQLLineChart {...defaultProps} title="Empty Chart" />);

      expect(screen.getByText('Empty Chart')).toBeInTheDocument();
    });
  });

  describe('successful data rendering', () => {
    it('should render chart with data', () => {
      mockUsePromQLChartData.mockReturnValue({
        series: mockSeriesData,
        isLoading: false,
        error: null,
      });

      render(<PromQLLineChart {...defaultProps} title="Request Rate" />);

      expect(mockSetOption).toHaveBeenCalled();
    });

    it('should render with title', () => {
      mockUsePromQLChartData.mockReturnValue({
        series: mockSeriesData,
        isLoading: false,
        error: null,
      });

      render(<PromQLLineChart {...defaultProps} title="Request Rate" />);

      expect(screen.getByText('Request Rate')).toBeInTheDocument();
    });

    it('should render with data-test-subj attribute', () => {
      mockUsePromQLChartData.mockReturnValue({
        series: mockSeriesData,
        isLoading: false,
        error: null,
      });

      const { container } = render(<PromQLLineChart {...defaultProps} title="My Test Chart" />);

      expect(
        container.querySelector('[data-test-subj="lineChart-my-test-chart"]')
      ).toBeInTheDocument();
    });
  });

  describe('props handling', () => {
    it('should pass correct parameters to usePromQLChartData hook', () => {
      mockUsePromQLChartData.mockReturnValue({
        series: [],
        isLoading: false,
        error: null,
      });

      render(<PromQLLineChart {...defaultProps} refreshTrigger={5} labelField="remoteService" />);

      expect(mockUsePromQLChartData).toHaveBeenCalledWith({
        promqlQuery: 'rate(http_requests_total[5m])',
        timeRange: { from: 'now-1h', to: 'now' },
        prometheusConnectionId: 'prometheus-1',
        refreshTrigger: 5,
        labelField: 'remoteService',
      });
    });

    it('should apply custom height', () => {
      mockUsePromQLChartData.mockReturnValue({
        series: mockSeriesData,
        isLoading: false,
        error: null,
      });

      const { container } = render(
        <PromQLLineChart {...defaultProps} height={400} title="Custom Height" />
      );

      const chartContainer = container.querySelector('.promql-line-chart');
      // The legend sits under the plot, so the wrapper is a minimum height and the plot canvas
      // keeps the full height (minus the 24px title).
      expect(chartContainer).toHaveStyle({ minHeight: '400px' });
      expect(container.querySelector('.promql-line-chart__chart')).toHaveStyle({
        height: '376px',
      });
    });

    it('should use line chart type by default', () => {
      mockUsePromQLChartData.mockReturnValue({
        series: mockSeriesData,
        isLoading: false,
        error: null,
      });

      render(<PromQLLineChart {...defaultProps} />);

      expect(mockSetOption).toHaveBeenCalled();
      const setOptionCall = mockSetOption.mock.calls[0][0];
      // Series type should be line (area would have areaStyle)
      expect(setOptionCall.series[0].type).toBe('line');
    });

    it('should apply area chart type when specified', () => {
      mockUsePromQLChartData.mockReturnValue({
        series: mockSeriesData,
        isLoading: false,
        error: null,
      });

      render(<PromQLLineChart {...defaultProps} chartType="area" />);

      expect(mockSetOption).toHaveBeenCalled();
      const setOptionCall = mockSetOption.mock.calls[0][0];
      expect(setOptionCall.series[0].areaStyle).toBeDefined();
    });

    it('should hide legend when showLegend is false', () => {
      mockUsePromQLChartData.mockReturnValue({
        series: mockSeriesData,
        isLoading: false,
        error: null,
      });

      render(<PromQLLineChart {...defaultProps} showLegend={false} />);

      expect(mockSetOption).toHaveBeenCalled();
      const setOptionCall = mockSetOption.mock.calls[0][0];
      expect(setOptionCall.legend).toBeUndefined();
    });
  });

  describe('seriesLabel prop', () => {
    it('should override series name when seriesLabel is provided and there is one series', () => {
      mockUsePromQLChartData.mockReturnValue({
        series: [
          { name: '{}', data: [{ timestamp: 1704067200000, value: 100 }], color: '#54b399' },
        ],
        isLoading: false,
        error: null,
      });

      render(<PromQLLineChart {...defaultProps} seriesLabel="Requests" />);

      expect(mockSetOption).toHaveBeenCalled();
      const setOptionCall = mockSetOption.mock.calls[0][0];
      expect(setOptionCall.series[0].name).toBe('Requests');
    });

    it('should not override series names when there are multiple series', () => {
      const multiSeries: ChartSeriesData[] = [
        { name: 'p99', data: [{ timestamp: 1704067200000, value: 100 }], color: '#54b399' },
        { name: 'p90', data: [{ timestamp: 1704067200000, value: 80 }], color: '#d36086' },
      ];

      mockUsePromQLChartData.mockReturnValue({
        series: multiSeries,
        isLoading: false,
        error: null,
      });

      render(<PromQLLineChart {...defaultProps} seriesLabel="Requests" />);

      expect(mockSetOption).toHaveBeenCalled();
      const setOptionCall = mockSetOption.mock.calls[0][0];
      expect(setOptionCall.series[0].name).toBe('p99');
      expect(setOptionCall.series[1].name).toBe('p90');
    });
  });

  describe('multiple series', () => {
    it('should render multiple series', () => {
      const multiSeriesData: ChartSeriesData[] = [
        {
          name: 'frontend',
          data: [
            { timestamp: 1704067200000, value: 100 },
            { timestamp: 1704067260000, value: 120 },
          ],
          color: '#54b399',
        },
        {
          name: 'cart',
          data: [
            { timestamp: 1704067200000, value: 50 },
            { timestamp: 1704067260000, value: 60 },
          ],
          color: '#d36086',
        },
      ];

      mockUsePromQLChartData.mockReturnValue({
        series: multiSeriesData,
        isLoading: false,
        error: null,
      });

      render(<PromQLLineChart {...defaultProps} />);

      expect(mockSetOption).toHaveBeenCalled();
      const setOptionCall = mockSetOption.mock.calls[0][0];
      expect(setOptionCall.series).toHaveLength(2);
      expect(setOptionCall.series[0].name).toBe('frontend');
      expect(setOptionCall.series[1].name).toBe('cart');
    });
  });

  describe('x-axis overlap fix (#6)', () => {
    it('should set hideOverlap on the x-axis labels', () => {
      mockUsePromQLChartData.mockReturnValue({
        series: mockSeriesData,
        isLoading: false,
        error: null,
      });

      render(<PromQLLineChart {...defaultProps} />);

      const setOptionCall = mockSetOption.mock.calls[0][0];
      expect(setOptionCall.xAxis.axisLabel.hideOverlap).toBe(true);
    });
  });

  describe('time brush (#2)', () => {
    it('should not add a brush component when onTimeRangeChange is absent', () => {
      mockUsePromQLChartData.mockReturnValue({
        series: mockSeriesData,
        isLoading: false,
        error: null,
      });

      render(<PromQLLineChart {...defaultProps} />);

      const setOptionCall = mockSetOption.mock.calls[0][0];
      expect(setOptionCall.brush).toBeUndefined();
    });

    it('should add a lineX brush and report the selection as ISO strings', () => {
      const onTimeRangeChange = jest.fn();
      mockUsePromQLChartData.mockReturnValue({
        series: mockSeriesData,
        isLoading: false,
        error: null,
      });

      render(<PromQLLineChart {...defaultProps} onTimeRangeChange={onTimeRangeChange} />);

      const setOptionCall = mockSetOption.mock.calls[0][0];
      expect(setOptionCall.brush).toEqual({ toolbox: ['lineX'], xAxisIndex: 0 });

      // Grab the brushEnd handler the component registered and invoke it.
      const brushEndCalls = mockOn.mock.calls.filter((c) => c[0] === 'brushEnd');
      expect(brushEndCalls.length).toBeGreaterThan(0);
      const handler = brushEndCalls[brushEndCalls.length - 1][1];
      handler({ areas: [{ coordRange: [1704067200000, 1704067320000] }] });

      expect(onTimeRangeChange).toHaveBeenCalledWith(
        new Date(1704067200000).toISOString(),
        new Date(1704067320000).toISOString()
      );
    });

    it('sorts a right-to-left brush so from <= to', () => {
      const onTimeRangeChange = jest.fn();
      mockUsePromQLChartData.mockReturnValue({
        series: mockSeriesData,
        isLoading: false,
        error: null,
      });

      render(<PromQLLineChart {...defaultProps} onTimeRangeChange={onTimeRangeChange} />);

      const brushEndCalls = mockOn.mock.calls.filter((c) => c[0] === 'brushEnd');
      const handler = brushEndCalls[brushEndCalls.length - 1][1];
      // Endpoints reported in reverse (right-to-left drag).
      handler({ areas: [{ coordRange: [1704067320000, 1704067200000] }] });

      expect(onTimeRangeChange).toHaveBeenCalledWith(
        new Date(1704067200000).toISOString(),
        new Date(1704067320000).toISOString()
      );
    });

    it('ignores a zero-width brush (plain click, no drag)', () => {
      const onTimeRangeChange = jest.fn();
      mockUsePromQLChartData.mockReturnValue({
        series: mockSeriesData,
        isLoading: false,
        error: null,
      });

      render(<PromQLLineChart {...defaultProps} onTimeRangeChange={onTimeRangeChange} />);

      const brushEndCalls = mockOn.mock.calls.filter((c) => c[0] === 'brushEnd');
      const handler = brushEndCalls[brushEndCalls.length - 1][1];
      handler({ areas: [{ coordRange: [1704067200000, 1704067200000] }] });

      expect(onTimeRangeChange).not.toHaveBeenCalled();
    });
  });

  describe('loading and empty states', () => {
    it('shows a chart skeleton while the first load runs, not a bare spinner', () => {
      mockUsePromQLChartData.mockReturnValue({ series: [], isLoading: true, error: null });
      render(<PromQLLineChart {...defaultProps} />);
      expect(screen.getByTestId('chartLoading')).toBeInTheDocument();
      expect(document.querySelectorAll('.apmSkeletonChart').length).toBe(1);
    });

    it('keeps showing the chart (no skeleton) while it refreshes with data on screen', () => {
      mockUsePromQLChartData.mockReturnValue({
        series: mockSeriesData,
        isLoading: true,
        error: null,
      });
      render(<PromQLLineChart {...defaultProps} />);
      expect(screen.queryByTestId('chartLoading')).not.toBeInTheDocument();
    });

    it("says why the chart is empty, or uses the caller's reason", () => {
      mockUsePromQLChartData.mockReturnValue({ series: [], isLoading: false, error: null });
      const { rerender } = render(<PromQLLineChart {...defaultProps} />);
      expect(screen.getByText('No data in this time range')).toBeInTheDocument();
      rerender(<PromQLLineChart {...defaultProps} emptyMessage="No spans for this operation" />);
      expect(screen.getByText('No spans for this operation')).toBeInTheDocument();
    });
  });

  describe('series order and colours by name', () => {
    it('orders series like the colour map (fault before error) and colours them by name', () => {
      mockUsePromQLChartData.mockReturnValue({
        series: [
          { name: 'Error rate (4xx)', data: [{ timestamp: 1704067200000, value: 1 }] },
          { name: 'Fault rate (5xx)', data: [{ timestamp: 1704067200000, value: 2 }] },
        ],
        isLoading: false,
        error: null,
      });
      render(
        <PromQLLineChart
          {...defaultProps}
          seriesColorByName={{ 'Fault rate (5xx)': '#ff0000', 'Error rate (4xx)': '#ffaa00' }}
        />
      );
      expect(screen.getAllByTestId('chartLegendItem').map((e) => e.textContent)).toEqual([
        'Fault rate (5xx)',
        'Error rate (4xx)',
      ]);
      const option = mockSetOption.mock.calls[mockSetOption.mock.calls.length - 1][0];
      expect(option.series.map((x: any) => [x.name, x.lineStyle.color])).toEqual([
        ['Fault rate (5xx)', '#ff0000'],
        ['Error rate (4xx)', '#ffaa00'],
      ]);
    });
  });

  describe('tooltip pins the hovered series', () => {
    // a has a sample at t=2000; b only at t=1000 and t=3000 (e.g. it left the top N in between).
    const gappy: ChartSeriesData[] = [
      {
        name: 'a',
        color: '#111111',
        data: [
          { timestamp: 1000, value: 0.5 },
          { timestamp: 2000, value: 0.6 },
          { timestamp: 3000, value: 0.7 },
        ],
      },
      {
        name: 'b',
        color: '#222222',
        data: [
          { timestamp: 1000, value: 0.1 },
          { timestamp: 3000, value: 0.3 },
        ],
      },
    ];
    const setup = () => {
      mockUsePromQLChartData.mockReturnValue({ series: gappy, isLoading: false, error: null });
      render(<PromQLLineChart {...defaultProps} />);
      const formatter =
        mockSetOption.mock.calls[mockSetOption.mock.calls.length - 1][0].tooltip.formatter;
      const over = mockOn.mock.calls.filter((c) => c[0] === 'mouseover').pop()![1];
      return { formatter, over };
    };
    const params = [{ seriesName: 'a', color: '#111111', axisValue: 2000, value: [2000, 0.6] }];

    it('lists only series with a sample when no line is hovered', () => {
      const { formatter } = setup();
      const html = formatter(params);
      expect(html).toContain('a');
      expect(html).not.toContain('≈');
    });

    it('adds the hovered line with an interpolated value when it has no sample there', () => {
      const { formatter, over } = setup();
      over({ seriesName: 'b' });
      const html = formatter(params);
      expect(html).toContain('>b<');
      expect(html).toContain('≈&nbsp;');
    });

    it('stops pinning once the pointer leaves the line', () => {
      const { formatter, over } = setup();
      over({ seriesName: 'b' });
      mockOn.mock.calls
        .filter((c) => c[0] === 'mouseout')
        .pop()![1]();
      expect(formatter(params)).not.toContain('≈');
    });
  });

  describe('HTML legend', () => {
    const multiSeries: ChartSeriesData[] = [
      { name: 'p99', data: [{ timestamp: 1704067200000, value: 100 }], color: '#54b399' },
      { name: 'p90', data: [{ timestamp: 1704067200000, value: 80 }], color: '#d36086' },
      { name: 'p50', data: [{ timestamp: 1704067200000, value: 60 }], color: '#e7664c' },
    ];
    const renderMulti = () => {
      mockUsePromQLChartData.mockReturnValue({
        series: multiSeries,
        isLoading: false,
        error: null,
      });
      return render(<PromQLLineChart {...defaultProps} />);
    };

    it('lists every series in full without a pager, and hides the ECharts legend', () => {
      renderMulti();
      expect(screen.getAllByTestId('chartLegendItem').map((e) => e.textContent)).toEqual([
        'p99',
        'p90',
        'p50',
      ]);
      expect(mockSetOption.mock.calls[0][0].legend).toEqual({ show: false });
    });

    it('isolates the clicked series, and restores all on a second click', () => {
      renderMulti();
      mockDispatchAction.mockClear();
      fireEvent.click(screen.getAllByTestId('chartLegendItem')[0]);

      expect(mockDispatchAction).toHaveBeenCalledWith({ type: 'legendSelect', name: 'p99' });
      expect(mockDispatchAction).toHaveBeenCalledWith({ type: 'legendUnSelect', name: 'p90' });
      expect(mockDispatchAction).toHaveBeenCalledWith({ type: 'legendUnSelect', name: 'p50' });

      mockDispatchAction.mockClear();
      fireEvent.click(screen.getAllByTestId('chartLegendItem')[0]);
      expect(mockDispatchAction).toHaveBeenCalledWith({ type: 'legendSelect', name: 'p90' });
      expect(mockDispatchAction).toHaveBeenCalledWith({ type: 'legendSelect', name: 'p50' });
      expect(mockDispatchAction).not.toHaveBeenCalledWith({ type: 'legendUnSelect', name: 'p90' });
    });

    it('adds a series to the isolated set on shift-click', () => {
      renderMulti();
      fireEvent.click(screen.getAllByTestId('chartLegendItem')[0]);
      mockDispatchAction.mockClear();
      fireEvent.click(screen.getAllByTestId('chartLegendItem')[2], { shiftKey: true });
      expect(mockDispatchAction).toHaveBeenCalledWith({ type: 'legendSelect', name: 'p99' });
      expect(mockDispatchAction).toHaveBeenCalledWith({ type: 'legendSelect', name: 'p50' });
      expect(mockDispatchAction).toHaveBeenCalledWith({ type: 'legendUnSelect', name: 'p90' });
    });

    it('highlights the series on hover and clears it on leave', () => {
      renderMulti();
      mockDispatchAction.mockClear();
      const item = screen.getAllByTestId('chartLegendItem')[1];
      fireEvent.mouseEnter(item);
      expect(mockDispatchAction).toHaveBeenCalledWith({ type: 'highlight', seriesName: 'p90' });
      fireEvent.mouseLeave(item);
      expect(mockDispatchAction).toHaveBeenCalledWith({ type: 'downplay', seriesName: 'p90' });
    });

    it('shows the legend for a single series but wires no isolation', () => {
      mockUsePromQLChartData.mockReturnValue({
        series: mockSeriesData,
        isLoading: false,
        error: null,
      });
      render(<PromQLLineChart {...defaultProps} />);
      mockDispatchAction.mockClear();
      fireEvent.click(screen.getAllByTestId('chartLegendItem')[0]);
      expect(mockDispatchAction).not.toHaveBeenCalledWith(
        expect.objectContaining({ type: 'legendUnSelect' })
      );
    });

    it('lists every name for 20 series, including names over 60 characters', () => {
      const many: ChartSeriesData[] = Array.from({ length: 20 }, (_, i) => ({
        name: `POST /donauservice/v2_0/IDonauService/VeryLongOperationNameNumber${i}ForTheLegend`,
        data: [{ timestamp: 1704067200000, value: i }],
      }));
      mockUsePromQLChartData.mockReturnValue({ series: many, isLoading: false, error: null });
      render(<PromQLLineChart {...defaultProps} />);
      const items = screen.getAllByTestId('chartLegendItem');
      expect(items).toHaveLength(20);
      expect(items[19].textContent).toBe(many[19].name);
      expect(items[19].getAttribute('title')).toBe(many[19].name);
    });

    it('does not render the legend when showLegend is false', () => {
      mockUsePromQLChartData.mockReturnValue({
        series: multiSeries,
        isLoading: false,
        error: null,
      });
      render(<PromQLLineChart {...defaultProps} showLegend={false} />);
      expect(screen.queryByTestId('chartLegendItem')).not.toBeInTheDocument();
    });
  });

  describe('open in Metrics (#8)', () => {
    it('should render the deep-link button and open Explore metrics on click', () => {
      mockUsePromQLChartData.mockReturnValue({
        series: mockSeriesData,
        isLoading: false,
        error: null,
      });

      const { container } = render(<PromQLLineChart {...defaultProps} title="Request Rate" />);

      const button = container.querySelector('[data-test-subj="openInMetrics-request-rate"]');
      expect(button).toBeInTheDocument();
      expect(button).toHaveAttribute('aria-label', 'Open in Metrics');

      fireEvent.click(button as Element);
      expect(navigateToExploreMetrics).toHaveBeenCalledWith(
        'rate(http_requests_total[5m])',
        'prometheus-1',
        { from: 'now-1h', to: 'now' }
      );
    });

    it('should not render the deep-link button when showOpenInMetrics is false', () => {
      mockUsePromQLChartData.mockReturnValue({
        series: mockSeriesData,
        isLoading: false,
        error: null,
      });

      const { container } = render(
        <PromQLLineChart {...defaultProps} title="Request Rate" showOpenInMetrics={false} />
      );

      expect(
        container.querySelector('[data-test-subj="openInMetrics-request-rate"]')
      ).not.toBeInTheDocument();
    });

    it('disables (not hides) the title-line button while an error is showing', () => {
      mockUsePromQLChartData.mockReturnValue({
        series: [],
        isLoading: false,
        error: new Error('boom'),
      });

      const { container } = render(<PromQLLineChart {...defaultProps} title="Request Rate" />);

      // Kept in place (disabled) so sibling header controls don't shift when data loads.
      const button = container.querySelector('[data-test-subj="openInMetrics-request-rate"]');
      expect(button).toBeInTheDocument();
      expect(button).toBeDisabled();
    });

    it('disables the title-line button on the empty state', () => {
      mockUsePromQLChartData.mockReturnValue({
        series: [],
        isLoading: false,
        error: null,
      });

      const { container } = render(<PromQLLineChart {...defaultProps} title="Request Rate" />);

      expect(
        container.querySelector('[data-test-subj="openInMetrics-request-rate"]')
      ).toBeDisabled();
    });

    it('renders the button in the same row as a custom header', () => {
      mockUsePromQLChartData.mockReturnValue({
        series: mockSeriesData,
        isLoading: false,
        error: null,
      });

      const { container, getByText } = render(
        <PromQLLineChart {...defaultProps} header={<span>Latency by dependencies</span>} />
      );

      const headerRow = container.querySelector('.promql-line-chart__header');
      expect(headerRow).toContainElement(getByText('Latency by dependencies'));
      expect(headerRow).toContainElement(
        container.querySelector('[data-test-subj="openInMetrics-unnamed"]') as HTMLElement
      );
      expect(container.querySelector('.promql-line-chart__open-metrics')).not.toBeInTheDocument();
    });

    it('hides the overlay button (no header) until the chart has data', () => {
      mockUsePromQLChartData.mockReturnValue({
        series: [],
        isLoading: false,
        error: new Error('boom'),
      });

      const { container } = render(<PromQLLineChart {...defaultProps} />);

      // No header row → the button would overlay the error placeholder, so it stays hidden.
      expect(
        container.querySelector('[data-test-subj="openInMetrics-unnamed"]')
      ).not.toBeInTheDocument();
    });
  });

  describe('synced crosshair (#3)', () => {
    it('should register zrender overlay handlers when inside a cursor provider', () => {
      mockUsePromQLChartData.mockReturnValue({
        series: mockSeriesData,
        isLoading: false,
        error: null,
      });

      const bus = createApmCursorBus();
      render(
        <ApmCursorContext.Provider value={bus}>
          <PromQLLineChart {...defaultProps} />
        </ApmCursorContext.Provider>
      );

      // Overlay shapes added to the zrender layer + mousemove/globalout wired.
      expect(mockGetZr).toHaveBeenCalled();
      expect(mockZr.add).toHaveBeenCalled();
      expect(mockZr.on).toHaveBeenCalledWith('mousemove', expect.any(Function));
      expect(mockZr.on).toHaveBeenCalledWith('globalout', expect.any(Function));
    });

    it('only removes its own zrender handlers on re-bind, never ECharts internals', () => {
      mockUsePromQLChartData.mockReturnValue({
        series: mockSeriesData,
        isLoading: false,
        error: null,
      });

      const bus = createApmCursorBus();
      const { rerender } = render(
        <ApmCursorContext.Provider value={bus}>
          <PromQLLineChart {...defaultProps} />
        </ApmCursorContext.Provider>
      );
      const moveHandler = mockZr.on.mock.calls.find((c) => c[0] === 'mousemove')?.[1];
      const outHandler = mockZr.on.mock.calls.find((c) => c[0] === 'globalout')?.[1];

      // New series identity (a data refresh) re-runs the interaction effect.
      mockUsePromQLChartData.mockReturnValue({
        series: [...mockSeriesData],
        isLoading: false,
        error: null,
      });
      rerender(
        <ApmCursorContext.Provider value={bus}>
          <PromQLLineChart {...defaultProps} />
        </ApmCursorContext.Provider>
      );

      // A bare off(event) would strip ECharts' own tooltip dispatch; every off
      // must name the specific handler this component registered.
      expect(mockZr.off).toHaveBeenCalledWith('mousemove', moveHandler);
      expect(mockZr.off).toHaveBeenCalledWith('globalout', outHandler);
      mockZr.off.mock.calls.forEach((c) => expect(c[1]).toEqual(expect.any(Function)));
      mockOff.mock.calls.forEach((c) => expect(c[1]).toEqual(expect.any(Function)));
    });
  });

  describe('findNearestPoint', () => {
    const pts = [0, 10, 20, 30].map((timestamp) => ({ timestamp, value: timestamp }));

    it.each([
      [-5, 0],
      [0, 0],
      [4, 0],
      [5, 0],
      [6, 10],
      [24, 20],
      [30, 30],
      [99, 30],
    ])('time %p -> nearest timestamp %p', (time, expected) => {
      expect(findNearestPoint(pts, time).timestamp).toBe(expected);
    });

    it('handles a single point', () => {
      expect(findNearestPoint([{ timestamp: 7 }], 100).timestamp).toBe(7);
    });
  });

  describe('whole-number Y axis for counts', () => {
    const lastOption = () => mockSetOption.mock.calls[mockSetOption.mock.calls.length - 1][0];
    const withData = () =>
      mockUsePromQLChartData.mockReturnValue({
        series: mockSeriesData,
        isLoading: false,
        error: null,
      });

    it('sets a minimum tick interval of 1 with formatCount, so 2.5 never rounds onto 3', () => {
      withData();
      render(<PromQLLineChart {...defaultProps} formatValue={formatCount} />);
      expect(lastOption().yAxis.minInterval).toBe(1);
    });

    it('does not force whole numbers for other metrics', () => {
      withData();
      render(<PromQLLineChart {...defaultProps} />);
      expect(lastOption().yAxis.minInterval).toBeUndefined();
    });

    it('can be turned on or off explicitly', () => {
      withData();
      render(<PromQLLineChart {...defaultProps} integerAxis />);
      expect(lastOption().yAxis.minInterval).toBe(1);
    });
  });

  describe('overall reference series', () => {
    const lastOption = () => mockSetOption.mock.calls[mockSetOption.mock.calls.length - 1][0];
    const twoSeries: ChartSeriesData[] = [
      { name: 'cart', data: [{ timestamp: 1704067200000, value: 5 }] },
      { name: 'overall', data: [{ timestamp: 1704067200000, value: 9 }] },
    ];

    it('draws overall as a dashed line with the given label, not as another peer', () => {
      mockUsePromQLChartData.mockReturnValue({ series: twoSeries, isLoading: false, error: null });
      render(<PromQLLineChart {...defaultProps} overallLabel="All dependencies" />);
      const [cart, overall] = lastOption().series;
      expect(cart.name).toBe('cart');
      expect(cart.lineStyle.type).toBeUndefined();
      expect(overall.name).toBe('All dependencies');
      expect(overall.lineStyle.type).toBe('dashed');
    });

    it('shows the label in the legend with a dashed swatch', () => {
      mockUsePromQLChartData.mockReturnValue({ series: twoSeries, isLoading: false, error: null });
      const { container } = render(
        <PromQLLineChart {...defaultProps} overallLabel="All dependencies" />
      );
      expect(screen.getByText('All dependencies')).toBeInTheDocument();
      expect(screen.queryByText('overall')).not.toBeInTheDocument();
      expect(container.querySelector('.apmChartLegend__swatch--dashed')).toBeInTheDocument();
    });

    it('leaves a lone series named overall as a normal line', () => {
      mockUsePromQLChartData.mockReturnValue({
        series: [twoSeries[1]],
        isLoading: false,
        error: null,
      });
      render(<PromQLLineChart {...defaultProps} />);
      expect(lastOption().series[0].lineStyle.type).toBeUndefined();
    });
  });

  describe('cleanup', () => {
    it('should dispose chart on unmount', () => {
      mockUsePromQLChartData.mockReturnValue({
        series: mockSeriesData,
        isLoading: false,
        error: null,
      });

      const { unmount } = render(<PromQLLineChart {...defaultProps} />);

      unmount();

      expect(mockDispose).toHaveBeenCalled();
    });
  });

  describe('initialization', () => {
    it('creates the chart only once its container is shown, even with data on the first render', () => {
      // Data already loaded (e.g. the topology side panel reusing the map's metrics): an
      // instance created on the hidden container would get a 100px canvas.
      mockUsePromQLChartData.mockReturnValue({
        series: mockSeriesData,
        isLoading: false,
        error: null,
      });
      const echarts = jest.requireMock('echarts');
      const displayAtInit: string[] = [];
      echarts.init.mockImplementationOnce((dom: HTMLElement) => {
        displayAtInit.push(dom.style.display);
        return echarts.init.getMockImplementation()!(dom);
      });
      render(<PromQLLineChart {...defaultProps} />);
      expect(displayAtInit).toEqual(['block']);
      expect(mockSetOption).toHaveBeenCalled();
    });
  });

  describe('resize', () => {
    let frames: Map<number, FrameRequestCallback>;
    let nextFrame: number;
    let observers: Array<{
      callback: ResizeObserverCallback;
      observe: jest.Mock;
      disconnect: jest.Mock;
    }>;
    const originals = {
      raf: window.requestAnimationFrame,
      caf: window.cancelAnimationFrame,
      ro: (window as any).ResizeObserver,
    };
    const flushFrames = () => {
      const pending = Array.from(frames.values());
      frames.clear();
      pending.forEach((cb) => cb(0));
    };

    beforeEach(() => {
      mockUsePromQLChartData.mockReturnValue({
        series: mockSeriesData,
        isLoading: false,
        error: null,
      });
      frames = new Map();
      nextFrame = 1;
      observers = [];
      window.requestAnimationFrame = jest.fn((cb: FrameRequestCallback) => {
        const id = nextFrame++;
        frames.set(id, cb);
        return id;
      });
      window.cancelAnimationFrame = jest.fn((id: number) => {
        frames.delete(id);
      });
      (window as any).ResizeObserver = jest.fn((callback: ResizeObserverCallback) => {
        const o = { callback, observe: jest.fn(), disconnect: jest.fn() };
        observers.push(o);
        return o;
      });
    });

    afterEach(() => {
      window.requestAnimationFrame = originals.raf;
      window.cancelAnimationFrame = originals.caf;
      (window as any).ResizeObserver = originals.ro;
    });

    const triggerObserver = () =>
      observers.forEach((o) =>
        o.callback([] as ResizeObserverEntry[], o as unknown as ResizeObserver)
      );

    it('observes its container and resizes once per frame for a window resize plus the observer', () => {
      render(<PromQLLineChart {...defaultProps} />);
      expect(observers).toHaveLength(1);
      expect(observers[0].observe).toHaveBeenCalledTimes(1);
      flushFrames();
      mockResize.mockClear();

      fireEvent(window, new Event('resize'));
      triggerObserver();
      expect(mockResize).not.toHaveBeenCalled();
      flushFrames();
      expect(mockResize).toHaveBeenCalledTimes(1);

      // A later resize gets its own frame.
      triggerObserver();
      flushFrames();
      expect(mockResize).toHaveBeenCalledTimes(2);
    });

    it('disconnects the observer and cancels a pending frame on unmount', () => {
      const { unmount } = render(<PromQLLineChart {...defaultProps} />);
      flushFrames();
      mockResize.mockClear();
      triggerObserver();
      unmount();
      expect(observers[0].disconnect).toHaveBeenCalledTimes(1);
      expect(window.cancelAnimationFrame).toHaveBeenCalled();
      flushFrames();
      expect(mockResize).not.toHaveBeenCalled();
      // The window listener is gone too.
      fireEvent(window, new Event('resize'));
      flushFrames();
      expect(mockResize).not.toHaveBeenCalled();
    });
  });
});
