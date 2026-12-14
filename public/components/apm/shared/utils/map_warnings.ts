/*
 * Copyright OpenSearch Contributors
 * SPDX-License-Identifier: Apache-2.0
 */

import { QueryWarning } from '../../../common/query_warnings';

interface MapWarningSources {
  isLargeMap: boolean;
  /** The full-map query (only runs for a map that can be drawn whole). */
  full: QueryWarning[];
  /** A large map's overview, the opened group's slice and the focused neighborhood. */
  overview: QueryWarning[];
  slice: QueryWarning[] | undefined;
  neighborhood: QueryWarning[] | undefined;
}

/**
 * The warnings behind what the topology page shows. A large map has no full-map query (it is
 * switched off, so its result is empty or from before), so its line comes from the overview and
 * from whichever group or neighborhood is open; a small map's comes from the full-map query.
 */
export const mapWarningsFor = ({
  isLargeMap,
  full,
  overview,
  slice,
  neighborhood,
}: MapWarningSources): QueryWarning[] =>
  isLargeMap ? [...overview, ...(slice ?? []), ...(neighborhood ?? [])] : full;
