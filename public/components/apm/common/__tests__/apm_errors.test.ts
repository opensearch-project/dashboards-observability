/*
 * Copyright OpenSearch Contributors
 * SPDX-License-Identifier: Apache-2.0
 */

import { describeApmError, prettyRawMessage } from '../apm_errors';

// Shapes captured from a live stack (the error thrown by core http for a failed request).
const httpError = (statusCode: number, error: string, message: string) =>
  Object.assign(new Error(message), { body: { statusCode, error, message } });

const missingIndex = httpError(
  404,
  'Not Found',
  JSON.stringify({
    error: {
      context: { stage: 'analyzing', index_name: 'otel-v2-apm-service-map*' },
      reason: 'no such index [otel-v2-apm-service-map*]',
      details: 'no such index [otel-v2-apm-service-map*]',
      code: 'INDEX_NOT_FOUND',
      type: 'IndexNotFoundException',
    },
    status: 404,
  })
);
const badSyntax = httpError(
  400,
  'Bad Request',
  JSON.stringify({
    error: {
      reason: 'Invalid Query',
      details:
        "[by] is not a valid term at this part of the query: '...pan* | stats count( by' <-- HERE. Expecting one of 28 possible tokens.",
      type: 'SyntaxCheckException',
    },
    status: 400,
  })
);
const deletedDataSource = httpError(
  404,
  'Not Found',
  'Data Source Error: Saved object [data-source/abc123] not found'
);
const prometheusDown = httpError(
  503,
  'Service Unavailable',
  JSON.stringify({
    error: {
      type: 'PromQLQueryError',
      reason: 'PromQL query failed',
      details: 'No Living connections',
    },
  })
);

describe('describeApmError', () => {
  it('recognises a missing index and names it', () => {
    const d = describeApmError(missingIndex);
    expect(d.kind).toBe('index_not_found');
    expect(d.indexName).toBe('otel-v2-apm-service-map*');
    expect(d.status).toBe(404);
  });

  it('recognises a deleted data source and names it', () => {
    const d = describeApmError(deletedDataSource);
    expect(d.kind).toBe('data_source_missing');
    expect(d.dataSourceId).toBe('abc123');
  });

  it('recognises a rejected query and extracts the failing part', () => {
    const d = describeApmError(badSyntax);
    expect(d.kind).toBe('bad_query');
    expect(d.type).toBe('SyntaxCheckException');
    expect(d.failingPart).toBe('...pan* | stats count( by');
  });

  it('recognises an unreachable data source', () => {
    expect(describeApmError(prometheusDown).kind).toBe('connection');
    expect(describeApmError(new Error('Failed to fetch')).kind).toBe('connection');
    expect(describeApmError(new Error('connect ECONNREFUSED 127.0.0.1:9200')).kind).toBe(
      'connection'
    );
  });

  it('recognises access and timeout failures', () => {
    expect(
      describeApmError(httpError(403, 'Forbidden', 'no permissions for [indices:data/read]')).kind
    ).toBe('permission');
    expect(describeApmError(httpError(401, 'Unauthorized', 'Unauthorized')).kind).toBe(
      'permission'
    );
    expect(describeApmError(httpError(504, 'Gateway Timeout', 'timeout')).kind).toBe('timeout');
    expect(describeApmError(new Error('Read timed out')).kind).toBe('timeout');
  });

  it('falls back to a plain 400 as a rejected query, and anything else as unknown', () => {
    expect(describeApmError(httpError(400, 'Bad Request', 'Bad Request')).kind).toBe('bad_query');
    expect(describeApmError(new Error('something odd')).kind).toBe('unknown');
    expect(describeApmError(undefined).kind).toBe('unknown');
    expect(describeApmError('plain string').raw).toBe('plain string');
  });

  it('always keeps the raw message for the details', () => {
    expect(describeApmError(badSyntax).raw).toContain('SyntaxCheckException');
    expect(describeApmError(deletedDataSource).raw).toContain('Saved object');
  });
});

describe('prettyRawMessage', () => {
  it('pretty-prints JSON and leaves other text alone', () => {
    expect(prettyRawMessage('{"a":1}')).toBe('{\n  "a": 1\n}');
    expect(prettyRawMessage('not json')).toBe('not json');
    expect(prettyRawMessage('{broken')).toBe('{broken');
  });
});
