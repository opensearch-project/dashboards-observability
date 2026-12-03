/*
 * Copyright OpenSearch Contributors
 * SPDX-License-Identifier: Apache-2.0
 */

import React from 'react';
import { EuiHealth } from '@elastic/eui';

export interface NativeStatusProps {
  /** The status in the data source's own word (In alarm, Firing, Active, ...). */
  label: string;
  /** Hover text for the word (defaults to none). */
  title?: string;
  /** Style for the word, e.g. single-line truncation in a resizable column. */
  labelStyle?: React.CSSProperties;
  /** `EuiHealth` color for a status that is not a breach. */
  color: string;
  /** A breached status gets the red dot; every status is a dot and a word. */
  breached: boolean;
  'data-test-subj'?: string;
}

/**
 * One status per row: a dot and the data source's own word. The dot is red for a
 * breach and the status color otherwise.
 */
export const NativeStatus: React.FC<NativeStatusProps> = ({
  label,
  color,
  breached,
  title,
  labelStyle,
  'data-test-subj': dataTestSubj,
}) => {
  // Every status word is semibold, breached or not.
  const word = (
    <span style={{ fontWeight: 600, ...labelStyle }} title={title}>
      {label}
    </span>
  );
  // Every status is a dot and a word, so it still reads in grayscale. A breach
  // (In alarm, Firing, Active) gets `danger`, the theme's red; `data-breached` marks it.
  return (
    <EuiHealth
      color={breached ? 'danger' : color}
      data-test-subj={dataTestSubj}
      data-breached={breached ? 'true' : undefined}
    >
      {word}
    </EuiHealth>
  );
};
