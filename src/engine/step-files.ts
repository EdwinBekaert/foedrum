// What a step's attempt records of the recipe, brewer and lens files it starts with, and how it
// asks what a checkout's commit holds of one.

import type { Origin } from '../schemas/events.ts';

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
