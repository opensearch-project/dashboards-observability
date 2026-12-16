/*
 * Copyright OpenSearch Contributors
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * What an APM data request failed with, in terms a user can act on.
 *
 * The backend returns the same few failure shapes (checked against a live stack):
 * - missing index:      404, message is JSON `{error: {code: 'INDEX_NOT_FOUND', reason: 'no such index [x]', ...}}`
 * - bad query:         400, JSON `{error: {type: 'SyntaxCheckException', reason: 'Invalid Query', details: "... '<part>' <-- HERE ..."}}`
 * - deleted data source: 404, `Data Source Error: Saved object [data-source/<id>] not found`
 * - unreachable Prometheus / OpenSearch: 502-504, `No Living connections`, connection refused, timeouts
 * - no access:         401 / 403, `security_exception`
 */
export type ApmErrorKind =
  | 'data_source_missing'
  | 'index_not_found'
  | 'permission'
  | 'timeout'
  | 'connection'
  | 'bad_query'
  | 'unknown';

export interface ApmErrorDetails {
  kind: ApmErrorKind;
  status?: number;
  /** Engine error type, e.g. SyntaxCheckException. */
  type?: string;
  /** Engine error code, e.g. INDEX_NOT_FOUND. */
  code?: string;
  reason?: string;
  details?: string;
  /** Missing index or pattern, when the engine names it. */
  indexName?: string;
  /** Missing data source id, when the message names it. */
  dataSourceId?: string;
  /** The part of a rejected query the engine points at (`<-- HERE`), when it returns one. */
  failingPart?: string;
  /** The raw backend message, for "Show details" and support; never the headline. */
  raw: string;
}

const asRecord = (value: unknown): Record<string, any> | undefined =>
  value && typeof value === 'object' ? (value as Record<string, any>) : undefined;

const tryParseJson = (text: string): Record<string, any> | undefined => {
  const trimmed = text.trim();
  if (!trimmed.startsWith('{')) return undefined;
  try {
    return asRecord(JSON.parse(trimmed));
  } catch {
    return undefined;
  }
};

export const describeApmError = (error: unknown): ApmErrorDetails => {
  const e = asRecord(error) ?? {};
  const body = asRecord(e.body);
  const raw = String(
    (typeof body?.message === 'string' && body.message) ||
      (typeof e.message === 'string' && e.message) ||
      (typeof error === 'string' ? error : '') ||
      'Unknown error'
  );
  const status: number | undefined =
    body?.statusCode ?? e.response?.status ?? e.statusCode ?? e.status ?? undefined;

  const parsed = tryParseJson(raw);
  const inner = asRecord(parsed?.error) ?? parsed;
  const reason: string | undefined = typeof inner?.reason === 'string' ? inner.reason : undefined;
  const details: string | undefined =
    typeof inner?.details === 'string' ? inner.details : undefined;
  const type: string | undefined = typeof inner?.type === 'string' ? inner.type : undefined;
  const code: string | undefined = typeof inner?.code === 'string' ? inner.code : undefined;
  const indexName: string | undefined =
    inner?.context?.index_name ??
    /no such index \[([^\]]+)\]/i.exec(raw)?.[1] ??
    /no such index \[([^\]]+)\]/i.exec(reason ?? '')?.[1];
  const dataSourceId = /Saved object \[data-source\/([^\]]+)\] not found/i.exec(raw)?.[1];
  const haystack = `${raw} ${reason ?? ''} ${details ?? ''} ${type ?? ''} ${code ?? ''}`;
  const failingPart = /this part of the query:\s*'([^']*)'\s*<--\s*HERE/i.exec(haystack)?.[1];

  const base = { status, type, code, reason, details, indexName, dataSourceId, failingPart, raw };
  const kind = ((): ApmErrorKind => {
    if (dataSourceId || /Data Source Error/i.test(raw)) return 'data_source_missing';
    if (
      code === 'INDEX_NOT_FOUND' ||
      /index_not_found_exception|no such index|IndexNotFoundException/i.test(haystack)
    ) {
      return 'index_not_found';
    }
    if (
      status === 401 ||
      status === 403 ||
      /security_exception|Unauthorized|no permissions|Forbidden/i.test(haystack)
    ) {
      return 'permission';
    }
    if (status === 408 || status === 504 || /timed? ?out|timeout/i.test(haystack)) {
      return 'timeout';
    }
    if (
      status === 502 ||
      status === 503 ||
      /No Living connections|ECONNREFUSED|ENOTFOUND|ECONNRESET|Failed to fetch|NetworkError|Connection refused|Unable to connect/i.test(
        haystack
      )
    ) {
      return 'connection';
    }
    if (
      status === 400 ||
      /SyntaxCheckException|SemanticCheckException|parsing_exception|Invalid Query|PromQLQueryError/i.test(
        haystack
      )
    ) {
      return 'bad_query';
    }
    return 'unknown';
  })();
  return { kind, ...base };
};

/** The raw backend message, pretty-printed when it is JSON. */
export const prettyRawMessage = (raw: string): string => {
  const parsed = tryParseJson(raw);
  return parsed ? JSON.stringify(parsed, null, 2) : raw;
};
