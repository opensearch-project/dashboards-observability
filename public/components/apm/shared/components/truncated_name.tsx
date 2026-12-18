/*
 * Copyright OpenSearch Contributors
 * SPDX-License-Identifier: Apache-2.0
 */

import React from 'react';
import { EuiLink, EuiToolTip } from '@elastic/eui';

export interface TruncatedNameProps {
  name: string;
  /** Renders the name as a link when set. */
  onClick?: () => void;
  bold?: boolean;
  /**
   * Keep the start and the end of a long name ("POST /donau…ScoreboardUpdates") instead of cutting
   * the end. For lists of similar names (a filter sidebar), where the tail is what tells them
   * apart. Names up to `maxChars` are shown whole.
   */
  middle?: boolean;
  maxChars?: number;
  'data-test-subj'?: string;
}

const ellipsisStyle = {
  display: 'block',
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap',
  width: '100%',
  textAlign: 'left',
} as const;

export const middleTruncate = (name: string, maxChars: number): string => {
  if (name.length <= maxChars) return name;
  const keepEnd = Math.ceil((maxChars - 1) * 0.6);
  const keepStart = maxChars - 1 - keepEnd;
  return `${name.slice(0, keepStart)}…${name.slice(name.length - keepEnd)}`;
};

/**
 * A name that stays on one line: a long name is truncated with an ellipsis and the full name shows
 * in a tooltip on hover (the Service column already works this way). Table cells and flex rows
 * are flex boxes, so the wrapper is the flex child that has to shrink for the ellipsis to apply.
 */
export const TruncatedName: React.FC<TruncatedNameProps> = ({
  name,
  onClick,
  bold = false,
  middle = false,
  maxChars = 32,
  'data-test-subj': dataTestSubj = 'apmTruncatedName',
}) => {
  const style = {
    ...ellipsisStyle,
    ...(bold ? { fontWeight: 700 } : {}),
    ...(onClick ? { cursor: 'pointer' } : {}),
  };
  const shown = middle ? middleTruncate(name, maxChars) : name;
  const text =
    shown === name ? (
      name
    ) : (
      <>
        <span aria-hidden="true">{shown}</span>
        <span className="euiScreenReaderOnly">{name}</span>
      </>
    );
  return (
    <div style={{ width: '100%', minWidth: 0, overflow: 'hidden' }}>
      <EuiToolTip content={name} display="block">
        {onClick ? (
          <EuiLink onClick={onClick} style={style} data-test-subj={dataTestSubj}>
            {text}
          </EuiLink>
        ) : (
          <span style={style} data-test-subj={dataTestSubj}>
            {text}
          </span>
        )}
      </EuiToolTip>
    </div>
  );
};
