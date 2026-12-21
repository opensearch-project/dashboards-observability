/*
 * Copyright OpenSearch Contributors
 * SPDX-License-Identifier: Apache-2.0
 */

import { v4 as uuid } from 'uuid';
import { SavedObjectsClientContract } from '../../../../../src/core/server/types';
import { NOTEBOOK_SAVED_OBJECT } from '../../../common/types/observability_saved_object_attributes';
import {
  DefaultNotebooks,
  DefaultParagraph,
} from '../../../server/common/helpers/notebooks/default_notebook_schema';
import { runParagraph } from './saved_objects_paragraphs_router';
import { getSampleNotebooks } from '../../../server/common/helpers/notebooks/sample_notebooks';

export function fetchNotebooks(savedObjectNotebooks: []) {
  const notebooks = [];
  savedObjectNotebooks.map((savedObject) => {
    if (savedObject.type === 'observability-notebook' && savedObject.attributes.savedNotebook) {
      notebooks.push({
        dateCreated: savedObject.attributes.savedNotebook.dateCreated,
        dateModified: savedObject.attributes.savedNotebook.dateModified,
        path: savedObject.attributes.savedNotebook.name,
        id: savedObject.id,
      });
    }
  });

  return notebooks;
}

export function createNotebook(notebookName: { name: string }) {
  const noteObject = {
    dateCreated: new Date().toISOString(),
    name: notebookName.name,
    dateModified: new Date().toISOString(),
    backend: '.kibana_1.0',
    paragraphs: [],
    path: notebookName.name,
  };

  return {
    savedNotebook: noteObject,
  };
}

export function cloneNotebook(fetchedNotebook: DefaultNotebooks, name: string) {
  const noteObject = {
    dateCreated: new Date().toISOString(),
    name,
    dateModified: new Date().toISOString(),
    backend: 'kibana_1.0',
    paragraphs: fetchedNotebook.paragraphs,
    path: name,
  };

  return {
    savedNotebook: noteObject,
  };
}

export function importNotebook(data: {
  name: string;
  paragraphs: Array<{ input: { inputType: string; inputText: string } }>;
}) {
  const now = new Date().toISOString();
  let paragraphs: DefaultParagraph[] = data.paragraphs.map((p) => ({
    id: 'paragraph_' + uuid(),
    dateCreated: now,
    dateModified: now,
    input: { inputType: p.input.inputType, inputText: p.input.inputText },
    output: [],
  }));
  // Outputs are not exported, so rebuild them the same way a run does.
  paragraphs.forEach((para) => {
    if (para.input.inputText.trim() !== '') paragraphs = runParagraph(paragraphs, para.id);
  });
  return {
    savedNotebook: {
      dateCreated: now,
      name: data.name,
      dateModified: now,
      backend: '.kibana_1.0',
      paragraphs,
      path: data.name,
    },
  };
}

export function renameNotebook(noteBookObj: { name: string; noteId: string }) {
  const noteObject = {
    name: noteBookObj.name,
    dateModified: new Date().toISOString(),
    path: noteBookObj.name,
  };

  return {
    savedNotebook: noteObject,
  };
}

export async function addSampleNotes(
  opensearchNotebooksClient: SavedObjectsClientContract,
  visIds: string[],
  dataSourceMDSId?: string,
  dataSourceMDSLabel?: string
) {
  const notebooks = getSampleNotebooks(visIds);
  const sampleNotebooks = [];
  try {
    // Without a stored binding, each code block's selector falls back to the default data
    // source rather than the one the sample data was just installed against.
    for (const item of notebooks) {
      const notebook = {
        ...item,
        savedNotebook: {
          ...item.savedNotebook,
          paragraphs: item.savedNotebook.paragraphs.map((paragraph) => ({
            ...paragraph,
            dataSourceMDSId: dataSourceMDSId ?? '',
            dataSourceMDSLabel: dataSourceMDSLabel ?? '',
          })),
        },
      };
      const createdNotebooks = await opensearchNotebooksClient.create(
        NOTEBOOK_SAVED_OBJECT,
        notebook
      );
      sampleNotebooks.push({
        dateCreated: createdNotebooks.attributes.savedNotebook.dateCreated,
        dateModified: createdNotebooks.attributes.savedNotebook.dateModified,
        name: createdNotebooks.attributes.savedNotebook.name,
        id: createdNotebooks.id,
        path: createdNotebooks.attributes.savedNotebook.name,
      });
    }

    return { status: 'OK', message: '', body: sampleNotebooks };
  } catch (error) {
    console.log('error', error);
    throw new Error('Update Sample Notebook error' + error);
  }
}
