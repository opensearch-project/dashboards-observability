/*
 * Copyright OpenSearch Contributors
 * SPDX-License-Identifier: Apache-2.0
 */

import { getDslTableRows } from '../para_dsl_output';

describe('getDslTableRows', () => {
  it('flattens _search hits', () => {
    expect(
      getDslTableRows({ hits: { hits: [{ _index: 'a', _id: '1', _source: { f: 'x' } }] } })
    ).toEqual([{ _index: 'a', _id: '1', f: 'x' }]);
  });

  it('uses a JSON array of objects as rows', () => {
    expect(getDslTableRows([{ index: 'a', health: 'green' }])).toEqual([
      { index: 'a', health: 'green' },
    ]);
  });

  it('returns nothing for other responses', () => {
    expect(getDslTableRows({ acknowledged: true })).toBeUndefined();
    expect(getDslTableRows({ hits: { hits: [] } })).toBeUndefined();
  });
});
