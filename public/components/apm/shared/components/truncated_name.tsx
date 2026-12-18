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
   * Always keep the end of the name visible and shorten the middle ("POST /donau…ScoreboardUpdates"),
   * however wide the container is. For lists of similar names (operations, a filter sidebar),
   * where the end is what tells them apart. The end is the last `tailChars` characters.
   */
  middle?: boolean;
  tailChars?: number;
  'data-test-subj'?: string;
}

const lineStyle = {
  display: 'block',
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap',
  width: '100%',
  textAlign: 'left',
} as const;

const splitForMiddle = (name: string, tailChars: number) => {
  if (name.length <= tailChars * 2) return { head: name, tail: '' };
  return {
    head: name.slice(0, name.length - tailChars),
    tail: name.slice(name.length - tailChars),
  };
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
  tailChars = 14,
  'data-test-subj': dataTestSubj = 'apmTruncatedName',
}) => {
  const style = {
    ...lineStyle,
    ...(bold ? { fontWeight: 700 } : {}),
    ...(onClick ? { cursor: 'pointer' } : {}),
  };
  const { head, tail } = middle ? splitForMiddle(name, tailChars) : { head: name, tail: '' };
  const text = tail ? (
    // The head shrinks and gets the ellipsis; the tail never shrinks, so the end always shows.
    <>
      <span
        aria-hidden="true"
        style={{ display: 'flex', width: '100%', whiteSpace: 'nowrap', overflow: 'hidden' }}
      >
        <span
          style={{ flex: '0 1 auto', minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis' }}
        >
          {head}
        </span>
        <span style={{ flex: 'none' }}>{tail}</span>
      </span>
      <span className="euiScreenReaderOnly">{name}</span>
    </>
  ) : (
    name
  );
  const lineProps = tail ? { ...style, textOverflow: 'clip' } : style;
  return (
    <div style={{ width: '100%', minWidth: 0, overflow: 'hidden' }}>
      <EuiToolTip content={name} display="block">
        {onClick ? (
          <EuiLink onClick={onClick} style={lineProps} data-test-subj={dataTestSubj}>
            {text}
          </EuiLink>
        ) : (
          <span style={lineProps} data-test-subj={dataTestSubj}>
            {text}
          </span>
        )}
      </EuiToolTip>
    </div>
  );
};
