/*
 * Copyright OpenSearch Contributors
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useRef } from 'react';
import { EuiFlexGroup, EuiFlexItem, EuiText } from '@elastic/eui';
import { useHeaderWidth } from '../hooks/use_header_width';
import { TimeRangePicker, TimeRangePickerProps } from './time_filter';
import './service_header.scss';

/**
 * Service page header layout, from the width of the page header (which already accounts for a
 * side panel being open):
 * - Above HEADER_COMPACT_BELOW the full time picker (about 660px) sits on the right and the title
 *   gets what is left.
 * - Below it the time picker narrows to COMPACT_PICKER_WIDTH, so the title never drops below
 *   SERVICE_TITLE_MIN_WIDTH.
 * - The title is always one line: it truncates with an ellipsis and shows the full name on hover.
 */
export const SERVICE_TITLE_MIN_WIDTH = 120;
export const HEADER_COMPACT_BELOW = 1100;
/** Header width not available to the title: left padding, breadcrumb gap and the controls. */
export const TITLE_RESERVE_FULL = 780;
export const TITLE_RESERVE_COMPACT = 380;

export const isCompactHeader = (headerWidth: number | null): boolean =>
  headerWidth !== null && headerWidth < HEADER_COMPACT_BELOW;

/** Widest the title (icon included) may be at this header width; undefined until measured. */
export const titleMaxWidth = (headerWidth: number | null): number | undefined =>
  headerWidth === null
    ? undefined
    : Math.max(
        SERVICE_TITLE_MIN_WIDTH,
        headerWidth - (isCompactHeader(headerWidth) ? TITLE_RESERVE_COMPACT : TITLE_RESERVE_FULL)
      );

export interface ServiceTitleProps {
  name: string;
  icon: React.ReactElement;
}

export const ServiceTitle: React.FC<ServiceTitleProps> = ({ name, icon }) => {
  const ref = useRef<HTMLDivElement>(null);
  const maxWidth = titleMaxWidth(useHeaderWidth(ref));
  return (
    <div ref={ref} style={{ maxWidth, minWidth: 0 }} data-test-subj="serviceDetailsTitle">
      <EuiFlexGroup gutterSize="s" alignItems="center" responsive={false} style={{ minWidth: 0 }}>
        <EuiFlexItem grow={false} style={{ flexShrink: 0 }}>
          {icon}
        </EuiFlexItem>
        <EuiFlexItem grow={false} style={{ minWidth: 0 }}>
          <EuiText>
            <h1
              title={name}
              style={{
                margin: 0,
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                whiteSpace: 'nowrap',
              }}
            >
              {name}
            </h1>
          </EuiText>
        </EuiFlexItem>
      </EuiFlexGroup>
    </div>
  );
};

/** Width the time picker is capped to when the header is narrow (see service_header.scss). */
export const COMPACT_PICKER_WIDTH = 240;

/** Header time picker that narrows (truncating its range text) when the header is narrow. */
export const ServiceHeaderTimePicker: React.FC<TimeRangePickerProps> = (props) => {
  const ref = useRef<HTMLDivElement>(null);
  const compact = isCompactHeader(useHeaderWidth(ref));
  return (
    <div
      ref={ref}
      className={compact ? 'apmServiceHeaderPicker--compact' : undefined}
      style={compact ? { width: COMPACT_PICKER_WIDTH, maxWidth: '100%' } : undefined}
      data-test-subj="serviceHeaderTimePicker"
    >
      <TimeRangePicker {...props} />
    </div>
  );
};
