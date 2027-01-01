// `foedrum serve` over repositories with `.foedrum/` folders of their own, for their tests: a
// Brewery of one repository or two, the folders a fake git holds at each commit, and a serve run
// that keeps every session it plans. `serveFixture` gives the fake GitHub, lock and folders.
// No process starts.

import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { AttemptPlan } from '../../src/brewers/agent.ts';
import { runServe, type ServeShell } from '../../src/cli/serve.ts';
import { type ServeSetup, serveSetup } from '../../src/cli/serve-config.ts';
import type { AttemptEnd, AttemptStart } from '../../src/engine/brewer-runner.ts';
import { createCommandLog } from '../../src/engine/command-log.ts';
import type { BreweryFiles } from '../../src/engine/recipe-files.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import type { Event } from '../../src/schemas/events.ts';
import { repositoryChecks, repositoryConfig } from './brewery-config.ts';
import { brewerFile, recipeFile } from './brewery-files.ts';
import { fakeBranchPush } from './fake-branch-push.ts';
import { fakeLock } from './fake-lock.ts';
import { type FakeWorktrees, fakeWorktreeMerge, fakeWorktrees } from './fake-worktrees.ts';
import { agentsFile } from './models.ts';
import type { Folder, ProjectGit } from './project-git.ts';
import { brewerStep } from './recipe-steps.ts';
import { brewer, clone, config, local, recipe, serveInputs } from './serve-brewery.ts';
import { type ServeFixture, t0 } from './serve-fixture.ts';
import { lensFile, tasterFile } from './shelf.ts';

export const BREWERY = 'acme/brewery';
export const WEB = 'acme/web';
export const API = 'acme/api';
export const WEB_CLONE = clone;
export const API_CLONE = resolve('src', 'api');
/** Two commits of a repository's base: the one a batch starts at, and a later one. */
export const FIRST = '1'.repeat(40);
export const LATER = '2'.repeat(40);

/** The fields every brewer step of these tests has. */
export const LIGHT = { model: 'light', effort: 'small' } as const;

// The levels and efforts of these recipes, of Foedrum's sanitizer and of its guest tasting.
export const PROJECT_SUB = {
  models: {
    light: 'claude-haiku-5-5',
    standard: 'claude-sonnet-5-5',
    strong: 'claude-opus-5-5',
  },
  efforts: { small: 'low', moderate: 'medium' },
};
const AGENTS = agentsFile({ claude_sub: PROJECT_SUB });

export const defaultSanitizer: Text = {
  path: 'defaults/brewers/sanitizer.md',
  text: readFileSync(
    join(import.meta.dirname, '..', '..', 'defaults', 'brewers', 'sanitizer.md'),
    'utf8',
  ),
};

type Text = { path: string; text: string };

/** `base` with each file of `more` in place of the one of its path. */
const withOwn = (base: readonly Text[], more: readonly Text[]): Text[] => [
  ...base.filter(({ path }) => !more.some((file) => file.path === path)),
  ...more,
];

/**
 * The Brewery's own files: the one-step `stout` of its cellarman, a Taster and Foedrum's
 * sanitizer, with `more` on top.
 */
export const brewery = (
  more: { recipes?: Text[]; brewers?: Text[]; lenses?: Text[] } = {},
): BreweryFiles => ({
  recipes: withOwn([{ path: 'recipes/stout.jsonc', text: recipe }], more.recipes ?? []),
  brewers: withOwn(
    [{ path: 'brewers/cellarman.md', text: brewer }, tasterFile],
    more.brewers ?? [],
  ),
  lenses: more.lenses ?? [],
  defaults: { brewers: [defaultSanitizer] },
});

export interface ProjectSetupOptions {
  repositories?: readonly string[];
  /** Fields of a repository's entry in foedrum.jsonc, by `owner/name`. */
  settings?: Readonly<Record<string, Record<string, unknown>>>;
  files?: BreweryFiles;
  /** Other fields of foedrum.jsonc. */
  fields?: Record<string, unknown>;
  /** The text of models.jsonc. */
  models?: string;
}

export const projectSetup = (
  workRoot: string,
  {
    repositories = [WEB],
    settings = {},
    files = brewery(),
    fields = {},
    models = AGENTS,
  }: ProjectSetupOptions = {},
): ServeSetup => {
  const entries = repositories.map((repo) => [
    repo,
    repositoryConfig({
      checks: repositoryChecks({ test: 'npm test' }),
      tools: ['run(npm test*)'],
      ...settings[repo],
    }),
  ]);
  const result = serveSetup(
    serveInputs({
      files: {
        config: config({ repositories: Object.fromEntries(entries), pollEvery: '30s', ...fields }),
        local: local({ workRoot, clones: { [WEB]: WEB_CLONE, [API]: API_CLONE } }),
        models,
        brewery: files,
      },
    }),
  );
  assert.ok(result.kind === 'ready', result.kind === 'refused' ? result.problems.join('\n') : '');
  return result.setup;
};

/** A `.foedrum/` folder of these files. */
export const folder = (...files: readonly Text[]): Folder =>
  Object.fromEntries(files.map(({ path, text }) => [path, text]));

/** A project's brewer that commits in its task's worktree, with `says` as its instructions. */
export const projectWriter = (
  name: string,
  says: string,
  fields: Record<string, unknown> = {},
): Text =>
  brewerFile(
    name,
    {
      access: 'write',
      tree: 'task',
      git: { commit: true },
      produces: 'commits',
      tools: { allow: ['read', 'write'] },
      inputs: [{ name: 'order', from: 'order' }],
      maxAttempts: 3,
      ...fields,
    },
    says,
  );

/** What the `.foedrum/` folder of `projectStout` calls its two brewing steps and its texts. */
export interface Version {
  /** The word each text of this version holds. */
  word: string;
  /** The id of the recipe's second step. */
  second: string;
}

export const firstVersion: Version = { word: 'first', second: 'polish' };
export const laterVersion: Version = { word: 'later', second: 'varnish' };

/**
 * A repository's own `stout`: it drafts with its own `drafter`, brews a second step with its own
 * `polisher`, tastes through the lens `diff/malt`, and opens the pull request. The drafter's input
 * names the lens `diff/house`, and its one command rule holds the version's word.
 */
export const projectStout = ({ word, second }: Version = firstVersion): Folder =>
  folder(
    recipeFile(
      'stout',
      [
        brewerStep('draft', 'drafter', LIGHT),
        brewerStep(second, 'polisher', LIGHT),
        brewerStep('taste', 'taster', {
          ...LIGHT,
          lens: 'diff/malt',
          onFindings: { goto: 'draft', maxRounds: 1 },
        }),
        { action: 'openPullRequest' },
      ],
      { testFirst: false },
    ),
    projectWriter('drafter', `Draft the order the ${word} way.`, {
      tools: { allow: ['read', 'write', `run(npm run ${word})`] },
      inputs: [
        { name: 'order', from: 'order' },
        { name: 'house', from: 'lens:diff/house' },
      ],
    }),
    projectWriter('polisher', `Polish the draft the ${word} way.`),
    lensFile('diff/house', `Keep the ${word} house style.\n`),
    lensFile('diff/malt', `Mind the ${word} malt.\n`),
  );

export interface Session {
  ref: AttemptStart['ref'];
  plan: AttemptPlan;
  /** What its out doc is held to. */
  limits: AttemptStart['limits'];
}

/** How a session ends when it succeeds: with what its step's out doc needs, `more` on top. */
export const succeeded = ({ ref }: Session, more: Record<string, unknown> = {}): AttemptEnd => ({
  ending: {
    kind: 'succeeded',
    output: {
      status: 'done',
      summary: 'Brewed',
      assumptions: [],
      ...(ref.stepId === 'taste' ? { findings: [] } : {}),
      ...(ref.stepId === 'sanitizer' ? { parts: [{ id: 'issue', unchanged: true }] } : {}),
      ...more,
    },
  },
});

export interface Serving {
  /** How a session ends; it succeeds when this gives nothing. */
  play?: (session: Session) => AttemptEnd | Promise<AttemptEnd> | undefined;
  /** Serve stops at the first tick after which this holds. */
  until?: () => boolean;
  /** Serve stops after this many ticks all the same. */
  ticks?: number;
  /** Called at each tick with its number, from 1. */
  onTick?: (tick: number) => void;
  /** The setup this run starts with; the cellar's own when not given. */
  setup?: ServeSetup;
  /** Whether the shell has no sanitizer of its own, so the sanitizer brewer runs on the runner. */
  sanitizerBrewer?: boolean;
  overrides?: Partial<ServeShell>;
}

export interface CellarOptions {
  setup: ServeSetup;
  project: ProjectGit;
  /** The commit each repository's base is at on the remote; `FIRST` for one not named. */
  tips?: Readonly<Record<string, string>>;
  fetch?: typeof globalThis.fetch;
  /** The commit a new worktree is at, and each attempt branch once its brewer ran. */
  commit?: string;
}

/**
 * A Cellar over `setup` with an empty store, which every serve run of it shares: a second run is a
 * restart.
 */
export const projectCellar = (f: ServeFixture, options: CellarOptions) => {
  const { setup, project, fetch = f.api.fetch } = options;
  const inner = openSqliteEventStore(':memory:');
  f.store = { ...inner, close: () => {} };
  const sessions: Session[] = [];
  const tips = new Map(Object.entries(options.tips ?? {}));
  const worktrees = new Map<string, FakeWorktrees>();
  /** The worktree paths the base was merged into. */
  const merges: string[] = [];
  let now = t0.getTime();

  const worktreesOf = (repo: string): FakeWorktrees => {
    const known = worktrees.get(repo);
    if (known !== undefined) return known;
    const root = join(f.dir.path, repo.replace('/', '.'), 'attempts');
    const { commit } = options;
    const made = fakeWorktrees({ root, ...(commit === undefined ? {} : { commit }) });
    worktrees.set(repo, made);
    return made;
  };

  const log = () =>
    createCommandLog({
      store: f.store,
      recipes: setup.recipes,
      repositories: setup.repositories,
    });

  const events = (): Event[] => f.store.eventsAfter(0).map(({ event }) => event);

  const serve = async ({
    play,
    until = () => false,
    ticks = 40,
    onTick,
    setup: run = setup,
    sanitizerBrewer = false,
    overrides,
  }: Serving = {}) => {
    const controller = new AbortController();
    f.controller = controller;
    f.lock = fakeLock('cellar');
    let waited = 0;
    const merge = fakeWorktreeMerge();
    const shell = f.shell({
      fetch,
      git: project.git,
      clock: () => new Date(now),
      wait: async () => {
        // Six ticks to a poll, and every run over before a brewer's deadline of ten minutes.
        now += 5_000;
        waited += 1;
        onTick?.(waited);
        if (until() || waited >= ticks) controller.abort();
      },
      worktrees: async (repository) => worktreesOf(repository.repo),
      merge: () => ({
        ...merge,
        merge: async (...asked) => {
          merges.push(asked[0]);
          return merge.merge(...asked);
        },
      }),
      push: (repository) =>
        fakeBranchPush({ baseTip: async () => tips.get(repository.repo) ?? FIRST }),
      runner: (_claude, plan) => ({
        start: (start) => ({
          ended: plan(start).then(
            (made): AttemptEnd | Promise<AttemptEnd> => {
              const session = { ref: start.ref, plan: made, limits: start.limits };
              sessions.push(session);
              writeFileSync(made.settingsFile, '{}');
              return play?.(session) ?? succeeded(session);
            },
            (error: Error): AttemptEnd => ({
              ending: { kind: 'failed', retryable: false, reason: error.message },
            }),
          ),
          stop: () => {},
        }),
        progress: () => undefined,
      }),
      ...overrides,
    });
    const { sanitize, ...rest } = shell;
    const given = sanitizerBrewer || sanitize === undefined ? rest : { ...rest, sanitize };
    assert.equal(await runServe(run, given), 0, f.lines.join('\n'));
  };

  /** What serve said and recorded, for a failure's message. */
  const story = (): string =>
    [
      ...f.lines,
      ...events()
        .filter((event) => event.type !== 'effect.applied')
        .map((event) => JSON.stringify(event)),
    ].join('\n');

  const sessionsOf = (batchId: string, stepId?: string): Session[] =>
    sessions.filter(
      ({ ref }) => ref.batchId === batchId && (stepId === undefined || ref.stepId === stepId),
    );

  /** The session of attempt `attempt` at `stepId` of `batchId`; fails when none was planned. */
  const session = (batchId: string, stepId: string, attempt = 1): Session => {
    const found = sessionsOf(batchId, stepId).find((each) => each.ref.attempt === attempt);
    assert.ok(found, `no session ${batchId} ${stepId}#${attempt} was planned:\n${story()}`);
    return found;
  };

  /** The latest choice of a recipe for `batchId`; fails when none was recorded. */
  const chosen = (batchId: string) => {
    const found = events()
      .flatMap((event) => (event.type === 'batch.recipe_chosen' ? [event] : []))
      .findLast((event) => event.batchId === batchId);
    assert.ok(found, `no recipe was chosen for ${batchId}:\n${story()}`);
    return found;
  };

  /**
   * Orders the issue, labelled for `name`, as the batch `batchId`: a Brewery issue, or the claimed
   * issue of the repository `ref` names.
   */
  const order = (batchId: string, ref: { issue: number; repo?: string }, name = 'stout'): void => {
    const issue = f.api.issue(ref.repo ?? BREWERY, ref.issue);
    assert.ok(issue, `the fake GitHub has no issue ${ref.issue}`);
    issue.labels = [`recipe:${name}`];
    const decision = log().issue({ kind: 'order', batchId, order: ref }, new Date(now));
    assert.equal(decision.kind, 'accepted', JSON.stringify(decision));
  };

  return {
    setup,
    order,
    sessions,
    tips,
    merges,
    log,
    events,
    story,
    serve,
    session,
    sessionsOf,
    chosen,
    now: () => new Date(now),
    /** Lets `ms` pass on the Cellar's clock, which its ticks move too. */
    advance: (ms: number): void => {
      now += ms;
    },
    worktreesOf,
  };
};

/** The text of a session's prompt. */
export const promptOf = ({ plan }: Session): string => String(plan.prompt);
