// The writeLearnings action: the changes the accepted proposals make are written to a
// worktree of each destination, the repository's afterRules run over them, and the result is
// committed, pushed and opened as one pull request per destination, the Brewery's among them, each
// step a ledger effect found by its key. Through the driver's own loop on a fake worktree, a fake
// push, a fake code host and a fake process runner: no process starts.

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { effectKey } from '../../src/engine/effect-key.ts';
import { applyEffect, type Ledger } from '../../src/engine/effects.ts';
import { fold } from '../../src/engine/fold.ts';
import type { ChangedFile, RepositoryChange } from '../../src/engine/learning-changes.ts';
import {
  type LearningDestination,
  type LearningPullRequestsOptions,
  learningPullRequestActions,
} from '../../src/engine/learning-pull-requests.ts';
import { bottleBranch } from '../../src/engine/pull-request.ts';
import type { PullRequestHost, PullRequestRequest } from '../../src/engine/pull-request-actions.ts';
import type { ExecProcess } from '../../src/platform/processes.ts';
import type { RepositorySetup } from '../../src/schemas/brewery-config.ts';
import type { Event } from '../../src/schemas/events.ts';
import type { ScanFinding } from '../../src/schemas/store.ts';
import { remoteBranch } from '../../src/workspace/attempt-worktrees.ts';
import { eventBuilders, recipeChosenBy } from '../helpers/events.ts';
import { fakeBranchPush } from '../helpers/fake-branch-push.ts';

const at = '2026-10-15T12:00:00.000Z';
const deadlineAt = '2026-10-15T13:00:00.000Z';
const batchId = '100-1';
const stepId = 'write-learnings';
const BREWERY_REPO = 'acme/brewery';
const WEB = 'acme/web';
const API = 'acme/api';
const base = 'b'.repeat(40);

/** The branch the pull request of the repository `repo` is pushed from, as the other actions name it. */
const branchOf = (repo: string): string => remoteBranch(BREWERY_REPO, bottleBranch(batchId, repo));

/** A commit of the fake worktrees: the branch it is on, the files it holds and its message. */
interface MadeCommit {
  branch: string;
  files: Record<string, string>;
  message: string;
}

/** One destination as the fakes make it, with everything the engine did to it. */
interface FakeDestination {
  destination: LearningDestination;
  /** The branches the remote holds, by name, at the commit they were pushed. */
  remote: Map<string, string>;
  /** Each push the remote took, with the branch. */
  pushes: { commit: string; branch: string }[];
  replaces: string[];
  /** The ranges the secret scan was asked about. */
  scans: { from: string; to: string }[];
  /** The files each write asked for, in order. */
  written: string[];
  opened: string[];
}

/** What happened in the fakes, in the order it happened. */
const world = (found: Record<string, ScanFinding[]> = {}, exits: Record<string, number> = {}) => {
  const log: string[] = [];
  /** The files of each worktree by its path. */
  const trees = new Map<string, Map<string, string>>();
  const branchAt = new Map<string, string>();
  const repoAt = new Map<string, string>();
  const commits = new Map<string, MadeCommit>();
  const heads = new Map<string, string>();
  const pulls = new Map<string, string>();
  const requests: { repo: string; request: PullRequestRequest }[] = [];
  const runs: { file: string; cwd: string | undefined; files: string[] }[] = [];

  const fakeDestination = (repo: string, afterRules?: RepositorySetup): FakeDestination => {
    const remote = new Map<string, string>();
    const made: FakeDestination = {
      remote,
      pushes: [],
      replaces: [],
      scans: [],
      written: [],
      opened: [],
      destination: {
        repo,
        base: 'main',
        ...(afterRules === undefined ? {} : { afterRules }),
        worktree: {
          open: async (branch) => {
            const path = join('/work', repo.replace('/', '.'), branch.replaceAll('/', '_'));
            made.opened.push(branch);
            log.push(`open ${repo}`);
            if (!trees.has(path)) trees.set(path, new Map([['README.md', 'base']]));
            branchAt.set(path, branch);
            repoAt.set(path, repo);
            return path;
          },
          write: async (path, files: readonly ChangedFile[]) => {
            const tree = trees.get(path) ?? assert.fail(`no worktree at ${path}`);
            for (const file of files) {
              made.written.push(file.path);
              tree.set(file.path, file.text);
            }
            log.push(`write ${repo}`);
          },
          read: async (path, file) => trees.get(path)?.get(file),
          commit: async (path, message) => {
            const tree = trees.get(path) ?? assert.fail(`no worktree at ${path}`);
            const branch = branchAt.get(path) ?? assert.fail(`no branch at ${path}`);
            const files = Object.fromEntries([...tree].sort(([a], [b]) => a.localeCompare(b)));
            const sha = createHash('sha1')
              .update(JSON.stringify([repo, branch, files]))
              .digest('hex');
            commits.set(sha, { branch, files, message });
            heads.set(`${repo} ${branch}`, sha);
            log.push(`commit ${repo}`);
            return sha;
          },
        },
        push: fakeBranchPush({
          // The clone holds the commits its worktrees made, which a revision names by sha or branch.
          commit: async (revision) => {
            const named = revision.replace(/^refs\/heads\//, '');
            const sha = commits.has(revision) ? revision : heads.get(`${repo} ${named}`);
            return sha ?? assert.fail(`the clone has no revision ${revision}`);
          },
          baseTip: async () => base,
          remoteTip: async (branch) => remote.get(branch),
          push: async (commit, branch) => {
            log.push(`push ${repo}`);
            made.pushes.push({ commit, branch });
            remote.set(branch, commit);
          },
          replace: async (commit, branch) => {
            made.replaces.push(`${commit} ${branch}`);
            remote.set(branch, commit);
          },
          secretScan: async (from, to) => {
            log.push(`scan ${repo}`);
            made.scans.push({ from, to });
            return found[repo] ?? [];
          },
        }),
      },
    };
    return made;
  };

  /** A process runner for afterRules: it rebuilds a lock file in the worktree it runs in. */
  const exec: ExecProcess = async (file, _args, options) => {
    const tree = trees.get(options.cwd ?? '') ?? assert.fail(`afterRules ran in ${options.cwd}`);
    log.push(`afterRules ${options.cwd}`);
    runs.push({ file, cwd: options.cwd, files: [...tree.keys()] });
    const exitCode = exits[repoAt.get(options.cwd ?? '') ?? ''] ?? 0;
    if (exitCode === 0) tree.set('generated/rules.lock', 'rebuilt');
    const output = exitCode === 0 ? 'ok' : 'rules failed';
    return { exitCode, stdout: output, stderr: '', output };
  };

  const host: PullRequestHost = {
    find: async (repo, head) => {
      const url = pulls.get(`${repo} ${head}`);
      return url === undefined ? [] : [{ url, open: true, commit: base }];
    },
    open: async (repo, request) => {
      log.push(`open pull request ${repo}`);
      requests.push({ repo, request });
      const url = `https://github.com/${repo}/pull/${requests.length}`;
      pulls.set(`${repo} ${request.head}`, url);
      return url;
    },
    body: async () => '',
    update: async () => {},
  };

  return { log, commits, requests, runs, host, exec, fakeDestination, trees };
};

type World = ReturnType<typeof world>;

const afterRules = (): RepositorySetup => ({ command: 'npm run rules:write', timeout: '5m' });

const ruleFile = (id: string): ChangedFile => ({
  path: `.foedrum/house-yeast/${id}.md`,
  text: `---\nid: ${id}\n---\nbody of ${id}\n`,
});

const change = (repo: string, files: ChangedFile[], body = `Accepted for ${repo}`) =>
  ({ repo, files, body }) satisfies RepositoryChange;

/** The attempt of the step, which an event of the batch's life schedules and starts. */
const ref = (attempt = 1) => ({ batchId, stepId, attempt });
const attemptEvents = (attempt = 1): Event[] => [
  eventBuilders['step.scheduled']({ ...ref(attempt), deadlineAt }),
  eventBuilders['step.started']({ ...ref(attempt), at }),
];
const ordered = (attempt = 1): Event[] => [
  eventBuilders['batch.ordered']({ batchId, order: { issue: 100 }, routeBy: at }),
  recipeChosenBy.label({ batchId, recipe: 'repitch', reason: 'label' }),
  ...attemptEvents(attempt),
];

/** The action over the fakes of `made`, which plans `changes` whatever the state says. */
const actionsFor = (
  fakes: World,
  brewery: FakeDestination,
  repositories: FakeDestination[],
  changes: RepositoryChange[],
  more: Partial<LearningPullRequestsOptions> = {},
) => {
  const options: LearningPullRequestsOptions = {
    brewery: brewery.destination,
    repositories: repositories.map(({ destination }) => destination),
    host: fakes.host,
    exec: fakes.exec,
    platform: 'linux',
    env: { PATH: '/usr/bin' },
    now: () => new Date(at),
    plan: () => ({ changes, leftOut: [] }),
    ...more,
  };
  return learningPullRequestActions(options);
};

class Killed extends Error {}

/**
 * The driver's loop over one action attempt: the first due effect not in the ledger is applied,
 * and its result recorded as an event, until none is left. A `kill` that answers true for a key
 * stops the run after the effect landed and before the ledger recorded it. An effect that throws
 * ends the pass, as the driver's does, and is returned.
 */
const drive = async (
  actions: ReturnType<typeof learningPullRequestActions>,
  events: Event[],
  attempt = 1,
  kill: (key: string) => boolean = () => false,
) => {
  const thrown: unknown[] = [];
  for (;;) {
    const state = fold(events);
    let next: ReturnType<typeof actions.due>[number] | undefined;
    try {
      next = actions
        .due(state, ref(attempt))
        .find((key) => !state.effects.has(effectKey.encode(key)));
    } catch (error) {
      thrown.push(error);
      return { state, thrown, ending: undefined };
    }
    if (next === undefined) return { state, thrown, ending: actions.ending(state, ref(attempt)) };
    const ledger: Ledger = {
      find: () => undefined,
      record: (key, result) => {
        if (kill(effectKey.encode(key))) throw new Killed('killed before the ledger recorded it');
        events.push(eventBuilders['effect.applied']({ key: effectKey.encode(key), result }));
      },
    };
    try {
      await applyEffect(ledger, next, actions.target);
    } catch (error) {
      if (error instanceof Killed) throw error;
      thrown.push(error);
      const state = fold(events);
      // How the attempt ends is read as far as the ledger goes; an ending that cannot be read is none.
      const ending = (() => {
        try {
          return actions.ending(state, ref(attempt));
        } catch {
          return undefined;
        }
      })();
      return { state, thrown, ending };
    }
  }
};

/** A kill that comes once, at the first record after `when` turns true. */
const killOnce = (when: () => boolean) => {
  let killed = false;
  return () => {
    if (killed || !when()) return false;
    killed = true;
    return true;
  };
};

const urlsOf = (ending: { kind: string; output?: unknown } | undefined): string[] => {
  assert.equal(ending?.kind, 'succeeded');
  const { pullRequests } = (ending as { output: { pullRequests: string[] } }).output;
  return [...pullRequests].sort();
};

describe('the writeLearnings action (ADR 1190e)', () => {
  it('pushes one branch and opens one pull request for each destination, the Brewery among them', async () => {
    const fakes = world();
    const brewery = fakes.fakeDestination(BREWERY_REPO);
    const web = fakes.fakeDestination(WEB);
    const api = fakes.fakeDestination(API);
    const actions = actionsFor(
      fakes,
      brewery,
      [web, api],
      [
        change('brewery', [{ path: 'house-yeast/one.md', text: 'one' }]),
        change(WEB, [ruleFile('two')]),
        change(API, [ruleFile('three')]),
      ],
    );
    const { ending } = await drive(actions, ordered());
    assert.deepEqual(
      brewery.pushes.map(({ branch }) => branch),
      [branchOf(BREWERY_REPO)],
    );
    assert.deepEqual(
      web.pushes.map(({ branch }) => branch),
      [branchOf(WEB)],
    );
    assert.deepEqual(
      api.pushes.map(({ branch }) => branch),
      [branchOf(API)],
    );
    assert.deepEqual(
      fakes.requests.map(({ repo, request }) => [repo, request.head, request.base]).sort(),
      [
        [API, branchOf(API), 'main'],
        [BREWERY_REPO, branchOf(BREWERY_REPO), 'main'],
        [WEB, branchOf(WEB), 'main'],
      ],
    );
    // The ending names the three pull requests the code host answered.
    assert.deepEqual(
      urlsOf(ending),
      fakes.requests.map(({ repo }, at) => `https://github.com/${repo}/pull/${at + 1}`).sort(),
    );
  });

  it('never forces a push', async () => {
    const fakes = world();
    const web = fakes.fakeDestination(WEB);
    const actions = actionsFor(
      fakes,
      fakes.fakeDestination(BREWERY_REPO),
      [web],
      [change(WEB, [ruleFile('two')])],
    );
    await drive(actions, ordered());
    assert.equal(web.pushes.length, 1);
    assert.deepEqual(web.replaces, []);
  });

  it('gives each pull request the text of its own destination', async () => {
    const fakes = world();
    const web = fakes.fakeDestination(WEB);
    const brewery = fakes.fakeDestination(BREWERY_REPO);
    const actions = actionsFor(
      fakes,
      brewery,
      [web],
      [
        change(WEB, [ruleFile('two')], 'Rules for the web repository'),
        change('brewery', [{ path: 'house-yeast/one.md', text: 'one' }], 'Rules for the Brewery'),
      ],
    );
    await drive(actions, ordered());
    const bodyOf = (repo: string) =>
      fakes.requests.find((each) => each.repo === repo)?.request.body ??
      assert.fail(`no PR for ${repo}`);
    assert.match(bodyOf(WEB), /Rules for the web repository/);
    assert.doesNotMatch(bodyOf(WEB), /Rules for the Brewery/);
    assert.match(bodyOf(BREWERY_REPO), /Rules for the Brewery/);
    for (const { request } of fakes.requests) assert.match(request.title, /\S/);
  });

  it('commits the files of a change and nothing of another destination', async () => {
    const fakes = world();
    const web = fakes.fakeDestination(WEB);
    const brewery = fakes.fakeDestination(BREWERY_REPO);
    const webFile = ruleFile('two');
    const breweryFile = { path: 'house-yeast/one.md', text: 'one' };
    const actions = actionsFor(
      fakes,
      brewery,
      [web],
      [change(WEB, [webFile]), change('brewery', [breweryFile])],
    );
    await drive(actions, ordered());
    const pushed = (made: FakeDestination) => {
      const [push] = made.pushes;
      return fakes.commits.get(push?.commit ?? '') ?? assert.fail('no commit was pushed');
    };
    assert.equal(pushed(web).files[webFile.path], webFile.text);
    assert.equal(pushed(web).files[breweryFile.path], undefined);
    assert.equal(pushed(brewery).files[breweryFile.path], breweryFile.text);
    assert.equal(pushed(brewery).files[webFile.path], undefined);
    // The base's own files stay in the commit's tree.
    assert.equal(pushed(web).files['README.md'], 'base');
  });

  it('writes a commit message with no attribution to a tool or model', async () => {
    const fakes = world();
    const web = fakes.fakeDestination(WEB);
    const actions = actionsFor(
      fakes,
      fakes.fakeDestination(BREWERY_REPO),
      [web],
      [change(WEB, [ruleFile('two')])],
    );
    await drive(actions, ordered());
    const [push] = web.pushes;
    const { message } =
      fakes.commits.get(push?.commit ?? '') ?? assert.fail('no commit was pushed');
    assert.match(message, /\S/);
    assert.doesNotMatch(message, /co-authored-by|generated with/i);
  });

  it('scans the commit it pushes for secrets before it pushes it', async () => {
    const fakes = world();
    const web = fakes.fakeDestination(WEB);
    const actions = actionsFor(
      fakes,
      fakes.fakeDestination(BREWERY_REPO),
      [web],
      [change(WEB, [ruleFile('two')])],
    );
    await drive(actions, ordered());
    assert.equal(web.scans.length, 1);
    assert.equal(web.scans[0]?.to, web.pushes[0]?.commit);
    assert.ok(fakes.log.indexOf(`scan ${WEB}`) < fakes.log.indexOf(`push ${WEB}`));
  });

  it('pushes nothing and opens nothing for a commit the secret scan refuses', async () => {
    const refused: ScanFinding = {
      commit: 'e'.repeat(40),
      place: '.foedrum/house-yeast/two.md',
      line: 3,
      kind: 'AWS access key id',
    };
    const fakes = world({ [WEB]: [refused] });
    const web = fakes.fakeDestination(WEB);
    const actions = actionsFor(
      fakes,
      fakes.fakeDestination(BREWERY_REPO),
      [web],
      [change(WEB, [ruleFile('two')])],
    );
    const { ending } = await drive(actions, ordered());
    assert.equal(web.scans.length, 1);
    assert.deepEqual(web.pushes, []);
    assert.deepEqual(fakes.requests, []);
    assert.equal(ending?.kind, 'blocked');
    assert.match(ending?.kind === 'blocked' ? ending.summary : '', /secret/);
  });

  describe("a repository's afterRules", () => {
    it('runs once in the worktree, after the files are written, and its output is committed', async () => {
      const fakes = world();
      const web = fakes.fakeDestination(WEB, afterRules());
      const file = ruleFile('two');
      const actions = actionsFor(
        fakes,
        fakes.fakeDestination(BREWERY_REPO),
        [web],
        [change(WEB, [file])],
      );
      await drive(actions, ordered());
      const [run, ...more] = fakes.runs;
      assert.equal(more.length, 0);
      assert.equal(run?.file, 'npm run rules:write');
      assert.match(run?.cwd ?? '', new RegExp(branchOf(WEB).replaceAll('/', '_')));
      // The files were in the worktree when it ran, and the commit holds what it made as well.
      assert.ok(run?.files.includes(file.path));
      assert.ok(!run?.files.includes('generated/rules.lock'));
      const [push] = web.pushes;
      const committed =
        fakes.commits.get(push?.commit ?? '') ?? assert.fail('no commit was pushed');
      assert.equal(committed.files['generated/rules.lock'], 'rebuilt');
      assert.equal(committed.files[file.path], file.text);
      // Written, then afterRules, then the commit that is pushed, scanned and pushed.
      const order = [
        fakes.log.indexOf(`write ${WEB}`),
        fakes.log.findIndex((line) => line.startsWith('afterRules ')),
        fakes.log.lastIndexOf(`commit ${WEB}`),
        fakes.log.indexOf(`scan ${WEB}`),
        fakes.log.indexOf(`push ${WEB}`),
      ];
      assert.ok(
        order.every((index) => index >= 0),
        `the steps ran: ${fakes.log.join(' | ')}`,
      );
      assert.deepEqual(
        order,
        [...order].sort((a, b) => a - b),
      );
    });

    it('runs only in the destination that names it', async () => {
      const fakes = world();
      const web = fakes.fakeDestination(WEB, afterRules());
      const api = fakes.fakeDestination(API);
      const brewery = fakes.fakeDestination(BREWERY_REPO);
      const actions = actionsFor(
        fakes,
        brewery,
        [web, api],
        [
          change(WEB, [ruleFile('two')]),
          change(API, [ruleFile('three')]),
          change('brewery', [{ path: 'house-yeast/one.md', text: 'one' }]),
        ],
      );
      await drive(actions, ordered());
      assert.equal(fakes.runs.length, 1);
      assert.match(fakes.runs[0]?.cwd ?? '', /acme\.web/);
      for (const made of [web, api, brewery]) assert.equal(made.pushes.length, 1);
    });

    it('throws when it fails, so the driver tries it again, and pushes nothing and opens nothing', async () => {
      const fakes = world({}, { [WEB]: 1 });
      const web = fakes.fakeDestination(WEB, afterRules());
      const actions = actionsFor(
        fakes,
        fakes.fakeDestination(BREWERY_REPO),
        [web],
        [change(WEB, [ruleFile('two')])],
      );
      const events = ordered();
      const first = await drive(actions, events);
      assert.equal(fakes.runs.length, 1);
      // The effect threw, with the failure of afterRules, and nothing was committed for good.
      assert.equal(first.thrown.length, 1);
      assert.match(
        first.thrown[0] instanceof Error ? first.thrown[0].message : '',
        /afterRules|rules failed|npm run rules:write/,
      );
      assert.equal(fakes.commits.size, 0);
      assert.deepEqual(web.pushes, []);
      assert.deepEqual(fakes.requests, []);
      assert.notEqual(first.ending?.kind, 'succeeded');
      // The failure is no recorded result: the next pass runs afterRules again, and fails again.
      const second = await drive(actions, events);
      assert.equal(fakes.runs.length, 2);
      assert.equal(second.thrown.length, 1);
      assert.equal(fakes.commits.size, 0);
      assert.deepEqual(web.pushes, []);
      assert.deepEqual(fakes.requests, []);
    });
  });

  describe("a repository's setup", () => {
    const setup: RepositorySetup = { command: 'npm ci', timeout: '5m' };

    it('runs in the worktree before afterRules, with the signal of the effect', async () => {
      const fakes = world();
      const signals: (AbortSignal | undefined)[] = [];
      const exec: ExecProcess = async (file, args, options) => {
        signals.push(options.signal);
        return fakes.exec(file, args, options);
      };
      const web = fakes.fakeDestination(WEB, afterRules());
      web.destination.setup = setup;
      const actions = actionsFor(
        { ...fakes, exec },
        fakes.fakeDestination(BREWERY_REPO),
        [web],
        [change(WEB, [ruleFile('two')])],
      );
      const [commit] = actions.due(fold(ordered()), ref());
      const controller = new AbortController();
      await actions.target.apply(effectKey.encode(commit ?? assert.fail()), controller.signal);
      assert.deepEqual(
        fakes.runs.map(({ file }) => file),
        ['npm ci', 'npm run rules:write'],
      );
      assert.equal(fakes.runs[0]?.cwd, fakes.runs[1]?.cwd);
      assert.deepEqual(signals, [controller.signal, controller.signal]);
    });

    it('does not run where there is no afterRules to run after it', async () => {
      const fakes = world();
      const web = fakes.fakeDestination(WEB);
      web.destination.setup = setup;
      const brewery = fakes.fakeDestination(BREWERY_REPO);
      await drive(actionsFor(fakes, brewery, [web], [change(WEB, [ruleFile('two')])]), ordered());
      assert.deepEqual(fakes.runs, []);
      assert.equal(web.pushes.length, 1);
    });

    it('stops the commit when it fails, before afterRules, naming the setup and what it printed', async () => {
      const fakes = world({}, { [WEB]: 1 });
      const web = fakes.fakeDestination(WEB, afterRules());
      web.destination.setup = setup;
      const brewery = fakes.fakeDestination(BREWERY_REPO);
      const { thrown } = await drive(
        actionsFor(fakes, brewery, [web], [change(WEB, [ruleFile('two')])]),
        ordered(),
      );
      assert.equal(fakes.runs.length, 1);
      assert.match(String(thrown[0]), /setup of acme.web ended with exit code 1/);
      assert.match(String(thrown[0]), /rules failed/);
      assert.equal(fakes.commits.size, 0);
    });
  });

  /** What the commit effect throws when afterRules ends as `end`. */
  const thrownBy = async (end: Partial<Awaited<ReturnType<ExecProcess>>>) => {
    const fakes = world();
    const exec: ExecProcess = async () => ({
      exitCode: null,
      stdout: '',
      stderr: '',
      output: '',
      ...end,
    });
    const { thrown } = await drive(
      actionsFor(
        { ...fakes, exec },
        fakes.fakeDestination(BREWERY_REPO),
        [fakes.fakeDestination(WEB, afterRules())],
        [change(WEB, [ruleFile('two')])],
      ),
      ordered(),
    );
    return String(thrown[0]);
  };

  it('says what a failing afterRules printed, without a line that looks like a secret', async () => {
    const key = ['AKIA', 'QWERTYUIOPASDFGH'].join('');
    const output = `Error [ERR_MODULE_NOT_FOUND]: no zod\nkey ${key}\n`;
    const said = await thrownBy({ exitCode: 1, output });
    assert.match(said, /afterRules of acme.web ended with exit code 1/);
    assert.match(said, /ERR_MODULE_NOT_FOUND/);
    assert.ok(!said.includes(key));
  });

  it('says that a command the runner stopped was killed', async () => {
    assert.match(
      await thrownBy({ killed: 'timed-out' }),
      /afterRules of acme.web was killed \(timed-out\)/,
    );
  });

  describe('the files at the bases', () => {
    /** Bases a process reads once: unread until `read` ran. */
    const basesOf = () => {
      const made = { reads: 0, fails: false };
      const bases: NonNullable<LearningPullRequestsOptions['bases']> = {
        unread: () => made.reads === 0,
        read: async () => {
          if (made.fails) throw new Error('the fetch failed');
          made.reads++;
        },
      };
      return { made, bases };
    };
    const over = (
      fakes: World,
      web: FakeDestination,
      brewery: FakeDestination,
      bases: NonNullable<LearningPullRequestsOptions['bases']>,
    ) => actionsFor(fakes, brewery, [web], [change(WEB, [ruleFile('two')])], { bases });

    it('are read by an effect of their own before anything is planned', async () => {
      const fakes = world();
      const web = fakes.fakeDestination(WEB);
      const { made, bases } = basesOf();
      const actions = over(fakes, web, fakes.fakeDestination(BREWERY_REPO), bases);
      const events = ordered();
      assert.deepEqual(actions.due(fold(events), ref()), [{ ...ref(), effect: 'bases:1' }]);
      const { ending } = await drive(actions, events);
      assert.equal(made.reads, 1);
      assert.equal(urlsOf(ending).length, 1);
    });

    it('are read again by the next process, whose ledger holds the read of the first', async () => {
      const fakes = world();
      const web = fakes.fakeDestination(WEB);
      const brewery = fakes.fakeDestination(BREWERY_REPO);
      const events = ordered();
      const kill = killOnce(() => web.pushes.length === 1);
      await assert.rejects(
        drive(over(fakes, web, brewery, basesOf().bases), events, 1, kill),
        Killed,
      );
      const next = basesOf();
      const { ending } = await drive(over(fakes, web, brewery, next.bases), events);
      assert.equal(next.made.reads, 1);
      assert.equal(web.pushes.length, 1);
      assert.equal(urlsOf(ending).length, 1);
    });

    it('that cannot be read fail the effect, and nothing is planned over none', async () => {
      const fakes = world();
      const web = fakes.fakeDestination(WEB);
      const { made, bases } = basesOf();
      made.fails = true;
      const actions = over(fakes, web, fakes.fakeDestination(BREWERY_REPO), bases);
      const { thrown } = await drive(actions, ordered());
      assert.match(String(thrown[0]), /the fetch failed/);
      assert.deepEqual(web.opened, []);
    });
  });

  it('names in its output each accepted proposal that was left out, with why', async () => {
    const fakes = world();
    const web = fakes.fakeDestination(WEB);
    const changes = [change(WEB, [ruleFile('two')])];
    const leftOut = [{ id: 'one-way', why: 'rule dup-a is not in house-yeast/ of brewery' }];
    const actions = actionsFor(fakes, fakes.fakeDestination(BREWERY_REPO), [web], changes, {
      plan: () => ({ changes, leftOut }),
    });
    const { ending } = await drive(actions, ordered());
    assert.deepEqual(ending, {
      kind: 'succeeded',
      output: { pullRequests: ['https://github.com/acme/web/pull/1'], leftOut },
    });
  });

  describe('a run that was killed', () => {
    it('does not push twice when it was killed after the push and before the ledger recorded it', async () => {
      const fakes = world();
      const web = fakes.fakeDestination(WEB);
      const brewery = fakes.fakeDestination(BREWERY_REPO);
      const changes = [change(WEB, [ruleFile('two')])];
      const events = ordered();
      const kill = killOnce(() => web.pushes.length === 1 && fakes.requests.length === 0);
      await assert.rejects(
        drive(actionsFor(fakes, brewery, [web], changes), events, 1, kill),
        Killed,
      );
      assert.equal(web.pushes.length, 1);
      assert.deepEqual(fakes.requests, []);
      // The next run is another process: new actions over the same remote and code host.
      const { ending } = await drive(actionsFor(fakes, brewery, [web], changes), events);
      assert.equal(web.pushes.length, 1);
      assert.equal(fakes.requests.length, 1);
      assert.equal(urlsOf(ending).length, 1);
    });

    it('does not open a second pull request when it was killed after opening one', async () => {
      const fakes = world();
      const web = fakes.fakeDestination(WEB);
      const brewery = fakes.fakeDestination(BREWERY_REPO);
      const changes = [change(WEB, [ruleFile('two')])];
      const events = ordered();
      const kill = killOnce(() => fakes.requests.length === 1);
      await assert.rejects(
        drive(actionsFor(fakes, brewery, [web], changes), events, 1, kill),
        Killed,
      );
      assert.equal(fakes.requests.length, 1);
      const { ending } = await drive(actionsFor(fakes, brewery, [web], changes), events);
      assert.equal(web.pushes.length, 1);
      assert.equal(fakes.requests.length, 1);
      assert.deepEqual(urlsOf(ending), ['https://github.com/acme/web/pull/1']);
    });

    it('pushes and opens nothing more for a retried attempt whose ledger holds nothing of the first', async () => {
      const fakes = world();
      const web = fakes.fakeDestination(WEB, afterRules());
      const brewery = fakes.fakeDestination(BREWERY_REPO);
      const changes = [
        change(WEB, [ruleFile('two')]),
        change('brewery', [{ path: 'house-yeast/one.md', text: 'one' }]),
      ];
      const first = await drive(actionsFor(fakes, brewery, [web], changes), ordered());
      // The second attempt of the step starts with a ledger that holds nothing of the first.
      const second = await drive(actionsFor(fakes, brewery, [web], changes), ordered(2), 2);
      assert.equal(web.pushes.length, 1);
      assert.equal(brewery.pushes.length, 1);
      assert.equal(fakes.requests.length, 2);
      assert.deepEqual(urlsOf(second.ending), urlsOf(first.ending));
    });
  });

  describe('what a change must not reach', () => {
    it('refuses a change to a repository the Brewery lists no destination for', async () => {
      const fakes = world();
      const web = fakes.fakeDestination(WEB);
      const brewery = fakes.fakeDestination(BREWERY_REPO);
      const actions = actionsFor(
        fakes,
        brewery,
        [web],
        [change('stranger/other', [ruleFile('two')])],
      );
      const { ending, thrown } = await drive(actions, ordered());
      assert.deepEqual(thrown, []);
      assert.deepEqual(
        [web.pushes, brewery.pushes, web.written, brewery.written],
        [[], [], [], []],
      );
      assert.deepEqual(fakes.requests, []);
      assert.equal(ending?.kind, 'failed');
      assert.equal(ending.retryable, false);
      assert.match(ending.reason, /stranger\/other/);
    });

    for (const path of [
      '../outside.md',
      'house-yeast/../../outside.md',
      '.git/hooks/post-commit',
      '/abs/outside.md',
      'C:\\outside.md',
    ]) {
      it(`refuses a file at ${path}, which leaves the worktree or reaches git's own files`, async () => {
        const fakes = world();
        const web = fakes.fakeDestination(WEB);
        const actions = actionsFor(
          fakes,
          fakes.fakeDestination(BREWERY_REPO),
          [web],
          [change(WEB, [ruleFile('two'), { path, text: 'planted' }])],
        );
        const { ending, thrown } = await drive(actions, ordered());
        assert.deepEqual(thrown, []);
        assert.ok(!web.written.includes(path), `${path} was written`);
        assert.deepEqual(web.pushes, []);
        assert.deepEqual(fakes.requests, []);
        assert.equal(ending?.kind, 'failed');
        assert.equal(ending.retryable, false);
        assert.ok(ending.reason.includes(path), `the reason names ${path}: ${ending.reason}`);
      });
    }
  });

  describe('a list with nothing to write', () => {
    it('has no effect due and ends with no pull request', async () => {
      const fakes = world();
      const web = fakes.fakeDestination(WEB, afterRules());
      const brewery = fakes.fakeDestination(BREWERY_REPO);
      const actions = actionsFor(fakes, brewery, [web], []);
      assert.deepEqual(actions.due(fold(ordered()), ref()), []);
      const { ending } = await drive(actions, ordered());
      assert.deepEqual(urlsOf(ending), []);
      assert.deepEqual([web.opened, brewery.opened, fakes.runs, fakes.requests], [[], [], [], []]);
    });
  });
});

describe('the writeLearnings action: what its first tests leave open (ADR 1190e)', () => {
  /** A secret scan's finding in `place`, at a commit of its own. */
  const found = (place: string): ScanFinding => ({
    commit: 'e'.repeat(40),
    place,
    kind: 'AWS access key id',
  });

  it('reads the changes of the attempt it is asked about', () => {
    const fakes = world();
    const seen: unknown[] = [];
    const actions = learningPullRequestActions({
      brewery: fakes.fakeDestination(BREWERY_REPO).destination,
      repositories: [],
      host: fakes.host,
      exec: fakes.exec,
      platform: 'linux',
      env: {},
      now: () => new Date(at),
      plan: (_state, attempt) => {
        seen.push(attempt);
        return { changes: [], leftOut: [] };
      },
    });
    actions.due(fold(ordered(2)), ref(2));
    assert.deepEqual(seen, [ref(2)]);
  });

  it('has nothing due, and fails its attempt, when the state holds no such attempt', () => {
    const fakes = world();
    const actions = actionsFor(fakes, fakes.fakeDestination(BREWERY_REPO), [], []);
    for (const state of [fold([]), fold(ordered())]) {
      const attempt = state.batches.size === 0 ? 1 : 2;
      assert.deepEqual(actions.due(state, ref(attempt)), []);
      assert.deepEqual(actions.ending(state, ref(attempt)), {
        kind: 'failed',
        retryable: false,
        reason: `no attempt ${attempt} of step ${stepId}`,
      });
    }
  });

  it('starts afterRules with the signal of the effect, and with one of its own when it has none', async () => {
    const fakes = world();
    const signals: (AbortSignal | undefined)[] = [];
    const exec: ExecProcess = async (file, args, options) => {
      signals.push(options.signal);
      return fakes.exec(file, args, options);
    };
    const web = fakes.fakeDestination(WEB, afterRules());
    const actions = actionsFor(
      { ...fakes, exec },
      fakes.fakeDestination(BREWERY_REPO),
      [web],
      [change(WEB, [ruleFile('two')])],
    );
    const [commit] = actions.due(fold(ordered()), ref());
    assert.ok(commit);
    const controller = new AbortController();
    await actions.target.apply(effectKey.encode(commit), controller.signal);
    await actions.target.apply(effectKey.encode(commit));
    assert.equal(signals[0], controller.signal);
    assert.ok(signals[1] instanceof AbortSignal);
    assert.notEqual(signals[1], controller.signal);
  });

  it('applies only the effects it called for', async () => {
    const fakes = world();
    const actions = actionsFor(fakes, fakes.fakeDestination(BREWERY_REPO), [], []);
    const key = effectKey.encode({ ...ref(), effect: 'push:acme/web' });
    await assert.rejects(() => actions.target.find(key), /No learning effect/);
    await assert.rejects(() => actions.target.apply(key), /No learning effect/);
  });

  it('ends blocked on a push the remote refused, naming why, and opens nothing', async () => {
    const fakes = world();
    const web = fakes.fakeDestination(WEB);
    web.destination.push = {
      ...web.destination.push,
      push: async () => ({ rejected: 'the branch is protected' }),
    };
    const actions = actionsFor(
      fakes,
      fakes.fakeDestination(BREWERY_REPO),
      [web],
      [change(WEB, [ruleFile('two')])],
    );
    const { ending } = await drive(actions, ordered());
    assert.deepEqual(fakes.requests, []);
    assert.equal(ending?.kind, 'blocked');
    assert.match(
      ending?.kind === 'blocked' ? ending.summary : '',
      /refused by the remote.*the branch is protected/,
    );
  });

  it('names the first three findings of a refused scan and counts the rest', async () => {
    const places = ['one.md', 'two.md', 'three.md', 'four.md', 'five.md'];
    const fakes = world({ [WEB]: places.map(found) });
    const web = fakes.fakeDestination(WEB);
    const actions = actionsFor(
      fakes,
      fakes.fakeDestination(BREWERY_REPO),
      [web],
      [change(WEB, [ruleFile('two')])],
    );
    const { ending } = await drive(actions, ordered());
    const summary = ending?.kind === 'blocked' ? ending.summary : assert.fail('it did not block');
    assert.match(
      summary,
      /AWS access key id in one\.md; .* in two\.md; .* in three\.md; and 2 more/,
    );
    assert.doesNotMatch(summary, /four\.md|five\.md/);
  });

  it('ends failed, to be tried again, when the code host opened nothing', async () => {
    const fakes = world();
    const web = fakes.fakeDestination(WEB);
    const host: PullRequestHost = {
      ...fakes.host,
      open: async () => {
        throw new Error('the code host is down');
      },
    };
    const actions = actionsFor(
      { ...fakes, host },
      fakes.fakeDestination(BREWERY_REPO),
      [web],
      [change(WEB, [ruleFile('two')])],
    );
    const { ending, thrown } = await drive(actions, ordered());
    assert.equal(thrown.length, 1);
    assert.equal(web.pushes.length, 1);
    assert.deepEqual(ending, {
      kind: 'failed',
      retryable: true,
      reason: `the ledger has no pull request for ${WEB}`,
    });
  });

  it('pushes nothing and opens nothing for a destination whose change the base holds already', async () => {
    const fakes = world();
    const web = fakes.fakeDestination(WEB);
    const api = fakes.fakeDestination(API);
    // Nothing changed in the worktree: the commit is the tip of the base.
    web.destination.worktree = { ...web.destination.worktree, commit: async () => base };
    const actions = actionsFor(
      fakes,
      fakes.fakeDestination(BREWERY_REPO),
      [web, api],
      [change(WEB, [ruleFile('two')]), change(API, [ruleFile('three')])],
    );
    const { ending, thrown } = await drive(actions, ordered());
    assert.deepEqual(thrown, []);
    assert.deepEqual([web.pushes, web.scans], [[], []]);
    assert.deepEqual(
      fakes.requests.map(({ repo }) => repo),
      [API],
    );
    assert.deepEqual(urlsOf(ending), ['https://github.com/acme/api/pull/1']);
  });

  describe('a pull request of the branch that is closed', () => {
    const closedAt =
      (commit: string): PullRequestHost['find'] =>
      async () => [{ url: 'https://github.com/acme/web/pull/7', open: false, commit }];

    it('is not this attempt’s own when it ended at another commit', async () => {
      const fakes = world();
      const web = fakes.fakeDestination(WEB);
      const host = { ...fakes.host, find: closedAt('c'.repeat(40)) };
      const actions = actionsFor(
        { ...fakes, host },
        fakes.fakeDestination(BREWERY_REPO),
        [web],
        [change(WEB, [ruleFile('two')])],
      );
      const { ending } = await drive(actions, ordered());
      assert.equal(fakes.requests.length, 1);
      assert.deepEqual(urlsOf(ending), ['https://github.com/acme/web/pull/1']);
    });

    it('is this attempt’s own when it ended at the commit this attempt pushed', async () => {
      const fakes = world();
      const web = fakes.fakeDestination(WEB);
      const brewery = fakes.fakeDestination(BREWERY_REPO);
      const changes = [change(WEB, [ruleFile('two')])];
      await drive(actionsFor(fakes, brewery, [web], changes), ordered());
      const pushed = web.pushes[0]?.commit ?? assert.fail('nothing was pushed');
      const host = { ...fakes.host, find: closedAt(pushed) };
      const { ending } = await drive(
        actionsFor({ ...fakes, host }, brewery, [web], changes),
        ordered(2),
        2,
      );
      assert.equal(fakes.requests.length, 1);
      assert.deepEqual(urlsOf(ending), ['https://github.com/acme/web/pull/7']);
    });
  });

  describe('the files of a change', () => {
    const pushedWith = async (path: string) => {
      const fakes = world();
      const web = fakes.fakeDestination(WEB);
      const actions = actionsFor(
        fakes,
        fakes.fakeDestination(BREWERY_REPO),
        [web],
        [change(WEB, [ruleFile('two'), { path, text: 'text' }])],
      );
      const { ending } = await drive(actions, ordered());
      return { web, ending, fakes };
    };

    for (const path of [
      '',
      'C:outside.md',
      'house-yeast/rules.md:stream',
      '.git',
      'sub/.GIT/config',
      '.git /config',
      '.git./config',
      'GIT~1/config',
      'sub/git~12. /config',
      '.git::$INDEX_ALLOCATION/config',
      'one\\..\\two.md',
      'one\0two.md',
    ]) {
      it(`refuses ${JSON.stringify(path)}`, async () => {
        const { web, ending, fakes } = await pushedWith(path);
        assert.deepEqual([web.written, web.pushes, fakes.requests], [[], [], []]);
        assert.equal(ending?.kind, 'failed');
      });
    }

    for (const path of [
      '.github/workflows/ci.yml',
      '.gitignore',
      '.gitattributes',
      'git~x/rules.md',
      'git~1x/rules.md',
      'house-yeast/a..b/rules..md',
    ]) {
      it(`takes ${JSON.stringify(path)}, which only looks like a path that leaves the worktree`, async () => {
        const { web, ending } = await pushedWith(path);
        assert.ok(web.written.includes(path), `${path} was written`);
        assert.equal(web.pushes.length, 1);
        assert.equal(ending?.kind, 'succeeded');
      });
    }

    it('names a refused path on one line of the reason, its line breaks gone', async () => {
      const path = ['../one', 'two'].join(String.fromCodePoint(10, 0x2028, 0x2029));
      const { ending } = await pushedWith(path);
      const reason = ending?.kind === 'failed' ? ending.reason : assert.fail('it did not fail');
      assert.match(reason, /"\.\.\/one\?\?\?two"/);
    });
  });
});
