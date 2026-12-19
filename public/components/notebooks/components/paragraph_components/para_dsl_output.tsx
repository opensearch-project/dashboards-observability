/*
 * Copyright OpenSearch Contributors
 * SPDX-License-Identifier: Apache-2.0
 */

import {
  EuiBadge,
  EuiButtonGroup,
  EuiCodeBlock,
  EuiFlexGroup,
  EuiFlexItem,
  EuiSpacer,
  EuiText,
} from '@elastic/eui';
import React, { useMemo, useState } from 'react';
import { stringify } from '@osd/std';
import { DslResponsePayload, parseDslResponse } from '../../../../../common/utils/notebooks_dsl';
import { QueryDataGridMemo } from './para_query_grid';

const toCell = (value: any) => {
  if (typeof value === 'bigint') return value.toString();
  return value !== null && typeof value === 'object' ? stringify(value) : value;
};

// Returns rows for `_search` hits or a JSON array of objects (`_cat/*?format=json`).
export const getDslTableRows = (body: any): Array<Record<string, any>> | undefined => {
  let rows: Array<Record<string, any>> | undefined;
  if (Array.isArray(body?.hits?.hits)) {
    rows = body.hits.hits.map((hit: any) => ({
      _index: hit._index,
      _id: hit._id,
      ...(hit._source || {}),
    }));
  } else if (
    Array.isArray(body) &&
    body.length > 0 &&
    body.every((r) => r && typeof r === 'object')
  ) {
    rows = body;
  }
  return rows && rows.length > 0 ? rows : undefined;
};

const DslOutput = ({ payload }: { payload: DslResponsePayload }) => {
  const rows = useMemo(() => getDslTableRows(payload.body), [payload]);
  const [view, setView] = useState<'json' | 'table'>(rows ? 'table' : 'json');
  const table = useMemo(() => {
    if (!rows) return undefined;
    const ids: string[] = [];
    rows.forEach((row) => Object.keys(row).forEach((key) => !ids.includes(key) && ids.push(key)));
    return {
      columns: ids.map((id) => ({ id, displayAsText: id })),
      data: rows.map((row) => {
        const out: Record<string, any> = {};
        ids.forEach((id) => (out[id] = toCell(row[id])));
        return out;
      }),
    };
  }, [rows]);

  return (
    <div data-test-subj="dslOutput">
      <EuiFlexGroup gutterSize="s" alignItems="center" responsive={false}>
        <EuiFlexItem grow={false}>
          <EuiBadge color={payload.error ? 'danger' : 'success'}>
            {payload.status || 'Invalid request'}
          </EuiBadge>
        </EuiFlexItem>
        {payload.status > 0 && (
          <EuiFlexItem grow={false}>
            <EuiText size="xs" color="subdued">{`${payload.tookMs} ms`}</EuiText>
          </EuiFlexItem>
        )}
        {table && (
          <EuiFlexItem grow={false}>
            <EuiButtonGroup
              buttonSize="compressed"
              legend="Response view"
              idSelected={view}
              options={[
                { id: 'table', label: 'Table' },
                { id: 'json', label: 'JSON' },
              ]}
              onChange={(id) => setView(id as 'json' | 'table')}
            />
          </EuiFlexItem>
        )}
      </EuiFlexGroup>
      <EuiSpacer size="s" />
      {table && view === 'table' ? (
        <QueryDataGridMemo
          rowCount={table.data.length}
          queryColumns={table.columns}
          dataValues={table.data}
        />
      ) : (
        <EuiCodeBlock language="json" overflowHeight={400} paddingSize="s" isCopyable>
          {typeof payload.body === 'string' ? payload.body : stringify(payload.body, null, 2)}
        </EuiCodeBlock>
      )}
    </div>
  );
};

export const DslParaOutput = ({ val }: { val: string }) => {
  const payload = parseDslResponse(val);
  if (!payload) {
    return (
      <EuiText size="s" color="subdued" data-test-subj="dslNotRun">
        Run this paragraph to see the response.
      </EuiText>
    );
  }
  return <DslOutput payload={payload} />;
};
