// The merge brief on a ready pull request: the command log is the real one on a store in
// memory, a batch brews through a fake recipe to On tap, the intake's records are issued as it
// issues them, and a fake code host takes the comments.

import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { runCli } from '../../src/cli/run.ts';
import { effectMarker, isMarkedComment } from '../../src/engine/claim-effects.ts';
import { type CommandLog, createCommandLog } from '../../src/engine/command-log.ts';
import type { Ending } from '../../src/engine/decide.ts';
import type { DriverEffects } from '../../src/engine/driver.ts';
import { effectKey } from '../../src/engine/effect-key.ts';
import type { EventStore } from '../../src/engine/event-store.ts';
import { createIntake, type IntakeNotice } from '../../src/engine/intake.ts';
import { readyOf } from '../../src/engine/merge-brief.ts';
import { type MergeBriefHost, mergeBriefEffects } from '../../src/engine/merge-brief-post.ts';
import { mergeWaits } from '../../src/engine/merge-wait.ts';
import {
  pullRequestKey,
  pullRequestText,
  pushKey,
  stepReports,
} from '../../src/engine/pull-request.ts';
import {
  draftHeld,
  type PullRequestDrafts,
  readyForReviewEffects,
} from '../../src/engine/ready-for-review.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import { type StatusComments, statusEffects } from '../../src/engine/status-comment.ts';
import type { StepFiles } from '../../src/engine/step-files.ts';
import type {
  GravityReading,
  HeadCheck,
  MutantRecord,
  UnreportedTests,
} from '../../src/schemas/events.ts';
import type { TastingFinding } from '../../src/schemas/out-doc.ts';
import type {
  ChangeSize,
  LookBeforeMerging,
  PushResult,
  SensitiveFiles,
} from '../../src/schemas/store.ts';
import { append, BARKEEPER, grantsOf, KINDS, REASON } from '../helpers/barkeeper.ts';
import { storeCliContext } from '../helpers/cli-context.ts';
import { eventBuilders } from '../helpers/events.ts';
import { fakeGitHub } from '../helpers/fake-github.ts';
import { fakeRecipe, fakeRecipes } from '../helpers/fake-recipes.ts';
import {
  blocked,
  done as doneWith,
  fixed as fixedAnswer,
  leftAsPreExisting,
} from '../helpers/follow-on-endings.ts';
import { filedOf } from '../helpers/leftovers.ts';
import { notCovered } from '../helpers/not-covered.ts';
import { pauseCommand } from '../helpers/pause-commands.ts';
import { recordedFile } from '../helpers/step-files.ts';

const url = 'https://github.com/acme/web/pull/12';
const now = new Date('2026-10-26T09:00:00.000Z');
const head = 'a'.repeat(40);
const fixed = 'f'.repeat(40);
const tip = 'c'.repeat(40);
const tasted = 'd'.repeat(40);
const OPEN = 'open';
const taste = { taste: ['correctness', 'acceptance'] };
const recipes = fakeRecipes({
  nip: fakeRecipe({
    steps: ['gauge', 'red', 'implement', 'green', 'taste', OPEN],
    checks: ['red', 'green'],
    groups: taste,
    actions: { [OPEN]: 'openPullRequest' },
    routes: { [OPEN]: { pull_request: 'implement' } },
    pullRequests: [],
  }),
  // Nip with the Maltster's survey ahead of the Gauger.
  surveyed: fakeRecipe({
    steps: ['survey', 'survey-check', 'gauge', 'red', 'implement', 'green', 'taste', OPEN],
    checks: ['survey-check', 'red', 'green'],
    groups: taste,
    actions: { [OPEN]: 'openPullRequest' },
    routes: { 'survey-check': { failed: 'survey' }, [OPEN]: { pull_request: 'implement' } },
    pullRequests: [],
  }),
  // Nip without a test-first label: no Gauger and no red proof.
  skippy: fakeRecipe({
    steps: ['gauge', 'red', 'implement', 'green', 'taste', OPEN],
    checks: ['red', 'green'],
    groups: taste,
    actions: { [OPEN]: 'openPullRequest' },
    routes: { [OPEN]: { pull_request: 'implement' } },
    skips: { gauge: 'recipe.testFirst', red: 'recipe.testFirst' },
    pullRequests: [],
  }),
  // A documentation step between the change and its tasting.
  paged: fakeRecipe({
    steps: ['implement', 'docs', 'taste', OPEN],
    groups: taste,
    actions: { [OPEN]: 'openPullRequest' },
    routes: { [OPEN]: { pull_request: 'implement' } },
    pullRequests: [],
  }),
  // One plan step and no pull request: its plan waits for review.
  planning: fakeRecipe({ steps: ['plan'], pullRequests: [] }),
  // One blocking Taster in a line, whose findings go back to implement once.
  lined: fakeRecipe({
    steps: ['implement', 'taste', OPEN],
    actions: { [OPEN]: 'openPullRequest' },
    routes: { taste: { findings: 'implement' }, [OPEN]: { pull_request: 'implement' } },
    maxRounds: 1,
    pullRequests: [],
  }),
  // One Taster of the security lens.
  lensed: fakeRecipe({
    steps: ['implement', 'taste', OPEN],
    actions: { [OPEN]: 'openPullRequest' },
    routes: { taste: { findings: 'implement' }, [OPEN]: { pull_request: 'implement' } },
    lenses: { taste: ['diff/security'] },
    pullRequests: [],
  }),
  // Two Tasters side by side whose findings go back to implement, none every round.
  parted: fakeRecipe({
    steps: ['implement', 'taste', OPEN],
    groups: taste,
    actions: { [OPEN]: 'openPullRequest' },
    routes: {
      correctness: { findings: 'implement' },
      acceptance: { findings: 'implement' },
      [OPEN]: { pull_request: 'implement' },
    },
    maxRounds: 2,
    pullRequests: [],
  }),
  // A blocking Taster with no round left: its findings make the batch Stuck at once.
  strict: fakeRecipe({
    steps: ['implement', 'taste', OPEN],
    actions: { [OPEN]: 'openPullRequest' },
    routes: { taste: { findings: 'implement' } },
    maxRounds: 0,
    pullRequests: [],
  }),
  // Strict with a step after the Taster, which a person can skip past.
  tidied: fakeRecipe({
    steps: ['implement', 'taste', 'tidy', OPEN],
    actions: { [OPEN]: 'openPullRequest' },
    routes: { taste: { findings: 'implement' } },
    maxRounds: 0,
    pullRequests: [],
  }),
  // A fix round that goes back to a step after the tasting.
  late: fakeRecipe({
    steps: ['implement', 'taste', 'fix', OPEN],
    actions: { [OPEN]: 'openPullRequest' },
    routes: { [OPEN]: { pull_request: 'fix' } },
    pullRequests: [],
  }),
  // Brett's findings go back to the Gauger once; the Taster comes after Brett.
  gauged: fakeRecipe({
    steps: ['gauge', 'red', 'implement', 'mutants', 'taste', OPEN],
    checks: ['red'],
    actions: { [OPEN]: 'openPullRequest' },
    routes: { mutants: { findings: 'gauge' } },
    maxRounds: 1,
    pullRequests: [],
  }),
  // A Brett step after the change, advisory.
  mutated: fakeRecipe({
    steps: ['implement', 'mutants', OPEN],
    actions: { [OPEN]: 'openPullRequest' },
    pullRequests: [],
  }),
  // No Taster at all.
  bare: fakeRecipe({
    steps: ['implement', OPEN],
    actions: { [OPEN]: 'openPullRequest' },
    pullRequests: [],
  }),
});
const redProof = (recipe: string) => (recipe === 'nip' || recipe === 'skippy' ? 'red' : undefined);

/** The lines under Findings of a brief, not those of any other list. */
const findingsOf = (body: string): string[] =>
  body.split('**Findings**\n')[1]?.split('\n\n')[0]?.split('\n') ?? [];

const done: Ending = {
  kind: 'succeeded',
  output: { status: 'done', summary: 'Done', assumptions: [] },
};
const tasting = (findings: TastingFinding[] = [], riskLeft?: string[]): Ending => ({
  kind: 'succeeded',
  // Through JSON, as the event log keeps it: a finding's optional fields are left out.
  output: JSON.parse(
    JSON.stringify({
      status: 'done',
      summary: 'Tasted',
      assumptions: [],
      verdict: findings.some(
        ({ severity, introduced }) =>
          introduced && (severity === 'blocker' || severity === 'major'),
      )
        ? 'changes'
        : 'approve',
      findings,
      ...(riskLeft === undefined ? {} : { riskLeft }),
    }),
  ),
});
const passed = (name: string, link?: string): HeadCheck => ({
  name,
  kind: 'check_run',
  conclusion: 'success',
  ...(link === undefined ? {} : { url: link }),
});
const failed = (name: string): HeadCheck => ({ name, kind: 'check_run', conclusion: 'failure' });
const build = 'https://github.com/acme/web/actions/runs/1';
const redReading: GravityReading = {
  result: 'exited',
  durationMs: 0,
  check: 'test',
  command: 'npm test',
  exitCode: 1,
  tail: '1 failing',
};
const greenReadings: GravityReading[] = [
  {
    result: 'exited',
    durationMs: 0,
    check: 'build',
    command: 'npm run build',
    exitCode: 0,
    tail: '',
  },
  { result: 'skipped', check: 'format' },
];

/**
 * A code host of one pull request, its title `title`, that keeps the comments made on it, the ids
 * of those it hid as outdated and the repository each hide asked in. Its comment ids start at 101,
 * so no id is a brief's number.
 */
const fakeHost = (title = 'Add a --json flag') => {
  const comments: { id: number; body: string; hidden?: boolean }[] = [];
  const hides: number[] = [];
  const asked: string[] = [];
  let made = 100;
  const host: MergeBriefHost = {
    find: async (_repo, _number, marker) => comments.find(({ body }) => body.endsWith(marker)),
    create: async (_repo, _number, body) => {
      made++;
      comments.push({ id: made, body });
      return made;
    },
    title: async () => title,
    hidden: async (repo, id) => {
      asked.push(repo);
      const comment = comments.find((each) => each.id === id);
      if (comment === undefined) return 'gone';
      return comment.hidden === true ? 'hidden' : 'shown';
    },
    hide: async (repo, id) => {
      asked.push(repo);
      const comment = comments.find((each) => each.id === id);
      if (comment === undefined) return 'gone';
      hides.push(id);
      comment.hidden = true;
      return 'hidden';
    },
  };
  return { host, comments, hides, asked };
};

describe('the merge brief (ADR 0225)', () => {
  let store: EventStore;
  let log: CommandLog;

  beforeEach(() => {
    store = openSqliteEventStore(':memory:');
    log = createCommandLog({ store, recipes });
  });
  afterEach(() => store.close());

  const accept = (command: Parameters<CommandLog['issue']>[0]): void => {
    const decision = log.issue(command, now);
    assert.equal(decision.kind, 'accepted', JSON.stringify(decision));
  };
  const ledger = (key: Parameters<typeof effectKey.encode>[0], result: unknown): void =>
    accept({
      kind: 'record',
      event: eventBuilders['effect.applied']({ key: effectKey.encode(key), result }),
    });
  /** The scheduled attempt of `stepId`, started (in a worktree at `commit`) and ended with `ending`. */
  const run = (
    stepId: string,
    ending: Ending = done,
    {
      readings,
      commit,
      mutants,
      unreported,
      files,
    }: {
      files?: StepFiles;
      readings?: GravityReading[];
      commit?: string;
      mutants?: MutantRecord[];
      unreported?: UnreportedTests;
    } = {},
    batchId = 'web-7',
  ): void => {
    const attempts = log.state().batches.get(batchId)?.steps.get(stepId)?.attempts;
    const attempt = Math.max(...(attempts?.keys() ?? []));
    assert.equal(attempts?.get(attempt)?.phase, 'scheduled', `${stepId} is scheduled`);
    const ref = { batchId, stepId, attempt };
    const worktree =
      commit === undefined
        ? {}
        : { worktree: { repo: 'acme/web', path: `/w/${stepId}`, branch: stepId, commit } };
    const recorded = files === undefined ? {} : { files };
    accept({
      kind: 'record',
      event: eventBuilders['step.started']({
        at: '2026-10-15T12:00:00.000Z',
        ...ref,
        ...worktree,
        ...recorded,
      }),
    });
    accept({
      kind: 'finish',
      ...ref,
      ending,
      ...(readings === undefined ? {} : { readings }),
      ...(mutants === undefined ? {} : { mutants }),
      ...(unreported === undefined ? {} : { unreported }),
    });
  };
  /** The action's scheduled attempt: the push of `round` recorded, and the pull request opened. */
  const open = (
    round = 1,
    commit = head,
    sensitive?: SensitiveFiles,
    batchId = 'web-7',
    look?: LookBeforeMerging,
    size?: ChangeSize,
  ): void => {
    const pushed: PushResult = {
      branch: 'foedrum/web-7/acme.web',
      commit,
      from: 'start',
      ...(sensitive === undefined ? {} : { sensitive }),
      ...(look === undefined ? {} : { look }),
      ...(size === undefined ? {} : { size }),
    };
    const attempts = log.state().batches.get(batchId)?.steps.get(OPEN)?.attempts;
    const attempt = Math.max(...(attempts?.keys() ?? []));
    accept({
      kind: 'record',
      event: eventBuilders['step.started']({
        at: '2026-10-15T12:00:00.000Z',
        batchId,
        stepId: OPEN,
        attempt,
      }),
    });
    ledger(pushKey(batchId, round), pushed);
    if (round === 1) ledger(pullRequestKey(batchId), url);
    accept({ kind: 'finish', batchId, stepId: OPEN, attempt, ending: done });
  };
  const order = (recipe: string, batchId = 'web-7', issue = 7): void => {
    accept({ kind: 'order', batchId, order: { issue } });
    accept({ kind: 'route', batchId, recipe, reason: 'label', source: 'label' });
  };
  /** Nip's steps after the Gauger and the red proof, to On tap. */
  const nipFromImplement = (
    round = 1,
    commit = head,
    tastes: { correctness?: Ending; acceptance?: Ending } = {},
    sensitive?: SensitiveFiles,
    look?: LookBeforeMerging,
    size?: ChangeSize,
  ): void => {
    run('implement');
    run('green', done, { readings: greenReadings });
    run('correctness', tastes.correctness ?? tasting(), { commit });
    run('acceptance', tastes.acceptance ?? tasting(), { commit });
    open(round, commit, sensitive, 'web-7', look, size);
  };
  /** A batch of Nip brewed to On tap, its pull request opened on `head`. */
  const nip = (
    tastes: { correctness?: Ending; acceptance?: Ending } = {},
    sensitive?: SensitiveFiles,
    look?: LookBeforeMerging,
    size?: ChangeSize,
  ): void => {
    order('nip');
    run('gauge');
    run('red', done, { readings: [redReading] });
    nipFromImplement(1, head, tastes, sensitive, look, size);
  };
  const finished = (checks: HeadCheck[], on = head, more?: number, batchId = 'web-7'): void =>
    accept({
      kind: 'record',
      event: eventBuilders['pull_request.checks_finished']({
        batchId,
        pullRequest: url,
        head: on,
        checks,
        ...(more === undefined ? {} : { more }),
      }),
    });
  const pending = (on = head, batchId = 'web-7'): void =>
    accept({
      kind: 'record',
      event: eventBuilders['pull_request.checks_pending']({
        batchId,
        pullRequest: url,
        head: on,
        since: now.toISOString(),
      }),
    });
  const baseChecked = (found: {
    head?: string;
    conflicts?: string[];
    failed?: GravityReading;
    unchecked?: string;
    branchMoved?: string;
  }): void =>
    accept({
      kind: 'record',
      event: eventBuilders['pull_request.base_checked']({
        batchId: 'web-7',
        pullRequest: url,
        branch: 'main',
        tip,
        ...found,
      }),
    });
  const batch = (batchId = 'web-7') => {
    const found = log.state().batches.get(batchId);
    assert.ok(found);
    return found;
  };
  const effectsOf = (host: MergeBriefHost, login?: string): DriverEffects =>
    mergeBriefEffects({ host, recipes, redProof, ...(login === undefined ? {} : { login }) });
  /** What a driver does with each due brief: found, else posted; then recorded in the ledger. */
  const post = async (effects: DriverEffects, batchId = 'web-7'): Promise<string[]> => {
    const keys = effects.due(log.state(), batchId);
    for (const key of keys) {
      const encoded = effectKey.encode(key);
      const found = await effects.target.find(encoded);
      const result = found === undefined ? await effects.target.apply(encoded) : found.result;
      accept({
        kind: 'record',
        event: eventBuilders['effect.applied']({ key: encoded, result }),
      });
    }
    return keys.map(({ effect }) => effect);
  };
  /** The one brief posted now, by its text, as a driver whose gh login is `login` writes it. */
  const brief = async (login?: string): Promise<string> => {
    const { host, comments } = fakeHost();
    assert.deepStrictEqual(await post(effectsOf(host, login)), ['brief.1']);
    const [comment] = comments;
    assert.ok(comment);
    return comment.body;
  };

  describe('the files the steps ran with', () => {
    const commitBrewery = '2'.repeat(40);
    const commitDefault = '3'.repeat(40);
    const commitProject = '4'.repeat(40);
    const recipe = recordedFile({
      name: 'nip',
      path: 'recipes/nip.jsonc',
      commit: commitBrewery,
      repo: 'acme/brewery',
    });
    const brewmaster = recordedFile({
      origin: 'default',
      name: 'brewmaster',
      path: 'defaults/brewers/brewmaster.md',
      commit: commitDefault,
      repo: 'acme/foedrum',
    });
    const taster = recordedFile({
      name: 'taster',
      path: 'brewers/taster.md',
      commit: commitBrewery,
      repo: 'acme/brewery',
    });
    const projectFile = (name: string, fields: Parameters<typeof recordedFile>[0] = {}) =>
      recordedFile({
        origin: 'project',
        name,
        path: `.foedrum/lenses/${name}.md`,
        commit: commitProject,
        repo: 'acme/web',
        ...fields,
      });
    const implemented: StepFiles = { recipe, brewer: brewmaster, lenses: [] };
    const correctness = recordedFile({
      origin: 'default',
      name: 'diff/correctness',
      path: 'defaults/lenses/diff/correctness.md',
      commit: commitDefault,
      repo: 'acme/foedrum',
    });
    const link = (name: string, commit = commitProject) =>
      `[project/${name}](<https://github.com/acme/web/blob/${commit}/.foedrum/lenses/${name}.md>)`;

    /** The brief of a batch of Nip whose implement and correctness steps ran with these files. */
    const briefWith = (implement: StepFiles, tasted: StepFiles): Promise<string> => {
      order('nip');
      run('gauge');
      run('red', done, { readings: [redReading] });
      run('implement', done, { files: implement });
      run('green', done, { readings: greenReadings });
      run('correctness', tasting(), { commit: head, files: tasted });
      run('acceptance', tasting(), { commit: head });
      open();
      finished([passed('ci/lint')]);
      return brief();
    };

    it('names the recipe, and each brewer and lens used, with their origin, and links a project’s file', async () => {
      const body = await briefWith(implemented, {
        recipe,
        brewer: taster,
        lenses: [projectFile('diff/yeast'), correctness],
      });

      for (const named of [
        'brewery/nip',
        'default/brewmaster',
        'brewery/taster',
        'default/diff/correctness',
        link('diff/yeast'),
      ]) {
        assert.ok(body.includes(named), `no ${named} in:\n${body}`);
      }
    });

    it('names a Brewery’s file and a default with no link and no path of the Brewery', async () => {
      const body = await briefWith(implemented, {
        recipe,
        brewer: taster,
        lenses: [correctness],
      });

      assert.match(body, /brewery\/nip/);
      assert.match(body, /default\/brewmaster/);
      assert.doesNotMatch(body, /(?:brewery|default)\/[\w./-]+\]\(/);
      assert.doesNotMatch(body, /acme\/brewery|acme\/foedrum|recipes\/nip|brewers\/|defaults\//);
    });

    it('links each version of a project’s file that changed between two steps', async () => {
      const later = '5'.repeat(40);

      const body = await briefWith(
        { ...implemented, lenses: [projectFile('diff/yeast')] },
        { recipe, brewer: taster, lenses: [projectFile('diff/yeast', { commit: later })] },
      );

      assert.ok(body.includes(link('diff/yeast')), body);
      assert.ok(body.includes(link('diff/yeast', later)), body);
    });

    it('links each version of a project’s recipe that changed between two steps', async () => {
      const later = '5'.repeat(40);
      const own = (commit: string) =>
        projectFile('nip', { path: '.foedrum/recipes/nip.jsonc', commit });

      const body = await briefWith(
        { ...implemented, recipe: own(commitProject) },
        { recipe: own(later), brewer: taster, lenses: [] },
      );

      for (const commit of [commitProject, later]) {
        const version = `[project/nip](<https://github.com/acme/web/blob/${commit}/.foedrum/recipes/nip.jsonc>)`;
        assert.ok(body.includes(version), `no ${version} in:\n${body}`);
      }
    });

    it('links a file name with a space, brackets, a # and a line break to that file only in the brief, its name on one line', async () => {
      const name = 'a [b]? #x\ny';

      const body = await briefWith(implemented, {
        recipe,
        brewer: taster,
        lenses: [projectFile(`diff/${name}`)],
      });

      const found =
        /\[(?:\\.|[^\]\\\n])*project\/diff\/a (?:\\.|[^\]\\\n])*\]\(<([^<>\n]*)>\)/.exec(body);
      assert.ok(found, `no link of the lens on one line in:\n${body}`);
      const url = new URL(found[1] ?? '');
      assert.deepStrictEqual([url.host, url.search, url.hash], ['github.com', '', '']);
      assert.equal(
        decodeURIComponent(url.pathname),
        `/acme/web/blob/${commitProject}/.foedrum/lenses/diff/${name}.md`,
      );
    });

    it('names a project’s file with no link when no GitHub repository has its commit', async () => {
      const { repo: _, ...local } = projectFile('diff/yeast');

      const body = await briefWith(implemented, { recipe, brewer: taster, lenses: [local] });

      assert.match(body, /project\/diff\/yeast/);
      assert.doesNotMatch(body, /project\/diff\/yeast\]\(|\/blob\//);
    });

    it('leaves out of the brief a file name that looks like a secret', async () => {
      // Built at run time, so no scanner takes this file for one that holds a token.
      const secret = ['ghp', 'A1b2'.repeat(9)].join('_');

      const body = await briefWith(implemented, {
        recipe,
        brewer: taster,
        lenses: [projectFile(`diff/${secret}`), projectFile('diff/yeast')],
      });

      assert.ok(body.includes(link('diff/yeast')), body);
      assert.doesNotMatch(body, /A1b2/);
    });
  });

  describe('when it is posted', () => {
    it('posts one brief once every check on the pushed head passed, and never again for it', async () => {
      nip();
      const { host, comments } = fakeHost();
      const effects = effectsOf(host);
      assert.deepStrictEqual(await post(effects), []);
      finished([passed('ci/build', build), passed('ci/lint')]);
      assert.deepStrictEqual(await post(effects), ['brief.1']);
      assert.deepStrictEqual(await post(effects), []);
      assert.equal(comments.length, 1);
      const [comment] = comments;
      assert.ok(comment);
      const marker = effectMarker(effectKey.encode({ batchId: 'web-7', effect: 'brief.1' }));
      const digest = readyOf(log.state(), batch())?.digest;
      assert.ok(
        comment.body.endsWith(`\n\n<!-- foedrum:brief ${url} ${head} ${digest} -->\n${marker}`),
      );
      assert.ok(comment.body.startsWith('### Merge? Add a --json flag @ `aaaaaaaa`\n'));
      assert.match(comment.body, /\*\*Ready to merge\.\*\*/);
      assert.match(comment.body, /waits for whoever merges/);
      assert.deepStrictEqual(
        log.state().effects.get(effectKey.encode({ batchId: 'web-7', effect: 'brief.1' })),
        {
          comment: 101,
          pullRequest: url,
          head,
          digest: readyOf(log.state(), batch())?.digest,
        },
      );
    });

    it('posts nothing while a check runs or failed, or on a head the batch did not push', async () => {
      nip();
      const effects = effectsOf(fakeHost().host);
      pending();
      assert.deepStrictEqual(await post(effects), []);
      finished([failed('ci/test'), passed('ci/build')]);
      assert.deepStrictEqual(await post(effects), []);
      // A person pushed: GitHub's head is not the batch's push.
      finished([passed('ci/build')], fixed);
      assert.deepStrictEqual(await post(effects), []);
      assert.equal(readyOf(log.state(), batch()), undefined);
    });

    it('posts nothing once the pull request ended', async () => {
      nip();
      finished([passed('ci/build')]);
      accept({
        kind: 'record',
        event: eventBuilders['pull_request.ended']({
          batchId: 'web-7',
          pullRequest: url,
          state: 'merged',
        }),
      });
      assert.deepStrictEqual(await post(effectsOf(fakeHost().host)), []);
    });

    it('posts nothing while its base check found a conflict or a failing check on the merged tree', async () => {
      nip();
      finished([passed('ci/build')]);
      baseChecked({ conflicts: ['src/a.ts'] });
      assert.deepStrictEqual(await post(effectsOf(fakeHost().host)), []);
      baseChecked({ failed: { ...redReading, check: 'test' } });
      assert.deepStrictEqual(await post(effectsOf(fakeHost().host)), []);
      // Clean again: ready.
      baseChecked({});
      assert.deepStrictEqual(await post(effectsOf(fakeHost().host)), ['brief.1']);
    });

    it('posts nothing while the batch brews a fix of its pull request', async () => {
      nip();
      finished([failed('ci/test')]);
      accept({
        kind: 'fix_pull_request',
        batchId: 'web-7',
        pullRequest: url,
        head,
        cause: { kind: 'checks' },
      });
      // No pass records the checks of a batch that brews: it is not On tap.
      assert.equal(batch().lane.kind, 'brewing');
      assert.equal(readyOf(log.state(), batch()), undefined);
      assert.deepStrictEqual(await post(effectsOf(fakeHost().host)), []);
    });

    it('posts a head with no checks only once its record finished, and says none ran', async () => {
      nip();
      pending();
      assert.deepStrictEqual(await post(effectsOf(fakeHost().host)), []);
      finished([]);
      const body = await brief();
      assert.match(body, /No check ran on this head\./);
    });

    it('posts once a re-run turned a failure green', async () => {
      nip();
      finished([failed('ci/test')]);
      assert.deepStrictEqual(await post(effectsOf(fakeHost().host)), []);
      finished([passed('ci/test'), passed('ci/lint')]);
      assert.match(await brief(), /- All 2 checks passed on `aaaaaaaa`\./);
    });

    it('posts nothing again when the same record goes pending and finishes the same', async () => {
      nip();
      const effects = effectsOf(fakeHost().host);
      finished([passed('ci/build'), passed('ci/lint')]);
      assert.deepStrictEqual(await post(effects), ['brief.1']);
      pending();
      assert.deepStrictEqual(await post(effects), []);
      finished([passed('ci/lint'), passed('ci/build')]);
      assert.deepStrictEqual(await post(effects), []);
      // A check that registered late changes the record: it is ready again with other evidence.
      pending();
      finished([passed('ci/lint'), passed('ci/build'), passed('ci/late')]);
      assert.deepStrictEqual(await post(effects), ['brief.2']);
    });

    it("posts the next brief for a fix round's ready head, and says what changed", async () => {
      nip();
      const { host, comments } = fakeHost();
      const effects = effectsOf(host);
      finished([failed('ci/test')]);
      accept({
        kind: 'fix_pull_request',
        batchId: 'web-7',
        pullRequest: url,
        head,
        cause: { kind: 'checks' },
      });
      nipFromImplement(2, fixed);
      finished([passed('ci/test')], fixed);
      assert.deepStrictEqual(await post(effects), ['brief.1']);
      const body = comments[0]?.body ?? '';
      assert.ok(body.startsWith('### Merge? Add a --json flag @ `ffffffff`\n'));
      assert.match(body, /Round 2: the checks failed on `aaaaaaaa`, and it pushed `ffffffff`\./);
      // The first head was never ready: the round's brief is the first.
      assert.equal(comments.length, 1);
    });

    it("says a review round's reviews asked for changes, not that its checks failed (ADR 0382)", async () => {
      nip();
      const { host, comments } = fakeHost();
      const effects = effectsOf(host);
      finished([passed('ci/test')]);
      const review = { id: 81, by: 'ann', body: 'Name the flag.', comments: [] };
      accept({
        kind: 'record',
        event: eventBuilders['pull_request.reviews_read']({
          batchId: 'web-7',
          pullRequest: url,
          reviews: [review],
        }),
      });
      accept({
        kind: 'fix_pull_request',
        batchId: 'web-7',
        pullRequest: url,
        head,
        cause: { kind: 'review', reviews: [81] },
      });
      nipFromImplement(2, fixed);
      finished([passed('ci/test')], fixed);
      await post(effects);
      const body = comments.at(-1)?.body ?? '';
      assert.match(
        body,
        /Round 2: review 81 asked for changes on `aaaaaaaa`, and it pushed `ffffffff`\./,
      );
      assert.doesNotMatch(body, /Round 2: the checks failed/);
    });

    it("posts for a fixed head once its old head's merged tree failed, and says so (ADR 0226)", async () => {
      nip();
      const { host, comments } = fakeHost();
      const effects = effectsOf(host);
      finished([passed('ci/build')]);
      baseChecked({ head, failed: { ...redReading, check: 'test' } });
      assert.deepStrictEqual(await post(effects), []);
      accept({
        kind: 'fix_pull_request',
        batchId: 'web-7',
        pullRequest: url,
        head,
        cause: { kind: 'merged_check', tip },
      });
      nipFromImplement(2, fixed);
      finished([passed('ci/build')], fixed);
      assert.deepStrictEqual(await post(effects), ['brief.1']);
      const body = comments[0]?.body ?? '';
      assert.match(
        body,
        /Round 2: the checks failed on the merged tree of `aaaaaaaa` with `main` at `cccccccc`, and it pushed `ffffffff`\./,
      );
      assert.match(body, /- Not checked against its base since it was pushed\./);
    });

    it('posts a brief for each head that was ready', async () => {
      nip();
      const effects = effectsOf(fakeHost().host);
      finished([passed('ci/test')]);
      assert.deepStrictEqual(await post(effects), ['brief.1']);
      // A late check fails it, and the fix round's head is ready.
      pending();
      finished([passed('ci/test'), failed('ci/late')]);
      accept({
        kind: 'fix_pull_request',
        batchId: 'web-7',
        pullRequest: url,
        head,
        cause: { kind: 'checks' },
      });
      nipFromImplement(2, fixed);
      finished([passed('ci/test'), passed('ci/late')], fixed);
      assert.deepStrictEqual(await post(effects), ['brief.1.hidden', 'brief.2']);
    });

    it('posts while its order is paused: a brief runs nothing', async () => {
      nip();
      accept({ kind: 'pause', by: 'ann', via: 'terminal' });
      finished([passed('ci/build')]);
      assert.deepStrictEqual(await post(effectsOf(fakeHost().host)), ['brief.1']);
    });

    it('posts when a person skipped a blocking Taster blocked by its findings, and lists it as left open', async () => {
      order('strict');
      run('implement');
      run('taste', {
        kind: 'blocked',
        blockerKind: 'findings',
        summary: 'A change is asked',
        findings: [
          {
            severity: 'major',
            why: 'Breaks the flag',
            introduced: true,
            confidence: 0.9,
            file: 'src/a.ts',
          },
        ],
      });
      assert.equal(batch().lane.kind, 'stuck');
      accept({ kind: 'skip', batchId: 'web-7', by: 'ann', via: 'terminal' });
      open();
      finished([passed('ci/build')]);
      assert.match(
        await brief(),
        /`taste`: left open by a skip: its attempt 1 was blocked by its findings/,
      );
    });

    it("lists Brett's finding as left open when a person skipped the Gauger round it sent, which went on to the Taster", async () => {
      order('gauged');
      run('gauge', done, { commit: head });
      run('red', done, { readings: [redReading] });
      run('implement', done, { commit: tip });
      run(
        'mutants',
        {
          kind: 'blocked',
          blockerKind: 'findings',
          summary: 'A mutant survives',
          findings: [
            { severity: 'major', why: 'The mutant is alive', introduced: true, file: 'src/a.ts' },
          ],
        },
        { commit: tip },
      );
      // The Gauger's round that Brett's findings sent starts at the Gauger's own latest success, and
      // its blocked end carries no tip, as the driver records it: no step succeeded after Brett's.
      run(
        'gauge',
        { kind: 'blocked', blockerKind: 'findings', summary: 'The mutant is equivalent' },
        { commit: head },
      );
      assert.equal(batch().lane.kind, 'stuck');
      accept({ kind: 'skip', batchId: 'web-7', by: 'ann', via: 'terminal' });
      // The batch goes on after Brett, whose round sent it: no red proof runs on the unchanged tree.
      assert.equal(batch().steps.get('taste')?.attempts.get(1)?.phase, 'scheduled');
      assert.equal(batch().steps.get('red')?.attempts.size, 1);
      run('taste');
      open();
      finished([passed('ci/build')]);
      const body = await brief();
      assert.match(
        body,
        /- `mutants`: left open by a skip: its attempt 1 was blocked by its findings/,
      );
      assert.match(
        body,
        /- `mutants`: left open by a skip: major in src\/a\.ts: The mutant is alive/,
      );
    });
  });

  describe('what it says', () => {
    it('says nothing changed since it opened when no round sent it back', async () => {
      nip();
      finished([passed('ci/build')]);
      assert.match(await brief(), /\*\*What changed since it opened\*\*\n- Nothing\./);
    });

    it('says all the checks passed on its head in one line, the ones it lists and the ones it counts (#1200)', async () => {
      nip();
      finished([passed('ci/build', build), passed('ci/lint')], head, 3);
      const body = await brief();
      assert.match(body, /\*\*Evidence on `aaaaaaaa`\*\*\n- All 5 checks passed on `aaaaaaaa`\.\n/);
    });

    it('lists no check by name or link: GitHub shows them (#1200)', async () => {
      nip();
      finished([passed('ci/build', build), passed('ci/lint')], head, 3);
      const body = await brief();
      assert.match(body, /- All 5 checks passed on `aaaaaaaa`\./);
      assert.doesNotMatch(body, /ci\/build|ci\/lint|\(success\)|and 3 more checks/);
      assert.ok(!body.includes(build), body);
    });

    it('still names the head it holds for, in its title and above its evidence (ADR 0350, regression test)', async () => {
      nip();
      finished([passed('ci/build'), passed('ci/lint')]);
      const body = await brief();
      assert.match(body, /^### Merge\? .* @ `aaaaaaaa`\n/);
      assert.match(body, /\*\*Evidence on `aaaaaaaa`\*\*\n/);
      assert.match(body, /Every check on `aaaaaaaa` finished and passed/);
    });

    it('says one check in one line too (#1200)', async () => {
      nip();
      finished([passed('ci/build')]);
      assert.match(await brief(), /^- (?:\w+ )?1 check passed on `aaaaaaaa`\.$/m);
    });

    it('says how it merges with its base, a merged tree not checked included', async () => {
      nip();
      finished([passed('ci/build')]);
      assert.match(await brief(), /- Not checked against its base since it was pushed\./);
      store.close();
      store = openSqliteEventStore(':memory:');
      log = createCommandLog({ store, recipes });
      nip();
      finished([passed('ci/build')]);
      baseChecked({ unchecked: 'the setup "npm ci" is no longer named' });
      assert.match(
        await brief(),
        /- Not checked on the merged tree with `main` at `cccccccc`: the setup "npm ci" is no longer named\./,
      );
    });

    it('says a clean base check of the head it briefs merged cleanly (ADR 0226)', async () => {
      nip();
      finished([passed('ci/build')]);
      baseChecked({ head });
      assert.match(await brief(), /- Merged cleanly with `main` at `cccccccc`\./);
    });

    it('says a clean base check is the latest, which names no head, not a check of this head', async () => {
      nip();
      finished([passed('ci/build')]);
      baseChecked({});
      assert.match(
        await brief(),
        /- The latest check against its base, which names no head, merged cleanly with `main` at `cccccccc`\./,
      );
    });

    it('says the red proof read the new tests fail, and the checks a check step read and skipped', async () => {
      nip();
      finished([passed('ci/build')]);
      const body = await brief();
      assert.match(
        body,
        /- Red proof `red`: the check "test" failed with exit code 1, as the new tests should before the change\./,
      );
      assert.match(
        body,
        /- `green` passed: the check "build" \(npm run build\)\. Not run: the check "format", which the repository does not have\./,
      );
    });

    it("the merge brief's red line keeps the check's result when its command is long", async () => {
      order('nip');
      run('gauge');
      const command = `node --test ${'--test-reporter=tap --test-reporter-destination=report.tap '.repeat(4)}`;
      const failing = { tests: ['welcomes a visitor in French'], more: 3 };
      run('red', done, { readings: [{ ...redReading, command, tail: '', failing }] });
      nipFromImplement();
      finished([passed('ci/build')]);
      assert.match(
        await brief(),
        /- Red proof `red`: the check "test" failed with exit code 1, 4 tests failing: welcomes a visitor in French, …, as the new tests should before the change\./,
      );
    });

    it('the count of failing tests survives a cut line', async () => {
      order('nip');
      run('gauge');
      const tests = [1, 2, 3, 4, 5].map(
        (n) => `welcomes visitor ${n} in French with the greet library`,
      );
      run('red', done, { readings: [{ ...redReading, tail: '', failing: { tests, more: 0 } }] });
      nipFromImplement();
      finished([passed('ci/build')]);
      const body = await brief();
      assert.match(
        body,
        /- Red proof `red`: the check "test" failed with exit code 1, 5 tests failing: welcomes visitor 1 in French with the greet library, /,
      );
      // The line is cut within 200 characters: the last names do not fit, the count does.
      assert.doesNotMatch(body, /visitor 5/);
    });

    it("the merge brief escapes a failing test's name that holds a mention and HTML", async () => {
      order('nip');
      run('gauge');
      const failing = { tests: ['greets @someone with <img src=x>'], more: 0 };
      run('red', done, { readings: [{ ...redReading, tail: '', failing }] });
      nipFromImplement();
      finished([passed('ci/build')]);
      const body = await brief();
      assert.match(
        body,
        /failed with exit code 1, 1 test failing: greets &#64;someone with &lt;img src=x&gt;,/,
      );
      assert.doesNotMatch(body, /@someone|<img/);
    });

    it('says each step that did not run, and why', async () => {
      order('skippy');
      nipFromImplement();
      finished([passed('ci/build')]);
      const body = await brief();
      assert.match(body, /- Red proof `red`: not run: its when "recipe\.testFirst" was false\./);
      assert.match(body, /- `gauge`: not run: its when "recipe\.testFirst" was false\./);
    });

    it('shows the recorded reason of a skipped docs step in the merge brief', async () => {
      order('paged');
      run('implement');
      accept({
        kind: 'record',
        event: eventBuilders['step.skipped']({
          batchId: 'web-7',
          stepId: 'docs',
          when: 'no docs part',
          note: 'the batch claimed a pull request, so no docs part is confirmed',
        }),
      });
      run('docs');
      run('correctness', tasting(), { commit: head });
      run('acceptance', tasting(), { commit: head });
      open();
      finished([passed('ci/build')]);
      const body = await brief();
      assert.match(body, /^- `docs`: .*the batch claimed a pull request/m);
    });

    it("the merge brief escapes a skipped step's recorded reason that holds a mention and HTML", async () => {
      order('paged');
      run('implement');
      accept({
        kind: 'record',
        event: eventBuilders['step.skipped']({
          batchId: 'web-7',
          stepId: 'docs',
          when: 'no docs part',
          note: 'the map of @someone names <img src=x>',
        }),
      });
      run('docs');
      run('correctness', tasting(), { commit: head });
      run('acceptance', tasting(), { commit: head });
      open();
      finished([passed('ci/build')]);
      const body = await brief();
      assert.match(body, /^- `docs`: not run: the map of &#64;someone names &lt;img src=x&gt;\.$/m);
      assert.doesNotMatch(body, /@someone|<img/);
    });

    /**
     * Order 3 planned with the entry `web`, with `off` added to it, and approved; web-7 brews it
     * with skippy, which skips the Gauger and the red proof.
     */
    const subOrder = (off: Record<string, unknown>): void => {
      const entry = {
        id: 'web',
        title: 'Reword the page',
        repo: 'acme/web',
        size: { lines: 20, mechanism: 'one text' },
        doneWhen: ['the page reads as asked'],
        touches: [{ path: 'src/page.ts' }],
        dependencies: [],
        recipe: 'skippy',
        why: 'one repository',
        ...off,
        ready: true,
      };
      order('planning', '3-1', 3);
      const plan = { status: 'done', summary: 'A plan', assumptions: [], subOrders: [entry] };
      run('plan', { kind: 'succeeded', output: plan }, {}, '3-1');
      accept({ kind: 'approve', batchId: '3-1', by: 'grace', via: 'terminal' });
      accept({
        kind: 'order',
        batchId: 'web-7',
        order: { issue: 7 },
        parentBatchId: '3-1',
        plan: { batchId: '3-1', stepId: 'plan', attempt: 1, entry: 'web' },
      });
      accept({
        kind: 'route',
        batchId: 'web-7',
        recipe: 'skippy',
        reason: 'label',
        source: 'label',
      });
    };

    it("the merge brief names the skipped steps and the plan's reason (ADR 0371)", async () => {
      subOrder({ testFirst: false, testFirstOff: 'it only rewords the page' });
      nipFromImplement();
      finished([passed('ci/build')]);
      const body = await brief();
      const why = 'not run: test-first is off in the approved plan: it only rewords the page.';
      assert.ok(body.split('\n').includes(`- Red proof \`red\`: ${why}`), body);
      assert.ok(body.split('\n').includes(`- \`gauge\`: ${why}`), body);
    });

    it("says why a sub-order's steps did not run by their when, when its plan kept test-first on: regression test", async () => {
      subOrder({});
      nipFromImplement();
      finished([passed('ci/build')]);
      const body = await brief();
      const why = 'not run: its when "recipe.testFirst" was false.';
      assert.ok(body.split('\n').includes(`- Red proof \`red\`: ${why}`), body);
      assert.ok(body.split('\n').includes(`- \`gauge\`: ${why}`), body);
    });

    it('says the recipe has no red proof', async () => {
      order('late');
      run('implement');
      run('taste', tasting(), { commit: head });
      run('fix');
      open();
      finished([passed('ci/build')]);
      assert.match(await brief(), /- Red proof: none in the recipe\./);
    });

    it('says where the Taster that tasted last tasted, the first in the recipe, when the group ran in part: regression test', async () => {
      order('parted');
      run('implement');
      const asked = {
        severity: 'major',
        why: 'Misses a case',
        introduced: true,
        confidence: 0.9,
      } as const;
      run(
        'correctness',
        { kind: 'blocked', blockerKind: 'findings', summary: 'x', findings: [asked] },
        { commit: tasted },
      );
      run('acceptance', tasting(), { commit: tasted });
      run('implement');
      run('correctness', tasting(), { commit: head });
      open();
      finished([passed('ci/build')]);
      assert.match(await brief(), /- Tasted at `aaaaaaaa`, this head\./);
    });

    it('says where the Taster that tasted last tasted, when the group ran in part (ADR 0357)', async () => {
      order('parted');
      run('implement');
      run('correctness', tasting(), { commit: tasted });
      const asked = {
        severity: 'major',
        why: 'Misses an item',
        introduced: true,
        confidence: 0.9,
      } as const;
      run(
        'acceptance',
        { kind: 'blocked', blockerKind: 'findings', summary: 'x', findings: [asked] },
        { commit: tasted },
      );
      run('implement');
      run('acceptance', tasting(), { commit: head });
      open();
      finished([passed('ci/build')]);
      assert.match(await brief(), /- Tasted at `aaaaaaaa`, this head\./);
    });

    it('says where the last Taster tasted, and the fix rounds since', async () => {
      nip();
      finished([passed('ci/build')]);
      assert.match(await brief(), /- Tasted at `aaaaaaaa`, this head\./);
      store.close();
      store = openSqliteEventStore(':memory:');
      log = createCommandLog({ store, recipes });
      order('late');
      run('implement');
      run('taste', tasting(), { commit: tasted });
      run('fix');
      open();
      finished([failed('ci/test')]);
      accept({
        kind: 'fix_pull_request',
        batchId: 'web-7',
        pullRequest: url,
        head,
        cause: { kind: 'checks' },
      });
      run('fix');
      open(2, fixed);
      finished([passed('ci/test')], fixed);
      assert.match(await brief(), /- Tasted at `dddddddd`; 1 fix round since\./);
    });

    /** The brief of Nip's batch whose push recorded `look` and `sensitive`. */
    const looked = async (look?: LookBeforeMerging, sensitive?: SensitiveFiles) => {
      nip({}, sensitive, look);
      finished([passed('ci/build')]);
      return await brief();
    };
    /** The look-before-merging line, right under the verdict. */
    const lookAt = (body: string): string | undefined =>
      /\*\*Ready to merge\.\*\*[^\n]*\n\n(\*\*Look at before merging:\*\*[^\n]*)\n/.exec(body)?.[1];

    it('the merge brief names a dependency the change adds or changes', async () => {
      const body = await looked({
        dependencies: {
          count: 4,
          changes: [
            {
              manifest: 'package.json',
              kind: 'changed',
              name: 'zod',
              from: '3.23.0',
              to: '3.24.0',
            },
            { manifest: 'package.json', kind: 'added', name: 'undici', to: '6.0.0' },
            { manifest: 'old/package.json', kind: 'removed', name: 'lib', from: 'lib' },
            { manifest: 'App/App.csproj', kind: 'unread', at: tasted, why: 'not XML' },
          ],
        },
      });
      assert.equal(
        lookAt(body),
        '**Look at before merging:** a dependency changed: package.json (zod 3.23.0 → 3.24.0, new: undici 6.0.0), old/package.json (removed: lib lib), App/App.csproj (not read at `dddddddd`: not XML).',
      );
    });

    it('the merge brief names a changed lock file', async () => {
      const body = await looked({ locks: { count: 1, files: ['package-lock.json'] } });
      assert.equal(
        lookAt(body),
        '**Look at before merging:** a lock file changed: package-lock.json.',
      );
    });

    it('the merge brief names a changed CI workflow file', async () => {
      const files = Array.from({ length: 12 }, (_, n) => `.github/workflows/w${n}.yml`);
      const body = await looked({ ci: { count: 14, files } });
      assert.equal(
        lookAt(body),
        `**Look at before merging:** a CI file changed: ${files.slice(0, 10).join(', ')} and 4 more.`,
      );
    });

    it('the merge brief names a changed file in a migrations folder', async () => {
      const body = await looked({ migrations: { count: 1, files: ['db/migrations/0003.sql'] } });
      assert.equal(
        lookAt(body),
        '**Look at before merging:** a migration changed: db/migrations/0003.sql.',
      );
    });

    it('the merge brief names the sensitive files in the look-before-merging line', async () => {
      const body = await looked(
        { ci: { count: 1, files: ['.github/workflows/ci.yml'] } },
        { count: 3, files: ['.github/workflows/ci.yml', 'src/auth/login.ts', 'src/auth/<b>.ts'] },
      );
      // A file another kind names is not named again, and the Evidence no longer lists them.
      assert.equal(
        lookAt(body),
        '**Look at before merging:** a CI file changed: .github/workflows/ci.yml; sensitive paths: src/auth/login.ts, src/auth/&lt;b&gt;.ts.',
      );
      assert.doesNotMatch(body, /Touches sensitive paths/);
    });

    it('names a sensitive file another kind records but leaves past its first ten (review of #1015)', async () => {
      const ci = Array.from({ length: 12 }, (_, n) => `.github/workflows/w${n}.yml`);
      const added = (manifest: string, n: number) =>
        ({ manifest, kind: 'added', name: `p${n}`, to: '1.0.0' }) as const;
      const changes = [
        ...Array.from({ length: 10 }, (_, n) => added('package.json', n)),
        added('svc/package.json', 10),
      ];
      const body = await looked(
        { dependencies: { count: 11, changes }, ci: { count: 12, files: ci } },
        { count: 3, files: ['.github/workflows/w11.yml', 'svc/package.json', 'package.json'] },
      );
      // Only what the line names counts as named: the other two stay sensitive paths.
      assert.match(
        lookAt(body) ?? '',
        /; sensitive paths: \.github\/workflows\/w11\.yml, svc\/package\.json\.$/,
      );
    });

    it('names the manifests not read when no dependency change is recorded (review of #1015)', async () => {
      const body = await looked({ dependencies: { count: 0, changes: [], left: 2 } });
      assert.equal(lookAt(body), '**Look at before merging:** 2 changed manifests not read.');
    });

    it('counts the dependency changes past the first ten and the manifests not read: regression test', async () => {
      const changes = Array.from({ length: 12 }, (_, n) => ({
        manifest: 'package.json',
        kind: 'added' as const,
        name: `p${n}`,
        to: '1.0.0',
      }));
      const body = await looked({ dependencies: { count: 15, changes, left: 2 } });
      assert.match(
        lookAt(body) ?? '',
        /new: p9 1\.0\.0\) and 5 more, and 2 more manifests not read\.$/,
      );
      assert.doesNotMatch(lookAt(body) ?? '', /p10/);
    });

    it('leaves out the sensitive files the line names for another kind, and counts those it did not record: regression test', async () => {
      const dependencies = {
        count: 1,
        changes: [{ manifest: 'package.json', kind: 'added' as const, name: 'zod', to: '4.0.0' }],
      };
      const all = await looked({ dependencies }, { count: 1, files: ['package.json'] });
      assert.equal(
        lookAt(all),
        '**Look at before merging:** a dependency changed: package.json (new: zod 4.0.0).',
      );
      store.close();
      store = openSqliteEventStore(':memory:');
      log = createCommandLog({ store, recipes });
      const more = await looked({ dependencies }, { count: 3, files: ['package.json'] });
      assert.match(lookAt(more) ?? '', /; sensitive paths: 2 more files\.$/);
    });

    it('the merge brief has no look-before-merging line when nothing matches: regression test', async () => {
      const body = await looked();
      assert.match(body, /\*\*Ready to merge\.\*\*[^\n]*\n\n\*\*What changed since it opened\*\*/);
      assert.doesNotMatch(body, /Look at before merging|sensitive paths/i);
    });

    /** A size of seven files, the largest first. */
    const size: ChangeSize = {
      lines: 312,
      files: 7,
      largest: [
        { path: 'src/big.ts', lines: 150 },
        { path: 'src/mid.ts', lines: 80 },
        { path: 'src/small.ts', lines: 2 },
      ],
    };
    /** A minor finding at `file`, which leaves the Taster approving. */
    const minorAt = (file: string): TastingFinding => ({
      severity: 'minor',
      why: 'Naming',
      introduced: true,
      confidence: 0.9,
      file,
    });

    it('the merge brief names the files to read first and the review effort, right after the look-before-merging line (ADR 0422)', async () => {
      nip({}, undefined, { locks: { count: 1, files: ['package-lock.json'] } }, size);
      finished([passed('ci/build')]);
      const body = await brief();
      assert.match(
        body,
        /\*\*Look at before merging:\*\* a lock file changed: package-lock\.json\.\n\n\*\*Read first:\*\* src\/big\.ts, src\/mid\.ts, src\/small\.ts · effort 3 of 5 \(312 changed lines in 7 files\)\.\n\n\*\*What changed since it opened\*\*/,
      );
    });

    it('the read-first line sits right under the verdict when there is no look-before-merging line (ADR 0422)', async () => {
      nip({}, undefined, undefined, size);
      finished([passed('ci/build')]);
      assert.match(
        await brief(),
        /\*\*Ready to merge\.\*\*[^\n]*\n\n\*\*Read first:\*\* src\/big\.ts[^\n]*\n\n\*\*What changed since it opened\*\*/,
      );
    });

    it("the read-first line names first the files the Tasters' findings point at most (ADR 0422)", async () => {
      nip(
        {
          correctness: tasting([minorAt('src/small.ts'), minorAt('src/mid.ts')]),
          acceptance: tasting([minorAt('src/small.ts'), minorAt('src/elsewhere.ts')]),
        },
        undefined,
        undefined,
        size,
      );
      finished([passed('ci/build')]);
      assert.match(
        await brief(),
        /\*\*Read first:\*\* src\/small\.ts, src\/mid\.ts, src\/big\.ts · effort 3 of 5/,
      );
    });

    it('the read-first line counts the findings of a round a Taster blocked (ADR 0422)', async () => {
      order('lined');
      run('implement');
      run('taste', {
        kind: 'blocked',
        blockerKind: 'findings',
        summary: 'Changes asked',
        findings: [{ ...minorAt('src/small.ts'), severity: 'major' }],
      });
      run('implement');
      run('taste', tasting(), { commit: head });
      open(1, head, undefined, 'web-7', undefined, size);
      finished([passed('ci/build')]);
      assert.match(
        await brief(),
        /\*\*Read first:\*\* src\/small\.ts, src\/big\.ts, src\/mid\.ts · effort 3 of 5/,
      );
    });

    it('the merge brief has no read-first line when the push recorded no size: regression test', async () => {
      const body = await looked({ locks: { count: 1, files: ['package-lock.json'] } });
      assert.match(body, /Look at before merging/);
      assert.doesNotMatch(body, /Read first|Effort:/);
    });

    /** A batch of Nip whose survey ended with `output`, brewed to On tap with the map's push. */
    const surveyed = (output: { [key: string]: string | string[] }): void => {
      order('surveyed');
      run('survey', { kind: 'succeeded', output }, { commit: tasted });
      run('survey-check');
      run('gauge');
      run('red', done, { readings: [redReading] });
      nipFromImplement(1, head, {}, { count: 1, files: ['.foedrum/test-map.jsonc'] });
      finished([passed('ci/build')]);
    };

    it('the pull request says why the test map changed', async () => {
      surveyed({
        status: 'done',
        summary: 'Refreshed the test map',
        map: 'stale',
        stale: ['svc/package.json (added)', 'old/package.json (removed)'],
      });
      assert.match(
        await brief(),
        /\n- The test map of acme\/web was stale \(svc\/package\.json \(added\), old\/package\.json \(removed\)\): the Maltster refreshed it\.\n/,
      );
    });

    it("says why the map changed from the survey's first proposal when its check sent it back", async () => {
      order('surveyed');
      run(
        'survey',
        { kind: 'succeeded', output: { status: 'done', summary: 'P', map: 'new' } },
        {
          commit: tasted,
        },
      );
      run('survey-check', { kind: 'failed', retryable: false, reason: 'the map disagrees' });
      // The second survey refreshes its own proposal, which it reads as stale.
      const again = {
        status: 'done',
        summary: 'R',
        map: 'stale',
        stale: ['web/package.json (added)'],
      };
      run('survey', { kind: 'succeeded', output: again }, { commit: tasted });
      run('survey-check');
      run('gauge');
      run('red', done, { readings: [redReading] });
      nipFromImplement(1, head, {}, { count: 1, files: ['.foedrum/test-map.jsonc'] });
      finished([passed('ci/build')]);
      const body = await brief();
      assert.match(body, /\n- The test map of acme\/web is new: the Maltster proposed it\.\n/);
      assert.doesNotMatch(body, /was stale/);
    });

    it('escapes the stale paths the Maltster wrote, model text, in the brief: regression test', async () => {
      surveyed({
        status: 'done',
        summary: 'Refreshed the test map',
        map: 'stale',
        stale: ['<b>web</b>/package.json (added)'],
      });
      const body = await brief();
      assert.match(body, /was stale \(&lt;b&gt;web&lt;\/b&gt;\/package\.json \(added\)\)/);
      assert.doesNotMatch(body, /<b>web/);
    });

    it('leaves out a stale path the Maltster wrote that looks like a secret', async () => {
      const secret = `ghp_${'A1b2C3d4E5'.repeat(4)}`;
      surveyed({
        status: 'done',
        summary: 'Refreshed the test map',
        map: 'stale',
        stale: ['web/package.json (added)', `token ${secret}`],
      });
      const body = await brief();
      assert.match(
        body,
        /was stale \(web\/package\.json \(added\), \\?\[?left out: a text of step survey that looks like a secret\\?\]?\)/,
      );
      // `plain` escapes the token's `_`, so its tail is what would show.
      assert.ok(!body.includes(secret.slice(4)));
    });

    it('drops a closing keyword from a stale path the Maltster wrote', async () => {
      surveyed({
        status: 'done',
        summary: 'Refreshed the test map',
        map: 'stale',
        stale: ['web/package.json (added), closes #3'],
      });
      const body = await brief();
      assert.match(
        body,
        /\n- The test map of acme\/web was stale \(web\/package\.json \(added\), /,
      );
      assert.doesNotMatch(body, /closes/i);
    });

    it('says the Maltster proposed the test map where the base had none', async () => {
      surveyed({ status: 'done', summary: 'Proposed the test map', map: 'new' });
      assert.match(
        await brief(),
        /\n- The test map of acme\/web is new: the Maltster proposed it\.\n/,
      );
    });

    it('says nothing of the test map when the survey found it fresh', async () => {
      surveyed({ status: 'done', summary: 'The test map is fresh', map: 'fresh' });
      const body = await brief();
      assert.match(
        body,
        /\*\*Look at before merging:\*\* sensitive paths: \.foedrum\/test-map\.jsonc\./,
      );
      assert.doesNotMatch(body, /The test map of/);
    });

    it('lists the findings fixed and dismissed with their reason, and the open ones of an advisory step', async () => {
      order('lined');
      run('implement');
      run('taste', {
        kind: 'blocked',
        blockerKind: 'findings',
        summary: 'Changes asked',
        findings: [
          {
            severity: 'major',
            why: 'Breaks the flag',
            introduced: true,
            confidence: 0.9,
            file: 'src/a.ts',
            line: 3,
          },
          { severity: 'minor', why: 'Odd name', introduced: true, confidence: 0.9 },
        ],
      });
      run('implement', {
        kind: 'succeeded',
        output: {
          status: 'done',
          summary: 'Fixed',
          assumptions: [],
          dispositions: [
            { file: 'src/a.ts', line: 3, disposition: 'fixed' },
            { disposition: 'dismissed', why: 'The name follows ADR 0123' },
          ],
        },
      });
      run(
        'taste',
        tasting([
          {
            severity: 'minor',
            why: 'A comment could be shorter',
            introduced: true,
            confidence: 0.9,
            lens: 'diff/correctness',
            file: 'src/b.ts',
          },
        ]),
        { commit: head },
      );
      open();
      finished([passed('ci/build')]);
      const body = await brief();
      assert.match(body, /\*\*Findings\*\*/);
      assert.match(body, /- `taste`: fixed at src\/a\.ts:3/);
      assert.match(
        body,
        /- `taste`: dismissed at the change as a whole: The name follows ADR 0123/,
      );
      assert.match(
        body,
        /- `taste`: open: diff\/correctness, minor in src\/b\.ts: A comment could be shorter/,
      );
    });

    it('says beside an open finding that its line does not exist in the reviewed code (ADR 0421)', async () => {
      order('lined');
      run('implement');
      run(
        'taste',
        tasting([
          {
            severity: 'minor',
            why: 'The retry has no limit',
            introduced: true,
            confidence: 0.9,
            file: 'src/login.ts',
            line: 34,
            missing: 'line',
          },
        ]),
        { commit: head },
      );
      open();
      finished([passed('ci/build')]);
      assert.match(
        await brief(),
        /- `taste`: open: minor in src\/login\.ts:34 \(that line does not exist in the reviewed code\): The retry has no limit/,
      );
    });

    it('says a pre-existing finding is filed in the leftovers issue once the pull request merges', async () => {
      order('lined');
      run('implement');
      run('taste', {
        kind: 'blocked',
        blockerKind: 'findings',
        summary: 'Changes asked',
        findings: [
          {
            severity: 'minor',
            why: 'No jitter',
            introduced: false,
            confidence: 0.5,
            file: 'src/old.ts',
            line: 9,
          },
        ],
      });
      run('implement', {
        kind: 'succeeded',
        output: {
          status: 'done',
          summary: 'Left it',
          assumptions: [],
          dispositions: [
            { file: 'src/old.ts', line: 9, disposition: 'pre-existing', why: 'On main as it was' },
          ],
        },
      });
      run('taste', tasting(), { commit: head });
      open();
      finished([passed('ci/build')]);
      assert.match(
        await brief(),
        /- `taste`: pre-existing at src\/old\.ts:9: On main as it was, filed in the leftovers issue once this merges\n/,
      );
    });

    it('says a finding an approving Taster marked as there before the change is pre-existing and filed once the pull request merges (#1434)', async () => {
      order('lined');
      run('implement');
      run(
        'taste',
        tasting([
          {
            severity: 'minor',
            why: 'No jitter',
            introduced: false,
            confidence: 0.5,
            file: 'src/old.ts',
            line: 9,
          },
        ]),
        { commit: head },
      );
      open();
      finished([passed('ci/build')]);
      const body = await brief();
      assert.match(
        body,
        /- `taste`: pre-existing: minor in src\/old\.ts:9, there before the change: No jitter, filed in the leftovers issue once this merges\n/,
      );
      assert.doesNotMatch(body, /- `taste`: open: /);
    });

    it('lists a finding an earlier approving round marked as there before the change, though the Taster approved the fix round with none', async () => {
      order('lined');
      run('implement');
      run(
        'taste',
        tasting([
          {
            severity: 'minor',
            why: 'No jitter',
            introduced: false,
            confidence: 0.5,
            file: 'src/old.ts',
            line: 9,
          },
        ]),
        { commit: head },
      );
      open();
      finished([failed('ci/test')]);
      accept({
        kind: 'fix_pull_request',
        batchId: 'web-7',
        pullRequest: url,
        head,
        cause: { kind: 'checks' },
      });
      run('implement');
      run('taste', tasting(), { commit: fixed });
      open(2, fixed);
      finished([passed('ci/test')], fixed);
      assert.match(
        await brief(),
        /- `taste`: pre-existing: [^\n]*src\/old\.ts:9[^\n]*No jitter[^\n]*filed in the leftovers issue once this merges\n/,
      );
    });

    it('lists a finding two approving rounds both marked as there before the change once', async () => {
      const marked = {
        severity: 'minor' as const,
        why: 'No jitter',
        introduced: false,
        confidence: 0.5,
        file: 'src/old.ts',
        line: 9,
      };
      order('lined');
      run('implement');
      run('taste', tasting([marked]), { commit: head });
      open();
      finished([failed('ci/test')]);
      accept({
        kind: 'fix_pull_request',
        batchId: 'web-7',
        pullRequest: url,
        head,
        cause: { kind: 'checks' },
      });
      run('implement');
      run('taste', tasting([marked]), { commit: fixed });
      open(2, fixed);
      finished([passed('ci/test')], fixed);
      const lines = findingsOf(await brief()).filter(
        (line) => line.startsWith('- `taste`: ') && line.includes('src/old.ts:9'),
      );
      assert.equal(lines.length, 1);
      assert.match(
        lines[0] ?? '',
        /pre-existing: [^\n]*No jitter[^\n]*filed in the leftovers issue once this merges$/,
      );
    });

    /** A minor the change introduced, which an approval notes and sends no round for. */
    const noted: TastingFinding = {
      severity: 'minor',
      why: 'Odd name',
      introduced: true,
      confidence: 0.9,
      file: 'src/new.ts',
      line: 3,
    };

    /** The Taster approves with `first`, and a failed check schedules a fix round. */
    const approvedThenFailed = (first: TastingFinding[]): void => {
      order('lined');
      run('implement');
      run('taste', tasting(first), { commit: head });
      open();
      finished([failed('ci/test')]);
      accept({
        kind: 'fix_pull_request',
        batchId: 'web-7',
        pullRequest: url,
        head,
        cause: { kind: 'checks' },
      });
    };

    /** The Taster approves the fix round with `findings`, and its head passes. */
    const approvedFix = (findings: TastingFinding[] = []): void => {
      run('taste', tasting(findings), { commit: fixed });
      open(2, fixed);
      finished([passed('ci/test')], fixed);
    };

    /** The Taster approves with `first`, a failed check sends a fix round, and it approves that with `second`. */
    const approvedTwice = (
      first: TastingFinding[],
      second: TastingFinding[] = [],
      fixRound: Ending = done,
    ): void => {
      approvedThenFailed(first);
      run('implement', fixRound);
      approvedFix(second);
    };

    it('lists the note of an earlier approving round that no later round raised again (#2241)', async () => {
      approvedTwice([noted]);
      const lines = findingsOf(await brief()).filter((line) => line.includes('src/new.ts:3'));
      assert.equal(lines.length, 1, lines.join('\n'));
      assert.match(lines[0] ?? '', /^- `taste`: (open|noted): minor in src\/new\.ts:3: Odd name$/);
    });

    it("names an earlier round's note, but no security one a later answer left as pre-existing (#2241)", async () => {
      const leak: TastingFinding = {
        ...noted,
        why: 'The key is logged',
        file: 'src/auth.ts',
        lens: 'diff/security',
      };
      approvedTwice([leak, noted], [], doneWith([leftAsPreExisting(leak)]));
      const body = await brief();
      const findings = findingsOf(body).join('\n');
      assert.match(findings, /^- `taste`: (open|noted): minor in src\/new\.ts:3: Odd name$/m);
      assert.doesNotMatch(body, /src\/auth\.ts|The key is logged/);
    });

    it('names no security finding an earlier approving round marked as there before the change (#2241)', async () => {
      const old = { ...noted, why: 'No jitter', file: 'src/old.ts', line: 9, introduced: false };
      const leak: TastingFinding = {
        ...old,
        why: 'The key is logged',
        file: 'src/auth.ts',
        lens: 'diff/security',
      };
      approvedTwice([leak, old]);
      const body = await brief();
      assert.match(
        findingsOf(body).join('\n'),
        /^- `taste`: pre-existing: [^\n]*src\/old\.ts:9[^\n]*No jitter/m,
      );
      assert.doesNotMatch(body, /src\/auth\.ts|The key is logged/);
    });

    it('names no earlier note as standing once a later round saw it fixed (regression test)', async () => {
      approvedThenFailed([noted]);
      run('implement');
      run('taste', blocked([{ ...noted, severity: 'major', why: 'The name misleads' }]), {
        commit: fixed,
      });
      run('implement', doneWith([fixedAnswer(noted)]));
      approvedFix();
      const findings = findingsOf(await brief()).join('\n');
      assert.match(findings, /^- `taste`: fixed at src\/new\.ts:3$/m);
      assert.doesNotMatch(findings, /(open|noted): [^\n]*src\/new\.ts:3/);
    });

    it('lists a note a later approving round raised again once, in the later words', async () => {
      approvedTwice([noted], [{ ...noted, why: 'The name is still odd' }]);
      const lines = findingsOf(await brief()).filter((line) => line.includes('src/new.ts:3'));
      assert.equal(lines.length, 1, lines.join('\n'));
      assert.match(lines[0] ?? '', /The name is still odd/);
    });

    it("counts an earlier round's note past the ten findings a step lists (#2241)", async () => {
      const ten = Array.from({ length: 10 }, (_, at) => ({
        ...noted,
        file: `src/other${at + 1}.ts`,
      }));
      approvedTwice([noted], ten);
      const lines = findingsOf(await brief()).filter((line) => line.startsWith('- `taste`: '));
      assert.equal(lines.length, 11, lines.join('\n'));
      assert.ok(lines.includes('- `taste`: and 1 more'), lines.join('\n'));
    });

    it('promises no filing for a pre-existing answer to a finding a person ignored later (#2241)', async () => {
      const old = { ...noted, why: 'No jitter', file: 'src/old.ts', line: 9 };
      order('lined');
      run('implement', done, { commit: head });
      run('taste', blocked([old, noted]), { commit: head });
      run('implement', doneWith([old, noted].map(leftAsPreExisting)), { commit: head });
      run('taste', blocked([{ ...old, why: 'The retries still fire at once' }]), { commit: head });
      accept({
        kind: 'answer',
        batchId: 'web-7',
        answers: [],
        findings: { fix: [], ignore: [1] },
        by: 'ann',
        via: 'terminal',
      });
      open();
      finished([passed('ci/build')]);
      const body = await brief();
      const findings = findingsOf(body).join('\n');
      assert.match(findings, /ignored by a person: minor in src\/old\.ts:9/);
      assert.match(
        findings,
        /pre-existing at src\/new\.ts:3: It was never there, filed in the leftovers issue once this merges/,
      );
      assert.doesNotMatch(findings, /src\/old\.ts:9[^\n]*filed in the leftovers issue/);
      const filed = filedOf(body).join('\n');
      assert.match(filed, /src\/new\.ts:3/);
      assert.doesNotMatch(filed, /src\/old\.ts/);
    });

    it('says the findings it does not list were not filed, when an approving Taster marked twelve as there before the change (#1755)', async () => {
      order('lined');
      run('implement');
      run(
        'taste',
        tasting(
          Array.from({ length: 12 }, (_, at) => ({
            severity: 'minor' as const,
            why: 'No jitter',
            introduced: false,
            confidence: 0.5,
            file: `src/old${at + 1}.ts`,
            line: 9,
          })),
        ),
        { commit: head },
      );
      open();
      finished([passed('ci/build')]);
      const body = await brief();
      const filed = findingsOf(body).filter((line) =>
        line.endsWith('filed in the leftovers issue once this merges'),
      );
      assert.equal(filed.length, 10);
      assert.match(body, /- `taste`: and 2 more[^\n]*not filed/);
    });

    it('lists ten of twelve findings the change introduced and says none were not filed (#1755)', async () => {
      order('lined');
      run('implement');
      run(
        'taste',
        tasting(
          Array.from({ length: 12 }, (_, at) => ({
            severity: 'minor' as const,
            why: 'Odd name',
            introduced: true,
            confidence: 0.9,
            file: `src/new${at + 1}.ts`,
            line: 3,
          })),
        ),
        { commit: head },
      );
      open();
      finished([passed('ci/build')]);
      const body = await brief();
      assert.equal(
        body.match(/- `taste`: open: minor in src\/new\d+\.ts:3: Odd name\n/g)?.length,
        10,
      );
      assert.match(body, /- `taste`: and 2 more\n/);
      assert.doesNotMatch(body, /not filed/);
    });

    it('keeps a minor finding the change introduced open beside one an approving Taster marked as there before the change (#1434)', async () => {
      order('lined');
      run('implement');
      run(
        'taste',
        tasting([
          {
            severity: 'minor',
            why: 'Odd name',
            introduced: true,
            confidence: 0.9,
            file: 'src/new.ts',
            line: 3,
          },
          {
            severity: 'minor',
            why: 'No jitter',
            introduced: false,
            confidence: 0.5,
            file: 'src/old.ts',
            line: 9,
          },
        ]),
        { commit: head },
      );
      open();
      finished([passed('ci/build')]);
      const body = await brief();
      assert.match(body, /- `taste`: open: minor in src\/new\.ts:3: Odd name\n/);
      assert.match(
        body,
        /- `taste`: pre-existing: minor in src\/old\.ts:9, there before the change: No jitter, filed in the leftovers issue once this merges\n/,
      );
      assert.doesNotMatch(body, /- `taste`: open: [^\n]*No jitter/);
    });

    it('promises no filing for a pre-existing disposition at a place no finding has', async () => {
      order('lined');
      run('implement');
      run('taste', {
        kind: 'blocked',
        blockerKind: 'findings',
        summary: 'Changes asked',
        findings: [
          {
            severity: 'minor',
            why: 'No jitter',
            introduced: false,
            confidence: 0.5,
            file: 'src/old.ts',
            line: 9,
          },
        ],
      });
      run('implement', {
        kind: 'succeeded',
        output: {
          status: 'done',
          summary: 'Left it',
          assumptions: [],
          dispositions: [
            { file: 'src/old.ts', line: 9, disposition: 'fixed' },
            { file: 'src/else.ts', line: 2, disposition: 'pre-existing', why: 'Seen on main' },
          ],
        },
      });
      run('taste', tasting(), { commit: head });
      open();
      finished([passed('ci/build')]);
      assert.match(await brief(), /- `taste`: pre-existing at src\/else\.ts:2: Seen on main\n/);
    });

    it("shows the last Taster's risk left, each child of its group, or none recorded", async () => {
      nip({
        correctness: tasting([], ['Only a run shows the Windows path']),
        acceptance: tasting([], ['The second checklist item is not verifiable']),
      });
      finished([passed('ci/build')]);
      const body = await brief();
      assert.match(
        body,
        /\*\*Risk left\*\*\n- `correctness`: Only a run shows the Windows path\n- `acceptance`: The second checklist item is not verifiable/,
      );
      store.close();
      store = openSqliteEventStore(':memory:');
      log = createCommandLog({ store, recipes });
      nip();
      finished([passed('ci/build')]);
      assert.match(await brief(), /\*\*Risk left\*\*\nNone recorded\./);
    });

    it("lists the last Taster's risk left by its lens, and says None is named here when it lists none", async () => {
      order('lensed');
      run('implement');
      run('taste', tasting([], ['Kept back']), { commit: head });
      open();
      finished([passed('ci/build')]);
      const body = await brief();
      assert.match(body, /\*\*Risk left\*\*\nNone is named here\./);
      assert.doesNotMatch(body, /Kept back/);
    });

    it("the merge brief's risk left names each survivor", async () => {
      order('mutated');
      run('implement');
      run('mutants', done, {
        commit: head,
        mutants: [
          {
            file: 'src/clamp.ts',
            line: 3,
            description: 'clamp at ten',
            original: 'return n > 10 ? 10 : n;',
            replacement: 'return n >= 10 ? 10 : n;',
            verdict: { kind: 'survived' },
            durationMs: 0,
          },
          {
            file: 'src/clamp.ts',
            line: 2,
            description: 'clamp at zero',
            verdict: { kind: 'killed', by: 'clamps big numbers' },
            durationMs: 0,
          },
        ],
      });
      open();
      finished([passed('ci/build')]);
      const body = await brief();
      assert.match(
        body,
        /\*\*Risk left\*\*\n- `mutants`: survived: src\/clamp\.ts:3: - return n &gt; 10 \? 10 : n; \/ \+ return n &gt;= 10 \? 10 : n;: clamp at ten$/m,
      );
      assert.doesNotMatch(body, /clamp at zero/);
    });

    it("the merge brief's risk left shows a kept survivor as kept, with the round that decided it (ADR 0441)", async () => {
      order('mutated');
      run('implement');
      run('mutants', done, {
        commit: head,
        mutants: [
          {
            file: 'src/clamp.ts',
            line: 3,
            description: 'clamp at ten',
            original: 'return n > 10 ? 10 : n;',
            replacement: 'return n >= 10 ? 10 : n;',
            verdict: { kind: 'survived' },
            durationMs: 0,
            keptFrom: 1,
          },
        ],
      });
      open();
      finished([passed('ci/build')]);
      const body = await brief();
      assert.match(
        body,
        /\*\*Risk left\*\*\n- `mutants`: survived: src\/clamp\.ts:3: - return n &gt; 10 \? 10 : n; \/ \+ return n &gt;= 10 \? 10 : n;: clamp at ten \(kept from round 1\)$/m,
      );
    });

    it("the merge brief's risk left names each mutant no test covers, after the survivors (ADR 0489)", async () => {
      order('mutated');
      run('implement');
      run('mutants', done, {
        commit: head,
        mutants: [
          {
            file: 'src/clamp.ts',
            line: 2,
            description: 'drop the check',
            verdict: notCovered,
            durationMs: 0,
          },
          {
            file: 'src/clamp.ts',
            line: 3,
            description: 'clamp at ten',
            original: 'return n > 10 ? 10 : n;',
            replacement: 'return n >= 10 ? 10 : n;',
            verdict: { kind: 'survived' },
            durationMs: 0,
          },
        ],
      });
      open();
      finished([passed('ci/build')]);
      const body = await brief();
      assert.match(
        body,
        /\*\*Risk left\*\*\n- `mutants`: survived: src\/clamp\.ts:3: - return n &gt; 10 \? 10 : n; \/ \+ return n &gt;= 10 \? 10 : n;: clamp at ten\n- `mutants`: not covered: src\/clamp\.ts:2: drop the check$/m,
      );
    });

    it("the merge brief's risk left names a mutant no test covers when it is the only one (ADR 0489)", async () => {
      order('mutated');
      run('implement');
      run('mutants', done, {
        commit: head,
        mutants: [
          {
            file: 'src/clamp.ts',
            line: 2,
            description: 'drop the check',
            verdict: notCovered,
            durationMs: 0,
          },
        ],
      });
      open();
      finished([passed('ci/build')]);
      const body = await brief();
      assert.match(
        body,
        /\*\*Risk left\*\*\n- `mutants`: not covered: src\/clamp\.ts:2: drop the check$/m,
      );
    });

    /** A mutant of `src/a.ts` Brett's step left unjudged, with the edit it made and why. */
    const unjudged = (line: number, edit: [string, string], why: string): MutantRecord => ({
      file: 'src/a.ts',
      line,
      description: `edit ${line}`,
      original: edit[0],
      replacement: edit[1],
      verdict: { kind: 'notJudged', why },
      durationMs: 0,
    });
    const deadline = "the step's deadline came before its run ended";

    it("the merge brief's risk left names each mutant left unjudged, with its edit and why", async () => {
      order('mutated');
      run('implement');
      run('mutants', done, {
        commit: head,
        mutants: [
          unjudged(12, ['if (n >= 1)', 'if (n > 1)'], deadline),
          unjudged(
            4,
            ['while (i < n)', 'while (i <= n)'],
            'the baseline did not run: npm ci failed',
          ),
        ],
      });
      open();
      finished([passed('ci/build')]);
      const body = await brief();
      assert.match(
        body,
        /\*\*Risk left\*\*\n- `mutants`: not judged: src\/a\.ts:12 if \(n &gt;= 1\) → if \(n &gt; 1\): the step's deadline came before its run ended\n- `mutants`: not judged: src\/a\.ts:4 while \(i &lt; n\) → while \(i &lt;= n\): the baseline did not run: npm ci failed$/m,
      );
    });

    it("the merge brief's risk left shows ten unjudged mutants and counts the rest", async () => {
      const edit = (line: number): [string, string] => [`limit = ${line}`, `limit = ${line + 1}`];
      const all = Array.from({ length: 12 }, (_, at) => unjudged(at + 1, edit(at + 1), deadline));
      order('mutated');
      run('implement');
      run('mutants', done, { commit: head, mutants: all });
      open();
      finished([passed('ci/build')]);
      const body = await brief();
      const shown = all
        .slice(0, 10)
        .map(
          ({ line }) =>
            `- \`mutants\`: not judged: src/a.ts:${line} limit = ${line} → limit = ${line + 1}: ${deadline}`,
        );
      assert.ok(
        body.includes(
          `**Risk left**\n${[...shown, '- `mutants`: and 2 more not judged'].join('\n')}`,
        ),
        body,
      );
      assert.doesNotMatch(body, /src\/a\.ts:1[12] /);
    });

    it("the merge brief's risk left tells a mutant's why as a finding's text is told", async () => {
      const shaped = ['ghp', 'A1b2'.repeat(9)].join('_');
      order('mutated');
      run('implement');
      run('mutants', done, {
        commit: head,
        mutants: [unjudged(12, ['if (n >= 1)', 'if (n > 1)'], `its test check printed ${shaped}`)],
      });
      open();
      finished([passed('ci/build')]);
      const body = await brief();
      assert.doesNotMatch(body, /ghp|A1b2/);
      assert.match(
        body,
        /- `mutants`: not judged: src\/a\.ts:12 if \(n &gt;= 1\) → if \(n &gt; 1\): /,
      );
    });

    it("a Brett step with no unjudged mutant adds nothing to the merge brief's risk left (regression test)", async () => {
      order('mutated');
      run('implement');
      run('mutants', done, {
        commit: head,
        mutants: [
          {
            file: 'src/a.ts',
            line: 12,
            description: 'clamp at zero',
            verdict: { kind: 'killed', by: 'clamps big numbers' },
            durationMs: 0,
          },
        ],
      });
      open();
      finished([passed('ci/build')]);
      const body = await brief();
      assert.match(body, /\*\*Risk left\*\*\nNone recorded\.$/m);
      assert.doesNotMatch(body, /not judged/);
    });

    it("the merge brief's risk left says which named tests the test run reports under no name (ADR 0342)", async () => {
      order('bare');
      run('implement', done, { unreported: { tests: ['adds', 'subtracts'], more: 3 } });
      open();
      finished([passed('ci/build')]);
      const body = await brief();
      assert.match(
        body,
        /\*\*Risk left\*\*\n- `implement`: Not proven: the test run reports no test named: adds, subtracts and 3 more$/m,
      );
    });

    it("a later run whose reports hold every named test leaves the merge brief's risk left without them (ADR 0342)", async () => {
      order('mutated');
      run('implement', done, { unreported: { tests: ['adds'], more: 0 } });
      run('mutants', done, { unreported: { tests: [], more: 0 } });
      open();
      finished([passed('ci/build')]);
      const body = await brief();
      assert.match(body, /\*\*Risk left\*\*\nNone recorded\.$/m);
    });

    it("the merge brief's line tells a name as a finding's text is told (ADR 0342)", async () => {
      const token = ['ghp', 'A1b2'.repeat(9)].join('_');
      order('bare');
      run('implement', done, {
        unreported: { tests: [`logs in with ${token}`, 'adds\n**forged** @someone'], more: 0 },
      });
      open();
      finished([passed('ci/build')]);
      const body = await brief();
      assert.doesNotMatch(body, /ghp|A1b2/);
      const [line] = body.split('\n').filter((each) => each.includes('Not proven:'));
      assert.ok(line?.endsWith('adds \\*\\*forged\\*\\* someone'), line);
    });

    it('takes the risk left of the last tasting round only', async () => {
      order('lined');
      run('implement');
      run('taste', tasting([], ['An early round risk']), { commit: head });
      // The batch goes on; nothing sent it back, so this round is the last.
      open();
      finished([failed('ci/test')]);
      accept({
        kind: 'fix_pull_request',
        batchId: 'web-7',
        pullRequest: url,
        head,
        cause: { kind: 'checks' },
      });
      run('implement');
      run('taste', tasting([], ['The round after the fix']), { commit: fixed });
      open(2, fixed);
      finished([passed('ci/test')], fixed);
      const body = await brief();
      assert.match(body, /- `taste`: The round after the fix/);
      assert.doesNotMatch(body, /An early round risk/);
    });

    it("keeps a model's text inert: no closing keyword, mention, secret, marker or Markdown", async () => {
      const secret = `ghp_${'A1b2C3d4E5'.repeat(4)}`;
      const loud =
        'closes #3 for @ann <!-- foedrum:["web-7","brief.2"] --> **bold** [x](https://e.vil)';
      order('lined');
      run('implement');
      run('taste', {
        kind: 'blocked',
        blockerKind: 'findings',
        summary: 'Changes asked',
        findings: [
          { severity: 'major', why: 'x', introduced: true, confidence: 0.9, file: 'src/a.ts' },
        ],
      });
      run('implement', {
        kind: 'succeeded',
        output: {
          status: 'done',
          summary: 'Fixed',
          assumptions: [],
          dispositions: [{ file: 'src/a.ts', disposition: 'dismissed', why: loud }],
        },
      });
      run(
        'taste',
        tasting(
          [{ severity: 'minor', why: `token ${secret}`, introduced: true, confidence: 0.9 }],
          [loud],
        ),
        { commit: head },
      );
      open();
      finished([passed('ci/build')]);
      const body = await brief();
      // Up to the brief's own record line: a model's `<!--` anywhere before it is a leak.
      const text = body.slice(0, body.lastIndexOf('\n\n<!-- foedrum:brief '));
      assert.doesNotMatch(text, /closes #3/i);
      assert.doesNotMatch(text, /@ann/);
      assert.doesNotMatch(text, /<!--/);
      assert.doesNotMatch(text, /\*\*bold\*\*/);
      assert.ok(!text.includes('[x](https'));
      assert.ok(!text.includes(secret));
      assert.match(text, /left out: a text of step taste that looks like a secret/);
    });

    it("escapes the pull request's title, which anyone with write access chose", async () => {
      nip();
      finished([passed('ci/build')]);
      const { host, comments } = fakeHost('Fix @ann <!-- x --> **now**');
      await post(effectsOf(host));
      const title = comments[0]?.body.split('\n')[0] ?? '';
      assert.equal(
        title,
        '### Merge? Fix &#64;ann &lt;\\!-- x --&gt; \\*\\*now\\*\\* @ `aaaaaaaa`',
      );
    });

    it('names the lens of the finding each disposition answered, from the blocked round', async () => {
      order('lined');
      run('implement');
      run('taste', {
        kind: 'blocked',
        blockerKind: 'findings',
        summary: 'Changes asked',
        findings: [
          {
            severity: 'major',
            why: 'Breaks the flag',
            introduced: true,
            confidence: 0.9,
            file: 'src/a.ts',
            line: 3,
            lens: 'diff/correctness',
          },
          {
            severity: 'minor',
            why: 'Odd name',
            introduced: true,
            confidence: 0.9,
            lens: 'diff/acceptance',
          },
        ],
      });
      run('implement', {
        kind: 'succeeded',
        output: {
          status: 'done',
          summary: 'Fixed',
          assumptions: [],
          dispositions: [
            { disposition: 'dismissed', why: 'The name follows ADR 0123' },
            { file: 'src/a.ts', line: 3, disposition: 'fixed' },
          ],
        },
      });
      run('taste', tasting(), { commit: head });
      open();
      finished([passed('ci/build')]);
      const body = await brief();
      assert.match(body, /- `taste`: diff\/correctness, fixed at src\/a\.ts:3/);
      assert.match(
        body,
        /- `taste`: diff\/acceptance, dismissed at the change as a whole: The name follows ADR 0123/,
      );
    });

    it('lists each finding a skip left open, as its blocked round recorded it', async () => {
      order('strict');
      run('implement');
      run('taste', {
        kind: 'blocked',
        blockerKind: 'findings',
        summary: 'A change is asked',
        findings: [
          {
            severity: 'major',
            why: 'Breaks the flag for @ann',
            introduced: true,
            confidence: 0.9,
            file: 'src/a.ts',
            line: 7,
            lens: 'diff/correctness',
          },
        ],
      });
      accept({ kind: 'skip', batchId: 'web-7', by: 'ann', via: 'terminal' });
      open();
      finished([passed('ci/build')]);
      assert.match(
        await brief(),
        /- `taste`: left open by a skip: diff\/correctness, major in src\/a\.ts:7: Breaks the flag for ann/,
      );
    });

    describe('a finding a person ignored (ADR 0469)', () => {
      /** Batch web-7 of strict, Stuck at taste with one open finding that its person ignored. */
      const ignored = (who: string): void => {
        order('strict');
        run('implement');
        run('taste', {
          kind: 'blocked',
          blockerKind: 'findings',
          summary: 'A change is asked',
          findings: [
            {
              severity: 'major',
              why: 'Breaks the flag',
              introduced: true,
              confidence: 0.9,
              file: 'src/a.ts',
              line: 7,
              lens: 'diff/correctness',
            },
          ],
        });
        accept({
          kind: 'answer',
          batchId: 'web-7',
          answers: [],
          findings: { fix: [], ignore: [1] },
          by: who,
          via: 'terminal',
        });
        open();
        finished([passed('ci/build')]);
      };

      it('lists the finding in the merge brief at its file and line, with the login of who ignored it', async () => {
        ignored('ann');
        const body = await brief('octocat');
        assert.match(
          body,
          /- `taste`: ignored by octocat: diff\/correctness, major in src\/a\.ts:7: Breaks the flag/,
        );
        assert.doesNotMatch(body, /left open by a skip/);
      });

      it('names the login in the merge brief, never the computer user name the person answered as (ADR 0497)', async () => {
        ignored('jdoe-mbp');
        const body = await brief('octocat');
        assert.match(body, /- `taste`: ignored by octocat: diff\/correctness/);
        assert.doesNotMatch(body, /jdoe-mbp/);
      });

      it('says a person in the merge brief when no login is known, never the computer user name (ADR 0497)', async () => {
        ignored('jdoe-mbp');
        const body = await brief();
        assert.match(
          body,
          /- `taste`: ignored by a person: diff\/correctness, major in src\/a\.ts:7: Breaks the flag/,
        );
        assert.doesNotMatch(body, /jdoe-mbp/);
      });

      it('lists the finding once, as ignored, when a skip of a later step follows', async () => {
        order('tidied');
        run('implement');
        run('taste', {
          kind: 'blocked',
          blockerKind: 'findings',
          summary: 'A change is asked',
          findings: [
            {
              severity: 'major',
              why: 'Breaks the flag',
              introduced: true,
              confidence: 0.9,
              file: 'src/a.ts',
              line: 7,
              lens: 'diff/correctness',
            },
          ],
        });
        accept({
          kind: 'answer',
          batchId: 'web-7',
          answers: [],
          findings: { fix: [], ignore: [1] },
          by: 'ann',
          via: 'terminal',
        });
        run('tidy', { kind: 'failed', retryable: false, reason: 'the tidy broke' });
        accept({ kind: 'skip', batchId: 'web-7', by: 'bob', via: 'terminal' });
        open();
        finished([passed('ci/build')]);
        const body = await brief('octocat');
        assert.equal(body.match(/Breaks the flag/g)?.length, 1, body);
        assert.match(
          body,
          /- `taste`: ignored by octocat: diff\/correctness, major in src\/a\.ts:7: Breaks the flag/,
        );
        assert.doesNotMatch(body, /`taste`: left open by a skip/);
      });

      it('lists ten of the findings ignored at a step and counts the rest (ADR 0491)', async () => {
        // Ten findings a stop lists at most, so more come of a second stop after a rewind.
        const asking = (word: string): Ending => ({
          kind: 'blocked',
          blockerKind: 'findings',
          summary: 'A change is asked',
          findings: Array.from({ length: 10 }, (_, n) => ({
            severity: 'major',
            why: `${word} ${n}`,
            introduced: true,
            confidence: 0.9,
            file: `src/${word}${n}.ts`,
          })),
        });
        const ignoreAll = (by: string): void =>
          accept({
            kind: 'answer',
            batchId: 'web-7',
            answers: [],
            findings: { fix: [], ignore: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10] },
            by,
            via: 'terminal',
          });
        order('tidied');
        run('implement');
        run('taste', asking('Alpha'));
        ignoreAll('ann');
        run('tidy', { kind: 'failed', retryable: false, reason: 'the tidy broke' });
        accept({
          kind: 'rewind',
          batchId: 'web-7',
          toStepId: 'implement',
          shas: { 'acme/web': head },
          by: 'bob',
          via: 'terminal',
        });
        run('implement');
        run('taste', asking('Beta'));
        ignoreAll('bob');
        run('tidy');
        open();
        finished([passed('ci/build')]);
        const body = await brief('octocat');
        assert.equal(body.match(/^- `taste`: ignored by /gm)?.length, 10, body);
        assert.match(body, /^- `taste`: ignored by octocat: .*Alpha 9$/m);
        assert.match(body, /^- `taste`: .*and 10 more$/m);
        assert.doesNotMatch(body, /Beta 0/);
      });

      it('lists the finding in the pull request description at its file and line, with the login of who ignored it', () => {
        ignored('ann');
        const batch = log.state().batches.get('web-7');
        assert.ok(batch !== undefined);
        const { body } = pullRequestText({
          title: 'Add a flag',
          reports: stepReports(batch),
          login: 'octocat',
        });
        assert.match(
          body,
          /^taste: ignored by octocat: diff\/correctness, major in src\/a\.ts:7: Breaks the flag$/m,
        );
        assert.doesNotMatch(body, /left open by a skip/);
      });

      it('names the login in the pull request description, never the computer user name the person answered as (ADR 0497)', () => {
        ignored('jdoe-mbp');
        const batch = log.state().batches.get('web-7');
        assert.ok(batch !== undefined);
        const { body } = pullRequestText({
          title: 'Add a flag',
          reports: stepReports(batch),
          login: 'octocat',
        });
        assert.match(body, /^taste: ignored by octocat: diff\/correctness/m);
        assert.doesNotMatch(body, /jdoe-mbp/);
      });

      it('says a person in the pull request description when no login is known, never the computer user name (ADR 0497)', () => {
        ignored('jdoe-mbp');
        const batch = log.state().batches.get('web-7');
        assert.ok(batch !== undefined);
        const { body } = pullRequestText({ title: 'Add a flag', reports: stepReports(batch) });
        assert.match(
          body,
          /^taste: ignored by a person: diff\/correctness, major in src\/a\.ts:7: Breaks the flag$/m,
        );
        assert.doesNotMatch(body, /jdoe-mbp/);
      });
    });
  });

  describe('a decision the Barkeeper typed', () => {
    const TYPED = /typed by (the )?Barkeeper|(the )?Barkeeper typed/i;

    /** Batch web-7 of strict, Stuck at taste with one open finding. */
    const stuckAtTaste = (): void => {
      order('strict');
      run('implement');
      run('taste', {
        kind: 'blocked',
        blockerKind: 'findings',
        summary: 'A change is asked',
        findings: [
          {
            severity: 'major',
            why: 'Breaks the flag',
            introduced: true,
            confidence: 0.9,
            file: 'src/a.ts',
          },
        ],
      });
    };
    /** `foedrum <argv> --reason <reason>` from the Barkeeper on this store. */
    const barkeeper = async (argv: readonly string[]): Promise<void> => {
      const context = storeCliContext(store, recipes, { surface: BARKEEPER });
      const { exitCode, stderr } = await runCli([...argv, '--reason', REASON], context);
      assert.equal(exitCode, 0, stderr);
    };
    /** The brief of the batch brewed to On tap after `argv` of the Barkeeper at taste. */
    const briefAfter = async (argv: readonly string[]): Promise<string> => {
      stuckAtTaste();
      // Through once the command needs no right.
      if (argv[0] !== 'once') append(store, grantsOf(KINDS));
      await barkeeper(argv);
      open();
      finished([passed('ci/build')]);
      return brief('octocat');
    };
    /** The line of `body` on what taste left open. */
    const leftOpen = (body: string): string => {
      const found = body.split('\n').find((line) => line.startsWith('- `taste`: '));
      assert.ok(found, body);
      return found;
    };

    it('names the Barkeeper in the merge brief for its skip, not a person', async () => {
      const body = await briefAfter(['skip', '7']);
      assert.match(leftOpen(body), /Barkeeper/);
      assert.doesNotMatch(body, /a person['’]s skip/);
      assert.doesNotMatch(body, TYPED);
    });

    it('names the Barkeeper in the merge brief for a finding it ignored, not the login', async () => {
      const said = leftOpen(await briefAfter(['answer', '7', 'ignore', 'all']));
      assert.match(said, /ignored by (the )?Barkeeper: [^\n]*Breaks the flag/);
      assert.doesNotMatch(said, /octocat|\bada\b/);
      assert.doesNotMatch(said, TYPED);
    });

    it('adds in the merge brief that the Barkeeper typed a skip through once', async () => {
      const said = leftOpen(await briefAfter(['once', 'skip', '7']));
      // This line of a person's skip names no one: it must not turn into the Barkeeper's.
      assert.match(said, /left open by a skip\b/);
      assert.match(said, TYPED);
    });

    it('names the login in the merge brief for a finding ignored through once, and who typed it', async () => {
      const said = leftOpen(await briefAfter(['once', 'answer', '7', 'ignore', 'all']));
      assert.match(said, /ignored by octocat\b/);
      assert.match(said, TYPED);
    });
  });

  describe('found by its marker', () => {
    it('posts a brief that ends as a marked comment, so it stays out of an order (ADR 0333)', async () => {
      nip();
      finished([passed('ci/build')]);
      assert.equal(isMarkedComment(await brief()), true);
    });

    it('takes a brief a killed driver posted for this record as posted', async () => {
      nip();
      finished([passed('ci/build')]);
      const { host, comments } = fakeHost();
      const effects = effectsOf(host);
      const [key] = effects.due(log.state(), 'web-7');
      assert.ok(key);
      const encoded = effectKey.encode(key);
      await effects.target.apply(encoded);
      // Killed before its ledger entry: the next driver finds it.
      const next = effectsOf(host);
      assert.deepStrictEqual(next.due(log.state(), 'web-7'), [key]);
      const found = await next.target.find(encoded);
      assert.equal((found?.result as { comment: number } | undefined)?.comment, 101);
      assert.equal(comments.length, 1);
    });

    it("posts again under its key when the comment found is another record's brief", async () => {
      nip();
      finished([passed('ci/build')]);
      const { host, comments } = fakeHost();
      const effects = effectsOf(host);
      const [key] = effects.due(log.state(), 'web-7');
      assert.ok(key);
      await effects.target.apply(effectKey.encode(key));
      // Killed before its ledger entry, and a late check changed the record meanwhile.
      pending();
      finished([passed('ci/build'), passed('ci/late')]);
      assert.deepStrictEqual(await post(effectsOf(host)), ['brief.1']);
      assert.equal(comments.length, 2);
      const recorded = log.state().effects.get(effectKey.encode(key)) as { comment: number };
      assert.equal(recorded.comment, 102);
      assert.match(comments[0]?.body ?? '', /^- (?:\w+ )?1 check passed on `aaaaaaaa`\.$/m);
      assert.match(comments[1]?.body ?? '', /^- All 2 checks passed on `aaaaaaaa`\.$/m);
    });

    it("takes this record's brief as posted when only its base moved after the kill", async () => {
      nip();
      finished([passed('ci/build')]);
      const { host, comments } = fakeHost();
      const [key] = effectsOf(host).due(log.state(), 'web-7');
      assert.ok(key);
      const posting = effectsOf(host);
      posting.due(log.state(), 'web-7');
      await posting.target.apply(effectKey.encode(key));
      // Killed before its ledger entry; the base moved and merges cleanly: the same record.
      baseChecked({});
      assert.deepStrictEqual(await post(effectsOf(host)), ['brief.1']);
      assert.equal(comments.length, 1);
    });

    it("finds this record's brief among two a kill left under its key", async () => {
      nip();
      finished([passed('ci/build')]);
      const { host, comments } = fakeHost();
      const apply = async (): Promise<void> => {
        const effects = effectsOf(host);
        const [key] = effects.due(log.state(), 'web-7');
        assert.ok(key);
        await effects.target.apply(effectKey.encode(key));
      };
      // Killed before its ledger entry, then the record changed and its brief was posted too,
      // and that driver was killed before its ledger entry as well.
      await apply();
      pending();
      finished([passed('ci/build'), passed('ci/late')]);
      await apply();
      assert.deepStrictEqual(await post(effectsOf(host)), ['brief.1']);
      assert.equal(comments.length, 2);
      const recorded = log
        .state()
        .effects.get(effectKey.encode({ batchId: 'web-7', effect: 'brief.1' })) as {
        comment: number;
      };
      assert.equal(recorded.comment, 102);
    });
  });

  describe('hidden as outdated (ADR 0229)', () => {
    const hiddenKey = (n: number) =>
      effectKey.encode({ batchId: 'web-7', effect: `brief.${n}.hidden` });
    /** A late check fails the ready head `from`, and a fix round pushes `commit` as round `round`. */
    const fixRound = (round = 2, commit = fixed, from = head): void => {
      pending(from);
      finished([passed('ci/test'), failed('ci/late')], from);
      accept({
        kind: 'fix_pull_request',
        batchId: 'web-7',
        pullRequest: url,
        head: from,
        cause: { kind: 'checks' },
      });
      nipFromImplement(round, commit);
    };

    it("hides the old head's brief once when a fix round pushes a new head, and posts only once the new head is ready", async () => {
      nip();
      const { host, comments, hides, asked } = fakeHost();
      const effects = effectsOf(host);
      finished([passed('ci/test')]);
      assert.deepStrictEqual(await post(effects), ['brief.1']);
      fixRound();
      assert.deepStrictEqual(await post(effects), ['brief.1.hidden']);
      assert.deepStrictEqual(asked, ['acme/web', 'acme/web']);
      assert.deepStrictEqual(await post(effects), []);
      assert.deepStrictEqual(hides, [101]);
      assert.deepStrictEqual(log.state().effects.get(hiddenKey(1)), {
        comment: 101,
        hidden: 'outdated',
      });
      finished([passed('ci/test'), passed('ci/late')], fixed);
      assert.deepStrictEqual(await post(effects), ['brief.2']);
      assert.deepStrictEqual(await post(effects), []);
      assert.deepStrictEqual(hides, [101]);
      assert.equal(comments.length, 2);
    });

    it("hides the brief once when a person pushed to the pull request's branch", async () => {
      nip();
      const { host, hides } = fakeHost();
      const effects = effectsOf(host);
      finished([passed('ci/test')]);
      assert.deepStrictEqual(await post(effects), ['brief.1']);
      baseChecked({ branchMoved: 'e'.repeat(40) });
      assert.deepStrictEqual(await post(effects), ['brief.1.hidden']);
      assert.deepStrictEqual(await post(effects), []);
      assert.deepStrictEqual(hides, [101]);
    });

    for (const nothing of [
      { empty: true },
      { refused: [{ commit: fixed, place: 'src/a.ts:1', kind: 'aws-key' }] },
    ]) {
      it(`hides a brief whose head a round moved, though a later round pushed nothing: ${Object.keys(nothing)[0]}`, async () => {
        nip();
        const { host, hides } = fakeHost();
        finished([passed('ci/test')]);
        assert.deepStrictEqual(await post(effectsOf(host)), ['brief.1']);
        // Round 2 moves the head, and its hide fails until round 3 pushes nothing.
        fixRound();
        ledger(pushKey('web-7', 3), {
          branch: 'foedrum/web-7/acme.web',
          commit: fixed,
          from: 'start',
          ...nothing,
        });
        assert.deepStrictEqual(await post(effectsOf(host)), ['brief.1.hidden']);
        assert.deepStrictEqual(hides, [101]);
      });
    }

    const pushOutcomes: { name: string; pushed: Record<string, unknown>; due: string[] }[] = [
      { name: 'an empty push of another commit', pushed: { commit: fixed, empty: true }, due: [] },
      {
        name: 'a refused push of another commit',
        pushed: {
          commit: fixed,
          refused: [{ commit: fixed, place: 'src/a.ts:1', kind: 'aws-key' }],
        },
        due: [],
      },
      {
        name: "a push that found someone else's commit",
        pushed: { commit: head, moved: 'e'.repeat(40) },
        due: ['brief.1.hidden'],
      },
      {
        name: 'a push that found the branch gone',
        pushed: { commit: head, gone: true },
        due: ['brief.1.hidden'],
      },
    ];
    for (const { name, pushed, due } of pushOutcomes) {
      it(`reads ${name} as ${due.length === 0 ? 'no move' : 'a moved head'} (regression test)`, async () => {
        nip();
        const effects = effectsOf(fakeHost().host);
        finished([passed('ci/test')]);
        assert.deepStrictEqual(await post(effects), ['brief.1']);
        ledger(pushKey('web-7', 2), { branch: 'foedrum/web-7/acme.web', from: 'start', ...pushed });
        assert.deepStrictEqual(await post(effects), due);
      });
    }

    it("hides nothing for a base check that found no one else's push (regression test)", async () => {
      nip();
      const { host, hides } = fakeHost();
      const effects = effectsOf(host);
      finished([passed('ci/test')]);
      assert.deepStrictEqual(await post(effects), ['brief.1']);
      baseChecked({});
      assert.deepStrictEqual(await post(effects), []);
      baseChecked({ conflicts: ['src/a.ts'] });
      assert.deepStrictEqual(await post(effects), []);
      assert.deepStrictEqual(hides, []);
    });

    it('hides nothing while a record of the same head goes pending or fails (regression test)', async () => {
      nip();
      const { host, hides } = fakeHost();
      const effects = effectsOf(host);
      finished([passed('ci/test')]);
      assert.deepStrictEqual(await post(effects), ['brief.1']);
      pending();
      assert.deepStrictEqual(await post(effects), []);
      finished([failed('ci/test')]);
      assert.deepStrictEqual(await post(effects), []);
      // A re-run passes it again: the very brief still holds.
      finished([passed('ci/test')]);
      assert.deepStrictEqual(await post(effects), []);
      assert.deepStrictEqual(hides, []);
    });

    for (const end of ['merged', 'closed'] as const) {
      it(`leaves the brief of a pull request that ${end} as it is (regression test)`, async () => {
        nip();
        const { host, hides } = fakeHost();
        const effects = effectsOf(host);
        finished([passed('ci/test')]);
        assert.deepStrictEqual(await post(effects), ['brief.1']);
        accept({
          kind: 'record',
          event: eventBuilders['pull_request.ended']({
            batchId: 'web-7',
            pullRequest: url,
            state: end,
          }),
        });
        // Even a push the ledger recorded after the end hides nothing.
        ledger(pushKey('web-7', 2), {
          branch: 'foedrum/web-7/acme.web',
          commit: fixed,
          from: 'start',
        });
        assert.deepStrictEqual(await post(effects), []);
        assert.deepStrictEqual(hides, []);
      });
    }

    it('hides an earlier brief of the same head once a later record posted its own', async () => {
      nip();
      const { host, hides } = fakeHost();
      const effects = effectsOf(host);
      finished([passed('ci/test')]);
      assert.deepStrictEqual(await post(effects), ['brief.1']);
      pending();
      finished([passed('ci/test'), passed('ci/late')]);
      assert.deepStrictEqual(await post(effects), ['brief.2']);
      assert.deepStrictEqual(await post(effects), ['brief.1.hidden']);
      assert.deepStrictEqual(await post(effects), []);
      assert.deepStrictEqual(hides, [101]);
    });

    it('records a brief a person deleted as gone, and never asks again', async () => {
      nip();
      const { host, comments, hides } = fakeHost();
      const effects = effectsOf(host);
      finished([passed('ci/test')]);
      assert.deepStrictEqual(await post(effects), ['brief.1']);
      comments.splice(0);
      baseChecked({ branchMoved: 'e'.repeat(40) });
      assert.deepStrictEqual(await post(effects), ['brief.1.hidden']);
      assert.deepStrictEqual(log.state().effects.get(hiddenKey(1)), { comment: 101, gone: true });
      assert.deepStrictEqual(await post(effects), []);
      assert.deepStrictEqual(hides, []);
    });

    it('hides once when a driver was killed between the hide and its record', async () => {
      nip();
      const { host, hides } = fakeHost();
      finished([passed('ci/test')]);
      assert.deepStrictEqual(await post(effectsOf(host)), ['brief.1']);
      fixRound();
      const killed = effectsOf(host);
      const [key] = killed.due(log.state(), 'web-7');
      assert.ok(key !== undefined);
      assert.equal(key.effect, 'brief.1.hidden');
      await killed.target.apply(effectKey.encode(key));
      // A new driver finds it hidden.
      assert.deepStrictEqual(await post(effectsOf(host)), ['brief.1.hidden']);
      assert.deepStrictEqual(hides, [101]);
      assert.deepStrictEqual(log.state().effects.get(hiddenKey(1)), {
        comment: 101,
        hidden: 'outdated',
      });
    });

    it('neither hides twice nor posts twice when a driver was killed between the hide and the next post', async () => {
      nip();
      const { host, comments, hides } = fakeHost();
      finished([passed('ci/test')]);
      assert.deepStrictEqual(await post(effectsOf(host)), ['brief.1']);
      fixRound();
      finished([passed('ci/test'), passed('ci/late')], fixed);
      const killed = effectsOf(host);
      const keys = killed.due(log.state(), 'web-7');
      assert.deepStrictEqual(
        keys.map(({ effect }) => effect),
        ['brief.1.hidden', 'brief.2'],
      );
      const [hide, next] = keys;
      assert.ok(hide !== undefined && next !== undefined);
      ledger(hide, await killed.target.apply(effectKey.encode(hide)));
      // Killed after the post reached the pull request, before its ledger entry.
      await killed.target.apply(effectKey.encode(next));
      assert.deepStrictEqual(await post(effectsOf(host)), ['brief.2']);
      assert.deepStrictEqual(await post(effectsOf(host)), []);
      assert.deepStrictEqual(hides, [101]);
      assert.equal(comments.length, 2);
    });

    it('posts a new brief, never taking a hidden one as current, when a later round pushes the first head again', async () => {
      nip();
      const { host, comments } = fakeHost();
      const effects = effectsOf(host);
      finished([passed('ci/test'), passed('ci/late')]);
      assert.deepStrictEqual(await post(effects), ['brief.1']);
      // Round 2 moves the head, which hides brief 1; round 3 pushes the first head again.
      fixRound(2, fixed, head);
      assert.deepStrictEqual(await post(effects), ['brief.1.hidden']);
      fixRound(3, head, fixed);
      finished([passed('ci/test'), passed('ci/late')]);
      assert.deepStrictEqual(await post(effects), ['brief.2']);
      assert.equal(comments.length, 2);
    });
  });

  describe('the status comment', () => {
    /** The status comment's text now, as its first revision would show it. */
    const statusText = async (): Promise<string> => {
      const bodies: string[] = [];
      const comments: StatusComments = {
        find: async () => undefined,
        read: async () => undefined,
        create: async (_repo, _issue, body) => {
          bodies.push(body);
          return 1;
        },
        edit: async () => 'gone',
      };
      const effects = statusEffects({
        brewery: 'acme/brewery',
        comments,
        recipes,
        clock: () => now,
      });
      const [key] = effects.due(log.state(), 'web-7');
      assert.ok(key);
      await effects.target.apply(effectKey.encode(key));
      return bodies[0] ?? '';
    };

    it('links the latest brief while it is of the latest record', async () => {
      nip();
      finished([passed('ci/build')]);
      await post(effectsOf(fakeHost().host));
      assert.ok(
        (await statusText()).includes(
          `- <${url}> passed its checks on \`aaaaaaaa\`; is ready to merge on \`aaaaaaaa\`: <${url}#issuecomment-101>`,
        ),
      );
      pending();
      assert.doesNotMatch(await statusText(), /is ready to merge/);
    });

    it('says the brief no longer holds while a re-run of its head fails, and to wait for it (review of #944)', async () => {
      nip();
      finished([passed('ci/build')]);
      await post(effectsOf(fakeHost().host));
      pending();
      finished([failed('ci/build')]);
      const text = await statusText();
      assert.ok(
        text.includes(
          `is not ready to merge yet: its merge brief <${url}#issuecomment-101> no longer holds on \`aaaaaaaa\``,
        ),
        text,
      );
      assert.ok(text.includes(`Next: wait for <${url}>'s merge brief`), text);
      assert.doesNotMatch(text, /no merge brief/);
    });

    it('links no brief once a later record is ready and its brief is not posted yet (regression test)', async () => {
      nip();
      finished([passed('ci/build')]);
      assert.deepStrictEqual(await post(effectsOf(fakeHost().host)), ['brief.1']);
      assert.match(await statusText(), /is ready to merge/);
      pending();
      finished([passed('ci/build'), passed('ci/late')]);
      assert.doesNotMatch(await statusText(), /is ready to merge/);
    });

    it('links the brief of a later head ready with the same checks (regression test)', async () => {
      nip();
      const { host } = fakeHost();
      finished([passed('ci/test')]);
      assert.deepStrictEqual(await post(effectsOf(host)), ['brief.1']);
      // A re-run fails it, and the fix round's head passes the very same check.
      pending();
      finished([failed('ci/test')]);
      accept({
        kind: 'fix_pull_request',
        batchId: 'web-7',
        pullRequest: url,
        head,
        cause: { kind: 'checks' },
      });
      nipFromImplement(2, fixed);
      finished([passed('ci/test')], fixed);
      assert.deepStrictEqual(await post(effectsOf(host)), ['brief.1.hidden', 'brief.2']);
      assert.ok(
        (await statusText()).includes(
          `is ready to merge on \`ffffffff\`: <${url}#issuecomment-102>`,
        ),
      );
    });

    it('says the open pull request has no merge brief while none is current (ADR 0229)', async () => {
      nip();
      // On the pull request's one line, after what its checks say.
      const notReady = (text: string): boolean =>
        text
          .split('\n')
          .some(
            (line) =>
              line.startsWith(`- <${url}> `) &&
              line.endsWith('is not ready to merge yet: no merge brief'),
          );
      // Its checks are pending.
      pending();
      assert.ok(notReady(await statusText()));
      const { host } = fakeHost();
      finished([passed('ci/test')]);
      assert.deepStrictEqual(await post(effectsOf(host)), ['brief.1']);
      assert.doesNotMatch(await statusText(), /not ready to merge/);
      // A fix round moves the head: brief 1 is hidden, and never linked again.
      pending();
      finished([passed('ci/test'), failed('ci/late')]);
      accept({
        kind: 'fix_pull_request',
        batchId: 'web-7',
        pullRequest: url,
        head,
        cause: { kind: 'checks' },
      });
      nipFromImplement(2, fixed);
      assert.deepStrictEqual(await post(effectsOf(host)), ['brief.1.hidden']);
      const moved = await statusText();
      assert.ok(notReady(moved));
      assert.doesNotMatch(moved, /issuecomment-101/);
      finished([passed('ci/test'), passed('ci/late')], fixed);
      assert.deepStrictEqual(await post(effectsOf(host)), ['brief.2']);
      const ready = await statusText();
      assert.ok(ready.includes(`is ready to merge on \`ffffffff\`: <${url}#issuecomment-102>`));
      assert.doesNotMatch(ready, /not ready to merge/);
    });

    it('says nothing of a brief once its pull request merged (ADR 0229)', async () => {
      nip();
      assert.ok(
        (await statusText()).includes(`- <${url}> is not ready to merge yet: no merge brief`),
      );
      accept({
        kind: 'record',
        event: eventBuilders['pull_request.ended']({
          batchId: 'web-7',
          pullRequest: url,
          state: 'merged',
        }),
      });
      assert.doesNotMatch(await statusText(), /merge brief/);
    });
  });

  describe('its limits (regression tests)', () => {
    const blocked = (findings: TastingFinding[]): Ending => ({
      kind: 'blocked',
      blockerKind: 'findings',
      summary: 'Changes asked',
      findings,
    });
    const at = (n: number): TastingFinding => ({
      severity: 'major',
      why: `Finding ${n}`,
      introduced: true,
      confidence: 0.9,
      file: `src/f${n}.ts`,
    });

    it('lists 30 dispositions and counts the rest', async () => {
      order('lined');
      run('implement');
      run('taste', blocked(Array.from({ length: 31 }, (_, n) => at(n))));
      run('implement', {
        kind: 'succeeded',
        output: {
          status: 'done',
          summary: 'Fixed',
          assumptions: [],
          dispositions: Array.from({ length: 31 }, (_, n) => ({
            file: `src/f${n}.ts`,
            disposition: 'fixed',
          })),
        },
      });
      run('taste', tasting(), { commit: head });
      open();
      finished([passed('ci/build')]);
      const body = await brief();
      assert.match(body, /- `taste`: fixed at src\/f29\.ts\n- and 1 more\n/);
      assert.doesNotMatch(body, /src\/f30\.ts/);
    });

    it('lists ten findings a skip left open and counts the rest', async () => {
      order('strict');
      run('implement');
      run('taste', blocked(Array.from({ length: 14 }, (_, n) => at(n))));
      accept({ kind: 'skip', batchId: 'web-7', by: 'ann', via: 'terminal' });
      open();
      finished([passed('ci/build')]);
      const body = await brief();
      assert.match(
        body,
        /left open by a skip: major in src\/f9\.ts: Finding 9\n- `taste`: left open by a skip: and 4 more/,
      );
      assert.doesNotMatch(body, /src\/f10\.ts/);
    });

    it('says a hundred checks in one line, however long their links, so the brief is not cut (#1200)', async () => {
      nip();
      const long = (n: number) =>
        `https://github.com/acme/web/actions/runs/${n}?${'x'.repeat(1_900)}`;
      finished(Array.from({ length: 100 }, (_, n) => passed(`ci/${n}`, long(n))));
      const body = await brief();
      assert.match(body, /^- All 100 checks passed on `aaaaaaaa`\.$/m);
      assert.doesNotMatch(body, /the rest is cut|actions\/runs/);
      assert.ok(body.length < 10_000, `${body.length}`);
    });
  });

  describe('the steps that did not pass (regression tests)', () => {
    it('says a step a person skipped after it failed, with its attempt', async () => {
      order('late');
      run('implement');
      run('taste', tasting(), { commit: head });
      run('fix', { kind: 'failed', retryable: true, reason: 'boom' });
      run('fix', { kind: 'failed', retryable: true, reason: 'boom' });
      assert.equal(batch().lane.kind, 'stuck');
      accept({ kind: 'skip', batchId: 'web-7', by: 'ann', via: 'terminal' });
      open();
      finished([passed('ci/build')]);
      assert.match(
        await brief(),
        /- `fix`: did not pass: its attempt 2 failed, and a person's skip went past it\./,
      );
    });

    it('says no Taster tasted a change of a recipe without one', async () => {
      order('bare');
      run('implement');
      open();
      finished([passed('ci/build')]);
      const body = await brief();
      assert.match(body, /- No Taster tasted this change\./);
      assert.match(body, /\*\*Findings\*\*\nNo finding was recorded\./);
    });
  });
  describe('ready for review while its brief is current (ADR 0350)', () => {
    const keyOf = (effect: string) => effectKey.encode({ batchId: 'web-7', effect });
    /** A code host of one pull request, a draft unless `draftless`, that logs what it was asked. */
    const fakeDrafts = (draftless = false) => {
      let draft = !draftless;
      const asked: string[] = [];
      const drafts: PullRequestDrafts = {
        isDraft: async (pullRequest) => {
          asked.push(`isDraft ${pullRequest}`);
          return draft;
        },
        markReady: async (pullRequest) => {
          asked.push(`markReady ${pullRequest}`);
          draft = false;
        },
        markDraft: async (pullRequest) => {
          asked.push(`markDraft ${pullRequest}`);
          if (draftless) return 'draftless';
          draft = true;
          return 'draft';
        },
      };
      return { drafts, asked, set: (to: boolean) => (draft = to) };
    };
    /** The briefs due, then the draft states due, each applied and recorded as a driver does. */
    const both = async (drafts: PullRequestDrafts): Promise<string[]> => [
      ...(await post(effectsOf(fakeHost().host))),
      ...(await post(readyForReviewEffects({ host: drafts }))),
    ];
    /** A late check fails the ready head, and a fix round pushes `fixed` as round 2. */
    const fixRound = (): void => {
      pending();
      finished([passed('ci/test'), failed('ci/late')]);
      accept({
        kind: 'fix_pull_request',
        batchId: 'web-7',
        pullRequest: url,
        head,
        cause: { kind: 'checks' },
      });
      nipFromImplement(2, fixed);
    };

    it('marks the pull request ready for review once its merge brief is posted, and only then', async () => {
      nip();
      const { drafts, asked } = fakeDrafts();
      pending();
      assert.deepStrictEqual(await both(drafts), []);
      finished([passed('ci/test')]);
      assert.deepStrictEqual(await both(drafts), ['brief.1', 'brief.1.ready.1']);
      assert.deepStrictEqual(asked, [`isDraft ${url}`, `markReady ${url}`]);
      assert.deepStrictEqual(log.state().effects.get(keyOf('brief.1.ready.1')), { ready: true });
      assert.deepStrictEqual(await both(drafts), []);
    });

    it('the look-before-merging line holds the pull request a draft in no case: regression test', async () => {
      // Every kind recorded at once, sensitive paths too.
      nip(
        {},
        { count: 1, files: ['src/auth/login.ts'] },
        {
          dependencies: {
            count: 1,
            changes: [{ manifest: 'package.json', kind: 'added', name: 'undici', to: '6.0.0' }],
          },
          locks: { count: 1, files: ['package-lock.json'] },
          ci: { count: 1, files: ['.github/workflows/ci.yml'] },
          migrations: { count: 1, files: ['db/migrations/1.sql'] },
        },
      );
      const { drafts, asked } = fakeDrafts();
      finished([passed('ci/test')]);
      assert.deepStrictEqual(await both(drafts), ['brief.1', 'brief.1.ready.1']);
      assert.deepStrictEqual(asked, [`isDraft ${url}`, `markReady ${url}`]);
    });

    /** The intake records review `id` of the pull request, which asks for changes. */
    const reviewed = (id = 81): void =>
      accept({
        kind: 'record',
        event: eventBuilders['pull_request.reviews_read']({
          batchId: 'web-7',
          pullRequest: url,
          reviews: [{ id, by: 'ann', body: 'Name the flag.', comments: [] }],
        }),
      });
    const sentBack = (id: number, on = head): void =>
      accept({
        kind: 'fix_pull_request',
        batchId: 'web-7',
        pullRequest: url,
        head: on,
        cause: { kind: 'review', reviews: [id] },
      });

    it('gives no merge brief and no ready mark while a recorded review has to start a fix round', async () => {
      nip();
      const { drafts, asked } = fakeDrafts();
      finished([passed('ci/test')]);
      reviewed();
      assert.equal(readyOf(log.state(), batch()), undefined);
      assert.deepStrictEqual(await both(drafts), []);
      assert.deepStrictEqual(asked, []);
      // Once a round acted on it, the review holds nothing back.
      sentBack(81);
      nipFromImplement(2, fixed);
      finished([passed('ci/test')], fixed);
      assert.deepStrictEqual(await both(drafts), ['brief.1', 'brief.1.ready.1']);
    });

    it('marks no pull request ready whose brief was posted before a review that has to start a fix round', async () => {
      nip();
      const { drafts, asked } = fakeDrafts();
      finished([passed('ci/test')]);
      assert.deepStrictEqual(await post(effectsOf(fakeHost().host)), ['brief.1']);
      reviewed();
      assert.deepStrictEqual(await post(readyForReviewEffects({ host: drafts })), []);
      assert.deepStrictEqual(asked, []);
    });

    it('turns a pull request marked ready back into a draft once a review is recorded, before its fix round starts', async () => {
      nip();
      const { drafts, asked } = fakeDrafts();
      finished([passed('ci/test')]);
      assert.deepStrictEqual(await both(drafts), ['brief.1', 'brief.1.ready.1']);
      reviewed();
      // No fix round yet: the batch still waits on its pull request.
      assert.equal(batch().lane.kind, 'on_tap');
      assert.deepStrictEqual(await post(readyForReviewEffects({ host: drafts })), [
        'brief.1.draft.1',
      ]);
      assert.deepStrictEqual(asked.slice(2), [`isDraft ${url}`, `markDraft ${url}`]);
    });

    it('gives no merge brief while a pause holds the fix round of a recorded review', async () => {
      nip();
      finished([passed('ci/test')]);
      reviewed();
      // `foedrum pause --all`: the round waits, and still has to start.
      accept(pauseCommand());
      assert.deepStrictEqual(await post(effectsOf(fakeHost().host)), []);
      assert.equal(readyOf(log.state(), batch()), undefined);
    });

    it("posts the brief of a head a person's skip left, whatever a later review asks", async () => {
      // One round back from the pull request: the second review finds none left.
      order('lined');
      run('implement');
      run('taste', tasting(), { commit: head });
      open();
      finished([passed('ci/test')]);
      reviewed(81);
      sentBack(81);
      run('implement');
      run('taste', tasting(), { commit: fixed });
      open(2, fixed);
      finished([passed('ci/test')], fixed);
      reviewed(90);
      sentBack(90, fixed);
      assert.equal(batch().lane.kind, 'stuck');
      accept({ kind: 'skip', batchId: 'web-7', by: 'ann', via: 'terminal' });
      assert.equal(batch().lane.kind, 'on_tap');
      assert.deepStrictEqual(await post(effectsOf(fakeHost().host)), ['brief.1']);
    });

    it('posts the brief of a recipe with no way back, whose recorded review starts no fix round', async () => {
      order('bare');
      run('implement');
      open();
      finished([passed('ci/test')]);
      reviewed();
      assert.deepStrictEqual(await post(effectsOf(fakeHost().host)), ['brief.1']);
    });

    it('records as ready, without marking it, a pull request that is no draft', async () => {
      nip();
      // A repository that cannot have drafts opened it ready.
      const { drafts, asked } = fakeDrafts(true);
      finished([passed('ci/test')]);
      assert.deepStrictEqual(await both(drafts), ['brief.1', 'brief.1.ready.1']);
      assert.deepStrictEqual(asked, [`isDraft ${url}`]);
      assert.deepStrictEqual(log.state().effects.get(keyOf('brief.1.ready.1')), { ready: true });
    });

    it('turns it back into a draft once a fix round outdates its brief, and ready again with the next', async () => {
      nip();
      const { drafts, asked } = fakeDrafts();
      finished([passed('ci/test')]);
      assert.deepStrictEqual(await both(drafts), ['brief.1', 'brief.1.ready.1']);
      fixRound();
      assert.deepStrictEqual(await both(drafts), ['brief.1.hidden', 'brief.1.draft.1']);
      assert.deepStrictEqual(log.state().effects.get(keyOf('brief.1.draft.1')), { draft: true });
      assert.deepStrictEqual(await both(drafts), []);
      finished([passed('ci/test'), passed('ci/late')], fixed);
      assert.deepStrictEqual(await both(drafts), ['brief.2', 'brief.2.ready.1']);
      assert.deepStrictEqual(asked, [
        `isDraft ${url}`,
        `markReady ${url}`,
        `isDraft ${url}`,
        `markDraft ${url}`,
        `isDraft ${url}`,
        `markReady ${url}`,
      ]);
    });

    it('turns it back into a draft while a re-run of the same head fails, and ready again once it passes (review of #944)', async () => {
      nip();
      const { drafts, asked } = fakeDrafts();
      finished([passed('ci/test')]);
      assert.deepStrictEqual(await both(drafts), ['brief.1', 'brief.1.ready.1']);
      pending();
      finished([failed('ci/test')]);
      assert.deepStrictEqual(await both(drafts), ['brief.1.draft.1']);
      assert.deepStrictEqual(await both(drafts), []);
      pending();
      finished([passed('ci/test')]);
      assert.deepStrictEqual(await both(drafts), ['brief.1.ready.2']);
      assert.deepStrictEqual(asked, [
        `isDraft ${url}`,
        `markReady ${url}`,
        `isDraft ${url}`,
        `markDraft ${url}`,
        `isDraft ${url}`,
        `markReady ${url}`,
      ]);
    });

    it('turns it back into a draft once a failing check sends its batch back, before the fix round pushes (review of #944)', async () => {
      nip();
      const { drafts, asked } = fakeDrafts();
      finished([passed('ci/test')]);
      assert.deepStrictEqual(await both(drafts), ['brief.1', 'brief.1.ready.1']);
      pending();
      finished([passed('ci/test'), failed('ci/late')]);
      accept({
        kind: 'fix_pull_request',
        batchId: 'web-7',
        pullRequest: url,
        head,
        cause: { kind: 'checks' },
      });
      assert.equal(batch().lane.kind, 'brewing');
      assert.deepStrictEqual(await post(readyForReviewEffects({ host: drafts })), [
        'brief.1.draft.1',
      ]);
      assert.deepStrictEqual(asked.slice(2), [`isDraft ${url}`, `markDraft ${url}`]);
    });

    it('turns it back into a draft once a review that asks for changes sends its batch back (ADR 0382): regression test', async () => {
      nip();
      const { drafts, asked } = fakeDrafts();
      finished([passed('ci/test')]);
      assert.deepStrictEqual(await both(drafts), ['brief.1', 'brief.1.ready.1']);
      const review = { id: 81, by: 'ann', body: 'Name the flag.', comments: [] };
      accept({
        kind: 'record',
        event: eventBuilders['pull_request.reviews_read']({
          batchId: 'web-7',
          pullRequest: url,
          reviews: [review],
        }),
      });
      accept({
        kind: 'fix_pull_request',
        batchId: 'web-7',
        pullRequest: url,
        head,
        cause: { kind: 'review', reviews: [81] },
      });
      assert.equal(batch().lane.kind, 'brewing');
      assert.deepStrictEqual(await post(readyForReviewEffects({ host: drafts })), [
        'brief.1.draft.1',
      ]);
      assert.deepStrictEqual(asked.slice(2), [`isDraft ${url}`, `markDraft ${url}`]);
    });

    it('leaves a merged pull request as it is, though its brief is no longer current: regression test', async () => {
      nip();
      const { drafts, asked } = fakeDrafts();
      finished([passed('ci/test')]);
      assert.deepStrictEqual(await both(drafts), ['brief.1', 'brief.1.ready.1']);
      accept({
        kind: 'record',
        event: eventBuilders['pull_request.ended']({
          batchId: 'web-7',
          pullRequest: url,
          state: 'merged',
        }),
      });
      assert.deepStrictEqual(await post(readyForReviewEffects({ host: drafts })), []);
      assert.deepStrictEqual(asked, [`isDraft ${url}`, `markReady ${url}`]);
    });

    /** One intake pass over this log that reads draft states from `drafts`, with nothing to order. */
    const poll = async (drafts: PullRequestDrafts): Promise<IntakeNotice[]> => {
      const notices: IntakeNotice[] = [];
      await createIntake({
        log,
        brewery: 'acme/brewery',
        tracker: {
          issues: async () => [],
          pullRequest: async () => 'open',
          labelsAdded: async () => [],
          blockers: async () => [],
        },
        claims: fakeGitHub().host,
        claimant: { brewery: 'acme/brewery', login: 'ann' },
        authors: ['ann'],
        repositories: [{ repo: 'acme/web', alias: 'web', filter: { labels: ['foedrum'] } }],
        capacity: 1,
        clock: () => now,
        report: (notice) => notices.push(notice),
        drafts,
      }).poll();
      return notices;
    };
    const held = (): boolean => draftHeld(log.state(), 'web-7');

    it("records a person's hold of a ready pull request turned into a draft while its brief stays current, so no surface says to merge it", async () => {
      nip();
      const { drafts, asked, set } = fakeDrafts();
      finished([passed('ci/test')]);
      assert.deepStrictEqual(await both(drafts), ['brief.1', 'brief.1.ready.1']);
      // Nothing else changes: no new head, check or review.
      set(true);
      await poll(drafts);
      assert.equal(held(), true);
      assert.equal(mergeWaits(log.state(), batch(), recipes).get(url), 'draft');
      assert.deepStrictEqual(await both(drafts), []);
      assert.deepStrictEqual(
        asked.filter((line) => line.startsWith('mark')),
        [`markReady ${url}`],
      );
    });

    it('records no hold while the pull request it marked ready is still ready', async () => {
      nip();
      const { drafts } = fakeDrafts();
      finished([passed('ci/test')]);
      assert.deepStrictEqual(await both(drafts), ['brief.1', 'brief.1.ready.1']);
      await poll(drafts);
      assert.equal(held(), false);
      assert.equal(mergeWaits(log.state(), batch(), recipes).get(url), undefined);
    });

    it('records no hold of the draft it opened, before it marks it ready', async () => {
      nip();
      const { drafts } = fakeDrafts();
      finished([passed('ci/test')]);
      assert.deepStrictEqual(await post(effectsOf(fakeHost().host)), ['brief.1']);
      await poll(drafts);
      assert.equal(held(), false);
      assert.deepStrictEqual(await both(drafts), ['brief.1.ready.1']);
    });

    it('records no hold of the draft it turned the pull request back into, before it marks it ready again', async () => {
      nip();
      const { drafts } = fakeDrafts();
      finished([passed('ci/test')]);
      assert.deepStrictEqual(await both(drafts), ['brief.1', 'brief.1.ready.1']);
      pending();
      finished([failed('ci/test')]);
      assert.deepStrictEqual(await both(drafts), ['brief.1.draft.1']);
      pending();
      finished([passed('ci/test')]);
      await poll(drafts);
      assert.equal(held(), false);
      assert.deepStrictEqual(await both(drafts), ['brief.1.ready.2']);
    });

    it('reports a draft state the intake cannot read, and records no hold', async () => {
      nip();
      const { drafts } = fakeDrafts();
      finished([passed('ci/test')]);
      assert.deepStrictEqual(await both(drafts), ['brief.1', 'brief.1.ready.1']);
      const notices = await poll({
        ...drafts,
        isDraft: async () => {
          throw new Error('GitHub did not answer');
        },
      });
      assert.ok(
        notices.some((notice) => notice.kind === 'failed' && notice.what.includes(url)),
        JSON.stringify(notices.map(({ kind }) => kind)),
      );
      assert.equal(held(), false);
    });

    it('records a draft it finds a draft already as held, without turning it', async () => {
      nip();
      const { drafts, asked, set } = fakeDrafts();
      finished([passed('ci/test')]);
      assert.deepStrictEqual(await both(drafts), ['brief.1', 'brief.1.ready.1']);
      fixRound();
      set(true);
      assert.deepStrictEqual(await both(drafts), ['brief.1.hidden', 'brief.1.draft.1']);
      assert.ok(!asked.includes(`markDraft ${url}`));
      assert.deepStrictEqual(log.state().effects.get(keyOf('brief.1.draft.1')), { held: true });
    });

    describe('a turn back into a draft that landed and was not recorded', () => {
      /**
       * The first pass turns the pull request into a draft and is given up before it records the
       * mark; the next pass, on the same effects value, finds that draft and records it.
       */
      const landedUnrecorded = async () => {
        nip();
        const { drafts, asked } = fakeDrafts();
        const giveUp = new Error('the pass was given up after the mark landed');
        const failing: PullRequestDrafts = {
          ...drafts,
          markDraft: async (pullRequest, signal) => {
            await drafts.markDraft(pullRequest, signal);
            throw giveUp;
          },
        };
        finished([passed('ci/test')]);
        assert.deepStrictEqual(await both(drafts), ['brief.1', 'brief.1.ready.1']);
        fixRound();
        const effects = readyForReviewEffects({ host: failing });
        await assert.rejects(post(effects), giveUp);
        // The draft is on the code host, and nothing of it is in the ledger.
        assert.ok(await drafts.isDraft(url));
        assert.ok(!log.state().effects.has(keyOf('brief.1.draft.1')));
        assert.deepStrictEqual(await post(effects), ['brief.1.draft.1']);
        return { drafts, asked };
      };

      it('is recorded as Foedrum turning it back, not as a person holding it: regression test', async () => {
        await landedUnrecorded();
        assert.deepStrictEqual(log.state().effects.get(keyOf('brief.1.draft.1')), { draft: true });
      });

      it('leaves the next current brief to mark the pull request ready again: regression test', async () => {
        const { drafts, asked } = await landedUnrecorded();
        finished([passed('ci/test'), passed('ci/late')], fixed);
        const keys = await both(drafts);
        assert.ok(keys.includes('brief.2.ready.1'), keys.join(', '));
        assert.deepStrictEqual(
          asked.filter((line) => line.startsWith('markReady')),
          [`markReady ${url}`, `markReady ${url}`],
        );
        assert.ok(!(await drafts.isDraft(url)));
      });
    });

    it('keeps a pull request a person turned back into a draft a draft when its next brief is current, and the brief still posts', async () => {
      nip();
      const { drafts, asked, set } = fakeDrafts();
      finished([passed('ci/test')]);
      assert.deepStrictEqual(await both(drafts), ['brief.1', 'brief.1.ready.1']);
      // A person holds the pull request: a draft again, before the fix round outdates its brief.
      set(true);
      fixRound();
      await both(drafts);
      finished([passed('ci/test'), passed('ci/late')], fixed);
      const keys = await both(drafts);
      assert.ok(keys.includes('brief.2'), keys.join(', '));
      assert.deepStrictEqual(
        asked.filter((line) => line.startsWith('markReady')),
        [`markReady ${url}`],
      );
      assert.ok(await drafts.isDraft(url));
    });

    it('records a repository that cannot have drafts as draftless', async () => {
      nip();
      const { drafts } = fakeDrafts(true);
      finished([passed('ci/test')]);
      assert.deepStrictEqual(await both(drafts), ['brief.1', 'brief.1.ready.1']);
      fixRound();
      assert.deepStrictEqual(await both(drafts), ['brief.1.hidden', 'brief.1.draft.1']);
      assert.deepStrictEqual(log.state().effects.get(keyOf('brief.1.draft.1')), {
        draftless: true,
      });
    });

    it('leaves the pull request as it is once someone else pushed to it', async () => {
      nip();
      const { drafts, asked } = fakeDrafts();
      finished([passed('ci/test')]);
      assert.deepStrictEqual(await both(drafts), ['brief.1', 'brief.1.ready.1']);
      baseChecked({ branchMoved: 'e'.repeat(40) });
      assert.deepStrictEqual(await both(drafts), ['brief.1.hidden']);
      assert.deepStrictEqual(asked, [`isDraft ${url}`, `markReady ${url}`]);
    });

    describe('a head someone else pushed, whose checks are recorded before any base check (#2038)', () => {
      const foreign = 'e'.repeat(40);

      it('leaves the pull request ready once the foreign head’s checks finish', async () => {
        nip();
        const { drafts, asked } = fakeDrafts();
        finished([passed('ci/test')]);
        assert.deepStrictEqual(await both(drafts), ['brief.1', 'brief.1.ready.1']);
        pending(foreign);
        finished([passed('ci/test')], foreign);
        assert.deepStrictEqual(await both(drafts), []);
        assert.deepStrictEqual(asked, [`isDraft ${url}`, `markReady ${url}`]);
        assert.equal(await drafts.isDraft(url), false);
      });

      it('leaves the pull request ready while the foreign head’s checks still run', async () => {
        nip();
        const { drafts, asked } = fakeDrafts();
        finished([passed('ci/test')]);
        assert.deepStrictEqual(await both(drafts), ['brief.1', 'brief.1.ready.1']);
        pending(foreign);
        assert.deepStrictEqual(await both(drafts), []);
        assert.deepStrictEqual(asked, [`isDraft ${url}`, `markReady ${url}`]);
      });
    });

    it('keeps it ready when a later record of the same head posts its own brief', async () => {
      nip();
      const { drafts, asked } = fakeDrafts();
      finished([passed('ci/test')]);
      assert.deepStrictEqual(await both(drafts), ['brief.1', 'brief.1.ready.1']);
      pending();
      finished([passed('ci/test'), passed('ci/late')]);
      assert.deepStrictEqual(await both(drafts), ['brief.2', 'brief.2.ready.1']);
      assert.deepStrictEqual(await both(drafts), ['brief.1.hidden']);
      assert.ok(!asked.includes(`markDraft ${url}`));
    });

    it('turns back no brief that was never marked ready', async () => {
      nip();
      const { drafts, asked } = fakeDrafts();
      finished([passed('ci/test')]);
      assert.deepStrictEqual(await post(effectsOf(fakeHost().host)), ['brief.1']);
      fixRound();
      assert.deepStrictEqual(await both(drafts), ['brief.1.hidden']);
      assert.deepStrictEqual(asked, []);
    });
  });
});
