/*
 * Copyright OpenSearch Contributors
 * SPDX-License-Identifier: Apache-2.0
 */

import { warningsOfResponse } from './types';

const warning = {
  type: 'PARTIAL_RESULT',
  message: 'Results are partial: 1 of 4 shards did not return data.',
  detail: '_shards: total 4, successful 3, skipped 0, failed 0',
};

describe('warningsOfResponse', () => {
  it('reads the warnings from each response shape', () => {
    expect(warningsOfResponse({ warnings: [warning] })).toEqual([warning]);
    expect(warningsOfResponse({ meta: { warnings: [warning] } })).toEqual([warning]);
    expect(warningsOfResponse({ body: { warnings: [warning] } })).toEqual([warning]);
    expect(warningsOfResponse({ body: { meta: { warnings: [warning] } } })).toEqual([warning]);
  });

  it('returns an empty list when the response carries none', () => {
    expect(warningsOfResponse({ datarows: [] })).toEqual([]);
    expect(warningsOfResponse(undefined)).toEqual([]);
    expect(warningsOfResponse([])).toEqual([]);
  });

  it('ignores a value that is not a list of typed warnings instead of throwing at render', () => {
    expect(warningsOfResponse({ warnings: 'partial' })).toEqual([]);
    expect(warningsOfResponse({ warnings: { type: 'PARTIAL_RESULT' } })).toEqual([]);
    expect(warningsOfResponse({ meta: { warnings: 3 } })).toEqual([]);
  });

  it('keeps only the entries that have a string type', () => {
    expect(
      warningsOfResponse({ warnings: [warning, null, 'x', { message: 'no type' }, { type: 7 }] })
    ).toEqual([warning]);
  });
});
