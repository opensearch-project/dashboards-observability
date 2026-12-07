/*
 * Copyright OpenSearch Contributors
 * SPDX-License-Identifier: Apache-2.0
 */

import React from 'react';
import { fireEvent, render, screen, within } from '@testing-library/react';
import type { CloudWatchTargets, Datasource } from '../../../../common/types/alerting';
import { cloudWatchDatasourcesFor } from '../../../../common/services/alerting/cloudwatch_datasource_id';
let mockCloudWatchIconType = 'logoAWS';
jest.mock('../cloudwatch_icon', () => ({
  ...jest.requireActual('../cloudwatch_icon'),
  useCloudWatchIconType: () => mockCloudWatchIconType,
}));
import {
  DatasourceFacet,
  DatasourceFacetProps,
  buildDatasourceFacetEntries,
  datasourceEntryLabel,
  toggleDatasourceEntry,
} from '../datasource_facet';

const targets: CloudWatchTargets = {
  regions: [
    { id: 'us-west-2', name: 'US West (Oregon)' },
    { id: 'us-east-1', name: 'US East (N. Virginia)' },
    { id: 'eu-west-1', name: 'Europe (Ireland)' },
  ],
  defaultRegion: 'us-west-2',
  scopes: [
    { label: 'Your AWS permissions', relation: 'own', accountId: '111122223333' },
    { id: 'prod', label: 'Prod account', relation: 'other', accountId: '444455556666' },
    { id: 'partner', label: 'Partner (read-only)', relation: 'other' },
  ],
};

const os: Datasource = {
  id: 'os-1',
  name: 'Local Cluster',
  type: 'opensearch',
  url: '',
  enabled: true,
};
const promProd: Datasource = {
  id: 'prom-1',
  name: 'prod-amp-workspace',
  type: 'prometheus',
  url: '',
  enabled: true,
};
const promStaging: Datasource = { ...promProd, id: 'prom-2', name: 'staging-amp-workspace' };

const regionsSelected = ['us-west-2', 'us-east-1'];
const datasources = [
  promStaging,
  os,
  promProd,
  ...cloudWatchDatasourcesFor(targets, regionsSelected),
];

const renderFacet = (props: Partial<DatasourceFacetProps> = {}) => {
  const onChange = jest.fn();
  const onCapReached = jest.fn();
  const onRegionsChange = jest.fn();
  const onPairCapReached = jest.fn();
  const utils = render(
    <DatasourceFacet
      datasources={datasources}
      selectedDsIds={['os-1']}
      onChange={onChange}
      maxDatasources={5}
      onCapReached={onCapReached}
      cloudWatch={{
        regions: targets.regions,
        defaultRegion: targets.defaultRegion,
        selectedRegions: regionsSelected,
        onRegionsChange,
        onPairCapReached,
      }}
      isCollapsed={false}
      onToggleCollapse={jest.fn()}
      {...props}
    />
  );
  return { ...utils, onChange, onCapReached, onRegionsChange, onPairCapReached };
};

describe('buildDatasourceFacetEntries', () => {
  it('groups OpenSearch, Prometheus (by name) and one entry per CloudWatch account', () => {
    expect(buildDatasourceFacetEntries(datasources).map((e) => [e.type, e.label])).toEqual([
      ['opensearch', 'Local Cluster'],
      ['prometheus', 'prod-amp-workspace'],
      ['prometheus', 'staging-amp-workspace'],
      ['cloudwatch', 'Your AWS permissions'],
      ['cloudwatch', 'Prod account'],
      ['cloudwatch', 'Partner (read-only)'],
    ]);
  });
});

describe('datasourceEntryLabel', () => {
  const cw = (over: Partial<Datasource>): Datasource => ({
    id: 'cloudwatch',
    name: 'CloudWatch',
    type: 'cloudwatch',
    url: 'cloudwatch',
    enabled: true,
    ...over,
  });
  it("labels the caller's own account without a label of its own as this account", () => {
    expect(
      datasourceEntryLabel(cw({ cloudWatchScopeLabel: 'CloudWatch', accountId: '111111111111' }))
    ).toBe('This account (111111111111)');
    expect(datasourceEntryLabel(cw({}))).toBe('This account');
  });
  it('keeps the labels the source gives', () => {
    expect(datasourceEntryLabel(cw({ cloudWatchScopeLabel: 'Main', accountId: '1' }))).toBe('Main');
    expect(
      datasourceEntryLabel(
        cw({ id: 'cloudwatch_us-east-1_s1', cloudWatchScope: 's1', cloudWatchScopeLabel: 'Prod' })
      )
    ).toBe('Prod');
    expect(
      datasourceEntryLabel({
        id: 'os-1',
        name: 'Local',
        type: 'opensearch',
        url: '',
        enabled: true,
      })
    ).toBe('Local');
  });
});

describe('toggleDatasourceEntry', () => {
  const entries = buildDatasourceFacetEntries(datasources);
  const prod = entries.find((e) => e.label === 'Prod account')!;

  it('checks an account in every selected region and unchecks all of them', () => {
    const on = toggleDatasourceEntry(prod, ['os-1'], 5);
    expect(on.selectedDsIds).toEqual([
      'os-1',
      'cloudwatch_us-west-2_prod',
      'cloudwatch_us-east-1_prod',
    ]);
    expect(toggleDatasourceEntry(prod, on.selectedDsIds, 5).selectedDsIds).toEqual(['os-1']);
  });

  it('counts accounts, not account x region, toward the cap', () => {
    const cw = entries.filter((e) => e.type === 'cloudwatch');
    let ids = ['os-1', 'prom-1'];
    for (const e of cw) ids = toggleDatasourceEntry(e, ids, 5).selectedDsIds;
    // 2 sources + 3 accounts (6 pairs) = 5.
    expect(ids).toHaveLength(8);
    const extra = toggleDatasourceEntry(
      entries.find((e) => e.label === 'staging-amp-workspace')!,
      ids,
      5
    );
    expect(extra).toEqual({ selectedDsIds: ids, capReached: true, pairCapReached: false });
  });
});

describe('DatasourceFacet', () => {
  it('shows the limit message as a warning callout under the search, and nothing without one', () => {
    const { rerender, onChange, onCapReached } = renderFacet({
      limitMessage: 'You can select up to 5 data sources.',
    });
    const message = screen.getByTestId('datasourceFacetLimitMessage');
    expect(message).toHaveTextContent('You can select up to 5 data sources.');
    expect(message.className).toMatch(/euiCallOut--warning/);
    expect(screen.getByTestId('datasourceFacetLimitStatus')).toContainElement(message);
    // Right after the search, before the first group, not below every group.
    const facet = screen.getByTestId('facetGroup-datasource');
    const all = Array.from(facet.querySelectorAll('*'));
    expect(all.indexOf(message)).toBeGreaterThan(
      all.indexOf(screen.getByTestId('facetGroup-datasource-search'))
    );
    expect(all.indexOf(message)).toBeLessThan(
      all.indexOf(screen.getByTestId('datasourceFacet-group-opensearch'))
    );
    rerender(
      <DatasourceFacet
        datasources={datasources}
        selectedDsIds={['os-1']}
        onChange={onChange}
        maxDatasources={5}
        onCapReached={onCapReached}
        isCollapsed={false}
        onToggleCollapse={jest.fn()}
      />
    );
    expect(screen.queryByTestId('datasourceFacetLimitMessage')).toBeNull();
  });
  it('keeps the limit message live region mounted, and replaces a repeated message', () => {
    const { rerender, onChange, onCapReached } = renderFacet();
    // Mounted and empty before any refusal, so the first message is announced.
    const status = screen.getByRole('status');
    expect(status).toHaveAttribute('data-test-subj', 'datasourceFacetLimitStatus');
    expect(status).toBeEmptyDOMElement();
    const renderWith = (limitMessage?: React.ReactNode) =>
      rerender(
        <DatasourceFacet
          datasources={datasources}
          selectedDsIds={['os-1']}
          onChange={onChange}
          maxDatasources={5}
          onCapReached={onCapReached}
          limitMessage={limitMessage}
          isCollapsed={false}
          onToggleCollapse={jest.fn()}
        />
      );
    renderWith(<React.Fragment key={1}>Limit reached</React.Fragment>);
    expect(screen.getByRole('status')).toBe(status);
    const first = screen.getByText('Limit reached').firstChild;
    // The same text under a new key (a second refused click) is new content in the region.
    renderWith(<React.Fragment key={2}>Limit reached</React.Fragment>);
    expect(screen.getByRole('status')).toBe(status);
    expect(screen.getByText('Limit reached').firstChild).not.toBe(first);
    renderWith(undefined);
    expect(screen.getByRole('status')).toBe(status);
    expect(status).toBeEmptyDOMElement();
  });
  it('keeps the live region mounted while the facet is collapsed', () => {
    const { rerender, onChange, onCapReached } = renderFacet();
    const status = screen.getByTestId('datasourceFacetLimitStatus');
    const renderCollapsed = (isCollapsed: boolean) =>
      rerender(
        <DatasourceFacet
          datasources={datasources}
          selectedDsIds={['os-1']}
          onChange={onChange}
          maxDatasources={5}
          onCapReached={onCapReached}
          limitMessage="Limit reached"
          isCollapsed={isCollapsed}
          onToggleCollapse={jest.fn()}
        />
      );
    renderCollapsed(true);
    expect(screen.queryByTestId('facetGroup-datasource-search')).toBeNull();
    expect(screen.queryByRole('region')).toBeNull();
    expect(screen.getByTestId('datasourceFacetLimitStatus')).toBe(status);
    // The collapsed body holds only the empty live region, so it adds no indent.
    expect((status.parentElement as HTMLElement).style.paddingLeft).toBe('');
    renderCollapsed(false);
    expect((status.parentElement as HTMLElement).style.paddingLeft).toBe('4px');
    expect(screen.getByTestId('datasourceFacetLimitStatus')).toBe(status);
    expect(status).toHaveTextContent('Limit reached');
  });
  it('renders a header with the type icon per group and account labels without regions', () => {
    renderFacet();
    for (const type of ['opensearch', 'prometheus', 'cloudwatch']) {
      expect(screen.getByTestId(`datasourceFacet-groupIcon-${type}`)).toBeInTheDocument();
    }
    const cw = within(screen.getByTestId('datasourceFacet-group-cloudwatch'));
    expect(cw.getByText('CloudWatch')).toBeInTheDocument();
    expect(cw.getByText('Prod account')).toBeInTheDocument();
    expect(cw.getByText('Partner (read-only)')).toBeInTheDocument();
    expect(cw.queryByText(/us-west-2/)).toBeNull();
  });
  it('reads "Data source" in the title and "Search data sources" in the search', () => {
    renderFacet();
    expect(screen.getByText('Data source')).toBeInTheDocument();
    expect(screen.queryByText('Datasource')).toBeNull();
    const search = screen.getByTestId('facetGroup-datasource-search');
    expect(search).toHaveAttribute('placeholder', 'Search data sources');
    expect(search).toHaveAttribute('aria-label', 'Search data sources');
  });
  it("heads the CloudWatch group with core's CloudWatch logo, and the AWS logo as fallback", () => {
    mockCloudWatchIconType = '/plugins/workspace/assets/cloudwatch_logo.svg';
    const { unmount } = renderFacet();
    const icon = screen.getByTestId('datasourceFacet-groupIcon-cloudwatch');
    expect(icon.tagName).toBe('IMG');
    expect(icon).toHaveAttribute('src', '/plugins/workspace/assets/cloudwatch_logo.svg');
    expect(screen.getByTestId('datasourceFacet-groupIcon-prometheus').tagName).not.toBe('IMG');
    unmount();
    mockCloudWatchIconType = 'logoAWS';
    renderFacet();
    expect(screen.getByTestId('datasourceFacet-groupIcon-cloudwatch').tagName).not.toBe('IMG');
  });

  it('shows the Regions control only once a CloudWatch account is checked', () => {
    const { rerender, onChange } = renderFacet();
    expect(screen.queryByTestId('cloudWatchRegionControl')).toBeNull();
    fireEvent.click(screen.getByLabelText('Prod account'));
    expect(onChange).toHaveBeenCalledWith([
      'os-1',
      'cloudwatch_us-west-2_prod',
      'cloudwatch_us-east-1_prod',
    ]);
    rerender(
      <DatasourceFacet
        datasources={datasources}
        selectedDsIds={['os-1', 'cloudwatch_us-west-2_prod', 'cloudwatch_us-east-1_prod']}
        onChange={onChange}
        maxDatasources={5}
        onCapReached={jest.fn()}
        cloudWatch={{
          regions: targets.regions,
          defaultRegion: targets.defaultRegion,
          selectedRegions: regionsSelected,
          onRegionsChange: jest.fn(),
          onPairCapReached: jest.fn(),
        }}
        isCollapsed={false}
        onToggleCollapse={jest.fn()}
      />
    );
    const controls = screen.getAllByTestId('cloudWatchRegionControl');
    expect(controls).toHaveLength(1);
    const cw = within(screen.getByTestId('datasourceFacet-group-cloudwatch'));
    expect(cw.getByText('Regions')).toBeInTheDocument();
    expect(within(controls[0]).queryByRole('combobox')).toBeNull();
    // One checkbox per offered region, by code; the home region first and marked.
    expect(
      within(controls[0])
        .getAllByRole('checkbox')
        .map((c) => c.id)
    ).toEqual([
      'datasource-cwRegion-us-west-2',
      'datasource-cwRegion-us-east-1',
      'datasource-cwRegion-eu-west-1',
    ]);
    expect(cw.getByLabelText(/^us-west-2 · This region/)).toBeChecked();
    expect(cw.getByLabelText(/^us-east-1/)).toBeChecked();
    expect(cw.getByLabelText(/^eu-west-1/)).not.toBeChecked();
  });

  it('reads each region with its name and count, inside the checkbox label', () => {
    renderFacet({
      selectedDsIds: ['cloudwatch_us-west-2_prod'],
      cloudWatch: {
        regions: targets.regions,
        defaultRegion: targets.defaultRegion,
        regionCounts: { 'us-west-2': 4 },
        selectedRegions: ['us-west-2'],
        onRegionsChange: jest.fn(),
        onPairCapReached: jest.fn(),
      },
    });
    // The name is visible text, not only a title, and both name and count are in the label.
    expect(screen.getByTestId('cloudWatchRegion-eu-west-1-name')).toHaveTextContent(
      'Europe (Ireland)'
    );
    expect(screen.getByLabelText('us-west-2 · This regionUS West (Oregon)(4)')).toBeChecked();
    expect(screen.getByLabelText('eu-west-1Europe (Ireland)')).not.toBeChecked();
  });

  it('shows a failed region with the error indicator, and no count while loading or unread', () => {
    const cloudWatch = {
      regions: targets.regions,
      defaultRegion: targets.defaultRegion,
      regionCounts: { 'us-west-2': 2 },
      selectedRegions: ['us-west-2', 'us-east-1', 'eu-west-1'],
      onRegionsChange: jest.fn(),
      onPairCapReached: jest.fn(),
    };
    const row = (id: string) =>
      screen.getByTestId(`cloudWatchRegion-${id}`).closest('.altFacetCheckboxRow') as HTMLElement;
    const { unmount } = renderFacet({
      selectedDsIds: ['cloudwatch_us-west-2_prod'],
      cloudWatch: {
        ...cloudWatch,
        regionErrors: { 'us-east-1': 'Could not connect. timeout' },
        unreadRegions: ['us-east-1', 'eu-west-1'],
      },
    });
    expect(within(row('us-west-2')).getByText('(2)')).toBeInTheDocument();
    // The failed region: the indicator with its error, and no "(0)".
    expect(row('us-east-1').querySelector('.altFacetCount')).toBeNull();
    fireEvent.click(screen.getByTestId('facetGroup-datasource-error-cwRegion-us-east-1'));
    expect(
      screen.getByTestId('facetGroup-datasource-error-cwRegion-us-east-1-popover')
    ).toHaveTextContent('Could not connect. timeout');
    // Unread without a shown error (missing permissions): no count, no indicator.
    expect(row('eu-west-1').querySelector('.altFacetCount')).toBeNull();
    expect(screen.queryByTestId('facetGroup-datasource-error-cwRegion-eu-west-1')).toBeNull();
    unmount();
    // While the tab's items load, no row shows a count.
    renderFacet({
      selectedDsIds: ['cloudwatch_us-west-2_prod'],
      cloudWatch: { ...cloudWatch, regionsLoading: true },
    });
    expect(
      screen.getByTestId('cloudWatchRegionControl').querySelector('.altFacetCount')
    ).toBeNull();
  });

  it('reports a checked or unchecked region, but never an empty region list', () => {
    const { onRegionsChange } = renderFacet({
      selectedDsIds: ['cloudwatch_us-west-2_prod', 'cloudwatch_us-east-1_prod'],
    });
    fireEvent.click(screen.getByTestId('cloudWatchRegion-eu-west-1'));
    expect(onRegionsChange).toHaveBeenLastCalledWith(['us-west-2', 'us-east-1', 'eu-west-1']);
    // The parent refused the change (cap or pair limit): the checkbox stays unchecked.
    expect(screen.getByTestId('cloudWatchRegion-eu-west-1')).not.toBeChecked();
    fireEvent.click(screen.getByTestId('cloudWatchRegion-us-east-1'));
    expect(onRegionsChange).toHaveBeenLastCalledWith(['us-west-2']);
    onRegionsChange.mockClear();
    const { container } = renderFacet({
      selectedDsIds: ['cloudwatch_us-west-2_prod'],
      cloudWatch: {
        regions: targets.regions,
        selectedRegions: ['us-west-2'],
        onRegionsChange,
        onPairCapReached: jest.fn(),
      },
    });
    fireEvent.click(within(container).getByTestId('cloudWatchRegion-us-west-2'));
    expect(onRegionsChange).not.toHaveBeenCalled();
  });

  it('disables the last checked region with a tooltip saying why, and only that one', async () => {
    const hint = 'At least one region stays selected';
    // The parent keeps the selection, as the Alerts and Rules tabs do.
    const Harness = () => {
      const [selectedRegions, setSelectedRegions] = React.useState(['us-west-2', 'us-east-1']);
      return (
        <DatasourceFacet
          datasources={datasources}
          selectedDsIds={['cloudwatch_us-west-2_prod']}
          onChange={jest.fn()}
          maxDatasources={5}
          onCapReached={jest.fn()}
          cloudWatch={{
            regions: targets.regions,
            defaultRegion: targets.defaultRegion,
            selectedRegions,
            onRegionsChange: setSelectedRegions,
            onPairCapReached: jest.fn(),
          }}
          isCollapsed={false}
          onToggleCollapse={jest.fn()}
        />
      );
    };
    render(<Harness />);
    // Two checked: both can be unchecked, and there's no hint.
    expect(screen.getByTestId('cloudWatchRegion-us-west-2')).toBeEnabled();
    expect(screen.getByTestId('cloudWatchRegion-us-east-1')).toBeEnabled();
    expect(screen.queryByText(hint)).toBeNull();

    // Unchecking down to one disables that one; its description is the hint.
    fireEvent.click(screen.getByTestId('cloudWatchRegion-us-west-2'));
    const last = screen.getByTestId('cloudWatchRegion-us-east-1');
    expect(last).toBeChecked();
    expect(last).toBeDisabled();
    expect(last).toHaveAccessibleDescription(hint);
    expect(screen.getByTestId('cloudWatchRegion-us-west-2')).toBeEnabled();
    expect(screen.getByTestId('cloudWatchRegion-eu-west-1')).toBeEnabled();

    // Hovering the row shows the tooltip with the same text.
    const row = last.closest('.altFacetCheckboxRow') as HTMLElement;
    fireEvent.mouseOver(row.querySelector('label') as HTMLElement);
    expect(
      await screen.findByTestId('cloudWatchRegion-us-east-1-lastRegionTooltip')
    ).toHaveTextContent(hint);

    // Checking a second region enables the first again.
    fireEvent.click(screen.getByTestId('cloudWatchRegion-eu-west-1'));
    expect(screen.getByTestId('cloudWatchRegion-us-east-1')).toBeEnabled();
    expect(screen.getByTestId('cloudWatchRegion-us-east-1')).not.toHaveAccessibleDescription(hint);
  });

  it('marks the home region, shows counts on checked regions only, and folds a long region list, keeping checked rows in view', () => {
    const regions = [
      'us-west-2',
      'us-east-1',
      'eu-west-1',
      'ap-south-1',
      'sa-east-1',
      'ca-central-1',
      'eu-north-1',
    ].map((id) => ({ id, name: id }));
    renderFacet({
      selectedDsIds: ['cloudwatch_us-west-2_prod'],
      cloudWatch: {
        regions,
        defaultRegion: 'eu-west-1',
        regionCounts: { 'us-west-2': 3, 'eu-north-1': 0 },
        selectedRegions: ['us-west-2', 'eu-north-1'],
        onRegionsChange: jest.fn(),
        onPairCapReached: jest.fn(),
      },
    });
    const control = screen.getByTestId('cloudWatchRegionControl');
    const ids = () =>
      within(control)
        .getAllByRole('checkbox')
        .map((c) => c.id.replace('datasource-cwRegion-', ''));
    // Home first, then the offered order, checked or not; five rows until expanded, plus the
    // checked eu-north-1 past them, so every region being read is in view.
    expect(ids()).toEqual([
      'eu-west-1',
      'us-west-2',
      'us-east-1',
      'ap-south-1',
      'sa-east-1',
      'eu-north-1',
    ]);
    expect(within(control).getByLabelText(/^eu-west-1 · This region/)).not.toBeChecked();
    fireEvent.click(within(control).getByText('+1 more'));
    expect(ids()).toEqual([
      'eu-west-1',
      'us-west-2',
      'us-east-1',
      'ap-south-1',
      'sa-east-1',
      'ca-central-1',
      'eu-north-1',
    ]);
    const row = (id: string) =>
      screen.getByTestId(`cloudWatchRegion-${id}`).closest('.altFacetCheckboxRow') as HTMLElement;
    // Checked regions show their count, zero included.
    expect(within(row('us-west-2')).getByText('(3)')).toBeInTheDocument();
    expect(within(row('eu-north-1')).getByText('(0)')).toBeInTheDocument();
    // An unchecked region isn't read, so it shows no count rather than "(0)".
    expect(row('eu-west-1').querySelector('.altFacetCount')).toBeNull();
    expect(row('us-east-1').querySelector('.altFacetCount')).toBeNull();
    fireEvent.click(within(control).getByText('Show less'));
    expect(ids()).toHaveLength(6);
  });

  it('keeps every region row in place when one is checked or unchecked', () => {
    const regions = ['us-east-1', 'us-west-2', 'eu-west-1'].map((id) => ({ id, name: id }));
    const cloudWatch = (selectedRegions: string[]) => ({
      regions,
      defaultRegion: 'eu-west-1',
      selectedRegions,
      onRegionsChange: jest.fn(),
      onPairCapReached: jest.fn(),
    });
    const { rerender, onChange, onCapReached } = renderFacet({
      selectedDsIds: ['cloudwatch_us-west-2_prod'],
      cloudWatch: cloudWatch(['us-west-2']),
    });
    const ids = () =>
      within(screen.getByTestId('cloudWatchRegionControl'))
        .getAllByRole('checkbox')
        .map((c) => c.id.replace('datasource-cwRegion-', ''));
    const before = ids();
    // The offered order after home, though us-west-2 is the checked one.
    expect(before).toEqual(['eu-west-1', 'us-east-1', 'us-west-2']);
    // Checking us-east-1 moves nothing.
    rerender(
      <DatasourceFacet
        datasources={datasources}
        selectedDsIds={['cloudwatch_us-west-2_prod']}
        onChange={onChange}
        maxDatasources={5}
        onCapReached={onCapReached}
        cloudWatch={cloudWatch(['us-east-1', 'us-west-2'])}
        isCollapsed={false}
        onToggleCollapse={jest.fn()}
      />
    );
    expect(ids()).toEqual(before);
  });

  it('splits the CloudWatch accounts under This account and Cross-account', () => {
    renderFacet();
    const cw = within(screen.getByTestId('datasourceFacet-group-cloudwatch'));
    expect(cw.getByTestId('datasourceFacet-cloudwatch-ownHeading')).toHaveTextContent(
      'This account'
    );
    expect(cw.getByTestId('datasourceFacet-cloudwatch-crossHeading')).toHaveTextContent(
      'Cross-account'
    );
    expect(cw.getByLabelText('Your AWS permissions')).toBeInTheDocument();
    expect(cw.getByLabelText('Prod account')).toBeInTheDocument();
    expect(cw.getByLabelText('Partner (read-only)')).toBeInTheDocument();
    // No Regions section while no CloudWatch account is checked.
    expect(screen.queryByTestId('cloudWatchRegionControl')).toBeNull();
  });

  it('names the account groups by their headings, so each checkbox is heard in its section', () => {
    renderFacet();
    // The fixture has one own-account entry and two cross-account entries.
    const own = screen.getByRole('group', { name: 'This account' });
    expect(within(own).getAllByRole('checkbox')).toHaveLength(1);
    const cross = screen.getByRole('group', { name: 'Cross-account' });
    expect(within(cross).getAllByRole('checkbox')).toHaveLength(2);
    expect(within(cross).getByRole('checkbox', { name: 'Prod account' })).toBeInTheDocument();
    expect(
      within(cross).getByRole('checkbox', { name: 'Partner (read-only)' })
    ).toBeInTheDocument();
  });

  it('shows no Regions control with one region, and a single CloudWatch entry without targets', () => {
    renderFacet({
      selectedDsIds: ['cloudwatch'],
      datasources: [
        os,
        {
          id: 'cloudwatch',
          name: 'CloudWatch',
          type: 'cloudwatch',
          url: 'cloudwatch',
          enabled: true,
        },
      ],
      cloudWatch: undefined,
    });
    const cw = within(screen.getByTestId('datasourceFacet-group-cloudwatch'));
    // The group header, and the one entry for the caller's own account.
    expect(cw.getAllByText('CloudWatch')).toHaveLength(1);
    expect(cw.getByText('This account')).toBeInTheDocument();
    expect(screen.queryByTestId('cloudWatchRegionControl')).toBeNull();
  });

  it('fires the cap callback instead of selecting past the cap', () => {
    const { onChange, onCapReached } = renderFacet({ maxDatasources: 1 });
    fireEvent.click(screen.getByLabelText('Prod account'));
    expect(onCapReached).toHaveBeenCalledTimes(1);
    expect(onChange).not.toHaveBeenCalled();
  });

  it("joins a CloudWatch account's region errors", () => {
    renderFacet({
      errorMap: {
        'CloudWatch · Prod account · us-east-1': 'Throttled',
        'CloudWatch · Prod account · us-west-2': 'Timed out',
      },
    });
    fireEvent.click(screen.getByTestId('facetGroup-datasource-error-Prod account'));
    const popover = screen.getByTestId('facetGroup-datasource-error-Prod account-popover');
    expect(popover.textContent).toContain('us-west-2: Timed out');
    expect(popover.textContent).toContain('us-east-1: Throttled');
  });
  it('keeps the error indicator for an OpenSearch datasource', () => {
    renderFacet({ errorMap: { 'Local Cluster': 'Could not connect. ENOTFOUND' } });
    fireEvent.click(screen.getByTestId('facetGroup-datasource-error-Local Cluster'));
    expect(
      screen.getByTestId('facetGroup-datasource-error-Local Cluster-popover').textContent
    ).toContain('ENOTFOUND');
  });
  describe('per-group limit', () => {
    const many: Datasource[] = Array.from({ length: 8 }, (_, i) => ({
      ...os,
      id: `os-${i}`,
      name: `cluster-${i}`,
    }));
    const osNames = () =>
      within(screen.getByTestId('datasourceFacet-group-opensearch'))
        .getAllByRole('checkbox')
        .map((c) => (c.closest('.altFacetCheckboxRow') as HTMLElement).textContent);
    it('shows 5 entries per group with a toggle for the rest', () => {
      renderFacet({ datasources: [...many, promProd], selectedDsIds: [] });
      expect(osNames()).toHaveLength(5);
      const toggle = screen.getByTestId('datasourceFacet-group-opensearch-showMore');
      expect(toggle).toHaveTextContent('+3 more');
      // The Prometheus group has one entry, so no toggle.
      expect(screen.queryByTestId('datasourceFacet-group-prometheus-showMore')).toBeNull();
      fireEvent.click(toggle);
      expect(osNames()).toHaveLength(8);
      expect(toggle).toHaveTextContent('Show less');
    });
    it('puts checked entries first within the group', () => {
      renderFacet({ datasources: many, selectedDsIds: ['os-6', 'os-7'] });
      expect(osNames()).toEqual(['cluster-6', 'cluster-7', 'cluster-0', 'cluster-1', 'cluster-2']);
    });
    it('shows every match while searching', () => {
      renderFacet({ datasources: many, selectedDsIds: [] });
      fireEvent.change(screen.getByTestId('facetGroup-datasource-search'), {
        target: { value: 'cluster' },
      });
      expect(osNames()).toHaveLength(8);
      expect(screen.queryByTestId('datasourceFacet-group-opensearch-showMore')).toBeNull();
    });
  });
  it('uses a test subject without special characters for an entry', () => {
    renderFacet();
    expect(screen.getByTestId('datasourceFacet-entry-ds-os-1')).toBeInTheDocument();
    expect(screen.getByTestId('datasourceFacet-entry-cw-prod')).toBeInTheDocument();
  });
  it('shows a loading state in the CloudWatch group while its accounts load', () => {
    renderFacet({
      datasources: [os],
      cloudWatch: {
        regions: [],
        selectedRegions: [],
        onRegionsChange: jest.fn(),
        onPairCapReached: jest.fn(),
        loading: true,
      },
    });
    const cw = within(screen.getByTestId('datasourceFacet-group-cloudwatch'));
    expect(cw.getByTestId('datasourceFacet-cloudwatch-loading')).toHaveTextContent(
      'Loading accounts'
    );
  });
  it('offers a retry in the CloudWatch group when its accounts could not be read', () => {
    const onRetry = jest.fn();
    renderFacet({
      datasources: [os],
      cloudWatch: {
        regions: [],
        selectedRegions: [],
        onRegionsChange: jest.fn(),
        onPairCapReached: jest.fn(),
        failed: true,
        onRetry,
      },
    });
    const cw = within(screen.getByTestId('datasourceFacet-group-cloudwatch'));
    expect(cw.getByTestId('datasourceFacet-cloudwatch-error')).toHaveTextContent(
      "Couldn't load accounts"
    );
    fireEvent.click(cw.getByTestId('datasourceFacet-cloudwatch-retry'));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });
});
