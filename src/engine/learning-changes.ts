// The files and pull request texts the accepted proposals of a learning list become (ADR 1190d): one
// change for each repository a rule is written to and one for the Brewery. Pure: it reads the base
// files it is given and starts no process.

import type { Lesson } from '../schemas/lesson.ts';
import type { State } from './fold.ts';

/** Files by their path from the root of the repository or Brewery that holds them. */
export type BaseFiles = Readonly<Record<string, string>>;

/** A repository a rule may be written to, with the files it holds at the commit the change starts from. */
export interface TargetRepository {
  repo: string;
  /** Where its rules are kept: in the repository's own `.foedrum/house-yeast/`, or in the Brewery. */
  houseYeast: 'repo' | 'brewery';
  files: BaseFiles;
}

export interface PlanInput {
  /** The proposals of the answered question, in its order. */
  lessons: readonly Lesson[];
  /** The numbers the answer accepted, counted from 1. */
  accepted: readonly number[];
  /** The store, which each proposal's evidence is read from. */
  state: State;
  /** The date a new rule is created, `YYYY-MM-DD`. */
  today: string;
  /** The Brewery's files at its base. */
  brewery: BaseFiles;
  repositories: readonly TargetRepository[];
}

export interface ChangedFile {
  path: string;
  text: string;
}

/** What one repository, or the Brewery (`repo: 'brewery'`), is given: the files and the pull request body. */
export interface RepositoryChange {
  repo: string;
  files: ChangedFile[];
  body: string;
}

export interface LearningChanges {
  changes: RepositoryChange[];
  /** Each accepted proposal that is written nowhere, with why. */
  leftOut: { id: string; why: string }[];
}

/** The changes the accepted proposals of `input` make, and the accepted proposals left out. */
export const planLearningChanges = (_input: PlanInput): LearningChanges => {
  throw new Error('not implemented');
};
