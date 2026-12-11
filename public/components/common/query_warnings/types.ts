/*
 * Copyright OpenSearch Contributors
 * SPDX-License-Identifier: Apache-2.0
 */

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
    warnings?: QueryWarning[];
    meta?: { warnings?: QueryWarning[] };
    body?: { warnings?: QueryWarning[]; meta?: { warnings?: QueryWarning[] } };
  };
  return r?.warnings ?? r?.meta?.warnings ?? r?.body?.warnings ?? r?.body?.meta?.warnings ?? [];
};
