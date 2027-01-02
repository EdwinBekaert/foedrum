// The cases of a review beside its main ways: what the session refuses or fails on, what becomes of
// a review serve cannot run, what the record and its message hold at their edges, and what a review
// reads of GitHub. A fake git, a fake claude and fake state; no process starts.

import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, describe, it } from 'node:test';
import { reviewPrompt, reviewSessionRun } from '../../src/brewers/review-session.ts';
import type { ServeSetup } from '../../src/cli/serve-config.ts';
import { reviewSessionOf } from '../../src/cli/serve-review.ts';
import type { Batch, State, Verdict } from '../../src/engine/fold.ts';
import { finishedReviews } from '../../src/engine/review-follow-up.ts';
import { reviewEnd } from '../../src/engine/review-record.ts';
import type { ReviewRunEvent } from '../../src/engine/review-runs.ts';
import type { ReviewRequest, ReviewResult } from '../../src/engine/review-session.ts';
import { reviewShown } from '../../src/engine/review-show.ts';
import { verdictText } from '../../src/engine/verdict-post.ts';
import type { GitHubReads } from '../../src/github/reads.ts';
import { githubReviewInputs } from '../../src/github/review-inputs.ts';
import type { ExecResult } from '../../src/platform/processes.ts';
import type { ReviewDone } from '../../src/schemas/review.ts';
import { failed, fakeGit, ok, suiteFolders } from '../helpers/attempt-worktrees.ts';
import { reviewRunsOver } from '../helpers/review-runs.ts';
import {
  handHead,
  readFiles,
  reviewDone,
  reviewRecord,
  webSetup,
} from '../helpers/review-verdict.ts';

const URL_1 = 'https://github.com/acme/web/pull/1';
const OTHER = 'https://github.com/acme/web/pull/2';

const request = (fields: Partial<ReviewRequest> = {}): ReviewRequest => ({
  batchId: '12-1',
  pullRequest: URL_1,
  head: handHead,
  inputs: { issue: 'an issue', pullRequest: 'a text', comments: [], brief: 'a brief' },
  ...fields,
});

const exit = (fields: Partial<ExecResult> = {}): ExecResult => ({
  exitCode: 0,
  stdout: '',
  stderr: '',
  output: '',
  ...fields,
});

const answer = exit({
  stdout: `not JSON\n${JSON.stringify({ type: 'result', structured_output: readFiles('a.js') })}\n`,
});

describe('the session of a review: what it refuses and fails on', () => {
  const nextFolder = suiteFolders('review-cases');
  let setup: ServeSetup;
  beforeEach(() => {
    setup = webSetup(nextFolder());
  });

  const run = async ({
    asked = request(),
    claude = answer,
    setupExit = 0,
    onHead = (_worktree: string) => {},
    gitFails = false,
    baseFails = false,
    platform = 'linux' as NodeJS.Platform,
  } = {}) => {
    const { git } = fakeGit((cwd, args) => {
      if (baseFails && args.some((arg) => arg.endsWith('.foedrum-base'))) {
        return failed('fatal: cannot add\n');
      }
      if (args.includes('diff')) return ok('a.js\0');
      if (args.includes('--git-common-dir')) return ok(`${join(cwd, '.git')}\n`);
      if (args.includes('merge-base') || args.includes('rev-parse')) {
        return gitFails ? failed('fatal: no such ref\n') : ok(`${handHead}\n`);
      }
      if (args.includes('worktree') && args.includes(handHead)) {
        onHead(args[args.indexOf(handHead) - 1] ?? '');
      }
      return undefined;
    });
    const started: { args: readonly string[]; settingsFile: string }[] = [];
    const setups: string[] = [];
    const session = reviewSessionOf({
      setup,
      git,
      platform,
      setupExec: async (_file, _args, options) => {
        setups.push(options.cwd);
        return exit({ exitCode: setupExit });
      },
      exec: async (_file, args) => {
        const settingsFile = args[args.indexOf('--settings') + 1] ?? '';
        assert.ok(existsSync(settingsFile), settingsFile);
        started.push({ args, settingsFile });
        return claude;
      },
    });
    const result = await session(asked, new AbortController().signal);
    return { result, started, setups };
  };
  const reasonOf = (result: ReviewResult): string =>
    result.kind === 'failed' ? result.reason : assert.fail(`not failed: ${result.kind}`);

  it('removes the settings file once claude answered', async () => {
    const { result, started } = await run();
    assert.equal(result.kind, 'done', JSON.stringify(result));
    assert.equal(existsSync(started[0]?.settingsFile ?? ''), false);
  });

  it('refuses a pull request of a repository the Brewery does not have', async () => {
    const pullRequest = 'https://github.com/acme/elsewhere/pull/1';
    const { result, started } = await run({ asked: request({ pullRequest }) });
    assert.match(reasonOf(result), /acme\/elsewhere is no repository/);
    assert.deepEqual(started, []);
  });

  it('fails without a claude model or an effort to run on', async () => {
    setup = { ...setup, models: { ...setup.models, models: {} } };
    assert.match(reasonOf((await run()).result), /names no claude model and effort/);
    setup = { ...webSetup(setup.workRoot), models: { ...setup.models, efforts: {} } };
    assert.match(reasonOf((await run()).result), /names no claude model and effort/);
  });

  it('runs on the small effort where the agent names no moderate one', async () => {
    const { models } = setup;
    setup = { ...setup, models: { ...models, efforts: { small: 'low' } } };
    const { started } = await run();
    const args = started[0]?.args ?? [];
    assert.equal(args[args.indexOf('--effort') + 1], 'low');
  });

  it("runs the repository's setup first, and reviews nothing when it fails", async () => {
    const installing = { command: 'npm ci', timeout: '1m' };
    const repositories = setup.repositories.map((each) => ({ ...each, setup: installing }));
    setup = { ...setup, repositories };

    const passed = await run();
    assert.equal(passed.result.kind, 'done', JSON.stringify(passed.result));
    assert.equal(passed.setups.length, 1);

    const failing = await run({ setupExit: 1 });
    assert.match(reasonOf(failing.result), /setup failed/);
    assert.deepEqual(failing.started, []);
  });

  it('runs neither the setup nor claude on native Windows, which has no OS sandbox', async () => {
    const installing = { command: 'npm ci', timeout: '1m' };
    const repositories = setup.repositories.map((each) => ({ ...each, setup: installing }));
    setup = { ...setup, repositories };

    const { result, started, setups } = await run({ platform: 'win32' });
    assert.match(reasonOf(result), /no OS sandbox/);
    assert.deepEqual([setups, started], [[], []]);
  });

  it('says how claude ended when it was killed, and when it answered nothing', async () => {
    const killed = await run({ claude: exit({ exitCode: 143, killed: 'timed-out' }) });
    assert.match(reasonOf(killed.result), /claude was killed \(timed-out\)/);
    const silent = await run({ claude: exit() });
    assert.equal(reasonOf(silent.result), 'claude answered with no record');
  });

  it('is failed, with the reason, when git fails', async () => {
    assert.match(reasonOf((await run({ gitFails: true })).result), /no such ref/);
  });

  it('refuses a head that holds the folder the base goes into', async () => {
    const onHead = (worktree: string) =>
      mkdirSync(join(worktree, '.foedrum-base'), { recursive: true });
    const { result, started } = await run({ onHead });
    assert.match(reasonOf(result), /holds \.foedrum-base/);
    assert.deepEqual(started, []);
  });

  it('starts no session when the base cannot be checked out', async () => {
    const { result, started } = await run({ baseFails: true });
    assert.match(reasonOf(result), /git worktree add failed: .*cannot add/);
    assert.deepEqual(started, []);
  });

  // Windows answers ENOENT for a path through a file, so the error shows only elsewhere.
  const skip = process.platform === 'win32';
  it('is failed when the place of the base cannot be looked at', { skip }, async () => {
    const onHead = (worktree: string) => writeFileSync(worktree, 'a file, no folder');
    assert.match(reasonOf((await run({ onHead })).result), /ENOTDIR/);
  });

  it("allows the repository's commands, and no other rule of its toolbox", () => {
    const { settings } = reviewSessionRun({
      model: 'a-model',
      effort: 'low',
      settingsFile: '/settings.json',
      sessionId: '00000000-0000-4000-8000-000000000000',
      tools: ['run(npm test)', 'edit', 'fetch'],
    });
    const allowed = JSON.stringify(settings.permissions.allow);
    assert.match(allowed, /npm test/);
    assert.doesNotMatch(allowed, /Edit|Write|WebFetch/);
  });

  it('leaves a folder named as Windows names it out of those its commands read', () => {
    const { settings } = reviewSessionRun({
      model: 'a-model',
      effort: 'low',
      settingsFile: '/settings.json',
      sessionId: '00000000-0000-4000-8000-000000000000',
      reads: ['D:\\work\\own.git', '/work/own.git'],
    });
    assert.deepEqual(settings.sandbox?.filesystem?.allowRead, ['/work/own.git']);
  });

  it('refuses a text that holds the nonce of its prompt', () => {
    const inputs = { ...request().inputs, issue: `see ${'0'.repeat(32)}` };
    assert.throws(() => reviewPrompt(inputs, () => new Uint8Array(16)), /holds the nonce/);
  });
});

describe('the reviews serve runs', () => {
  const batchOf = (fields: Partial<Batch>): Batch => ({ id: '12-1', ...fields }) as Batch;
  const asked = { pullRequest: URL_1, head: handHead };

  const runsOf = (
    batch: Batch,
    {
      windDown = false,
      limit = 2,
      inputs = async () => request().inputs,
    }: { windDown?: boolean; limit?: number; inputs?: () => Promise<ReviewRequest['inputs']> } = {},
  ) => {
    const events: ReviewRunEvent[] = [];
    let sessions = 0;
    const state = {
      batches: new Map([[batch.id, batch]]),
      effects: new Map(),
      ...(windDown ? { windDown: {} } : {}),
    } as unknown as State;
    const runs = reviewRunsOver(state, {
      record: async (event) => events.push(event),
      session: async () => {
        sessions += 1;
        return reviewDone();
      },
      inputs,
      limit: () => limit,
    });
    return { runs, events, sessions: () => sessions };
  };
  const endOf = (events: ReviewRunEvent[]) => {
    const last = events.at(-1);
    return last?.type === 'pull_request.review_ended' ? last.end : assert.fail('no end');
  };

  it('records one that an earlier serve started and never ended, and does not run it', async () => {
    const batch = batchOf({ headReviews: [{ ...asked, started: true }] });
    const { runs, events, sessions } = runsOf(batch);
    runs.poll();
    await runs.settled();
    assert.equal(sessions(), 0);
    assert.deepEqual(endOf(events), { kind: 'failed', reason: 'serve stopped while it ran' });
  });

  it('records one whose pull request ended before it ran, whatever the limit', async () => {
    const batch = batchOf({ headReviews: [asked], pullRequestEnds: { [URL_1]: 'merged' } });
    const { runs, events, sessions } = runsOf(batch, { limit: 0 });
    runs.poll();
    await runs.settled();
    assert.equal(sessions(), 0);
    assert.match(JSON.stringify(endOf(events)), /merged or closed before it ran/);
  });

  it('starts none while the Brewery winds down', async () => {
    const { runs, events } = runsOf(batchOf({ headReviews: [asked] }), { windDown: true });
    runs.poll();
    await runs.settled();
    assert.deepEqual(events, []);
  });

  it('records why when the texts it reads cannot be read', async () => {
    const inputs = async () => {
      throw new Error('GitHub answered 502');
    };
    const { runs, events, sessions } = runsOf(batchOf({ headReviews: [asked] }), { inputs });
    runs.poll();
    // Asked again while it runs, it starts no second time.
    runs.poll();
    await runs.settled();
    assert.equal(sessions(), 0);
    assert.equal(events.length, 2);
    assert.deepEqual(endOf(events), { kind: 'failed', reason: 'GitHub answered 502' });
  });
});

describe('the record of a review at its edges', () => {
  const none = () => false;

  /** A captured session that was refused `git push origin main` and ran `git status`. */
  const denials = readFileSync(
    join(import.meta.dirname, '..', 'fixtures', 'claude-stream', 'permission-denials.jsonl'),
    'utf8',
  )
    .split('\n')
    .filter((line) => line !== '')
    .map((line) => JSON.parse(line) as Record<string, unknown>);
  const marksOf = (events: Record<string, unknown>[]) => {
    const ran = ['git push origin main', 'git status'];
    const record = reviewRecord({ runs: ran.map((command) => ({ command, result: 'ran' })) });
    const stream = events.map((event) => JSON.stringify(event)).join('\n');
    const end = reviewEnd(reviewDone(record, [], stream), undefined, none);
    assert.ok(end.kind === 'done');
    return end.runs.map(({ command, notShown }) => [command, notShown === true]);
  };
  const refusedAlone = [
    ['git push origin main', true],
    ['git status', false],
  ];

  it('marks as not shown a command that a permission_denied event refused', () => {
    const events = denials.map((event) =>
      event.type === 'result' ? { ...event, permission_denials: [] } : event,
    );
    assert.deepEqual(marksOf(events), refusedAlone);
  });

  it('marks as not shown a command that the result lists as denied', () => {
    const events = denials.filter((event) => event.subtype !== 'permission_denied');
    assert.deepEqual(marksOf(events), refusedAlone);
  });

  it("takes a problem's command with white space around it for the command that ran", () => {
    const problem = {
      number: 1,
      path: 'src/price.js',
      what: 'wrong',
      evidence: 'seen',
      confidence: 0.9,
      checked: 'run' as const,
      command: ' git status\n',
    };
    const record = reviewRecord({ problems: [problem] });
    const stream = denials.map((event) => JSON.stringify(event)).join('\n');

    const end = reviewEnd(reviewDone(record, [], stream), undefined, none);

    assert.ok(end.kind === 'done');
    assert.deepEqual(
      end.problems.map(({ notShown }) => notShown),
      [undefined],
    );
  });

  it('cuts a long text, and counts the changed files past those it keeps', () => {
    const changed = Array.from({ length: 3_002 }, (_, at) => `src/${at}.js`);
    const record = { ...readFiles(), notDone: [{ what: 'x '.repeat(900), why: 'time' }] };
    const end = reviewEnd(reviewDone(record, changed, ''), undefined, none);
    assert.ok(end.kind === 'done');
    assert.equal(end.more, 2);
    assert.equal(end.changed.length, 3_000);
    assert.equal(end.notDone[0]?.what.length, 1_001);
  });

  const done = (fields: Partial<ReviewDone>): ReviewDone => ({
    kind: 'done',
    changed: [],
    read: [],
    items: [],
    files: [],
    runs: [],
    problems: [],
    notDone: [],
    rules: [],
    ...fields,
  });

  const shown = (batch: Partial<Batch>): string => {
    const full = { id: '12-1', ...batch } as Batch;
    const state = {
      batches: new Map([[full.id, full]]),
      subOrders: new Map(),
      effects: new Map(),
    } as unknown as State;
    return reviewShown(state, full, URL_1);
  };
  const asked = { pullRequest: URL_1, head: handHead };

  it('says that no review was asked for', () => {
    assert.equal(
      shown({ headReviews: [{ ...asked, pullRequest: OTHER }] }),
      `No review of ${URL_1} was asked for.\n`,
    );
  });

  it('says that none was asked for of a batch with no review at all', () => {
    assert.equal(shown({}), `No review of ${URL_1} was asked for.\n`);
  });

  it('says of each file whether it was read, and why one was not', () => {
    const end = done({
      changed: ['src/a.js', 'src/b.js', 'src/c.js'],
      files: [
        { path: 'src/a.js', read: true },
        { path: 'src/b.js', read: false, why: 'too large' },
        { path: 'src/c.js', read: false },
      ],
    });
    const text = shown({ headReviews: [{ ...asked, end }] });
    assert.match(text, /^- src\/a\.js: read$/m);
    assert.match(text, /^- src\/b\.js: not read: too large$/m);
    assert.match(text, /^- src\/c\.js: not read$/m);
  });

  it('says of a review with no end whether it waits or runs', () => {
    const text = shown({ headReviews: [asked, { ...asked, started: true }] });
    assert.match(text, /It waits for `foedrum serve` to start it\./);
    assert.match(text, /It runs\./);
  });

  it('shows a problem with no line, the files past those kept, and a merge it cannot vouch for', () => {
    const end = done({
      more: 3,
      problems: [{ number: 1, path: 'src/a.js', what: 'wrong', evidence: 'seen' }],
    });
    const base = { pullRequest: URL_1, head: handHead, branch: 'main', tip: 'b'.repeat(40) };
    const failing = shown({
      headReviews: [{ ...asked, end }],
      baseChecks: [{ ...base, failed: [] }] as unknown as NonNullable<Batch['baseChecks']>,
    });
    assert.match(failing, /Problem 1, src\/a\.js: wrong \(seen\)/);
    assert.match(failing, /and 3 more changed files/);
    assert.match(failing, /Merge with main: clean, but its checks fail/);
    const moved = shown({
      headReviews: [{ ...asked, end }],
      baseChecks: [{ ...base, branchMoved: true }] as unknown as NonNullable<Batch['baseChecks']>,
    });
    assert.match(moved, /Merge with main: not checked/);
  });

  const verdict: Verdict = {
    pullRequest: URL_1,
    head: handHead,
    name: 'Barkeeper',
    reviewed: 'the change to acme/secrets',
    leftOut: 'the docs',
  };
  const message = (reviews: ReviewDone[], may: (text: string) => boolean = () => true): string =>
    verdictText(
      {
        headReviews: reviews.map((end) => ({ ...asked, files: ['a'], end })),
      } as unknown as Batch,
      verdict,
      may,
    );

  it('says that nothing was run, and names each unread file with why it was not read', () => {
    const long = `src/${'a'.repeat(300)}.js`;
    const end = done({
      changed: ['src/b.js', long],
      files: [{ path: 'src/b.js', read: false, why: 'too large' }],
    });
    const text = message([end]);
    assert.match(text, /0 of 2 changed files read\. The reviews were of named files only\./);
    assert.match(text, /- Nothing was run\./);
    assert.match(text, /Not read: `src\/b\.js` \(too large\), `src\/a+…`/);
  });

  it('does not say the reviews were of named files only when one of them was whole', () => {
    const end = done({ changed: ['src/a.js'], read: ['src/a.js'] });
    const headReviews = [
      { ...asked, files: ['src/a.js'], end },
      { ...asked, end },
    ];
    const text = verdictText({ headReviews } as unknown as Batch, verdict, () => true);
    assert.match(text, /^- 1 of 1 changed files read\.$/m);
  });

  it("counts a follow-up's files as those changed since the commit it starts from", () => {
    const end = done({ changed: ['src/a.js'], read: ['src/a.js'] });
    const headReviews = [{ ...asked, since: 'c'.repeat(40), end }];

    const text = verdictText({ headReviews } as unknown as Batch, verdict, () => true);

    assert.match(text, /^- 1 of 1 files changed since then read\./m);
  });

  it('counts no finished review of another pull request as one of this one', () => {
    const headReviews = [
      { ...asked, pullRequest: OTHER, end: done({ changed: ['src/other.js'] }) },
      { ...asked, end: done({ changed: ['src/own.js'] }) },
    ];

    assert.deepEqual(
      finishedReviews({ headReviews }, URL_1).map(({ end }) => end.changed),
      [['src/own.js']],
    );
  });

  it('names as run no command the events of the session do not show', () => {
    const rules: ReviewDone['rules'] = [
      { rule: 'a', main: 'node one', mainNotShown: true, branch: 'node two' },
      { rule: 'b', main: 'node three', branch: 'node four', branchNotShown: true },
    ];
    assert.match(message([done({ rules })]), /^- Ran: `node two`, `node three`$/m);
  });

  it('leaves out what names a repository the pull request may not name', () => {
    const end = done({
      changed: ['acme/secrets.md'],
      runs: [{ command: 'cat acme/secrets.md', result: 'read' }],
    });
    const text = message([end], (said) => !said.includes('acme/secrets'));
    assert.doesNotMatch(text, /acme\/secrets/);
    assert.match(text, /Reviewed: \[left out/);
    assert.match(text, /Not reviewed: the docs/);
    assert.match(text, /- Ran: and 1 more/);
    assert.match(text, /Not read: and 1 more/);
  });
});

describe('what a review reads of GitHub', () => {
  const comment = (id: number, body = `comment ${id}`) => ({ id, user: { login: 'ann' }, body });
  const reads = (pull: unknown, comments: unknown[], status = 200): GitHubReads =>
    ({
      get: async () => ({ status, body: pull, headers: new Headers() }),
      pages: async () => comments,
    }) as unknown as GitHubReads;

  it('takes the newest 50 comments, the brief apart, and cuts a long one', async () => {
    const comments = Array.from({ length: 60 }, (_, at) => comment(at + 1));
    comments[59] = comment(60, 'x'.repeat(70_000));
    const found = await githubReviewInputs(reads({ title: 'T', body: 'B' }, comments))(
      URL_1,
      'the issue',
      2,
    );
    assert.equal(found.pullRequest, 'T\n\nB');
    assert.equal(found.brief, 'ann: comment 2');
    assert.equal(found.comments.length, 50);
    assert.equal(found.comments[0], 'ann: comment 11');
    assert.equal(found.comments.at(-1)?.length, 65_536);
  });

  it('says that no brief is posted, and names a deleted account as one', async () => {
    const gone = [{ id: 1, user: null }];
    const found = await githubReviewInputs(reads({ body: null }, gone))(URL_1, 'it', undefined);
    assert.equal(found.pullRequest, '');
    assert.equal(found.brief, 'No merge brief is posted on this head.');
    assert.deepEqual(found.comments, ['a deleted account: ']);
  });

  it('rejects an answer of GitHub that is not the pull request', async () => {
    const refusing = githubReviewInputs(reads({ message: 'Not Found' }, [], 404));
    await assert.rejects(refusing(URL_1, 'it', undefined), /404|acme\/web#1/);
  });
});
