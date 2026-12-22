// The report action of the stocktake recipe (#1888): the findings file is committed to the
// Brewery's branch `foedrum/audits/stocktake`, in the folder of the repository and the commit, and pushed, and
// the report is commented on the Brewery issue, each a ledger effect found by its key. Nothing is
// written to the repository the stocktake read. Through the driver's own loop on a fake worktree,
// a fake push and a fake code host: no process starts.

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { oneCallerAt } from '../../src/engine/audits-worktree.ts';
import { effectMarker } from '../../src/engine/claim-effects.ts';
import { effectKey } from '../../src/engine/effect-key.ts';
import { applyEffect, type Ledger } from '../../src/engine/effects.ts';
import { fold } from '../../src/engine/fold.ts';
import type { ChangedFile } from '../../src/engine/learning-changes.ts';
import type { LearningWorktree } from '../../src/engine/learning-pull-requests.ts';
import {
  AUDITS_BRANCH,
  type ReportFinding,
  type StocktakePlan,
} from '../../src/engine/stocktake.ts';
import {
  type StocktakeActionsOptions,
  stocktakeActions,
} from '../../src/engine/stocktake-actions.ts';
import type { Event } from '../../src/schemas/events.ts';
import type { ScanFinding } from '../../src/schemas/store.ts';
import { z } from '../../src/schemas/zod.ts';
import { eventBuilders, recipeChosenBy } from '../helpers/events.ts';
import { auditsScan } from '../helpers/fake-audits-scan.ts';
import { fakeBranchPush } from '../helpers/fake-branch-push.ts';

const at = '2026-10-15T12:00:00.000Z';
const deadlineAt = '2026-10-15T13:00:00.000Z';
const batchId = '100-1';
const stepId = 'report';
const BREWERY = 'acme/brewery';
const AUDITS = AUDITS_BRANCH;
// The commit the stocktake read is 40 characters; the Brewery's push reads that as a key, so the
// file and the commit message name its first 12 (built at run time, a long hex string). The folder
// is the repository's alone: a later stocktake of it writes the same file.
const SHORT = '0123456789ab';
const commit = [SHORT, 'cdef'.repeat(7)].join('');
const folder = 'acme.api';
const filePath = `${folder}/findings.json`;
const OLDER = 'acme.web/findings.json';

const finding = (
  more: Partial<ReportFinding> = {},
): ReportFinding & { recipe: string; step: string } => ({
  recipe: 'stocktake',
  step: 'correctness',
  lens: 'diff/correctness',
  file: 'src/wait.ts',
  line: 13,
  severity: 'major',
  what: 'WHAT-kept',
  example: 'a peer that never answers holds the batch for ever',
  confidence: 0.8,
  refuted: false,
  fixed: false,
  reason: 'no check before it',
  ...more,
});

const planOf = (findings: readonly ReportFinding[]): StocktakePlan & { recipe: string } => ({
  recipe: 'stocktake',
  issue: 100,
  repo: 'acme/api',
  commit,
  lenses: ['diff/correctness', 'diff/security'],
  findings,
});

/** A commit of the fake audits worktree: the files its tree holds, and its message. */
interface MadeCommit {
  files: Record<string, string>;
  message: string;
}

/**
 * What happened in the fakes. The secret scan reads the commit's files as the real scan does; with
 * `scans` false it finds nothing, and with a list it answers that list whatever the commit holds.
 */
const world = (scans: boolean | readonly ScanFinding[] = true) => {
  const log: string[] = [];
  const commits = new Map<string, MadeCommit>();
  const heads = new Map<string, string>();
  const trees = new Map<string, Map<string, string>>();
  const remote = new Map<string, string>();
  const pushes: { commit: string; branch: string }[] = [];
  const replaces: string[] = [];
  const opened: string[] = [];
  const written: string[] = [];
  const comments: { repo: string; issue: number; body: string }[] = [];

  const worktree: LearningWorktree = {
    open: async (branch) => {
      const path = join('/work', branch.replaceAll('/', '_'));
      opened.push(branch);
      // The branch holds the audit of another repository already, which the commit must keep.
      if (!trees.has(path)) trees.set(path, new Map([[OLDER, '{"findings":[]}']]));
      return path;
    },
    write: async (path, files: readonly ChangedFile[]) => {
      const tree = trees.get(path) ?? assert.fail(`no worktree at ${path}`);
      for (const file of files) {
        written.push(file.path);
        tree.set(file.path, file.text);
      }
      log.push('write');
    },
    read: async (path, file) => trees.get(path)?.get(file),
    commit: async (path, message) => {
      const tree = trees.get(path) ?? assert.fail(`no worktree at ${path}`);
      const files = Object.fromEntries([...tree].sort(([a], [b]) => a.localeCompare(b)));
      const sha = createHash('sha1').update(JSON.stringify(files)).digest('hex');
      commits.set(sha, { files, message });
      heads.set(AUDITS, sha);
      log.push('commit');
      return sha;
    },
  };

  /**
   * Scans the commit as the real scan does: its message, the paths it adds and their lines. The
   * Brewery's clone holds no commit of the repository the stocktake read, so a full sha there is a
   * long hexadecimal string to it, not a commit.
   */
  const scan = async (_from: string, to: string) => {
    const made = commits.get(to);
    return made === undefined ? [] : auditsScan(to, made.message, made.files);
  };

  const push = fakeBranchPush({
    commit: async (revision) => heads.get(revision.replace(/^refs\/heads\//, '')) ?? revision,
    remoteTip: async (branch) => remote.get(branch),
    push: async (sha, branch) => {
      log.push('push');
      pushes.push({ commit: sha, branch });
      remote.set(branch, sha);
    },
    replace: async (sha, branch) => {
      replaces.push(`${sha} ${branch}`);
      remote.set(branch, sha);
    },
    secretScan: async (from, to) => {
      log.push('scan');
      if (typeof scans === 'object') return [...scans];
      return scans ? scan(from, to) : [];
    },
  });

  const marks: StocktakeActionsOptions['marks'] = {
    findComment: async (repo, issue, marker) =>
      comments.findIndex(
        (each) => each.repo === repo && each.issue === issue && each.body.includes(marker),
      ) + 1 || undefined,
    comment: async (repo, issue, body) => {
      log.push('comment');
      comments.push({ repo, issue, body });
      return comments.length;
    },
  };

  return { log, commits, pushes, replaces, opened, written, comments, worktree, push, marks };
};

type World = ReturnType<typeof world>;

const ref = (attempt = 1) => ({ batchId, stepId, attempt });
const ordered = (): Event[] => [
  eventBuilders['batch.ordered']({ batchId, order: { issue: 100 }, routeBy: at }),
  recipeChosenBy.label({ batchId, recipe: 'stocktake', reason: 'label' }),
  eventBuilders['step.scheduled']({ ...ref(), deadlineAt }),
  eventBuilders['step.started']({ ...ref(), at }),
];

/** The action over the fakes of `fakes`, which plans `plan` whatever the state says. */
const actionsFor = (fakes: World, plan: () => StocktakePlan, worktree = fakes.worktree) =>
  stocktakeActions({
    audits: { worktree, push: fakes.push, base: 'main' },
    marks: fakes.marks,
    brewery: BREWERY,
    isCommit: () => false,
    plan,
  });

class Killed extends Error {}

/**
 * The driver's loop over one action attempt: the first due effect not in the ledger is applied,
 * and its result recorded as an event, until none is left. A `kill` that answers true for the nth
 * record stops the run after the effect landed and before the ledger recorded it.
 */
const drive = async (
  actions: ReturnType<typeof stocktakeActions>,
  events: Event[],
  kill: (recorded: number) => boolean = () => false,
) => {
  let recorded = 0;
  for (;;) {
    const state = fold(events);
    const next = actions.due(state, ref()).find((key) => !state.effects.has(effectKey.encode(key)));
    if (next === undefined) return { state, ending: actions.ending(state, ref()) };
    const ledger: Ledger = {
      find: () => undefined,
      record: (key, result) => {
        if (kill(recorded++)) throw new Killed('killed before the ledger recorded it');
        events.push(eventBuilders['effect.applied']({ key: effectKey.encode(key), result }));
      },
    };
    await applyEffect(ledger, next, actions.target);
  }
};

/** The findings file the audits commit holds for the stocktake, read as the JSON it is. */
const filedIn = (fakes: World) => {
  const [push] = fakes.pushes;
  const made = fakes.commits.get(push?.commit ?? '') ?? assert.fail('no commit was pushed');
  const text = made.files[filePath] ?? assert.fail(`the commit holds no ${filePath}`);
  const filed = JSON.parse(text) as {
    recipes?: Record<string, { commit: string; lenses: string[] }>;
    findings: (ReportFinding & { recipe?: string })[];
  };
  return { made, filed };
};

describe('the stocktake report action: the findings file (#1888)', () => {
  it('commits the findings file to the folder of the repository and pushes foedrum/audits, nothing else', async () => {
    const fakes = world();
    const kept = finding();
    const refuted = finding({ what: 'WHAT-refuted', refuted: true, reason: 'src/guard.ts:7' });
    const { ending } = await drive(
      actionsFor(fakes, () => planOf([kept, refuted])),
      ordered(),
    );
    assert.equal(ending.kind, 'succeeded', JSON.stringify(ending));
    assert.deepEqual(fakes.opened, [AUDITS]);
    assert.deepEqual(fakes.written, [filePath]);
    assert.deepEqual(
      fakes.pushes.map(({ branch }) => branch),
      [AUDITS],
    );
    const { filed } = filedIn(fakes);
    assert.deepEqual(filed.findings.map(({ what, refuted: gone }) => [what, gone]).sort(), [
      ['WHAT-kept', false],
      ['WHAT-refuted', true],
    ]);
  });

  it('keeps what the branch holds of the audits before, and never forces the push', async () => {
    const fakes = world();
    await drive(
      actionsFor(fakes, () => planOf([finding()])),
      ordered(),
    );
    const { made } = filedIn(fakes);
    assert.equal(made.files[OLDER], '{"findings":[]}');
    assert.deepEqual(fakes.replaces, []);
  });

  it('writes a commit message with no attribution to a tool or model', async () => {
    const fakes = world();
    await drive(
      actionsFor(fakes, () => planOf([finding()])),
      ordered(),
    );
    const { message } = filedIn(fakes).made;
    assert.match(message, /\S/);
    assert.doesNotMatch(message, /co-authored-by|generated with/i);
  });

  it('names the commit it read by its first 12 characters in the commit message and the file, never in full, and not in the folder', async () => {
    const fakes = world();
    await drive(
      actionsFor(fakes, () => planOf([finding()])),
      ordered(),
    );
    const { made, filed } = filedIn(fakes);
    assert.ok(made.message.includes(SHORT), made.message);
    assert.ok(!made.message.includes(commit), made.message);
    assert.equal(filed.recipes?.['stocktake']?.commit, SHORT);
    assert.deepEqual(fakes.written, [filePath]);
    assert.ok(!filePath.includes(SHORT), filePath);
  });

  it('writes the file of a later stocktake of the repository to the same path, so the branch holds one file for it', async () => {
    const fakes = world();
    await drive(
      actionsFor(fakes, () => planOf([finding()])),
      ordered(),
    );
    const later = { ...planOf([finding({ what: 'WHAT-later' })]), commit: 'd'.repeat(40) };
    await drive(
      actionsFor(fakes, () => later),
      ordered(),
    );
    const [first, second] = [...fakes.commits.values()];
    assert.equal(fakes.commits.size, 2);
    for (const made of [first, second]) {
      const ofRepo = Object.keys(made?.files ?? {}).filter((path) => path.startsWith('acme.api'));
      assert.deepEqual(ofRepo, [filePath]);
    }
    assert.match(second?.files[filePath] ?? '', /WHAT-later/);
    assert.doesNotMatch(second?.files[filePath] ?? '', /WHAT-kept/);
  });

  it('writes the file with no finding too, so the audit of a clean repository is on the branch', async () => {
    const fakes = world();
    await drive(
      actionsFor(fakes, () => planOf([])),
      ordered(),
    );
    assert.deepEqual(filedIn(fakes).filed.findings, []);
  });

  it('scans the commit for secrets before it pushes it', async () => {
    const fakes = world();
    await drive(
      actionsFor(fakes, () => planOf([finding()])),
      ordered(),
    );
    assert.ok(fakes.log.includes('scan'), fakes.log.join(' | '));
    assert.ok(fakes.log.indexOf('scan') < fakes.log.indexOf('push'), fakes.log.join(' | '));
  });

  it('pushes nothing, comments nothing and ends blocked on the environment when the scan finds something in the commit', async () => {
    // The text a model wrote is filtered before the file is written, so the scan's answer is
    // faked: what the scan finds in a commit the engine wrote is not what this test is about.
    const found: ScanFinding = { commit, place: filePath, kind: 'long hexadecimal string' };
    const fakes = world([found]);
    const { ending } = await drive(
      actionsFor(fakes, () => planOf([finding()])),
      ordered(),
    );
    assert.deepEqual(fakes.pushes, []);
    assert.deepEqual(fakes.comments, []);
    assert.equal(ending.kind, 'blocked', JSON.stringify(ending));
    assert.equal(ending.kind === 'blocked' ? ending.blockerKind : undefined, 'environment');
    assert.match(ending.kind === 'blocked' ? ending.summary : '', /secret/);
    assert.match(ending.kind === 'blocked' ? ending.summary : '', /long hexadecimal string/);
  });

  it('pushes the file and comments when a finding quotes a key, with a fixed line where the key stood', async () => {
    const fakes = world();
    const looksSecret = ['ghp', 'B'.repeat(36)].join('_');
    const leaky = finding({ what: 'WHAT-leaky', example: `the header carries ${looksSecret}` });
    const { ending } = await drive(
      actionsFor(fakes, () => planOf([leaky])),
      ordered(),
    );
    assert.equal(ending.kind, 'succeeded', JSON.stringify(ending));
    assert.equal(fakes.pushes.length, 1);
    assert.equal(fakes.comments.length, 1);
    const { made, filed } = filedIn(fakes);
    assert.ok(!made.files[filePath]?.includes(looksSecret), 'the key reached the findings file');
    assert.match(filed.findings[0]?.example ?? '', /left out/);
    assert.equal(filed.findings[0]?.what, 'WHAT-leaky');
  });
});

describe('the stocktake report action: the findings file two recipes share (#1986)', () => {
  const securityHeader = { commit: 'ba9876543210', lenses: ['diff/security'] };
  const security = {
    ...finding({ what: 'WHAT-security', lens: 'diff/security' }),
    recipe: 'security-stocktake',
  };
  /** The file as the branch holds it, after a stocktake of each recipe. */
  const shared = JSON.stringify({
    repo: 'acme/api',
    recipes: {
      'security-stocktake': securityHeader,
      stocktake: { commit: 'cb9876543210', lenses: ['diff/correctness'] },
    },
    findings: [security, finding({ what: 'WHAT-old' })],
  });

  /** A world whose audits branch holds `text` as the findings file of the repository. */
  const holding = async (text: string): Promise<World> => {
    const fakes = world();
    const path = await fakes.worktree.open(AUDITS_BRANCH);
    await fakes.worktree.write(path, [{ path: filePath, text }]);
    return fakes;
  };

  const whatsOf = (fakes: World, recipe: string) =>
    filedIn(fakes)
      .filed.findings.filter((each) => each.recipe === recipe)
      .map((each) => each.what);

  it('keeps another recipe’s findings and header when its own recipe has no finding, and drops its own old ones', async () => {
    const fakes = await holding(shared);
    await drive(
      actionsFor(fakes, () => planOf([])),
      ordered(),
    );
    const { filed } = filedIn(fakes);
    assert.deepEqual(filed.findings, [security]);
    assert.deepEqual(filed.recipes?.['security-stocktake'], securityHeader);
    assert.equal(filed.recipes?.['stocktake']?.commit, SHORT);
  });

  it('replaces a findings file that is not JSON with one of its own recipe', async () => {
    const fakes = await holding('<<<<<<< not json');
    const { ending } = await drive(
      actionsFor(fakes, () => planOf([finding()])),
      ordered(),
    );
    assert.equal(ending.kind, 'succeeded', JSON.stringify(ending));
    assert.deepEqual(Object.keys(filedIn(fakes).filed.recipes ?? {}), ['stocktake']);
    assert.deepEqual(whatsOf(fakes, 'stocktake'), ['WHAT-kept']);
  });

  it('keeps both recipes’ findings when another caller opens the shared worktree while the report builds its file', async () => {
    const fakes = world();
    let other: Promise<unknown> | undefined;
    // Each open builds the worktree again from what the remote holds, and each step takes a turn.
    const slow: LearningWorktree = {
      open: async (branch, signal) => {
        await setImmediate();
        const path = await fakes.worktree.open(branch, signal);
        await fakes.worktree.write(path, [{ path: filePath, text: shared }], signal);
        return path;
      },
      write: async (path, files, signal) => {
        await fakes.worktree.write(path, files, signal);
        await setImmediate();
      },
      read: async (path, file, signal) => {
        other ??= audits.open(AUDITS_BRANCH).then((again) => audits.read(again, filePath));
        return fakes.worktree.read(path, file, signal);
      },
      commit: async (path, message, signal) => {
        await setImmediate();
        return fakes.worktree.commit(path, message, signal);
      },
    };
    const audits = oneCallerAt(slow, AUDITS_BRANCH);
    await drive(
      actionsFor(fakes, () => planOf([finding()]), audits),
      ordered(),
    );
    await other;
    assert.deepEqual(whatsOf(fakes, 'security-stocktake'), ['WHAT-security']);
    assert.deepEqual(whatsOf(fakes, 'stocktake'), ['WHAT-kept']);
  });
});

describe('the stocktake report action: the signal of its effects (#2133)', () => {
  it("hands each stocktake effect's signal to every call on the worktree, the push and the code host", async () => {
    const fakes = world();
    const { signal } = new AbortController();
    const calls: [string, AbortSignal | undefined][] = [];
    const seen = (call: string, given: AbortSignal | undefined): void => {
      calls.push([call, given]);
    };
    const { worktree, push, marks } = fakes;
    const actions = stocktakeActions({
      audits: {
        base: 'main',
        worktree: {
          open: (branch, given) => (seen('open', given), worktree.open(branch)),
          write: (path, files, given) => (seen('write', given), worktree.write(path, files)),
          read: (path, file, given) => (seen('read', given), worktree.read(path, file)),
          commit: (path, message, given) => (seen('commit', given), worktree.commit(path, message)),
        },
        push: {
          ...push,
          remoteTip: (branch, given) => (seen('remoteTip', given), push.remoteTip(branch)),
          baseTip: (base, given) => (seen('baseTip', given), push.baseTip(base)),
          secretScan: (from, to, given) => (seen('secretScan', given), push.secretScan(from, to)),
          push: (sha, branch, given) => (seen('push', given), push.push(sha, branch)),
        },
      },
      marks: {
        findComment: (repo, issue, marker, given) => (
          seen('findComment', given), marks.findComment(repo, issue, marker)
        ),
        comment: (repo, issue, body, given) => (
          seen('comment', given), marks.comment(repo, issue, body)
        ),
      },
      brewery: BREWERY,
      isCommit: () => false,
      plan: () => planOf([finding()]),
    });
    const events = ordered();
    for (let round = 0; round < 10; round++) {
      const state = fold(events);
      const next = actions
        .due(state, ref())
        .find((key) => !state.effects.has(effectKey.encode(key)));
      if (next === undefined) break;
      const key = effectKey.encode(next);
      const found = await actions.target.find(key, signal);
      const result = found === undefined ? await actions.target.apply(key, signal) : found.result;
      events.push(eventBuilders['effect.applied']({ key, result: z.json().parse(result) }));
    }
    assert.deepStrictEqual([...new Set(calls.map(([call]) => call))].sort(), [
      'baseTip',
      'comment',
      'commit',
      'findComment',
      'open',
      'push',
      'read',
      'remoteTip',
      'secretScan',
      'write',
    ]);
    assert.deepStrictEqual(
      calls.filter(([, given]) => given !== signal).map(([call]) => call),
      [],
    );
  });
});

describe('the stocktake report action: the comment on the Brewery issue (#1888)', () => {
  it('comments the report once on the Brewery issue, with the kept findings and not the refuted ones', async () => {
    const fakes = world();
    const refuted = finding({ what: 'WHAT-refuted', refuted: true, reason: 'src/guard.ts:7' });
    await drive(
      actionsFor(fakes, () => planOf([finding(), refuted])),
      ordered(),
    );
    assert.equal(fakes.comments.length, 1);
    const [comment] = fakes.comments;
    assert.equal(comment?.repo, BREWERY);
    assert.equal(comment?.issue, 100);
    assert.match(comment?.body ?? '', /WHAT-kept/);
    assert.doesNotMatch(comment?.body ?? '', /WHAT-refuted/);
  });

  it('names the commit in full in the comment, which the push does not scan', async () => {
    const fakes = world();
    await drive(
      actionsFor(fakes, () => planOf([finding()])),
      ordered(),
    );
    assert.ok((fakes.comments[0]?.body ?? '').includes(commit), fakes.comments[0]?.body);
  });

  it('marks the comment with the key of its effect, so a run that was killed finds it', async () => {
    const fakes = world();
    const { state } = await drive(
      actionsFor(fakes, () => planOf([finding()])),
      ordered(),
    );
    const keys = [...state.effects.keys()];
    const marked = keys.filter((key) => fakes.comments[0]?.body.includes(effectMarker(key)));
    assert.equal(marked.length, 1, `${keys.join(', ')} :: ${fakes.comments[0]?.body}`);
  });

  it('says in the comment that no finding was made when none was', async () => {
    const fakes = world();
    await drive(
      actionsFor(fakes, () => planOf([])),
      ordered(),
    );
    assert.match(fakes.comments[0]?.body ?? '', /no findings?/i);
  });

  it('leaves what looks like a secret out of the comment', async () => {
    const looksSecret = ['ghs', 'D'.repeat(36)].join('_');
    const leaky = finding({ what: 'WHAT-leaky', example: `the log prints ${looksSecret}` });
    const clean = finding({ what: 'WHAT-clean', severity: 'minor' });
    // The scan of the file is not what this test is about: the push goes through.
    const fakes = world(false);
    await drive(
      actionsFor(fakes, () => planOf([leaky, clean])),
      ordered(),
    );
    assert.equal(fakes.comments.length, 1);
    const body = fakes.comments[0]?.body ?? '';
    assert.ok(!body.includes(looksSecret), 'the secret reached the comment');
    assert.match(body, /WHAT-clean/);
  });

  it('comments only on the Brewery and pushes only foedrum/audits: nothing goes to the repository it read', async () => {
    const fakes = world();
    await drive(
      actionsFor(fakes, () => planOf([finding()])),
      ordered(),
    );
    assert.ok(fakes.comments.length > 0 && fakes.pushes.length > 0);
    assert.ok(fakes.comments.every(({ repo }) => repo === BREWERY));
    assert.ok(fakes.pushes.every(({ branch }) => branch === AUDITS));
    assert.ok(fakes.opened.every((branch) => branch === AUDITS));
  });
});

describe('the stocktake report action: a run that is killed (#1888)', () => {
  it('neither pushes nor comments twice, whichever effect the kill came after', async () => {
    let kills = 0;
    for (let after = 0; after < 10; after++) {
      const fakes = world();
      const actions = actionsFor(fakes, () => planOf([finding()]));
      const events = ordered();
      try {
        await drive(actions, events, (recorded) => recorded === after);
        break;
      } catch (error) {
        if (!(error instanceof Killed)) throw error;
        kills++;
      }
      const { ending } = await drive(actions, events);
      assert.equal(ending.kind, 'succeeded', `killed after ${after}`);
      assert.equal(fakes.pushes.length, 1, `pushed twice when killed after ${after}`);
      assert.equal(fakes.comments.length, 1, `commented twice when killed after ${after}`);
    }
    // The commit, the push and the comment each ran once before a kill could come after them.
    assert.ok(kills >= 3, `${kills} kill points`);
  });
});

describe('the stocktake report action: a plan that cannot be read (#1888)', () => {
  it('ends failed for good with the reason, and writes and says nothing', async () => {
    const fakes = world();
    const actions = actionsFor(fakes, () => {
      throw new Error('the refutation of the stocktake has no out doc');
    });
    const state = fold(ordered());
    assert.deepEqual(actions.due(state, ref()), []);
    const ending = actions.ending(state, ref());
    assert.equal(ending.kind, 'failed');
    assert.equal(ending.kind === 'failed' ? ending.retryable : undefined, false);
    assert.match(ending.kind === 'failed' ? ending.reason : '', /no out doc/);
    assert.deepEqual([fakes.pushes, fakes.comments, fakes.written], [[], [], []]);
  });
});
