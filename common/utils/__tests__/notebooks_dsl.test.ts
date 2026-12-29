/*
 * Copyright OpenSearch Contributors
 * SPDX-License-Identifier: Apache-2.0
 */

import {
  isDslInput,
  parseDslInput,
  parseDslResponse,
  stringifyDslResponse,
} from '../notebooks_dsl';

describe('parseDslInput', () => {
  it('parses method, index and body', () => {
    expect(parseDslInput('%dsl\nGET my-index/_search\n{ "query": { "match_all": {} } }')).toEqual({
      method: 'GET',
      index: 'my-index',
      body: { query: { match_all: {} } },
    });
  });

  it('searches every index when the path has none', () => {
    expect(parseDslInput('%dsl\npost /_search')).toEqual({ method: 'POST' });
  });

  it('accepts index lists and patterns', () => {
    expect(parseDslInput('%dsl\nGET logs-*,other/_search')).toHaveProperty('index', 'logs-*,other');
  });

  it('reports a missing request line', () => {
    expect(parseDslInput('%dsl\n')).toHaveProperty('error');
  });

  it.each([
    'PUT my-index',
    'DELETE my-index',
    'POST my-index/_doc',
    'POST _bulk',
    'POST my-index/_delete_by_query',
    'GET _cat/indices',
    'GET _cluster/settings',
    'POST my-index/_count',
    'GET my-index/_search/../_doc',
    'GET my-index/%2e%2e/_search',
    'GET //host/_search',
  ])('refuses "%s"', (request) => {
    expect(parseDslInput(`%dsl\n${request}`)).toHaveProperty('error');
  });

  it('refuses query parameters and bad bodies', () => {
    expect(parseDslInput('%dsl\nGET my-index/_search?size=1')).toHaveProperty('error');
    expect(parseDslInput('%dsl\nPOST _search\n{ nope')).toHaveProperty('error');
    expect(parseDslInput('%dsl\nPOST _search\n[1]')).toHaveProperty('error');
  });
});

describe('dsl helpers', () => {
  it('detects dsl input', () => {
    expect(isDslInput('%dsl\nGET _search')).toBe(true);
    expect(isDslInput('%ppl source=a')).toBe(false);
  });

  it('only accepts responses carrying the marker', () => {
    expect(parseDslResponse('{"__dsl":true,"status":200,"tookMs":3,"body":{}}')).toBeDefined();
    expect(parseDslResponse('%dsl\nGET _search')).toBeUndefined();
    expect(parseDslResponse('{"a":1}')).toBeUndefined();
  });

  it('keeps large numerals exact', () => {
    const text = '{"__dsl":true,"status":200,"tookMs":1,"body":{"id":9223372036854775807}}';
    const payload = parseDslResponse(text)!;
    expect(payload.body.id).toBe(BigInt('9223372036854775807'));
    expect(stringifyDslResponse(payload)).toContain('9223372036854775807');
  });
});
