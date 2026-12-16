/*
 * Copyright OpenSearch Contributors
 * SPDX-License-Identifier: Apache-2.0
 */

import { isDslInput, parseDslInput, parseDslResponse } from '../notebooks_dsl';

describe('parseDslInput', () => {
  it('parses method, path and body', () => {
    expect(parseDslInput('%dsl\nGET my-index/_search\n{ "query": { "match_all": {} } }')).toEqual({
      method: 'GET',
      path: '/my-index/_search',
      body: '{ "query": { "match_all": {} } }',
    });
  });

  it('parses a request without a body and keeps a leading slash', () => {
    expect(parseDslInput('%dsl\nget /_cat/indices?format=json')).toEqual({
      method: 'GET',
      path: '/_cat/indices?format=json',
    });
  });

  it('reports a missing request line', () => {
    expect(parseDslInput('%dsl\n')).toHaveProperty('error');
  });

  it('rejects an unsupported method and invalid JSON', () => {
    expect(parseDslInput('%dsl\nPATCH _search')).toHaveProperty('error');
    expect(parseDslInput('%dsl\nPOST _search\n{ nope')).toHaveProperty('error');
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
});
