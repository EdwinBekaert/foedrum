// What the attempt plans' shell is given (createAttemptPlans, attempt-plans.ts).

import type { RepositoryChecks } from '../checks/gravity.ts';
import type { ReadTestMapAt } from '../checks/test-map.ts';
import type { Env } from '../engine/brewer-env.ts';
import type { Batch, State } from '../engine/fold.ts';
import type { Readers } from '../engine/learning-changes.ts';
import type { OpenPullRequest } from '../engine/open-pull-requests-input.ts';
import type { Approval, OrderCheck } from '../engine/order-changes.ts';
import type { OrderPartText } from '../engine/order-secrets.ts';
import type { StepBrewers } from '../engine/recipe-files.ts';
import type { Asked, Recipes } from '../engine/recipes.ts';
import type { OrderComment, OrderIssue } from '../github/order-text.ts';
import type { RepositorySetup } from '../schemas/brewery-config.ts';
import type { Event } from '../schemas/events.ts';
import type { Agent, Agents } from '../schemas/models.ts';
import type { Command } from '../schemas/primitives.ts';
import type { Git } from '../workspace/git.ts';
import type { InputRead } from './attempt-inputs.ts';
import type { RuleSource } from './house-yeast.ts';
import type { RandomBytes } from './prompt.ts';
import type { OutDocRead } from './runner.ts';

export interface AttemptPlansOptions {
  /** The folded state: the driver's, which has recorded the attempt's start and worktree. */
  state: () => State;
  /** The brewers of the recipes' steps (`loadRecipes`). */
  brewers: StepBrewers;
  /** Says which files of a repository are broken, so its list is read on a kept answer. */
  recipes?: Pick<Recipes, 'broken'>;
  /**
   * Reads the files of a repository that `asked` names, where they count, before its recipes are
   * listed; a list whose files are not read is shown as broken.
   */
  readFiles?: (asked: Asked) => Promise<unknown>;
  /** The agent a brewer step that names none runs on. */
  models: Agent;
  /** Every agent by name, of which a step may name one; none without it. */
  agents?: Agents;
  /**
   * The version claude reports now, asked for a resume on another agent of a backup chain; without
   * it, no such resume gets leave to switch the account.
   */
  claudeVersion?: () => Promise<string | undefined>;
  /** The toolchain rules of a repository (`foedrum.jsonc`). */
  repoTools: (repo: string) => readonly string[];
  /** A repository's setup (`foedrum.jsonc`), run before every attempt's brewer. */
  repoSetup?: (repo: string) => RepositorySetup | undefined;
  /**
   * A repository's checks (`foedrum.jsonc`): the checks before the end of a brewer that asks for
   * them run those it has.
   */
  repoChecks?: (repo: string) => RepositoryChecks | undefined;
  /** The step a recipe's red proof proves, whose test files those checks run. */
  provenStep?: (recipe: string, asked?: Asked) => string | undefined;
  /** A repository's test line (`foedrum.jsonc`), for a brewer that asks for it. */
  repoTestLine?: (repo: string) => Command | null | undefined;
  /** Whether the isolation level relies on Claude Code's sandbox. */
  sandbox: boolean;
  /** The clone a repository's attempt worktrees are added to: the user's, or the managed one. */
  clone: (repo: string) => string;
  /**
   * The Brewery's repositories and the base each attempt starts from (`origin/<base>`): a plan's
   * paths are checked in each once it is done. A repository's `sensitivePaths` are named in the
   * repositories input of the brewers that read it.
   */
  repositories?: readonly {
    repo: string;
    base: string;
    description?: string;
    sensitivePaths?: readonly string[];
    /** Its alias: with its owner and name, what no outside question may hold. */
    alias?: string;
  }[];
  /**
   * Records a repository's system map entry at its base commit, read when an attempt that reads the
   * repositories (its brewer names them, or its lenses review a plan) is planned and the base moved
   * since the entry recorded. Without it, the map is neither read nor recorded.
   */
  recordMap?: (event: Extract<Event, { type: 'system.mapped' }>) => void;
  /** Says why a repository's map was not read, so none was recorded and the next attempt tries it. */
  mapUnread?: (repo: string, reason: string) => void;
  /** A repository's test map at a commit, whose module names the map lists. */
  testMapAt?: ReadTestMapAt;
  /**
   * The test files of `repo` at the commit `base` that a change to the paths `touched` reaches, for
   * a brewer that asks for them (`from: "older-tests"`).
   */
  olderTestsAt?: (
    repo: string,
    base: string,
    touched: readonly string[],
  ) => Promise<readonly string[]>;
  /**
   * The decision records list of `repo`'s change from the commit `since` to `head`, for a step whose
   * lenses include `diff/design-conformance`; a failed read rejects with an error that names the
   * repository. Without it, no such step is given a list.
   */
  adrListAt?: (repo: string, since: string, head: string) => Promise<string>;
  /**
   * Fetches a repository's clone through its worktree manager, when a plan's check finds no ref of
   * its base there.
   */
  fetchBase?: (repo: string) => Promise<void>;
  /**
   * How many distinct batches must cite a proposal of a learning list before it reaches a person
   * (`foedrum.jsonc`); without it, the list offers every proposal.
   */
  lessonRepeats?: number;
  /** Who reads a learning list's question; without it, the list quotes no lesson. */
  readers?: Readers;
  /**
   * The changed lines a plan aims each sub-order at (`planning.subOrderLines`), for a brewer that
   * asks for it (`from: "sub-order-lines"`) and for the lenses that review a plan.
   */
  subOrderLines?: number;
  /**
   * The most changed lines a sub-order holds (`planning.subOrderMostLines`), for a brewer that asks
   * for it (`from: "sub-order-most-lines"`) and for the lenses that review a plan.
   */
  subOrderMostLines?: number;
  /** The Brewery's work root. */
  workRoot: string;
  /** The brewer's minimal base environment and the runner's forced variables. */
  env: { base: Env; forced: Env };
  /** Default this process's. */
  platform?: NodeJS.Platform;
  /** The text of an order's issue, untrusted. */
  orderText: (order: Extract<InputRead, { kind: 'order' }>) => Promise<string>;
  /**
   * What changed on an order's issue since its approval, asked once its body was read, of the title
   * and the body alone: any change fails the plan, so no text written after the approval reaches a
   * brewer. Without it, the body is read as it is.
   */
  orderCheck?: OrderCheck;
  /** The comments on an order's issues that reach its brewers, oldest first, untrusted. */
  orderComments: (issues: readonly OrderIssue[]) => Promise<readonly OrderComment[]>;
  /**
   * When a claimed order's issue was last approved, whose comments then reach its brewers; without
   * it, none of that issue's comments do.
   */
  approval?: (batch: Batch) => Promise<Approval | undefined>;
  /**
   * The parts of a claimed order's target issue as they read now, for a brewer that asks for the
   * Brewery's other orders (`from: "orders"`); read when a fresh attempt is planned.
   */
  orderParts?: (batch: Batch, signal?: AbortSignal) => Promise<OrderPartText[]>;
  /**
   * The open pull requests of a target repository opened by a login in `users`, for a brewer that
   * asks for them (`from: "open-pull-requests"`); read when a fresh attempt is planned.
   */
  openPullRequests?: (repo: string, signal?: AbortSignal) => Promise<readonly OpenPullRequest[]>;
  /** Who may open the pull requests the Brewery reads (`users`); none without it. */
  users?: readonly string[];
  /** The time now in ms since the epoch; default `Date.now`. */
  now?: () => number;
  /**
   * Whether a resumed attempt opens as a person's session, which no prompt reaches: `foedrum resume`
   * of a running batch's, which reads no comments.
   */
  opensResumed?: boolean;
  /**
   * Reads the change a Taster that reviews a diff is given, in its worktree; a plan that needs it
   * fails without it.
   */
  git?: Git;
  /**
   * The Brewery's house-yeast rule files, read with its files, and where a repository's own rules
   * are kept (`foedrum.jsonc`): a brewer that asks for house yeast gets those that match its change.
   */
  houseYeast?: {
    files: readonly RuleSource[];
    keptIn: (repo: string) => 'repo' | 'brewery';
  };
  /** Default the file system's: `readOutDocFile` and a recursive `mkdir`. */
  files?: {
    read: (file: string, maxBytes: number, root: string) => OutDocRead;
    makeFolder: (path: string) => void;
  };
  random?: RandomBytes;
}
