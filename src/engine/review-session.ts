// The seam a review of a pull request runs behind: serve asks it for one review of a head, and it
// answers with what the session recorded and the stream of what the session did.

import type { FollowUp, ReviewPromptInput } from '../brewers/review-session.ts';
import type { BreweryConfig, RepositorySetup } from '../schemas/brewery-config.ts';
import type { Agent, Agents, Effort } from '../schemas/models.ts';
import type { ReviewAnswer, ReviewRan } from '../schemas/review.ts';
import type { BreweryFile } from './recipe-files.ts';

/** The Brewery's house-yeast files, and where the reviewed repository keeps its rules. */
export interface ReviewRules {
  files: readonly BreweryFile[];
  keptIn: 'repo' | 'brewery';
}

/**
 * The Brewery's agent and those its backups are found in, a review's level and effort, and each
 * repository's setup and tools.
 */
export interface ReviewSettings {
  /** The name of the agent a review asks for, and its block. */
  agent: string;
  models: Agent;
  review?: BreweryConfig['review'];
  agents: Agents;
  repositories: readonly { repo: string; tools: readonly string[]; setup?: RepositorySetup }[];
}

export interface ReviewRequest {
  /** The texts serve read of the order and its pull request, which reach the session as data. */
  inputs: ReviewPromptInput;
  batchId: string;
  pullRequest: string;
  head: string;
  /** The files to review; every changed file without it. */
  files?: readonly string[];
  /** For a follow-up, which reviews what changed since an earlier one. */
  followUp?: FollowUp;
  /** Problems of earlier reviews that were left, which this one is not to report again. */
  left?: ReviewPromptInput['left'];
  /** The rules as they are when the review starts; without them, those serve started with. */
  rules?: ReviewRules;
  /** The settings as they are when the review starts; without them, those serve started with. */
  settings?: ReviewSettings;
  /** The effort asked for this one review. */
  effort?: Effort;
  /**
   * Told the level and effort the session runs at. Not part of the result, which holds only what
   * the session answered.
   */
  chose?: (ran: ReviewRan) => void;
}

/** What the session says it did; only what its events show is taken as shown. */
export type ReviewRecord = ReviewAnswer;

export type ReviewResult =
  | {
      kind: 'done';
      /** The files the pull request changes, as Foedrum read them. */
      changed: readonly string[];
      record: ReviewRecord;
      /** The session's `stream-json` output, its working copy named by its `init` line. */
      stream: string;
    }
  | { kind: 'failed'; reason: string };

export type ReviewSession = (request: ReviewRequest, signal: AbortSignal) => Promise<ReviewResult>;
