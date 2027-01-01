// What the record of a step's files does where its specification does not go: a resumed or a prove
// attempt, a Brewery order's checkouts, what git answers for a checkout, a host that is not
// github.com, and the cuts of a long list. Fakes of git and the worktrees: no process starts.

import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import { runServe } from '../../src/cli/serve.ts';
import { serveSetup } from '../../src/cli/serve-config.ts';
import { serveShell } from '../../src/cli/serve-shell.ts';
import { type AttemptRef, attemptKey } from '../../src/engine/attempt-key.ts';
import type { AttemptEnd, BrewerRunner } from '../../src/engine/brewer-runner.ts';
import { FOEDRUM_DEFAULTS, readBreweryFiles } from '../../src/engine/brewery-files.ts';
import { createCommandLog } from '../../src/engine/command-log.ts';
import { type DriverOptions, openDriver } from '../../src/engine/driver.ts';
import { createAttemptStarts } from '../../src/engine/driver-starts.ts';
import { fold } from '../../src/engine/fold.ts';
import { loadRecipes } from '../../src/engine/recipe-files.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import { renderStatus } from '../../src/engine/status-comment.ts';
import { briefFileLines, statusFileLines } from '../../src/engine/step-file-lines.ts';
import type { StepFiles, StepRead } from '../../src/engine/step-files.ts';
import type { Event } from '../../src/schemas/events.ts';
import { committedIn } from '../../src/workspace/committed-file.ts';
import type { Git } from '../../src/workspace/git.ts';
import { failed, fakeGit, ok } from '../helpers/attempt-worktrees.ts';
import { defaultLimits } from '../helpers/brewing.ts';
import { eventBuilders, recipeChosenBy } from '../helpers/events.ts';
import { fakeLock } from '../helpers/fake-lock.ts';
import { fakeRecipe, fakeRecipes } from '../helpers/fake-recipes.ts';
import { fakeWorktrees } from '../helpers/fake-worktrees.ts';
import { serveInputs } from '../helpers/serve-brewery.ts';
import { serveFixture } from '../helpers/serve-fixture.ts';
import { blobId, recordedFile } from '../helpers/step-files.ts';
import { makeTempDir } from '../helpers/temp-dir.ts';

const NOW = new Date('2026-12-29T12:00:00.000Z');
const LATER = '2099-01-01T00:00:00.000Z';
const SESSION = '0f8fad5b-d9cb-469f-a165-708677289500';
const COMMIT = 'c'.repeat(40);

/** The files a step reads, their recipe holding `text`. */
const readOf = (text: string): StepRead => ({
  recipe: { name: 'half', path: 'recipes/half.jsonc', text },
  brewer: { name: 'scout', path: 'brewers/scout.md', text: 'Look.\n' },
  lenses: [],
});

const recipes = fakeRecipes({ half: fakeRecipe({ steps: ['plan'] }) });
const reading = (text: string) => ({ ...recipes, stepFiles: () => readOf(text) });

const worktree = (name: string) => ({
  repo: `acme/${name}`,
  base: 'origin/main',
  manager: fakeWorktrees({ root: name }),
});

/** The versions of the recipe each start recorded, attempt by attempt. */
const versionsStarted = (events: readonly Event[]): (string | undefined)[] =>
  events.flatMap((event) => (event.type === 'step.started' ? [event.files?.recipe.version] : []));

/**
 * Runs the plan step of a batch of `half`, its recipe holding another text at each attempt; with
 * `crash`, the first attempt crashes after its session began, and the second runs.
 */
const plan = async (options: Partial<DriverOptions>, { crash = false } = {}) => {
  const store = openSqliteEventStore(':memory:');
  const intake = createCommandLog({ store, recipes });
  intake.issue({ kind: 'order', batchId: 'b1', order: { issue: 1 } }, NOW);
  intake.issue(
    { kind: 'route', batchId: 'b1', recipe: 'half', reason: 'label', source: 'label' },
    NOW,
  );
  const running = new Map<string, (end: AttemptEnd) => void>();
  const runner: BrewerRunner = {
    start: ({ ref }) => ({
      ended: new Promise<AttemptEnd>((resolve) => running.set(attemptKey.encode(ref), resolve)),
      stop: () => {},
    }),
    progress: () => undefined,
  };
  const driver = await openDriver({
    store,
    runner,
    recipes,
    recipesOf: ({ attempt }) => reading(`attempt ${attempt}\n`),
    clock: () => NOW,
    lock: () => fakeLock('cellar'),
    takes: () => true,
    reads: () => true,
    resumes: () => true,
    stateBranch: { flush: async () => ({ kind: 'unchanged' }) },
    limits: () => defaultLimits,
    report: () => {},
    ...options,
  });
  try {
    await driver.drive();
    if (crash) {
      const first: AttemptRef = { batchId: 'b1', stepId: 'plan', attempt: 1 };
      running.get(attemptKey.encode(first))?.({
        session: { sessionId: SESSION, model: 'claude-sonnet-5-6', claudeVersion: '2.1.301' },
        ending: { kind: 'failed', retryable: true, reason: 'claude crashed' },
      });
      await driver.drive();
    }
    return store.eventsAfter(0).map(({ event }) => event);
  } finally {
    driver.close();
    store.close();
  }
};

describe('the record of the files of an attempt that starts in no new worktree', () => {
  it('is made without any worktree manager too', async () => {
    assert.deepStrictEqual(versionsStarted(await plan({})), [blobId('attempt 1\n')]);
  });

  it('is made for a Brewery order’s checkouts', async () => {
    const events = await plan({ worktrees: [worktree('app'), worktree('web')] });

    assert.deepStrictEqual(versionsStarted(events), [blobId('attempt 1\n')]);
  });

  for (const [where, worktrees] of [
    ['worktree', ['app']],
    ['checkouts', ['app', 'web']],
  ] as const) {
    it(`of a resumed session in its ${where} is that session’s own, which reads nothing again`, async () => {
      const events = await plan({ worktrees: worktrees.map(worktree) }, { crash: true });

      const [first, second] = events.flatMap((event) =>
        event.type === 'step.started' ? [event.session] : [],
      );
      assert.equal(second?.resumes, first?.id);
      assert.ok(second?.resumes, 'the second attempt resumes the first one’s session');
      assert.deepStrictEqual(versionsStarted(events), [
        blobId('attempt 1\n'),
        blobId('attempt 1\n'),
      ]);
    });
  }

  it('of a prove attempt is made of the step it proves', async () => {
    const source = { batchId: 'b1', stepId: 'plan', attempt: 1 };
    const prove = { batchId: 'b1', stepId: 'check', attempt: 1 };
    const state = fold([
      eventBuilders['batch.ordered']({ batchId: 'b1', order: { issue: 1 }, routeBy: LATER }),
      recipeChosenBy.label({ batchId: 'b1', recipe: 'half', reason: 'label' }),
      eventBuilders['step.scheduled']({ ...source, deadlineAt: LATER }),
      eventBuilders['step.started']({ ...source }),
      eventBuilders['step.finished']({
        ...source,
        outcome: { kind: 'failed', retryable: true, reason: 'crash' },
      }),
      eventBuilders['step.scheduled']({ ...prove, deadlineAt: LATER }),
      eventBuilders['proof.chosen']({
        ...prove,
        source: { batch: 'b1', step: 'plan', attempt: 1 },
      }),
    ]);
    const asked: string[] = [];
    let recorded: StepFiles | undefined;
    const store = openSqliteEventStore(':memory:');
    const starts = createAttemptStarts({
      state: () => state,
      store,
      clock: () => NOW,
      owner: 'cellar',
      openedAt: NOW.getTime(),
      expired: [],
      recipes: {
        ...recipes,
        stepFiles: (name, stepId) => {
          asked.push(`${name} ${stepId}`);
          return readOf('proven\n');
        },
      },
      worktrees: [],
      brews: () => false,
      reads: () => true,
      resumes: () => false,
      limits: () => defaultLimits,
      sessionId: () => SESSION,
      agent: () => 'claude_sub',
      actions: undefined,
      attemptOf: () => undefined,
      interactive: () => false,
      runs: new Set<string>(),
      startedHere: new Set<string>(),
      recordStart: (event) => {
        recorded = event.files;
        return true;
      },
      endUnrun: () => false,
      issue: () => true,
      heartbeat: () => {},
      leaseOwner: () => undefined,
      leaseAttempt: () => {},
      releaseAttempt: () => {},
      ledger: { find: () => undefined, record: () => {} },
      withinDeadline: (_key, work) => work(new AbortController().signal),
    });

    await starts.startAttempt(prove, attemptKey.encode(prove));
    store.close();

    assert.deepStrictEqual(asked, ['half plan']);
    assert.equal(recorded?.recipe.version, blobId('proven\n'));
  });
});

describe('the files a shipped step reads', () => {
  const loaded = loadRecipes(readBreweryFiles(join(FOEDRUM_DEFAULTS, 'no-such-brewery')));
  assert.ok(loaded.valid);

  it('hold the plan lenses a planning brewer is given', () => {
    const read = loaded.recipes.stepFiles?.('mash', 'plan');

    const names = read?.lenses.map(({ name }) => name) ?? [];
    assert.ok(names.includes('plan/coverage') && names.includes('plan/sizing'), names.join(', '));
    assert.ok(!names.includes('plan/security'), names.join(', '));
  });

  it('hold no plan lens for a brewer with no input for them', () => {
    const files = readBreweryFiles(join(FOEDRUM_DEFAULTS, 'no-such-brewery'));
    const brewers = (files.defaults?.brewers ?? []).map((file) =>
      'text' in file
        ? { ...file, text: file.text.replace(/^.*"from": "plan-lenses".*\n/m, '') }
        : file,
    );
    const without = loadRecipes({ ...files, defaults: { ...files.defaults, brewers } });
    assert.ok(without.valid);

    const read = without.recipes.stepFiles?.('mash', 'plan');

    assert.equal(read?.brewer.name, 'brewmaster');
    assert.deepStrictEqual(read.lenses, []);
  });

  it('are none for a step with no brewer', () => {
    assert.equal(loaded.recipes.stepFiles?.('mash', 'no-such-step'), undefined);
  });
});

/** A git whose HEAD lists one file as `mode`, pushed to `origin` at `url`. */
const checkoutGit = (url: string, mode = '100644') =>
  fakeGit((_cwd, args) => {
    if (args.includes('rev-parse')) return ok(`${COMMIT}\n`);
    if (args.includes('ls-tree')) return ok(`${mode} blob ${'1'.repeat(40)}\ta.md\0`);
    if (args.includes('for-each-ref')) return ok('refs/remotes/origin/main\n');
    return args.includes('get-url') ? ok(`${url}\n`) : failed();
  });

/** What `committedIn` says of a file in a checkout that is no folder here, on a fake git. */
const committedAt = (git: Git, host = 'github.com') =>
  committedIn(git, '/no/checkout', host, 'a.md');

describe('what a checkout’s commit holds of a file', () => {
  const held = { commit: COMMIT, blob: '1'.repeat(40) };

  for (const url of [
    'https://github.com/acme/web.git',
    'https://someone@GitHub.com/acme/web',
    'ssh://git@github.com:22/acme/web.git',
    'git@github.com:acme/web.git',
    'github.com:acme/web/',
  ]) {
    it(`names the repository of an origin written as ${url}`, async () => {
      assert.deepStrictEqual(await committedAt(checkoutGit(url).git), {
        ...held,
        repo: 'acme/web',
      });
    });
  }

  for (const url of ['/srv/acme/web.git', 'https://github.com/acme/group/web.git']) {
    it(`names no repository for an origin of ${url}`, async () => {
      assert.deepStrictEqual(await committedAt(checkoutGit(url).git), held);
    });
  }

  it('names the repository on the host asked for alone', async () => {
    const { git } = checkoutGit('https://ghe.example/acme/web.git');

    assert.equal((await committedAt(git, 'ghe.example'))?.repo, 'acme/web');
    assert.equal((await committedAt(git))?.repo, undefined);
  });

  it('names the repository on a host asked for with capitals', async () => {
    const { git } = checkoutGit('https://ghe.example/acme/web.git');

    assert.equal((await committedAt(git, 'GHE.example'))?.repo, 'acme/web');
  });

  it('holds an executable file, and neither a link nor a folder', async () => {
    const url = 'https://github.com/acme/web.git';

    assert.equal((await committedAt(checkoutGit(url, '100755').git))?.blob, held.blob);
    assert.equal(await committedAt(checkoutGit(url, '120000').git), undefined);
    assert.equal(await committedAt(checkoutGit(url, '040000').git), undefined);
  });

  it('takes nothing from the output of a git that fails', async () => {
    const answering = checkoutGit('https://github.com/acme/web.git').git;
    const git: Git = async (cwd, args, options) => {
      const answer = await answering(cwd, args, options);
      return args.includes('get-url') ? { ...answer, code: 2 } : answer;
    };

    assert.deepStrictEqual(await committedAt(git), held);
  });

  it('says nothing when git cannot run, so that the step still starts', async () => {
    const git: Git = () => Promise.reject(new Error('spawn git ENOENT'));

    assert.equal(await committedAt(git), undefined);
  });

  const dir = makeTempDir('step-files-edges');
  after(() => dir.remove());

  it('asks no git about a folder with no .git, which another repository may hold', async () => {
    const { git, calls } = checkoutGit('https://github.com/acme/web.git');

    assert.equal(await committedIn(git, dir.path, 'github.com', 'a.md'), undefined);
    assert.deepStrictEqual(calls, []);
  });

  it('asks git about a folder with a .git', async () => {
    const checkout = join(dir.path, 'checkout');
    mkdirSync(join(checkout, '.git'), { recursive: true });
    const { git } = checkoutGit('https://github.com/acme/web.git');

    assert.equal((await committedIn(git, checkout, 'github.com', 'a.md'))?.blob, held.blob);
  });
});

/** A batch whose plan step ran `times` times, each attempt with what `filesOf` gives it. */
const ran = (times: number, filesOf: (attempt: number) => StepFiles) => {
  const events = Array.from({ length: times }, (_, at) => {
    const ref = { batchId: 'b1', stepId: 'plan', attempt: at + 1 };
    return [
      eventBuilders['step.scheduled']({ ...ref, deadlineAt: LATER }),
      eventBuilders['step.started']({ ...ref, files: filesOf(at + 1) }),
      eventBuilders['step.finished']({
        ...ref,
        outcome: { kind: 'failed', retryable: true, reason: 'crash' },
      }),
    ];
  }).flat();
  const batch = fold([
    eventBuilders['batch.ordered']({ batchId: 'b1', order: { issue: 1 }, routeBy: LATER }),
    recipeChosenBy.label({ batchId: 'b1', recipe: 'half', reason: 'label' }),
    ...events,
  ]).batches.get('b1');
  assert.ok(batch);
  return batch;
};

const onGitHub = { commit: COMMIT, repo: 'acme/web' };
const files: StepFiles = {
  recipe: recordedFile(onGitHub),
  brewer: recordedFile({
    ...onGitHub,
    origin: 'default',
    name: 'scout',
    path: 'defaults/brewers/scout.md',
  }),
  lenses: [
    recordedFile({
      ...onGitHub,
      origin: 'project',
      name: 'diff/own',
      path: '.foedrum/lenses/diff/own.md',
    }),
  ],
};
const HOST = 'https://ghe.example';
const at = (host: string, path: string) => `(<${host}/acme/web/blob/${COMMIT}/${path}>)`;

describe('the lines of the files on a host that is not github.com', () => {
  const batch = ran(1, () => files);

  it('link a Brewery’s and a project’s file there, and a default on github.com', () => {
    const text = renderStatus(batch, ['plan'], { githubUrl: HOST });

    assert.ok(text.includes(at(HOST, 'recipes/pale.jsonc')), text);
    assert.ok(text.includes(at(HOST, '.foedrum/lenses/diff/own.md')), text);
    assert.ok(text.includes(at('https://github.com', 'defaults/brewers/scout.md')), text);
  });

  it('link a project’s file there in the merge brief', () => {
    const lines = briefFileLines(batch, HOST).join('\n');

    assert.ok(lines.includes(at(HOST, '.foedrum/lenses/diff/own.md')), lines);
    assert.doesNotMatch(lines, /recipes\/|defaults\//);
  });
});

describe('a long list of files', () => {
  it('names ten of the attempts that ran with a file, and counts the rest', () => {
    const [first] = statusFileLines(ran(12, () => files));

    assert.ok(first?.includes('`plan#10` and 2 more'), first);
    assert.ok(!first?.includes('plan#11'), first);
  });

  it('counts no more attempts when exactly ten ran with a file', () => {
    const [first] = statusFileLines(ran(10, () => files));

    assert.ok(first?.endsWith('`plan#10`'), first);
  });

  it('keeps every line of a list that fills its room exactly', () => {
    const linesWith = (padding: number) =>
      statusFileLines(
        ran(1, () => ({
          ...files,
          recipe: recordedFile({ ...onGitHub, path: `recipes/${'p'.repeat(padding)}.jsonc` }),
        })),
      );
    // The room is 10,000 characters, a line break after each line counted. The recipe's link is
    // never cut, so its path takes what the three short lines leave.
    const short = linesWith(1).join('\n').length + 1;

    const lines = linesWith(1 + 10_000 - short);

    assert.equal(lines.join('\n').length + 1, 10_000);
    assert.match(lines.at(-1) ?? '', /^- Lens /);
  });

  it('counts the line break after each line against its room', () => {
    const linesWith = (padding: number) =>
      statusFileLines(
        ran(1, () => ({
          ...files,
          recipe: recordedFile({ ...onGitHub, path: `recipes/${'p'.repeat(padding)}.jsonc` }),
        })),
      );
    const short = linesWith(1).join('\n').length + 1;

    // One character more than the room of 10,000.
    const lines = linesWith(1 + 10_001 - short);

    assert.equal(lines.at(-1), '- … and 1 more, not listed');
  });

  it('cuts the shown name of a file at 200 characters', () => {
    const name = 'n'.repeat(300);
    const [first] = statusFileLines(
      ran(1, () => ({
        ...files,
        recipe: recordedFile({ ...onGitHub, origin: 'brewery', name }),
      })),
    );

    assert.ok(first?.includes(`[${`brewery/${name}`.slice(0, 199)}…](<`), first);
  });

  it('counts the files it has no room for', () => {
    const lines = statusFileLines(
      ran(90, (attempt) => ({
        ...files,
        recipe: recordedFile({ ...onGitHub, name: `recipe-${attempt}-${'n'.repeat(100)}` }),
      })),
    );

    assert.ok(lines.join('\n').length <= 10_100, `${lines.join('\n').length} characters`);
    assert.match(lines.at(-1) ?? '', /^- … and \d+ more, not listed$/);
  });
});

describe('the host of the files a serve shell reads and links', () => {
  const ghe = { hostname: 'ghe.example' };

  it('finds the Brewery’s checkout on the Brewery’s host, and Foedrum’s on github.com', async () => {
    const ready = serveSetup(serveInputs());
    assert.ok(ready.kind === 'ready');
    const urls: Readonly<Record<string, string>> = {
      '/no/brewery': 'https://ghe.example/acme/web.git',
      '/no/foedrum': 'https://github.com/acme/web.git',
    };
    const git: Git = (cwd, args, options) => checkoutGit(urls[cwd] ?? '').git(cwd, args, options);
    const { committed } = serveShell(
      { ...ready.setup, github: ghe },
      {
        root: '/no/brewery',
        git,
        out: () => {},
        listen: () => {},
        checkout: () => '/no/foedrum',
      },
    );

    assert.equal((await committed?.('brewery', 'a.md'))?.repo, 'acme/web');
    assert.equal((await committed?.('default', 'a.md'))?.repo, 'acme/web');
  });

  const f = serveFixture();

  it('links a Brewery’s file on that host in the status comment serve posts', async () => {
    const [recipe] = serveInputs().files.brewery.recipes;
    assert.ok(recipe && 'text' in recipe);

    await runServe(
      { ...f.setup, github: ghe },
      f.shell({
        // The fake host answers github.com's paths, so the other host's API is mapped onto them.
        fetch: (url, init) =>
          f.api.fetch(String(url).replace(`${HOST}/api/v3`, 'https://api.github.com'), init),
        committed: async (_place, path) =>
          path === recipe.path ? { ...onGitHub, blob: blobId(recipe.text) } : undefined,
      }),
    );

    const [comment] = f.api.comments.get('acme/brewery#12') ?? [];
    assert.ok(
      comment?.body.includes(at(HOST, 'recipes/stout.jsonc')),
      comment?.body ?? f.lines.join('\n'),
    );
  });
});
