/*
 * Copyright OpenSearch Contributors
 * SPDX-License-Identifier: Apache-2.0
 */

/** Machine-readable warning type set by the backend when shards did not answer. */
export const PARTIAL_RESULT_TYPE = 'PARTIAL_RESULT';

/** A warning on a successful PPL response, e.g. PARTIAL_RESULT when shards did not answer. */
export interface QueryWarning {
  type: string;
  message: string;
  detail?: string;
}

/**
 * The warnings a PPL response carries. PPL responses reach the views in different shapes: the
 * raw body (`warnings`), a data frame (`body.meta.warnings`), or a frame (`meta.warnings`).
 */
export const warningsOfResponse = (response: unknown): QueryWarning[] => {
  const r = response as {
    warnings?: unknown;
    meta?: { warnings?: unknown };
    body?: { warnings?: unknown; meta?: { warnings?: unknown } };
  };
  const found = r?.warnings ?? r?.meta?.warnings ?? r?.body?.warnings ?? r?.body?.meta?.warnings;
  // The shape comes from the network (a proxy, an older backend): anything but a list of
  // typed warnings is ignored rather than thrown at render time.
  return Array.isArray(found)
    ? found.filter(
        (w): w is QueryWarning =>
          !!w && typeof w === 'object' && typeof (w as any).type === 'string'
      )
    : [];
};
