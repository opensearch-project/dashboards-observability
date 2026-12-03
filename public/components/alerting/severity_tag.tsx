/*
 * Copyright OpenSearch Contributors
 * SPDX-License-Identifier: Apache-2.0
 */

import React from 'react';
import { EuiBadge } from '@elastic/eui';
import { getSeverityLabel } from './enum_labels';

export interface SeverityTagProps {
  severity?: string | null;
  'data-test-subj'?: string;
}

/**
 * The non-color severity cue: an icon before the word for the two highest levels, so a long
 * list can be scanned by severity while red stays for the status. The Severity filters show
 * the same icons.
 */
export const SEVERITY_ICONS: Readonly<Record<string, string>> = {
  critical: 'alert',
  high: 'warning',
};

/**
 * Severity as an outlined neutral tag with the word, the same in the tables and
 * the flyouts, so it never competes with the status.
 * Every severity, Critical included, uses the hollow badge: color belongs to the
 * status. Critical and High also carry their `SEVERITY_ICONS` icon. Chart colors
 * (`SEVERITY_HEX`) are unchanged.
 */
export const SeverityTag: React.FC<SeverityTagProps> = ({
  severity,
  'data-test-subj': dataTestSubj,
}) => (
  <EuiBadge
    color="hollow"
    iconType={severity ? SEVERITY_ICONS[severity] : undefined}
    data-test-subj={dataTestSubj}
    data-severity={severity || undefined}
  >
    {getSeverityLabel(severity)}
  </EuiBadge>
);
