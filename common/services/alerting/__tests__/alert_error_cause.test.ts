/*
 * Copyright OpenSearch Contributors
 * SPDX-License-Identifier: Apache-2.0
 */
import { humanizeErrorType, parseAlertErrorCause } from '../alert_error_cause';

describe('parseAlertErrorCause', () => {
  it('reads the first root cause out of an exception with embedded JSON', () => {
    const message =
      'Failed fetching inputs: OpenSearchStatusException[{"error":{"root_cause":[{"type":"index_not_found_exception","reason":"no such index [logs-s007-index]","index":"logs-s007-index"},{"type":"other_exception","reason":"second"}],"type":"index_not_found_exception"},"status":404}]';
    expect(parseAlertErrorCause(message)).toEqual({
      type: 'index_not_found_exception',
      reason: 'no such index [logs-s007-index]',
      summary: 'Index not found: no such index [logs-s007-index]',
    });
  });

  it('reads a cut-off payload and unescapes the reason', () => {
    const message =
      'Error: {"error":{"root_cause":[{"reason":"field \\"ts\\" is not a date","type":"parse_exception"';
    expect(parseAlertErrorCause(message)).toEqual({
      type: 'parse_exception',
      reason: 'field "ts" is not a date',
      summary: 'Parse: field "ts" is not a date',
    });
  });

  it('reads past a brace inside a quoted reason to the type after it', () => {
    const message =
      'Failed: {"error":{"root_cause":[{"reason":"script failed at { doc[\'ts\'] } \\"x\\"","type":"script_exception"},{"type":"other_exception"}]}}';
    expect(parseAlertErrorCause(message)).toEqual({
      type: 'script_exception',
      reason: 'script failed at { doc[\'ts\'] } "x"',
      summary: 'Script: script failed at { doc[\'ts\'] } "x"',
    });
  });
  it('falls back to the first line of a message without a root cause', () => {
    expect(parseAlertErrorCause('Monitor timed out\n  at runner.kt:10\n  at x')).toEqual({
      summary: 'Monitor timed out',
    });
    expect(parseAlertErrorCause(undefined)).toEqual({ summary: '' });
  });

  it('humanizes error types', () => {
    expect(humanizeErrorType('index_not_found_exception')).toBe('Index not found');
    expect(humanizeErrorType('search_phase_execution_exception')).toBe('Search phase execution');
    expect(humanizeErrorType('exception')).toBe('exception');
  });
});
