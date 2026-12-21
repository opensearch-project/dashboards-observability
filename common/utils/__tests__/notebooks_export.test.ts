/*
 * Copyright OpenSearch Contributors
 * SPDX-License-Identifier: Apache-2.0
 */

import {
  buildNotebookExport,
  getExportFileName,
  validateNotebookExport,
} from '../notebooks_export';

const paragraph = { input: { inputType: 'MARKDOWN', inputText: '%md\nhello' } };

describe('notebook export', () => {
  it('builds a file that passes validation', () => {
    expect(validateNotebookExport(buildNotebookExport('My notebook', [paragraph]))).toBeUndefined();
  });

  it('rejects files that are not exports', () => {
    expect(validateNotebookExport(null)).toBeDefined();
    expect(validateNotebookExport({ format: 'other' })).toBeDefined();
    expect(validateNotebookExport({ ...buildNotebookExport('a', []), version: 99 })).toBeDefined();
    expect(validateNotebookExport({ ...buildNotebookExport('', []) })).toBeDefined();
    expect(
      validateNotebookExport(buildNotebookExport('a', [{ input: { inputText: 1 } } as any]))
    ).toBeDefined();
  });

  it('builds a safe file name', () => {
    expect(getExportFileName('a/b: c')).toBe('a_b_ c.osnb.json');
  });
});
