/*
 * Copyright OpenSearch Contributors
 * SPDX-License-Identifier: Apache-2.0
 */

export const NOTEBOOK_EXPORT_FORMAT = 'osnb';
export const NOTEBOOK_EXPORT_VERSION = 1;
export const NOTEBOOK_EXPORT_EXTENSION = '.osnb.json';

export interface ExportedParagraph {
  input: { inputType: string; inputText: string };
}

export interface NotebookExport {
  format: typeof NOTEBOOK_EXPORT_FORMAT;
  version: number;
  name: string;
  paragraphs: ExportedParagraph[];
}

export const buildNotebookExport = (
  name: string,
  paragraphs: ExportedParagraph[]
): NotebookExport => ({
  format: NOTEBOOK_EXPORT_FORMAT,
  version: NOTEBOOK_EXPORT_VERSION,
  name,
  paragraphs,
});

export const getExportFileName = (name: string) =>
  `${name.replace(/[^\w\-. ]+/g, '_').trim() || 'notebook'}${NOTEBOOK_EXPORT_EXTENSION}`;

// Returns an error message, or undefined when the file is a usable export.
export const validateNotebookExport = (data: any): string | undefined => {
  if (!data || typeof data !== 'object') return 'The file is not a notebook export.';
  if (data.format !== NOTEBOOK_EXPORT_FORMAT) return 'The file is not a notebook export.';
  if (typeof data.version !== 'number' || data.version > NOTEBOOK_EXPORT_VERSION) {
    return 'The file was made by a newer version and cannot be imported.';
  }
  if (typeof data.name !== 'string' || !data.name.length || data.name.length >= 50) {
    return 'The notebook name must be 1 to 49 characters.';
  }
  if (!Array.isArray(data.paragraphs)) return 'The file has no paragraphs.';
  const bad = data.paragraphs.some(
    (p: any) =>
      !p ||
      !p.input ||
      typeof p.input.inputText !== 'string' ||
      typeof p.input.inputType !== 'string'
  );
  return bad ? 'A paragraph in the file is malformed.' : undefined;
};
