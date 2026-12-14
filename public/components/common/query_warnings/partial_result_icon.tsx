/*
 * Copyright OpenSearch Contributors
 * SPDX-License-Identifier: Apache-2.0
 */

// Mirrors PartialResultIcon in OpenSearch-Dashboards, src/plugins/explore/public/components/
// data_table/query_warnings_callout.tsx (same icon, color and tooltip). `explore` is only an
// optional plugin here and does not expose it at runtime, so it is copied rather than imported.
// Only the i18n ids (explore.* -> observability.*), CSS class and test subjects differ.

import './partial_result_icon.scss';

import React from 'react';
import { i18n } from '@osd/i18n';
import { EuiIcon, EuiToolTip } from '@elastic/eui';
import { PARTIAL_RESULT_TYPE, QueryWarning } from './types';

const partialResultTitle = i18n.translate('observability.queryWarnings.partialResultTitle', {
  defaultMessage: 'Partial results',
});

/** Drops the backend's "Results are partial:" lead-in, which the title already says. */
const summaryOf = (warning: QueryWarning): string =>
  (warning.message ?? '').replace(/^\s*results are partial:\s*/i, '');

/** Whether the result is incomplete, so a count or chart shown for it should not read as complete. */
export const hasPartialResult = (warnings?: QueryWarning[]): boolean =>
  !!warnings?.some((w) => w.type === PARTIAL_RESULT_TYPE);

/**
 * A bare warning icon for a component whose query came back partial; the cause shows on hover
 * ("2 of 11 shards did not return data."). Renders nothing for a complete result.
 */
export const PartialResultIcon: React.FC<{ warnings?: QueryWarning[] }> = ({ warnings }) => {
  const messages = Array.from(
    new Set((warnings ?? []).filter((w) => w.type === PARTIAL_RESULT_TYPE).map((w) => summaryOf(w)))
  );
  if (messages.length === 0) return null;
  return (
    <EuiToolTip
      position="top"
      title={partialResultTitle}
      content={messages.join(' ')}
      data-test-subj="obsPartialResultIconTooltip"
    >
      <EuiIcon
        type="alert"
        className="obsPartialResultIcon"
        tabIndex={0}
        aria-label={partialResultTitle}
        data-test-subj="obsPartialResultIcon"
      />
    </EuiToolTip>
  );
};
