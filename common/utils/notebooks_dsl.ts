/*
 * Copyright OpenSearch Contributors
 * SPDX-License-Identifier: Apache-2.0
 */

export const DSL_PREFIX = '%dsl';
export const DSL_METHODS = ['GET', 'POST', 'PUT', 'DELETE', 'HEAD'] as const;
export type DslMethod = (typeof DSL_METHODS)[number];

export interface DslRequest {
  method: DslMethod;
  path: string;
  body?: string;
}

// POST endpoints that only read data. Everything else must use GET or HEAD.
const READ_ONLY_POST_SUFFIXES = [
  '_search',
  '_count',
  '_msearch',
  '_mget',
  '_explain',
  '_field_caps',
  '_analyze',
  '_termvectors',
  '_mtermvectors',
  '_rank_eval',
  '_validate/query',
  '_search/template',
  '_msearch/template',
  '_render/template',
  '_search/scroll',
  '_plugins/_ppl',
  '_plugins/_sql',
];

/**
 * DSL paragraphs are read-only. Returns the reason a request is refused, or undefined when
 * it may run.
 */
export const getDslReadOnlyError = (method: string, path: string): string | undefined => {
  const pathOnly = path.split('?')[0];
  if (/\.\.|%2e|%2f|\\/i.test(pathOnly))
    return 'The path contains characters that are not allowed.';
  if (method === 'GET' || method === 'HEAD') return undefined;
  const segments = pathOnly.replace(/\/+$/, '');
  if (
    method === 'POST' &&
    READ_ONLY_POST_SUFFIXES.some((suffix) => segments.endsWith(`/${suffix}`))
  ) {
    return undefined;
  }
  return 'DSL paragraphs are read-only. Use GET, HEAD, or POST to a read endpoint such as _search or _count.';
};

export const isDslInput = (inputText: string) => inputText.trimStart().startsWith(DSL_PREFIX);

/**
 * Parses a DSL cell: `%dsl`, then `METHOD /path`, then an optional JSON body.
 * Returns an error message when the text is not a valid request.
 */
export const parseDslInput = (inputText: string): DslRequest | { error: string } => {
  const lines = inputText.trimStart().slice(DSL_PREFIX.length).split('\n');
  const first = lines.findIndex((line) => line.trim() !== '');
  if (first === -1) return { error: 'Enter a request such as "GET _cat/indices?format=json".' };
  const match = lines[first].trim().match(/^(\S+)\s+(\S+)$/);
  if (!match) return { error: 'The first line must be "METHOD path", for example "GET _search".' };
  const method = match[1].toUpperCase() as DslMethod;
  if (!DSL_METHODS.includes(method)) {
    return { error: `Unsupported method "${match[1]}". Use ${DSL_METHODS.join(', ')}.` };
  }
  let path = match[2];
  if (!path.startsWith('/')) path = `/${path}`;
  const readOnlyError = getDslReadOnlyError(method, path);
  if (readOnlyError) return { error: readOnlyError };
  const body = lines
    .slice(first + 1)
    .join('\n')
    .trim();
  if (body) {
    try {
      JSON.parse(body);
    } catch (e) {
      return { error: `The request body is not valid JSON: ${e.message}` };
    }
  }
  return { method, path, ...(body ? { body } : {}) };
};

// Response payload kept in the client only, never in the saved object.
export interface DslResponsePayload {
  __dsl: true;
  status: number;
  tookMs: number;
  body: any;
  error?: boolean;
}

export const parseDslResponse = (value: string): DslResponsePayload | undefined => {
  try {
    const parsed = JSON.parse(value);
    return parsed && parsed.__dsl === true ? parsed : undefined;
  } catch (e) {
    return undefined;
  }
};
