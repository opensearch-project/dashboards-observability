/*
 * Copyright OpenSearch Contributors
 * SPDX-License-Identifier: Apache-2.0
 */

import { mapWarningsFor } from '../map_warnings';

const warning = (message: string) => ({
  type: 'PARTIAL_RESULT',
  message,
  detail: '_shards: total 4, successful 3, skipped 0, failed 0',
});

describe('mapWarningsFor', () => {
  const full = [warning('full')];
  const overview = [warning('overview')];

  it("uses the full-map query's warnings for a map drawn whole", () => {
    expect(
      mapWarningsFor({
        isLargeMap: false,
        full,
        overview,
        slice: [warning('slice')],
        neighborhood: undefined,
      })
    ).toEqual(full);
  });

  it('ignores the switched-off full-map query for a large map, so none of its warnings linger', () => {
    expect(
      mapWarningsFor({
        isLargeMap: true,
        full,
        overview: [],
        slice: undefined,
        neighborhood: undefined,
      })
    ).toEqual([]);
  });

  it('collects the overview, the open group and the focused neighborhood for a large map', () => {
    expect(
      mapWarningsFor({
        isLargeMap: true,
        full,
        overview,
        slice: [warning('slice')],
        neighborhood: [warning('neighborhood')],
      }).map((w) => w.message)
    ).toEqual(['overview', 'slice', 'neighborhood']);
  });
});
