/*
 * Copyright OpenSearch Contributors
 * SPDX-License-Identifier: Apache-2.0
 */
/**
 * The "Regions" section of the Datasource facet's CloudWatch group: one checkbox per region the
 * source offers, the regions every checked CloudWatch account is read in. Rendered only inside
 * that group, only when the source offers more than one region. At least one region stays
 * selected: the last checked region's checkbox is disabled, with a tooltip that says why (also
 * read by screen readers as the checkbox's description).
 *
 * Rows are labelled with the region code and, below it, the region's name; the home region (the
 * source's default region) reads "<code> · This region" and comes first, then the regions in
 * the order the source offers them. The order doesn't depend on what is checked, so a row never
 * moves under the pointer when it is toggled. The first `initialVisible` rows show, with a
 * "+N more" toggle; a checked region past them shows too, so every region being read is in view.
 */
import React, { useMemo, useState } from 'react';
import {
  EuiCheckbox,
  EuiFlexGroup,
  EuiFlexItem,
  EuiLink,
  EuiScreenReaderOnly,
  EuiText,
  EuiToolTip,
} from '@elastic/eui';
import { i18n } from '@osd/i18n';
import { FormattedMessage } from '@osd/i18n/react';
import { FacetErrorIndicator } from './facet_filter_panel';
export interface CloudWatchRegionControlProps {
  /** The regions the source offers. */
  regions: Array<{ id: string; name: string }>;
  /** The selected region ids. */
  selected: string[];
  onChange: (regions: string[]) => void;
  /** The home region, listed first and marked "This region". */
  defaultRegion?: string;
  /**
   * Items per region id, shown on each checked row when given. Unchecked rows show no count:
   * their region isn't read, so a count there would read as "nothing in that region".
   */
  counts?: Record<string, number>;
  /** Error text per region id whose read failed; the row shows the error indicator, no count. */
  errors?: Record<string, string>;
  /**
   * Region ids that weren't read (a failed read, shown or not in `errors`); their rows show no
   * count, since "(0)" would read as "nothing there".
   */
  unread?: string[];
  /** True while the tab's items load; the rows show no count until they arrive. */
  loading?: boolean;
  /** Rows shown before the "+N more" toggle. */
  initialVisible: number;
}
const safeRegionId = (regionId: string) => regionId.replace(/[^A-Za-z0-9-]/g, '-');
/** A `data-test-subj` for a region row: letters, digits, `-`. */
export function cloudWatchRegionTestSubj(regionId: string): string {
  return `cloudWatchRegion-${safeRegionId(regionId)}`;
}
export const CloudWatchRegionControl: React.FC<CloudWatchRegionControlProps> = ({
  regions,
  selected,
  onChange,
  defaultRegion,
  counts,
  errors,
  unread,
  loading,
  initialVisible,
}) => {
  const [expanded, setExpanded] = useState(false);
  const ordered = useMemo(
    () => [
      ...regions.filter((r) => r.id === defaultRegion),
      ...regions.filter((r) => r.id !== defaultRegion),
    ],
    [regions, defaultRegion]
  );
  if (regions.length <= 1) return null;
  const hasOverflow = ordered.length > initialVisible;
  // Folded, the first rows show, plus any checked region past them.
  const folded = ordered.filter((r, i) => i < initialVisible || selected.includes(r.id));
  const shown = hasOverflow && !expanded ? folded : ordered;
  const hiddenCount = ordered.length - folded.length;
  const lastRegionHint = i18n.translate(
    'observability.alerting.cloudwatch.regionControl.lastRegionTooltip',
    { defaultMessage: 'At least one region stays selected' }
  );
  const toggle = (id: string) => {
    if (selected.includes(id)) {
      // Unchecking the last region would leave the checked accounts with no region to read
      // (its checkbox is disabled; this guards a change that arrives anyway).
      if (selected.length <= 1) return;
      onChange(selected.filter((r) => r !== id));
    } else {
      onChange([...selected, id]);
    }
  };
  return (
    <div data-test-subj="cloudWatchRegionControl">
      <EuiText size="xs" color="subdued" style={{ marginTop: 2, marginBottom: 2 }}>
        <span>
          {i18n.translate('observability.alerting.cloudwatch.regionControl.label', {
            defaultMessage: 'Regions',
          })}
        </span>
      </EuiText>
      <div
        role="group"
        aria-label={i18n.translate('observability.alerting.cloudwatch.regionControl.ariaLabel', {
          defaultMessage: 'CloudWatch regions to read alarms from',
        })}
        style={{ paddingLeft: 8 }}
      >
        {shown.map((r) => {
          const label =
            r.id === defaultRegion
              ? i18n.translate('observability.alerting.cloudwatch.regionControl.homeRegion', {
                  defaultMessage: '{region} · This region',
                  values: { region: r.id },
                })
              : r.id;
          const checked = selected.includes(r.id);
          // The last checked region can't be unchecked: disabled, with the reason as a tooltip.
          const isLastChecked = checked && selected.length === 1;
          const checkboxId = `datasource-cwRegion-${safeRegionId(r.id)}`;
          const hintId = `${checkboxId}-lastRegionHint`;
          const error = checked ? errors?.[r.id] : undefined;
          // A count only for a checked region that was read and has answered.
          const showCount = !!counts && checked && !error && !loading && !unread?.includes(r.id);
          const checkbox = (
            <EuiCheckbox
              id={checkboxId}
              data-test-subj={cloudWatchRegionTestSubj(r.id)}
              label={
                // The name and the count are part of the label, so a screen reader hears
                // them with the checkbox, as in the other filters.
                <span
                  style={{
                    display: 'flex',
                    alignItems: 'flex-start',
                    gap: '4px',
                    width: '100%',
                    justifyContent: 'space-between',
                    minWidth: 0,
                  }}
                >
                  <span style={{ minWidth: 0 }}>
                    <span
                      style={{
                        display: 'block',
                        fontSize: 12,
                        lineHeight: '18px',
                        overflowWrap: 'anywhere',
                      }}
                    >
                      {label}
                    </span>
                    {r.name && r.name !== r.id && (
                      <EuiText
                        size="xs"
                        color="subdued"
                        data-test-subj={`${cloudWatchRegionTestSubj(r.id)}-name`}
                      >
                        <span style={{ fontSize: 11, overflowWrap: 'anywhere' }}>{r.name}</span>
                      </EuiText>
                    )}
                  </span>
                  {showCount && (
                    <EuiText size="xs" color="subdued" className="altFacetCount">
                      ({counts?.[r.id] ?? 0})
                    </EuiText>
                  )}
                </span>
              }
              checked={checked}
              onChange={() => toggle(r.id)}
              disabled={isLastChecked}
              aria-describedby={isLastChecked ? hintId : undefined}
              compressed
            />
          );
          return (
            <div key={r.id} className="altFacetCheckboxRow">
              <EuiFlexGroup gutterSize="xs" alignItems="center" responsive={false}>
                <EuiFlexItem grow={true} style={{ minWidth: 0 }}>
                  {isLastChecked ? (
                    // A disabled input takes no focus or pointer events, so the tooltip anchors
                    // on the wrapper (hovering the row shows it), and a screen reader gets the
                    // same text as the checkbox's description.
                    <>
                      <EuiToolTip
                        content={lastRegionHint}
                        display="block"
                        data-test-subj={`${cloudWatchRegionTestSubj(r.id)}-lastRegionTooltip`}
                      >
                        {checkbox}
                      </EuiToolTip>
                      <EuiScreenReaderOnly>
                        <span id={hintId}>{lastRegionHint}</span>
                      </EuiScreenReaderOnly>
                    </>
                  ) : (
                    checkbox
                  )}
                </EuiFlexItem>
                {error && (
                  // A sibling of the checkbox, not inside its label (no button in a label).
                  <EuiFlexItem grow={false}>
                    <FacetErrorIndicator
                      facetId="datasource"
                      option={`cwRegion-${safeRegionId(r.id)}`}
                      displayLabel={r.id}
                      error={error}
                    />
                  </EuiFlexItem>
                )}
              </EuiFlexGroup>
            </div>
          );
        })}
        {hasOverflow && (expanded || hiddenCount > 0) && (
          <EuiLink
            onClick={() => setExpanded((v) => !v)}
            color="primary"
            data-test-subj="cloudWatchRegionControl-showMore"
            style={{ marginTop: 4 }}
          >
            <EuiText size="xs">
              {expanded ? (
                <FormattedMessage
                  id="observability.alerting.facetFilterPanel.showLess"
                  defaultMessage="Show less"
                />
              ) : (
                <FormattedMessage
                  id="observability.alerting.facetFilterPanel.showMore"
                  defaultMessage="+{count} more"
                  values={{ count: hiddenCount }}
                />
              )}
            </EuiText>
          </EuiLink>
        )}
      </div>
    </div>
  );
};
