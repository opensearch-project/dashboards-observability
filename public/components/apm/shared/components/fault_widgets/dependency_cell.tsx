/*
 * Copyright OpenSearch Contributors
 * SPDX-License-Identifier: Apache-2.0
 */

import React from 'react';
import { EuiLink, EuiToolTip } from '@elastic/eui';

interface DependencyCellProps {
  name: string;
  onClick?: () => void;
}

const ellipsisStyle = {
  display: 'block',
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap',
  fontWeight: 700,
  width: '100%',
  textAlign: 'left',
} as const;

/**
 * Dependency name that stays on one line: long names are truncated with an ellipsis and the full
 * name shows in a tooltip on hover, like ServiceCell does for the service column.
 */
export const DependencyCell: React.FC<DependencyCellProps> = ({ name, onClick }) => (
  // The table cell is a flex box: this wrapper is the flex child that has to shrink for the
  // ellipsis to apply.
  <div style={{ width: '100%', minWidth: 0, overflow: 'hidden' }}>
    <EuiToolTip content={name} display="block">
      <EuiLink
        onClick={onClick}
        style={{ ...ellipsisStyle, cursor: onClick ? 'pointer' : 'default' }}
        data-test-subj="apmDependencyCell"
      >
        {name}
      </EuiLink>
    </EuiToolTip>
  </div>
);
