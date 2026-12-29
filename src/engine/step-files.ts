// What a step's attempt records of the recipe, brewer and lens files it starts with, and how it
// asks what a checkout's commit holds of one.

import { createHash } from 'node:crypto';
import type { Origin } from '../schemas/events.ts';
import type { Asked } from './recipes.ts';

/** The checkout a file that is no repository's own comes from: the Brewery's, or Foedrum's. */
export type CheckoutPlace = 'brewery' | 'default';

/** A file as the commit of a checkout holds it. */
export interface CommittedFile {
  commit: string;
  /** The git blob id of the file in `commit`. */
  blob: string;
  /** `owner/name` of the GitHub repository that has `commit`; absent when none has it. */
  repo?: string;
}

/**
 * What the commit of the checkout of `place` holds at `path`, from the checkout's root; nothing
 * without a checkout, or for a file the commit does not have.
 */
export type Committed = (place: CheckoutPlace, path: string) => Promise<CommittedFile | undefined>;

/** One file as it was read when the attempt started. */
export interface RecordedFile {
  origin: Origin;
  /** Its name without its origin: a recipe's, a brewer's, or a lens's `diff/<name>`. */
  name: string;
  /** Its path from the root of its repository, a default's under `defaults/`. */
  path: string;
  /** The git blob id of the text read. */
  version: string;
  /** A commit that holds that text, when there is one. */
  commit?: string;
  /** `owner/name` of the GitHub repository that has `commit`, when one does. */
  repo?: string;
}

/** The files of a brewer's step. */
export interface StepFiles {
  recipe: RecordedFile;
  brewer: RecordedFile;
  lenses: RecordedFile[];
}

/** A file as a load read it. */
export interface ReadFile {
  name: string;
  path: string;
  text: string;
}

/** The files a brewer's step reads, with their texts. */
export interface StepRead {
  recipe: ReadFile;
  brewer: ReadFile;
  lenses: readonly ReadFile[];
}

/** Whose file a loaded path is. */
export const originOf = (path: string): Origin => {
  if (path.startsWith('.foedrum/')) return 'project';
  return path.startsWith('defaults/') ? 'default' : 'brewery';
};

/** The id git gives a blob of `text`, in a repository of SHA-1 ids, the only ones Foedrum reads. */
const blobId = (text: string): string =>
  createHash('sha1')
    .update(`blob ${Buffer.byteLength(text)}\0${text}`)
    .digest('hex');

/**
 * What an attempt records of `read`. A project's file is at the commit `asked` names, which it was
 * read from; any other is at its checkout's commit only when that holds the very text read.
 */
export const recordedFiles = async (
  { recipe, brewer, lenses }: StepRead,
  asked: Asked,
  committed?: Committed,
): Promise<StepFiles> => {
  const recorded = async ({ name, path, text }: ReadFile): Promise<RecordedFile> => {
    const origin = originOf(path);
    const file = { origin, name, path, version: blobId(text) };
    // A project's files are only ever loaded by asking with their repository and commit.
    const at =
      origin === 'project'
        ? { ...(asked as Required<Asked>), blob: file.version }
        : await committed?.(origin, path);
    if (at?.blob !== file.version) return file;
    const { commit, repo } = at;
    return { ...file, commit, ...(repo === undefined ? {} : { repo }) };
  };
  return {
    recipe: await recorded(recipe),
    brewer: await recorded(brewer),
    lenses: await Promise.all(lenses.map(recorded)),
  };
};
