import { bundledLanguagesInfo } from 'shiki/langs'

// Only the worker needs Shiki's generated map of literal grammar imports.
// Give the reader the same catalog without building a second set of chunks.
export const codeLanguages = {
  __CODE_LANGUAGES__: JSON.stringify(
    bundledLanguagesInfo.map(({ id, name, aliases }) => ({ id, name, aliases })),
  ),
}
