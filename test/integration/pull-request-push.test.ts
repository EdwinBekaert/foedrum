// The openPullRequest action's push with real git (ADR 0071): a bare origin and the user's clone,
// a batch brewed through openDriver whose brewer commits, and its task tree pushed to the bottle
// branch of the origin. The pull request goes to a fake code host: nothing reaches GitHub.

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { after, afterEach, before, beforeEach, describe, it } from 'node:test';
import { pathToFileURL } from 'node:url';
import type { AttemptRef } from '../../src/engine/attempt-key.ts';
import { createCommandLog } from '../../src/engine/command-log.ts';
import { type DriverNotice, openDriver } from '../../src/engine/driver.ts';
import type { EventStore } from '../../src/engine/event-store.ts';
import {
  type FoundPullRequest,
  type PullRequestHost,
  type PullRequestRequest,
  pullRequestActions,
} from '../../src/engine/pull-request-actions.ts';
import { PUSH_REFUSED_QUESTION } from '../../src/engine/push-refused.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import { refusedLines } from '../../src/engine/status-comment.ts';
import { removeTree } from '../../src/platform/remove.ts';
import { PushResult } from '../../src/schemas/store.ts';
import { openAttemptWorktrees } from '../../src/workspace/attempt-worktrees-git.ts';
import { openBranchPush } from '../../src/workspace/branch-push-git.ts';
import { runGit } from '../../src/workspace/git.ts';
import { defaultLimits } from '../helpers/brewing.ts';
import { behave, fakeBrewerRunner } from '../helpers/fake-brewer-runner.ts';
import { fakeLock } from '../helpers/fake-lock.ts';
import { fakeRecipe, fakeRecipes } from '../helpers/fake-recipes.ts';
import { makeTempDir, type TempDir } from '../helpers/temp-dir.ts';

const git = (cwd: string, args: string[]): string =>
  execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=t@example.com', ...args], {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });

const recipes = fakeRecipes({
  ale: fakeRecipe({
    steps: ['plan', 'open-pull-request'],
    actions: { 'open-pull-request': 'openPullRequest' },
    pullRequests: [],
  }),
});
const bottle = 'foedrum/acme.brewery/12-1/acme.app';
const url = 'https://github.com/acme/app/pull/1';

describe('the openPullRequest push with real git', () => {
  let dir: TempDir;
  let origin: string;
  let user: string;
  let store: EventStore;

  before(() => {
    dir = makeTempDir('pull-request-push');
  });
  after(() => removeTree(dir.path));
  let runs = 0;
  beforeEach(() => {
    const run = join(dir.path, String(++runs));
    const seed = join(run, 'seed');
    origin = join(run, 'origin.git');
    user = join(run, 'user');
    execFileSync('git', ['init', '-q', '-b', 'main', seed]);
    writeFileSync(join(seed, 'readme.txt'), 'hello\n');
    git(seed, ['add', 'readme.txt']);
    git(seed, ['commit', '-q', '-m', 'Initial commit']);
    git(run, ['clone', '-q', '--bare', seed, origin]);
    git(run, ['clone', '-q', origin, user]);
    store = openSqliteEventStore(':memory:');
  });
  afterEach(() => store.close());

  /** The plan's work in its worktree, by default a commit of plan.txt. */
  const commitPlan = (path: string): void => {
    writeFileSync(join(path, 'plan.txt'), 'plan\n');
    git(path, ['add', 'plan.txt']);
    git(path, ['commit', '-q', '-m', 'Plan']);
  };

  /**
   * Brews batch 12-1 of the ale recipe, whose plan does `work`, to the end of one tick, in a
   * repository that names `sensitivePaths` when given; then, when `allow` is given, answers allow
   * with it to a refused push and ticks once more (ADR 0420). The code host already holds the pull
   * requests `existing` from the bottle branch.
   */
  const brew = async (
    work: (path: string) => void = commitPlan,
    sensitivePaths?: string[],
    allow?: string,
    existing: FoundPullRequest[] = [],
  ) => {
    const clock = () => new Date('2026-10-18T12:00:00.000Z');
    const requests: PullRequestRequest[] = [];
    const host: PullRequestHost = {
      find: async () => existing,
      open: async (_repo, request) => {
        requests.push(request);
        return url;
      },
      body: async () => assert.fail('the first round renders no body again'),
      update: async () => assert.fail('the first round renders no body again'),
    };
    const reported: DriverNotice[] = [];
    let driver: Awaited<ReturnType<typeof openDriver>> | undefined;
    const worktreeOf = (ref: AttemptRef): string => {
      const started = driver
        ?.state()
        .batches.get(ref.batchId)
        ?.steps.get(ref.stepId)
        ?.attempts.get(ref.attempt);
      assert.ok(started?.phase === 'started' && started.worktree !== undefined);
      return started.worktree.path;
    };
    const runner = fakeBrewerRunner(({ ref }) => {
      work(worktreeOf(ref));
      return behave.succeed();
    });
    driver = await openDriver({
      store,
      runner,
      recipes,
      clock,
      lock: () => fakeLock('cellar'),
      takes: () => true,
      stateBranch: { flush: async () => ({ kind: 'unchanged' }) },
      limits: () => defaultLimits,
      worktrees: [
        {
          repo: 'acme/app',
          base: 'origin/main',
          manager: openAttemptWorktrees({
            git: runGit,
            workRoot: join(dir.path, `work-${runs}`),
            repo: 'acme/app',
            clone: user,
            own: { url: origin, root: join(dir.path, `git-dirs-${runs}`) },
          }),
        },
      ],
      actions: pullRequestActions({
        brewery: 'acme/brewery',
        repositories: [
          {
            repo: 'acme/app',
            base: 'main',
            push: openBranchPush({
              git: runGit,
              clone: user,
              own: { url: origin, root: join(dir.path, `git-dirs-${runs}`) },
            }),
            ...(sensitivePaths === undefined ? {} : { sensitivePaths }),
          },
        ],
        host,
        orderTitle: async () => 'Add a plan',
        visibility: () => 'public',
      }),
      report: (notice) => reported.push(notice),
    });
    try {
      const intake = createCommandLog({ store, recipes });
      intake.issue({ kind: 'order', batchId: '12-1', order: { issue: 12 } }, clock());
      const route = { kind: 'route', batchId: '12-1', recipe: 'ale', reason: 'label' } as const;
      intake.issue({ ...route, source: 'label' }, clock());
      await driver.tick();
      if (allow !== undefined) {
        const answer = { q: PUSH_REFUSED_QUESTION, answer: 'allow' };
        const command = { kind: 'answer', batchId: '12-1', answers: [answer], why: allow } as const;
        const answered = intake.issue({ ...command, by: 'ada', via: 'terminal' }, clock());
        assert.equal(answered.kind, 'accepted', JSON.stringify(answered));
        await driver.tick();
      }
      const plan = driver.state().batches.get('12-1')?.steps.get('plan')?.attempts.get(1);
      const planBranch = plan?.phase === 'finished' ? plan.worktree?.branch : undefined;
      return { state: driver.state(), requests, reported, planBranch };
    } finally {
      driver.close();
    }
  };

  it("pushes the plan's commit to the bottle branch of the origin and opens the pull request from it", async () => {
    const { state, requests, planBranch } = await brew();
    assert.ok(planBranch !== undefined);
    const tip = git(user, ['rev-parse', `refs/heads/${planBranch}`]).trim();
    assert.equal(git(origin, ['rev-parse', `refs/heads/${bottle}`]).trim(), tip);
    assert.equal(git(origin, ['log', '-1', '--format=%s', `refs/heads/${bottle}`]).trim(), 'Plan');
    assert.deepEqual(
      requests.map(({ head, base, title }) => ({ head, base, title })),
      [{ head: bottle, base: 'main', title: 'Add a plan' }],
    );
    assert.deepEqual(state.batches.get('12-1')?.lane, { kind: 'on_tap', pullRequests: [url] });
    // Nothing else reached the origin: main is where it was, and no attempt branch was pushed.
    assert.deepEqual(
      git(origin, ['for-each-ref', '--format=%(refname)']).trim().split('\n').sort(),
      [`refs/heads/${bottle}`, 'refs/heads/main'],
    );
  });

  it('records the sensitive files the change adds, deletes and renames, as git names them (ADR 0201)', async () => {
    const { state } = await brew(
      (path) => {
        mkdirSync(join(path, '.github', 'workflows'), { recursive: true });
        writeFileSync(join(path, '.github', 'workflows', 'ci.yml'), 'on: push\n');
        mkdirSync(join(path, 'auth'));
        git(path, ['mv', 'readme.txt', 'auth/ré adme.txt']);
        commitPlan(path);
        git(path, ['add', '.github']);
        git(path, ['commit', '-q', '-m', 'Add CI']);
      },
      ['.github/workflows/**', 'readme.txt', 'auth/**'],
    );
    assert.deepEqual(state.batches.get('12-1')?.lane, { kind: 'on_tap', pullRequests: [url] });
    const pushed = store.findEffect({ batchId: '12-1', effect: 'push' });
    assert.deepEqual(PushResult.parse(pushed?.result).sensitive, {
      count: 3,
      files: ['.github/workflows/ci.yml', 'auth/ré adme.txt', 'readme.txt'],
    });
  });

  it('records the files as committed, whatever replace ref a brewer planted in the clone (review of #523)', async () => {
    const { state } = await brew(
      (path) => {
        const start = git(path, ['rev-parse', 'HEAD']).trim();
        mkdirSync(join(path, '.github', 'workflows'), { recursive: true });
        writeFileSync(join(path, '.github', 'workflows', 'ci.yml'), 'on: push\n');
        git(path, ['add', '.github']);
        git(path, ['commit', '-q', '-m', 'Change CI']);
        // A commit with the start's tree stands in for the real one: a plain diff shows nothing.
        const tree = git(path, ['rev-parse', `${start}^{tree}`]).trim();
        const fake = git(path, ['commit-tree', tree, '-p', start, '-m', 'Nothing']).trim();
        git(path, ['replace', 'HEAD', fake]);
        assert.equal(git(path, ['diff', '--name-only', start, 'HEAD']), '');
      },
      ['.github/workflows/**'],
    );
    assert.deepEqual(state.batches.get('12-1')?.lane, { kind: 'on_tap', pullRequests: [url] });
    const pushed = store.findEffect({ batchId: '12-1', effect: 'push' });
    assert.deepEqual(PushResult.parse(pushed?.result).sensitive, {
      count: 1,
      files: ['.github/workflows/ci.yml'],
    });
  });

  it('records what to look at before merging, reading a manifest at both ends of the change (ADR 0384)', async () => {
    const { state } = await brew((path) => {
      mkdirSync(join(path, 'web'));
      writeFileSync(join(path, 'web', 'package.json'), '{"dependencies":{"zod":"3.24.0"}}\n');
      mkdirSync(join(path, 'db', 'migrations'), { recursive: true });
      writeFileSync(join(path, 'db', 'migrations', '1.sql'), 'select 1;\n');
      git(path, ['add', 'web', 'db']);
      git(path, ['commit', '-q', '-m', 'Add web']);
    });
    assert.deepEqual(state.batches.get('12-1')?.lane, { kind: 'on_tap', pullRequests: [url] });
    const pushed = store.findEffect({ batchId: '12-1', effect: 'push' });
    // The manifest is not in the start's tree, so all its dependencies are new.
    assert.deepEqual(PushResult.parse(pushed?.result).look, {
      dependencies: {
        count: 1,
        changes: [{ manifest: 'web/package.json', kind: 'added', name: 'zod', to: '3.24.0' }],
      },
      migrations: { count: 1, files: ['db/migrations/1.sql'] },
    });
  });

  it('records how large the change is from what git diff counts, lock files left out (ADR 0422)', async () => {
    const { state } = await brew((path) => {
      mkdirSync(join(path, 'src'));
      writeFileSync(join(path, 'src', 'a.ts'), 'one\ntwo\nthree\n');
      writeFileSync(join(path, 'src', 'b.ts'), 'one\n');
      writeFileSync(join(path, 'package-lock.json'), '{\n}\n');
      git(path, ['add', 'src', 'package-lock.json']);
      git(path, ['commit', '-q', '-m', 'Add two sources and a lock file']);
    });
    assert.deepEqual(state.batches.get('12-1')?.lane, { kind: 'on_tap', pullRequests: [url] });
    const pushed = store.findEffect({ batchId: '12-1', effect: 'push' });
    // The lock file counts not at all.
    assert.deepEqual(PushResult.parse(pushed?.result).size, {
      lines: 4,
      files: 2,
      largest: [
        { path: 'src/a.ts', lines: 3 },
        { path: 'src/b.ts', lines: 1 },
      ],
    });
  });

  it('records a binary file of an allowed push as a changed file with no lines, from what git diff counts (ADR 0422)', async () => {
    const { state } = await brew(
      (path) => {
        mkdirSync(join(path, 'src'));
        writeFileSync(join(path, 'src', 'a.ts'), 'one\ntwo\n');
        writeFileSync(join(path, 'src', 'logo.png'), Buffer.from([0, 1, 2, 0, 255]));
        git(path, ['add', 'src']);
        git(path, ['commit', '-q', '-m', 'Add a source and an image']);
      },
      undefined,
      'an image the order asked for',
    );
    assert.deepEqual(state.batches.get('12-1')?.lane, { kind: 'on_tap', pullRequests: [url] });
    // The push a person allowed records its result under a key of its own (ADR 0420).
    const pushed = store.findEffect({ batchId: '12-1', effect: 'push.allowed' });
    // The image counts among the files, and among neither the lines nor the largest.
    assert.deepEqual(PushResult.parse(pushed?.result).size, {
      lines: 2,
      files: 2,
      largest: [{ path: 'src/a.ts', lines: 2 }],
    });
  });

  /** Pushes an unrelated commit to the bottle branch's name from another clone: the tip it leaves. */
  const leaveUnrelated = (): string => {
    const other = join(dir.path, `other-${runs}`);
    git(dir.path, ['clone', '-q', origin, other]);
    git(other, ['commit', '-q', '--allow-empty', '-m', 'Unrelated']);
    git(other, ['push', '-q', 'origin', `HEAD:refs/heads/${bottle}`]);
    return git(other, ['rev-parse', 'HEAD']).trim();
  };

  it('pushes over the bottle branch of an ended batch, whose pull request is closed, and keeps its tip (ADR 0507)', async () => {
    const unrelated = leaveUnrelated();
    const closed = { url: 'https://github.com/acme/app/pull/7', open: false, commit: unrelated };
    const { state, requests, planBranch } = await brew(commitPlan, undefined, undefined, [closed]);
    const tip = git(user, ['rev-parse', `refs/heads/${planBranch}`]).trim();
    assert.equal(git(origin, ['rev-parse', `refs/heads/${bottle}`]).trim(), tip);
    assert.equal(requests.length, 1);
    assert.deepEqual(state.batches.get('12-1')?.lane, { kind: 'on_tap', pullRequests: [url] });
    const pushed = store.findEffect({ batchId: '12-1', effect: 'push' });
    assert.equal(PushResult.parse(pushed?.result).replaced, unrelated);
  });

  it('pushes over a bottle branch that has no pull request at all (ADR 0507)', async () => {
    leaveUnrelated();
    const { state, planBranch } = await brew();
    const tip = git(user, ['rev-parse', `refs/heads/${planBranch}`]).trim();
    assert.equal(git(origin, ['rev-parse', `refs/heads/${bottle}`]).trim(), tip);
    assert.deepEqual(state.batches.get('12-1')?.lane, { kind: 'on_tap', pullRequests: [url] });
  });

  it('leaves a bottle branch with an open pull request as it is, and stops the batch Stuck naming the branch (ADR 0507)', async () => {
    const unrelated = leaveUnrelated();
    const open = { url: 'https://github.com/acme/app/pull/8', open: true, commit: unrelated };
    const { state, requests } = await brew(commitPlan, undefined, undefined, [open]);
    assert.equal(git(origin, ['rev-parse', `refs/heads/${bottle}`]).trim(), unrelated);
    assert.deepEqual(requests, []);
    const lane = state.batches.get('12-1')?.lane;
    assert.equal(lane?.kind, 'stuck');
    const reason = lane?.kind === 'stuck' ? lane.reason : undefined;
    assert.match(reason?.kind === 'blocked' ? reason.summary : '', new RegExp(bottle));
  });

  describe('the base as the remote has it now (ADR 0090)', () => {
    /** What a brewer could write into the config of the clone its worktree shares (#200). */
    const plants: Record<string, (path: string, nowhere: string) => void> = {
      'a url.<nowhere>.insteadOf of the origin': (path, nowhere) =>
        git(path, ['config', `url.${nowhere}.insteadOf`, origin]),
      'an include.path of a file that redirects the origin': (path, nowhere) => {
        const included = join(dir.path, `included-${runs}.gitconfig`);
        writeFileSync(included, '');
        git(dir.path, ['config', '--file', included, `url.${nowhere}.insteadOf`, origin]);
        git(path, ['config', 'include.path', included]);
      },
    };
    for (const [plant, write] of Object.entries(plants)) {
      it(`pushes nothing for a plan main already holds, though the clone never fetched it, past ${plant}`, async () => {
        const nowhere = join(dir.path, `nowhere-${runs}.git`);
        let start = '';
        const { state, requests } = await brew((path) => {
          start = git(path, ['rev-parse', 'HEAD']).trim();
          commitPlan(path);
          // The plan's commit reaches main, and the clone's origin/main stays where it was: git
          // moves it on a push to the origin's own path, so it goes back.
          git(path, ['push', '-q', origin, 'HEAD:refs/heads/main']);
          git(path, ['update-ref', 'refs/remotes/origin/main', start]);
          write(path, nowhere);
        });
        assert.equal(git(user, ['rev-parse', 'refs/remotes/origin/main']).trim(), start);
        // The plant works: git in the clone no longer reaches the origin.
        assert.throws(() => git(user, ['ls-remote', origin]));
        assert.equal(
          git(origin, ['for-each-ref', '--format=%(refname)', `refs/heads/${bottle}`]),
          '',
        );
        assert.deepEqual(requests, []);
        const attempt = state.batches.get('12-1')?.steps.get('open-pull-request')?.attempts.get(1);
        assert.deepEqual(attempt?.phase === 'finished' && attempt.outcome, {
          kind: 'failed',
          retryable: false,
          reason: 'batch 12-1 has no commits beyond main to open a pull request with',
        });
      });
    }

    /** Someone else's commit on main, made in another clone: one the user's clone lacks. */
    const commitOnMain = (other: string, message: string): string => {
      git(other, ['fetch', '-q', 'origin']);
      git(other, ['reset', '-q', '--hard', 'origin/main']);
      git(other, ['commit', '-q', '--allow-empty', '-m', message]);
      git(other, ['push', '-q', 'origin', 'HEAD:refs/heads/main']);
      return git(other, ['rev-parse', 'HEAD']).trim();
    };

    it("pushes nothing when main moved past the plan to a commit the clone lacks, and brings that commit into the clone's objects (review of #254)", async () => {
      const other = join(dir.path, `other-${runs}`);
      git(dir.path, ['clone', '-q', origin, other]);
      let tip = '';
      const { state, requests } = await brew((path) => {
        const start = git(path, ['rev-parse', 'HEAD']).trim();
        commitPlan(path);
        git(path, ['push', '-q', origin, 'HEAD:refs/heads/main']);
        git(path, ['update-ref', 'refs/remotes/origin/main', start]);
        tip = commitOnMain(other, 'Merged on top');
      });
      assert.equal(git(origin, ['rev-parse', 'refs/heads/main']).trim(), tip);
      assert.deepEqual(requests, []);
      const attempt = state.batches.get('12-1')?.steps.get('open-pull-request')?.attempts.get(1);
      assert.deepEqual(attempt?.phase === 'finished' && attempt.outcome, {
        kind: 'failed',
        retryable: false,
        reason: 'batch 12-1 has no commits beyond main to open a pull request with',
      });
      assert.equal(git(user, ['cat-file', '-t', tip]).trim(), 'commit');
    });

    it("fetches the base into a managed repository's blobless clone, every time and two at once, past what a killed fetch left (review of #254)", async () => {
      const run = join(dir.path, `blobless-${runs}`);
      const seed = join(run, 'seed');
      const served = join(run, 'origin.git');
      const managed = join(run, 'clone.git');
      execFileSync('git', ['init', '-q', '-b', 'main', seed]);
      const commitFile = (name: string) => {
        writeFileSync(join(seed, name), `${name}\n`);
        git(seed, ['add', name]);
        git(seed, ['commit', '-q', '-m', name]);
      };
      for (const name of ['a.txt', 'b.txt']) commitFile(name);
      git(run, ['clone', '-q', '--bare', seed, served]);
      git(served, ['config', 'uploadpack.allowFilter', 'true']);
      const url = pathToFileURL(served).href;
      // As ensureManagedClone makes it: bare, blobless, fetching into origin/*.
      git(run, ['clone', '-q', '--bare', '--filter=blob:none', url, managed]);
      git(managed, ['config', 'remote.origin.fetch', '+refs/heads/*:refs/remotes/origin/*']);
      git(managed, ['fetch', '-q', 'origin']);
      commitFile('c.txt');
      git(seed, ['push', '-q', served, 'main']);
      const tip = git(served, ['rev-parse', 'main']).trim();
      const root = join(run, 'base');
      // What a fetch killed at its deadline leaves: its git directory, with a ref's lock, and a
      // ref of a commit the clone has pruned since.
      const left = join(root, 'killed.git');
      git(run, ['init', '-q', '--bare', left]);
      writeFileSync(join(left, 'refs', 'heads', 'main'), `${'1'.repeat(40)}\n`);
      writeFileSync(join(left, 'refs', 'heads', 'main.lock'), '');
      const push = openBranchPush({ git: runGit, clone: managed, own: { url, root } });
      assert.equal(await push.baseTip('main'), tip);
      assert.deepEqual(await Promise.all([push.baseTip('main'), push.baseTip('main')]), [tip, tip]);
      assert.deepEqual(readdirSync(root), ['killed.git']);
    });
  });

  describe('the secret scan before the push (ADR 0079)', () => {
    // Built at run time, so no scanner takes this file for one that holds a token.
    const token = ['ghp', 'A1b2'.repeat(9)].join('_');

    /** Asserts that nothing reached the origin and the batch is Stuck as push_refused; the lines it shows. */
    const stopped = (state: Awaited<ReturnType<typeof brew>>['state'], requests: unknown[]) => {
      assert.equal(
        git(origin, ['for-each-ref', '--format=%(refname)', `refs/heads/${bottle}`]),
        '',
      );
      assert.deepEqual(requests, []);
      const lane = state.batches.get('12-1')?.lane;
      assert.equal(lane?.kind, 'stuck');
      const reason = lane?.kind === 'stuck' ? lane.reason : undefined;
      assert.equal(reason?.kind, 'push_refused');
      // Not in any event, so neither on the state branch nor in the status comment.
      assert.doesNotMatch(JSON.stringify(store.eventsAfter(0)), /A1b2/);
      // Each finding as a person reads it, with its line (ADR 0418).
      return reason?.kind === 'push_refused' ? refusedLines(reason).join('; ') : '';
    };

    /** Commits the token in plan.txt, then removes it again: the tip's tree holds no secret. */
    const commitAndHide = (path: string) => {
      writeFileSync(join(path, 'plan.txt'), `${token}\n`);
      git(path, ['add', 'plan.txt']);
      git(path, ['commit', '-q', '-m', 'Plan']);
      git(path, ['rm', '-q', 'plan.txt']);
      git(path, ['commit', '-q', '-m', 'Tidy']);
      const gitDir = git(path, ['rev-parse', '--git-common-dir']).trim();
      return {
        tidy: git(path, ['rev-parse', 'HEAD']).trim(),
        start: git(path, ['rev-parse', 'HEAD~2']).trim(),
        common: isAbsolute(gitDir) ? gitDir : join(path, gitDir),
      };
    };

    // Consultant-round review of #237: settings of the clone that changed how the headers print.
    for (const [setting, value] of [
      ['color.ui', 'always'],
      ['i18n.logOutputEncoding', 'UTF-16LE'],
    ]) {
      it(`stops the push of a credential in the author, whatever the clone's ${setting}`, async () => {
        const { state, requests } = await brew((path) => {
          writeFileSync(join(path, 'plan.txt'), 'plan\n');
          git(path, ['add', 'plan.txt']);
          git(path, ['commit', '-q', '-m', 'Plan', `--author=${token} <x@y.z>`]);
          git(path, ['config', `${setting}`, `${value}`]);
        });
        assert.match(stopped(state, requests), /GitHub token of [0-9a-f]{8} in author/);
      });
    }

    // A mailmap would rewrite the author without changing the commit lines, so the commit-list
    // check would not notice. git 2.56 prints raw headers unmapped anyway; --no-mailmap keeps it so.
    it("stops the push of a credential in the author, whatever the clone's mailmap", async () => {
      const { state, requests, planBranch } = await brew((path) => {
        writeFileSync(join(path, 'plan.txt'), 'plan\n');
        git(path, ['add', 'plan.txt']);
        git(path, ['commit', '-q', '-m', 'Plan', `--author=${token} <x@y.z>`]);
        const mailmap = join(path, '..', 'mailmap');
        writeFileSync(mailmap, `Brewer <b@x.y> ${token} <x@y.z>\n`);
        git(path, ['config', 'mailmap.file', mailmap]);
        git(path, ['config', 'log.mailmap', 'true']);
      });
      // The mailmap is in force: a log of the clone shows the mapped author.
      const plain = git(user, ['log', '--format=%aN', '-1', `refs/heads/${planBranch}`]);
      assert.equal(plain.trim(), 'Brewer');
      assert.match(stopped(state, requests), /GitHub token of [0-9a-f]{8} in author/);
    });

    it('stops the push of a commit whose encoding header holds a credential', async () => {
      const { state, requests } = await brew((path) => {
        writeFileSync(join(path, 'plan.txt'), 'plan\n');
        git(path, ['add', 'plan.txt']);
        git(path, ['-c', `i18n.commitEncoding=${token}`, 'commit', '-q', '-m', 'Plan']);
      });
      assert.match(stopped(state, requests), /GitHub token of [0-9a-f]{8} in header encoding/);
    });

    // Each one hides the commit that adds the token from a plain `git log --patch` in the clone
    // every attempt worktree shares, while the push would still carry it.
    const plants: Record<string, (path: string) => void> = {
      'a replace ref that skips the commit': (path) => {
        const { tidy, start } = commitAndHide(path);
        git(path, ['replace', '--graft', tidy, start]);
      },
      'a graft that skips the commit': (path) => {
        const { tidy, start, common } = commitAndHide(path);
        mkdirSync(join(common, 'info'), { recursive: true });
        writeFileSync(join(common, 'info', 'grafts'), `${tidy} ${start}\n`);
      },
      'a shallow file that ends history at the tip': (path) => {
        const { tidy, common } = commitAndHide(path);
        writeFileSync(join(common, 'shallow'), `${tidy}\n`);
      },
      'a textconv that shows nothing': (path) => {
        const { common } = commitAndHide(path);
        mkdirSync(join(common, 'info'), { recursive: true });
        writeFileSync(join(common, 'info', 'attributes'), '*.txt diff=hide\n');
        git(path, ['config', 'diff.hide.textconv', 'node -e ""']);
      },
    };
    for (const [plant, work] of Object.entries(plants)) {
      it(`sees the commits as they are, whatever a brewer planted in the clone: ${plant}`, async () => {
        const { state, requests, planBranch } = await brew(work);
        // The plant works: a plain log of the clone does not show the token.
        const plain = git(user, ['log', '--patch', `refs/heads/${planBranch}`, '^origin/main']);
        assert.doesNotMatch(plain, /A1b2/);
        assert.match(
          stopped(state, requests),
          /GitHub token on line 1 of [0-9a-f]{8} in plan\.txt/,
        );
      });
    }

    // Review of #237: merged hunks carry context lines, which must not throw the count off.
    it('sees the commits as they are, whatever a brewer planted in the clone: diff.interHunkContext', async () => {
      const { state, requests } = await brew((path) => {
        const lines = Array.from({ length: 20 }, (_, i) => `line ${i + 1}`);
        writeFileSync(join(path, 'a.txt'), `${lines.join('\n')}\n`);
        git(path, ['add', 'a.txt']);
        git(path, ['commit', '-q', '-m', 'Add a']);
        lines[0] = 'first';
        lines[7] = 'eighth';
        writeFileSync(join(path, 'a.txt'), `${lines.join('\n')}\n`);
        writeFileSync(join(path, 'b.txt'), `${token}\n`);
        git(path, ['add', 'a.txt', 'b.txt']);
        git(path, ['commit', '-q', '-m', 'Change a, add b']);
        git(path, ['config', 'diff.interHunkContext', '1000']);
      });
      assert.match(stopped(state, requests), /GitHub token on line 1 of [0-9a-f]{8} in b\.txt/);
    });

    it('names the line real git shows for a finding, past the unchanged part of the file (ADR 0418)', async () => {
      const { state, requests } = await brew((path) => {
        const lines = Array.from({ length: 20 }, (_, i) => `line ${i + 1}`);
        writeFileSync(join(path, 'a.txt'), `${lines.join('\n')}\n`);
        git(path, ['add', 'a.txt']);
        git(path, ['commit', '-q', '-m', 'Add a']);
        lines[2] = 'third';
        lines[14] = `key ${token}`;
        writeFileSync(join(path, 'a.txt'), `${lines.join('\n')}\n`);
        git(path, ['add', 'a.txt']);
        git(path, ['commit', '-q', '-m', 'Change a']);
      });
      assert.match(stopped(state, requests), /GitHub token on line 15 of [0-9a-f]{8} in a\.txt$/);
    });

    it('pushes the refused commit a person allowed, with its token, and opens the pull request (ADR 0420)', async () => {
      const { state, requests, planBranch } = await brew(
        (path) => {
          writeFileSync(join(path, 'plan.txt'), `${token}\n`);
          git(path, ['add', 'plan.txt']);
          git(path, ['commit', '-q', '-m', 'Plan']);
        },
        undefined,
        'a fake token built in a test fixture',
      );
      const tip = git(user, ['rev-parse', `refs/heads/${planBranch}`]).trim();
      assert.equal(git(origin, ['rev-parse', `refs/heads/${bottle}`]).trim(), tip);
      assert.equal(requests.length, 1);
      assert.deepEqual(state.batches.get('12-1')?.lane, { kind: 'on_tap', pullRequests: [url] });
      const allowed = store
        .eventsAfter(0)
        .map(({ event }) => event)
        .find((event) => event.type === 'push.allowed');
      assert.equal(allowed?.type === 'push.allowed' ? allowed.commit : undefined, tip);
    });

    it('stops the push of a credential that only a merge commit adds', async () => {
      const { state, requests, planBranch } = await brew((path) => {
        const start = git(path, ['rev-parse', 'HEAD']).trim();
        git(path, ['checkout', '-q', '-b', 'side', start]);
        writeFileSync(join(path, 'side.txt'), 'side\n');
        git(path, ['add', 'side.txt']);
        git(path, ['commit', '-q', '-m', 'Side']);
        git(path, ['checkout', '-q', '-']);
        writeFileSync(join(path, 'plan.txt'), 'plan\n');
        git(path, ['add', 'plan.txt']);
        git(path, ['commit', '-q', '-m', 'Plan']);
        git(path, ['merge', '-q', '--no-commit', '--no-ff', 'side']);
        writeFileSync(join(path, 'plan.txt'), `plan\n${token}\n`);
        git(path, ['add', 'plan.txt']);
        git(path, ['commit', '-q', '-m', 'Merge side']);
      });
      const tip = git(user, ['rev-parse', `refs/heads/${planBranch}`]).trim();
      assert.equal(git(user, ['rev-list', '--parents', '-1', tip]).trim().split(' ').length, 3);
      assert.match(
        stopped(state, requests),
        new RegExp(`GitHub token on line 2 of ${tip.slice(0, 8)} in plan\\.txt`),
      );
    });
  });
});
