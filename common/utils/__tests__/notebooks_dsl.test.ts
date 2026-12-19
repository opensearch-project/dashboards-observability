/*
 * Copyright OpenSearch Contributors
 * SPDX-License-Identifier: Apache-2.0
 */

import { getDslReadOnlyError, isDslInput, parseDslInput, parseDslResponse } from '../notebooks_dsl';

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

describe('getDslReadOnlyError', () => {
  it.each([
    ['GET', '/_cat/indices?format=json'],
    ['HEAD', '/my-index'],
    ['POST', '/my-index/_search'],
    ['POST', '/_msearch'],
    ['POST', '/my-index/_count?q=a'],
    ['POST', '/_plugins/_ppl'],
    ['POST', '/_search/scroll'],
  ])('allows %s %s', (method, path) => {
    expect(getDslReadOnlyError(method, path)).toBeUndefined();
  });

  it.each([
    ['PUT', '/my-index'],
    ['DELETE', '/my-index'],
    ['POST', '/my-index/_doc'],
    ['POST', '/my-index/_bulk'],
    ['POST', '/my-index/_delete_by_query'],
    ['POST', '/my-index/_update_by_query'],
    ['POST', '/_cluster/reroute'],
    ['POST', '/my-index/_search/../_doc'],
    ['POST', '/my-index/%2e%2e/_doc'],
  ])('refuses %s %s', (method, path) => {
    expect(getDslReadOnlyError(method, path)).toBeDefined();
  });

  it('is applied when parsing a paragraph', () => {
    expect(parseDslInput('%dsl\nPUT my-index')).toHaveProperty('error');
    expect(parseDslInput('%dsl\nPOST my-index/_search')).toHaveProperty('method', 'POST');
  });
});
