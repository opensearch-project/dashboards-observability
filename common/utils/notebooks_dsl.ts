/*
 * Copyright OpenSearch Contributors
 * SPDX-License-Identifier: Apache-2.0
 */

import { parse, stringify } from '@osd/std';

export const DSL_PREFIX = '%dsl';
export const DSL_METHODS = ['GET', 'POST'] as const;
export type DslMethod = (typeof DSL_METHODS)[number];

export interface DslRequest {
  method: DslMethod;
  // Comma-separated indices from the path; empty searches every index.
  index?: string;
  body?: Record<string, any>;
}

export const isDslInput = (inputText: string) => inputText.trimStart().startsWith(DSL_PREFIX);

// `/_search` or `/<index>/_search`; the index part may not hold path tricks or a query string.
const SEARCH_PATH = /^\/(?:([^/?#\s\\%]+)\/)?_search$/;

/**
 * Parses a DSL cell: `%dsl`, then `GET|POST [<index>/]_search`, then an optional JSON body.
 * DSL paragraphs only run search requests. Returns an error message otherwise.
 */
export const parseDslInput = (inputText: string): DslRequest | { error: string } => {
  const lines = inputText.trimStart().slice(DSL_PREFIX.length).split('\n');
  const first = lines.findIndex((line) => line.trim() !== '');
  if (first === -1) return { error: 'Enter a request such as "GET my-index/_search".' };
  const match = lines[first].trim().match(/^(\S+)\s+(\S+)$/);
  if (!match) return { error: 'The first line must be "METHOD path", for example "GET _search".' };
  const method = match[1].toUpperCase() as DslMethod;
  if (!DSL_METHODS.includes(method)) {
    return { error: `DSL paragraphs only run search requests. Use ${DSL_METHODS.join(' or ')}.` };
  }
  let path = match[2];
  if (!path.startsWith('/')) path = `/${path}`;
  if (path.includes('?')) {
    return { error: 'Query parameters are not supported. Put them in the JSON body.' };
  }
  const pathMatch = path.match(SEARCH_PATH);
  if (!pathMatch || pathMatch[1]?.includes('..')) {
    return {
      error: 'DSL paragraphs only run search requests, such as "GET my-index/_search".',
    };
  }
  const bodyText = lines
    .slice(first + 1)
    .join('\n')
    .trim();
  let body;
  if (bodyText) {
    try {
      body = parse(bodyText);
    } catch (e) {
      return { error: `The request body is not valid JSON: ${e.message}` };
    }
    if (body === null || typeof body !== 'object' || Array.isArray(body)) {
      return { error: 'The request body must be a JSON object.' };
    }
  }
  return { method, ...(pathMatch[1] ? { index: pathMatch[1] } : {}), ...(body ? { body } : {}) };
};

// Response payload kept in the client only, never in the saved object.
export interface DslResponsePayload {
  __dsl: true;
  status: number;
  tookMs: number;
  body: any;
  error?: boolean;
}

// Large numerals are kept as BigInt so ids and counters are not rounded.
export const stringifyDslResponse = (payload: DslResponsePayload) => stringify(payload);

export const parseDslResponse = (value: string): DslResponsePayload | undefined => {
  try {
    const parsed = parse(value);
    return parsed && parsed.__dsl === true ? parsed : undefined;
  } catch (e) {
    return undefined;
  }
};
