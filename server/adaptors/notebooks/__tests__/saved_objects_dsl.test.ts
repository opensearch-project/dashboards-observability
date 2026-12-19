/*
 * Copyright OpenSearch Contributors
 * SPDX-License-Identifier: Apache-2.0
 */

import { importNotebook } from '../saved_objects_notebooks_router';
import { runParagraph } from '../saved_objects_paragraphs_router';

const para = (inputText: string, inputType = 'MARKDOWN') => ({
  id: 'p1',
  dateCreated: '',
  dateModified: '',
  input: { inputType, inputText },
  output: [],
});

describe('DSL paragraphs', () => {
  it('stores the request text as a DSL output when run', () => {
    const [result] = runParagraph([para('%dsl\nGET _search')], 'p1');
    expect(result.output[0].outputType).toBe('DSL');
    expect(result.output[0].result).toBe('%dsl\nGET _search');
  });

  it('rebuilds outputs on import', () => {
    const { savedNotebook } = importNotebook({
      name: 'imported',
      paragraphs: [
        { input: { inputType: 'MARKDOWN', inputText: '%md\nhi' } },
        { input: { inputType: 'MARKDOWN', inputText: '%dsl\nGET _cat/indices' } },
      ],
    });
    expect(savedNotebook.name).toBe('imported');
    expect(savedNotebook.paragraphs[0].output[0]).toMatchObject({ outputType: 'MARKDOWN' });
    expect(savedNotebook.paragraphs[1].output[0].result).toBe('%dsl\nGET _cat/indices');
    expect(new Set(savedNotebook.paragraphs.map((p) => p.id)).size).toBe(2);
  });
});
