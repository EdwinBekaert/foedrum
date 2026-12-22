// The testsUnchanged guard and the base merges on an attempt's line: a line of
// the Gauger's tests that main changed or removed through a merge of the base is not the attempt's
// to keep, whether green made the merge before the attempt or a fix round made it inside; nor is a
// line a kept merge's resolution changed in a test file the merge left unmerged. A line the attempt
// itself drops, or that a resolution drops in a file the merge did not leave unmerged, still is.
// Runs with the fake brewer runner and a fake clone that holds a small commit graph, so each answer
// follows the commits whatever way the guard asks git for them.

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import type { MapRead } from '../../src/checks/test-map.ts';
import { guardTests } from '../../src/checks/tests-guard.ts';
import type { AttemptRef } from '../../src/engine/attempt-key.ts';
import { baseMergeKey } from '../../src/engine/base-merge.ts';
import { effectKey } from '../../src/engine/effect-key.ts';
import { fold } from '../../src/engine/fold.ts';
import type { Event } from '../../src/schemas/events.ts';
import type { Git, GitResult } from '../../src/workspace/git.ts';
import { defaultLimits } from '../helpers/brewing.ts';
import { eventBuilders, recipeChosenBy } from '../helpers/events.ts';
import { behave, fakeBrewerRunner } from '../helpers/fake-brewer-runner.ts';

const root = join('/work', 'acme.api', 'attempts', '12-1');
const clone = join('/work', 'acme.api', 'clone.git');
const deadlineAt = '2026-10-18T12:30:00.000Z';
const at = '2026-10-15T12:00:00.000Z';
const ref: AttemptRef = { batchId: '12-1', stepId: 'implement', attempt: 1 };

const sha = (char: string) => char.repeat(40);
/** Where the batch started, which the Gauger's first attempt started at too. */
const START = sha('a');
/** The tip the Gauger's succeeded attempt recorded. */
const GAUGED = sha('d');
/** Main, one commit ahead of the start. */
const MAIN_1 = sha('1');
/** Main, one commit ahead of `MAIN_1`. */
const MAIN_2 = sha('3');
/** The merge of `MAIN_1` into the Gauger's tip. */
const MERGED_1 = sha('2');
/** The merge of `MAIN_2` into `MERGED_1`. */
const MERGED_2 = sha('4');
/** A commit of the brewer. */
const BREWED = sha('5');
/** A merge that kept a conflict, as the brewer concluded it. */
const KEPT = sha('6');
/** A tip the Gauger recorded that a rewind dropped, and the clone no longer holds. */
const DROPPED = sha('9');
/** A branch the brewer made itself, from a commit the base holds or from a base tip. */
const OWN = sha('7');
/** The tip a later round of the Gauger recorded, after green merged main between its rounds. */
const GAUGED_2 = sha('8');

const API = 'test/api.test.mjs';
const SRC = 'src/api.mjs';

/** The test the file held before the Gauger, as main wrote it again: `status`, async or not. */
const answers = (status: string, asynchronous = false) => [
  `test('answers', ${asynchronous ? 'async ' : ''}() => {`,
  `  assert.equal(res.status, ${status});`,
  '  assert.ok(res.body.ok);',
  '});',
];
/** The test the Gauger added: it repeats two assertion lines of the older one. */
const creates = [
  "test('creates', () => {",
  '  assert.equal(res.status, 200);',
  '  assert.ok(res.body.ok);',
  '});',
];
const without = (lines: readonly string[], line: string) => lines.filter((each) => each !== line);
const STATUS = '  assert.equal(res.status, 200);';
const OK = '  assert.ok(res.body.ok);';
/** The older test as the second commit of main wrote it: another assertion in place of `OK`. */
const answersAgain = [
  "test('answers', async () => {",
  '  assert.equal(res.status, 201);',
  '  assert.equal(res.body.ok, true);',
  '});',
];

interface Commit {
  parents: readonly string[];
  files: Readonly<Record<string, readonly string[]>>;
}
type Graph = Readonly<Record<string, Commit>>;

const code = (version: number) => [`export const api = ${version};`];

/** The commits every case starts from: the batch's start, the Gauger's tip and main's first change. */
const trunk: Graph = {
  [START]: { parents: [], files: { [API]: answers('200'), [SRC]: code(0) } },
  [GAUGED]: { parents: [START], files: { [API]: [...answers('200'), ...creates], [SRC]: code(0) } },
  // Main rewrote the older test: its `200` assertion line and its title are gone.
  [MAIN_1]: { parents: [START], files: { [API]: answers('201', true), [SRC]: code(0) } },
};
/** The task tree after green merged main's first change: main's older test, the Gauger's new one. */
const mergedOnce = { [API]: [...answers('201', true), ...creates], [SRC]: code(0) };

const ok = (stdout: string): GitResult => ({ code: 0, stdout, stderr: '' });
const bad = (rev: string): GitResult => ({
  code: 128,
  stdout: '',
  stderr: `fatal: bad revision '${rev}'\n`,
});

/** The unified diff of two file trees, with each line counted as git's diff would show it. */
const diffOf = (
  from: Readonly<Record<string, readonly string[]>>,
  to: Readonly<Record<string, readonly string[]>>,
  only: readonly string[],
): string => {
  const out: string[] = [];
  for (const path of [...new Set([...Object.keys(from), ...Object.keys(to)])].sort()) {
    if (only.length > 0 && !only.includes(path)) continue;
    const before = from[path] ?? [];
    const after = to[path] ?? [];
    const count = (lines: readonly string[]) => {
      const found = new Map<string, number>();
      for (const line of lines) found.set(line, (found.get(line) ?? 0) + 1);
      return found;
    };
    const had = count(before);
    const has = count(after);
    const surplus = (
      lines: readonly string[],
      other: Map<string, number>,
      own: Map<string, number>,
    ) => {
      const left = new Map(
        [...own].map(([line, copies]) => [line, copies - (other.get(line) ?? 0)]),
      );
      return lines.filter((line) => {
        const more = left.get(line) ?? 0;
        if (more <= 0) return false;
        left.set(line, more - 1);
        return true;
      });
    };
    const removed = surplus(before, has, had);
    const added = surplus(after, had, has);
    if (removed.length + added.length === 0) continue;
    out.push(
      `diff --git a/${path} b/${path}`,
      from[path] === undefined ? '--- /dev/null' : `--- a/${path}`,
      to[path] === undefined ? '+++ /dev/null' : `+++ b/${path}`,
      `@@ -1,${removed.length} +1,${added.length} @@`,
      ...removed.map((line) => `-${line}`),
      ...added.map((line) => `+${line}`),
    );
  }
  return out.length === 0 ? '' : `${out.join('\n')}\n`;
};

/**
 * A clone that holds `graph` and answers the commands the guard may ask of it: the first-parent
 * listing of a range, the merge base of two commits, whether one is an ancestor of another, the
 * diff of two commits, and a file's blob at a commit. A commit it does not hold is a bad revision;
 * any other command is an error, so a guard that asks something else fails loudly. The attempt's
 * branch, `tipRef`, ends at `tip`.
 */
const cloneOf = (graph: Graph, tip: string, tipRef: string) => {
  const calls: string[][] = [];
  const blobs = new Map<string, readonly string[]>();
  const blobOf = (lines: readonly string[]) => {
    const id = (blobs.size + 1).toString(16).padStart(40, '0');
    const known = [...blobs].find(([, held]) => held.join('\n') === lines.join('\n'));
    if (known !== undefined) return known[0];
    blobs.set(id, lines);
    return id;
  };
  /** The commit a revision names: a commit, the attempt's branch, or a parent as `commit^2`. */
  const resolve = (rev: string): string | undefined => {
    const [, name = '', parent] = /^(.+?)(?:\^(\d*))?$/.exec(rev) ?? [];
    const id = name === tipRef ? tip : name;
    const commit = graph[id];
    if (commit === undefined) return undefined;
    return parent === undefined ? id : commit.parents[Number(parent === '' ? 1 : parent) - 1];
  };
  const ancestors = (id: string): Set<string> => {
    const found = new Set<string>();
    const todo = [id];
    for (let next = todo.pop(); next !== undefined; next = todo.pop()) {
      if (found.has(next)) continue;
      found.add(next);
      todo.push(...(graph[next]?.parents ?? []));
    }
    return found;
  };
  const git: Git = (_cwd, args) => {
    calls.push([...args]);
    const end = args.indexOf('--');
    const after = end < 0 ? [] : args.slice(end + 1);
    if (args.includes('rev-list')) {
      const range = args.find((arg) => arg.includes('..')) ?? '';
      const [from = '', to = ''] = range.split('..');
      const start = resolve(from);
      const head = resolve(to);
      if (start === undefined) return Promise.resolve(bad(from));
      if (head === undefined) return Promise.resolve(bad(to));
      const excluded = ancestors(start);
      const listed: string[] = [];
      for (let next: string | undefined = head; next !== undefined && !excluded.has(next); ) {
        listed.push(next);
        next = graph[next]?.parents[0];
      }
      const lines = listed
        .filter((id) => !args.includes('--merges') || (graph[id]?.parents.length ?? 0) > 1)
        .map((id) =>
          args.includes('--parents') ? [id, ...(graph[id]?.parents ?? [])].join(' ') : id,
        );
      if (args.includes('--reverse')) lines.reverse();
      return Promise.resolve(ok(lines.map((line) => `${line}\n`).join('')));
    }
    if (args[0] === 'merge-base') {
      const [one, other] = args.slice(1).filter((arg) => !arg.startsWith('-'));
      const first = resolve(one ?? '');
      const second = resolve(other ?? '');
      if (first === undefined || second === undefined) {
        return Promise.resolve(args.includes('--is-ancestor') ? bad(one ?? '') : bad(other ?? ''));
      }
      if (args.includes('--is-ancestor')) {
        return Promise.resolve({
          code: ancestors(second).has(first) ? 0 : 1,
          stdout: '',
          stderr: '',
        });
      }
      const common = [...ancestors(first)].filter((id) => ancestors(second).has(id));
      const best = common.find((id) =>
        common.every((each) => each === id || !ancestors(each).has(id)),
      );
      return Promise.resolve(
        best === undefined ? { code: 1, stdout: '', stderr: '' } : ok(`${best}\n`),
      );
    }
    if (args.includes('diff')) {
      const revs = args
        .slice(args.indexOf('diff') + 1, end < 0 ? undefined : end)
        .filter((arg) => !arg.startsWith('-'));
      const [one = '', other = ''] = revs.slice(-2);
      const first = resolve(one);
      const second = resolve(other);
      if (first === undefined) return Promise.resolve(bad(one));
      if (second === undefined) return Promise.resolve(bad(other));
      const only = after.map((path) => path.replace(/^:\(literal\)/, ''));
      const text = diffOf(graph[first]?.files ?? {}, graph[second]?.files ?? {}, only);
      if (args.includes('--name-only')) {
        const names = [...text.matchAll(/^diff --git a\/(.+) b\//gm)].map(([, path]) => path);
        return Promise.resolve(ok(names.map((path) => `${path}\n`).join('')));
      }
      return Promise.resolve(ok(text));
    }
    if (args.includes('ls-tree')) {
      const rev = args[end - 1] ?? '';
      const commit = resolve(rev);
      if (commit === undefined) return Promise.resolve(bad(rev));
      const files = graph[commit]?.files ?? {};
      const paths = after.length === 0 ? Object.keys(files) : after.filter((path) => path in files);
      if (args.includes('--name-only'))
        return Promise.resolve(ok(paths.map((p) => `${p}\0`).join('')));
      return Promise.resolve(
        ok(paths.map((path) => `100644 blob ${blobOf(files[path] ?? [])}\t${path}\0`).join('')),
      );
    }
    if (args[0] === 'cat-file' && args[1] === 'blob') {
      const id = args[2] ?? '';
      const [rev = '', path = ''] = id.split(':');
      const lines = blobs.get(id) ?? graph[resolve(rev) ?? '']?.files[path];
      return Promise.resolve(lines === undefined ? bad(id) : ok(`${lines.join('\n')}\n`));
    }
    return Promise.resolve({
      code: 128,
      stdout: '',
      stderr: `fatal: the fake clone does not answer ${args.join(' ')}\n`,
    });
  };
  return { git, calls };
};

const worktree = (stepId: string, commit: string) => ({
  repo: 'acme/api',
  path: join(root, stepId, '1'),
  branch: `foedrum/12-1/${stepId}/1`,
  commit,
});

const ordered: Event[] = [
  eventBuilders['batch.ordered']({ batchId: '12-1', order: { issue: 12 }, routeBy: deadlineAt }),
  recipeChosenBy.label({ batchId: '12-1', recipe: 'nip', reason: 'l' }),
];
/** The Gauger's attempt `attempt`, succeeded, its tip recorded. */
const gauged = (attempt: number, from: string, tip: string): Event[] => {
  const ids = { batchId: '12-1', stepId: 'gauge', attempt };
  return [
    eventBuilders['step.scheduled']({ ...ids, deadlineAt }),
    eventBuilders['step.started']({ at, ...ids, worktree: worktree('gauge', from) }),
    eventBuilders['step.finished']({
      at,
      ...ids,
      outcome: { kind: 'succeeded', output: null },
      tip,
    }),
  ];
};
/** The implementing attempt, started at `start`. */
const implementing = (start: string, attempt = 1): Event[] => [
  eventBuilders['step.scheduled']({ ...ref, attempt, deadlineAt }),
  eventBuilders['step.started']({ at, ...ref, attempt, worktree: worktree('implement', start) }),
];
/** The merge of the base the attempt `of`'s own start made, recorded as the driver does. */
const merged = (base: string, commit: string, of: AttemptRef = ref): Event =>
  eventBuilders['effect.applied']({
    key: effectKey.encode(baseMergeKey(of)),
    result: { base, merged: commit },
  });
/** The merge that kept a conflict for the brewer to resolve, leaving `path` unmerged. */
const kept = (base: string, of: AttemptRef = ref, path = SRC, more = 0): Event =>
  eventBuilders['effect.applied']({
    key: effectKey.encode(baseMergeKey(of)),
    result: { base, kept: { files: [{ path, status: 'both modified' }], more } },
  });

const testMap: MapRead = {
  kind: 'map',
  map: {
    derivedFrom: { globs: ['package.json'], paths: ['package.json'] },
    modules: [
      {
        name: 'api',
        code: ['src/**'],
        tests: { paths: ['test/**'] },
        testReport: { format: 'tap', path: 'report.tap' },
        coverage: 'none',
      },
    ],
  },
};

/** What the guard makes of the attempt that ends at `tip` in `graph`, after `events`. */
const guarded = async (graph: Graph, tip: string, events: Event[], attempt = 1) => {
  const { git, calls } = cloneOf(graph, tip, `refs/heads/foedrum/12-1/implement/${attempt}`);
  const runner = guardTests({
    runner: fakeBrewerRunner(() => behave.succeed()),
    state: () => fold(events),
    protects: () => 'gauge',
    git,
    clone: () => clone,
    testMap: () => Promise.resolve(testMap),
    platform: 'linux',
  });
  const end = await runner.start({ ref: { ...ref, attempt }, limits: defaultLimits }).ended;
  return { end, calls };
};

/** How the guard ended the attempt: `succeeded`, else why it did not. */
const outcome = ({ ending }: { ending: { kind: string; reason?: string; summary?: string } }) =>
  ending.reason ?? ending.summary ?? ending.kind;

/** The reason the guard fails an attempt that dropped `line`, once. */
const droppedOnce = (line: string) => ({
  kind: 'failed',
  retryable: true,
  reason: `the guard testsUnchanged: the attempt changed or removed a line of the tests of step gauge, ${API}: ${line.trim()}`,
});

describe('guardTests after a merge of the base that rewrote a line of the Gauger (#1306, ADR 0501)', () => {
  it('passes an attempt that starts after green merged main, which rewrote a line, and changes no test', async () => {
    const graph: Graph = {
      ...trunk,
      [MERGED_1]: { parents: [GAUGED, MAIN_1], files: mergedOnce },
    };
    // Green's merge of main's first change, which the ledger recorded as the base's.
    const events = [
      ...ordered,
      ...gauged(1, START, GAUGED),
      ...implementing(MERGED_1),
      merged(MAIN_1, MERGED_1),
    ];
    const { end } = await guarded(graph, MERGED_1, events);
    assert.equal(outcome(end), 'succeeded');
  });

  it("passes a fix round whose own merge of the base rewrote a line of the Gauger's", async () => {
    const graph: Graph = {
      ...trunk,
      [BREWED]: {
        parents: [GAUGED],
        files: { [API]: [...answers('200'), ...creates], [SRC]: code(1) },
      },
      [MERGED_1]: { parents: [BREWED, MAIN_1], files: { ...mergedOnce, [SRC]: code(1) } },
    };
    const events = [
      ...ordered,
      ...gauged(1, START, GAUGED),
      ...implementing(GAUGED),
      merged(MAIN_1, MERGED_1),
    ];
    const { end } = await guarded(graph, MERGED_1, events);
    assert.equal(outcome(end), 'succeeded');
  });

  it('passes an attempt after every merge of the base on its line, one before it and one inside it', async () => {
    const graph: Graph = {
      ...trunk,
      // Main's second change rewrote the other assertion line the Gauger repeated.
      [MAIN_2]: { parents: [MAIN_1], files: { [API]: answersAgain, [SRC]: code(0) } },
      [MERGED_1]: { parents: [GAUGED, MAIN_1], files: mergedOnce },
      [MERGED_2]: {
        parents: [MERGED_1, MAIN_2],
        files: { [API]: [...answersAgain, ...creates], [SRC]: code(0) },
      },
    };
    const events = [
      ...ordered,
      ...gauged(1, START, GAUGED),
      ...implementing(MERGED_1),
      merged(MAIN_2, MERGED_2),
    ];
    const { end } = await guarded(graph, MERGED_2, events);
    assert.equal(outcome(end), 'succeeded');
  });

  it('reads the line from where a rewind put the batch, not from the tip the dropped attempt recorded', async () => {
    const graph: Graph = {
      ...trunk,
      [MERGED_1]: { parents: [GAUGED, MAIN_1], files: mergedOnce },
    };
    const rewound = eventBuilders['batch.rewound']({
      batchId: '12-1',
      toStepId: 'implement',
      by: 'maintainer',
      via: 'terminal',
      shas: { 'acme/api': GAUGED },
    });
    const events: Event[] = [
      ...ordered,
      ...gauged(1, START, GAUGED),
      // The Gauger went on to a second attempt, whose commits the rewind dropped.
      ...gauged(2, GAUGED, DROPPED),
      eventBuilders['step.scheduled']({ ...ref, deadlineAt }),
      rewound,
      ...implementing(MERGED_1, 2),
      merged(MAIN_1, MERGED_1, { ...ref, attempt: 2 }),
    ];
    const { end, calls } = await guarded(graph, MERGED_1, events, 2);
    assert.equal(outcome(end), 'succeeded');
    assert.ok(calls.every((args) => !args.some((arg) => arg.includes(DROPPED))));
  });

  it("refuses a kept merge whose resolution drops a line of the Gauger's that main also rewrote, naming only that line", async () => {
    const graph: Graph = {
      ...trunk,
      // The brewer's resolution of the kept conflict lost the Gauger's `ok` assertion, which main
      // never touched; main did rewrite the `200` assertion line, so that line's loss is main's.
      [KEPT]: {
        parents: [GAUGED, MAIN_1],
        files: { [API]: [...answers('201', true), ...without(creates, OK)], [SRC]: code(0) },
      },
    };
    const events = [...ordered, ...gauged(1, START, GAUGED), ...implementing(GAUGED), kept(MAIN_1)];
    const { end } = await guarded(graph, KEPT, events);
    assert.deepEqual(end.ending, droppedOnce(OK));
  });
});

describe('guardTests regression tests after a merge of the base (#1306, ADR 0501)', () => {
  it('refuses a kept merge whose resolution drops a line of the Gauger that main never touched', async () => {
    const graph: Graph = {
      ...trunk,
      // Main changed only code; the resolution lost the Gauger's copy of the `200` assertion line.
      [MAIN_2]: { parents: [START], files: { [API]: answers('200'), [SRC]: code(1) } },
      [KEPT]: {
        parents: [GAUGED, MAIN_2],
        files: { [API]: [...answers('200'), ...without(creates, STATUS)], [SRC]: code(1) },
      },
    };
    const events = [...ordered, ...gauged(1, START, GAUGED), ...implementing(GAUGED), kept(MAIN_2)];
    const { end } = await guarded(graph, KEPT, events);
    assert.deepEqual(end.ending, droppedOnce(STATUS));
  });

  it('refuses an attempt that drops its own copy of a line main rewrote, after green merged main', async () => {
    const graph: Graph = {
      ...trunk,
      [MERGED_1]: { parents: [GAUGED, MAIN_1], files: mergedOnce },
      [BREWED]: {
        parents: [MERGED_1],
        files: { [API]: [...answers('201', true), ...without(creates, STATUS)], [SRC]: code(0) },
      },
    };
    const events = [
      ...ordered,
      ...gauged(1, START, GAUGED),
      ...implementing(MERGED_1),
      merged(MAIN_1, MERGED_1),
    ];
    const { end } = await guarded(graph, BREWED, events);
    assert.deepEqual(end.ending, droppedOnce(STATUS));
  });
});

describe('guardTests after a merge of the base between two rounds of the Gauger (#2102)', () => {
  it('a base merge that removes a line before a later gauge round does not fail an unchanged implement', async () => {
    const graph: Graph = {
      ...trunk,
      [MERGED_1]: { parents: [GAUGED, MAIN_1], files: mergedOnce },
      // The Gauger's second round, from green's merge of main: one more test.
      [GAUGED_2]: {
        parents: [MERGED_1],
        files: {
          [API]: [...mergedOnce[API], "test('lists', () => {", OK, '});'],
          [SRC]: code(0),
        },
      },
    };
    const events = [
      ...ordered,
      ...gauged(1, START, GAUGED),
      // Green merged main for the first implementing attempt, which sent the Gauger back.
      ...implementing(MERGED_1),
      merged(MAIN_1, MERGED_1),
      ...gauged(2, MERGED_1, GAUGED_2),
      ...implementing(GAUGED_2, 2),
    ];
    const { end } = await guarded(graph, GAUGED_2, events, 2);
    assert.equal(outcome(end), 'succeeded');
  });

  it('passes an unchanged implement after a base merge between two gauge rounds and another after the last', async () => {
    const lists = ["test('lists', () => {", OK, '});'];
    const graph: Graph = {
      ...trunk,
      [MERGED_1]: { parents: [GAUGED, MAIN_1], files: mergedOnce },
      [GAUGED_2]: {
        parents: [MERGED_1],
        files: { [API]: [...mergedOnce[API], ...lists], [SRC]: code(0) },
      },
      // Main's second change rewrote the other assertion line the Gauger repeated.
      [MAIN_2]: { parents: [MAIN_1], files: { [API]: answersAgain, [SRC]: code(0) } },
      [MERGED_2]: {
        parents: [GAUGED_2, MAIN_2],
        files: { [API]: [...answersAgain, ...creates, ...lists], [SRC]: code(0) },
      },
    };
    const events = [
      ...ordered,
      ...gauged(1, START, GAUGED),
      ...implementing(MERGED_1),
      merged(MAIN_1, MERGED_1),
      ...gauged(2, MERGED_1, GAUGED_2),
      ...implementing(GAUGED_2, 2),
      merged(MAIN_2, MERGED_2, { ...ref, attempt: 2 }),
    ];
    const { end } = await guarded(graph, MERGED_2, events, 2);
    assert.equal(outcome(end), 'succeeded');
  });

  it('refuses an attempt that drops a Gauger line a base merge inside a later round took an older copy of, reading that merge once: regression test', async () => {
    // Two older tests each hold the `200` assertion line; main deletes the second.
    const two = [...answers('200'), "test('again', () => {", STATUS, '});'];
    const graph: Graph = {
      [START]: { parents: [], files: { [API]: two, [SRC]: code(0) } },
      [GAUGED]: { parents: [START], files: { [API]: [...two, ...creates], [SRC]: code(0) } },
      [MAIN_1]: { parents: [START], files: { [API]: answers('200'), [SRC]: code(0) } },
      // The Gauger's second round merged main inside it, then added a test.
      [MERGED_1]: {
        parents: [GAUGED, MAIN_1],
        files: { [API]: [...answers('200'), ...creates], [SRC]: code(0) },
      },
      [GAUGED_2]: {
        parents: [MERGED_1],
        files: {
          [API]: [...answers('200'), ...creates, "test('lists', () => {", OK, '});'],
          [SRC]: code(0),
        },
      },
      // The attempt drops the Gauger's copy of the `200` line.
      [BREWED]: {
        parents: [GAUGED_2],
        files: {
          [API]: [
            ...answers('200'),
            ...without(creates, STATUS),
            "test('lists', () => {",
            OK,
            '});',
          ],
          [SRC]: code(0),
        },
      },
    };
    const events = [
      ...ordered,
      ...gauged(1, START, GAUGED),
      ...implementing(GAUGED),
      ...gauged(2, GAUGED, GAUGED_2),
      merged(MAIN_1, MERGED_1, { ...ref, stepId: 'gauge', attempt: 2 }),
      ...implementing(GAUGED_2, 2),
    ];
    const { end } = await guarded(graph, BREWED, events, 2);
    assert.deepEqual(end.ending, droppedOnce(STATUS));
  });
});

/**
 * The Gauger's test and main's older one, combined by a resolution that had to rewrite the
 * Gauger's title, which main never held, and its `200` assertion line.
 */
const combined = [
  ...answers('201', true),
  "test('creates', async () => {",
  '  assert.equal(res.status, 201);',
  OK,
  '});',
];
/** The merge of `MAIN_1` into the Gauger's tip, concluded with `combined`. */
const resolved: Graph = {
  ...trunk,
  [KEPT]: { parents: [GAUGED, MAIN_1], files: { [API]: combined, [SRC]: code(0) } },
};

describe('guardTests after a resolution in a test file a kept merge left unmerged (#2147)', () => {
  it('passes a conflict resolution that rewrites a line the proven step added in an unmerged test file', async () => {
    const events = [
      ...ordered,
      ...gauged(1, START, GAUGED),
      ...implementing(GAUGED),
      kept(MAIN_1, ref, API),
    ];
    const { end } = await guarded(resolved, KEPT, events);
    assert.equal(outcome(end), 'succeeded');
  });

  it("passes a later attempt of the batch that keeps another step's resolution of an unmerged test file", async () => {
    // The Blender concluded the merge; the attempt after it starts there and changes nothing.
    const blend = { ...ref, stepId: 'blend' };
    const events = [
      ...ordered,
      ...gauged(1, START, GAUGED),
      eventBuilders['step.scheduled']({ ...blend, deadlineAt }),
      kept(MAIN_1, blend, API),
      ...implementing(KEPT),
    ];
    const { end } = await guarded(resolved, KEPT, events);
    assert.equal(outcome(end), 'succeeded');
  });

  it('passes an attempt after two merges that each left the test file unmerged, whose resolutions each rewrote lines of the Gauger', async () => {
    const graph: Graph = {
      ...resolved,
      // Main's second change rewrote the other assertion line the Gauger repeated.
      [MAIN_2]: { parents: [MAIN_1], files: { [API]: answersAgain, [SRC]: code(0) } },
      [MERGED_2]: {
        parents: [KEPT, MAIN_2],
        files: {
          [API]: [
            ...answersAgain,
            "test('creates', async () => {",
            '  assert.equal(res.status, 201);',
            '  assert.equal(res.body.ok, true);',
            '});',
          ],
          [SRC]: code(0),
        },
      },
    };
    const events = [
      ...ordered,
      ...gauged(1, START, GAUGED),
      ...implementing(GAUGED),
      kept(MAIN_1, ref, API),
      ...implementing(KEPT, 2),
      kept(MAIN_2, { ...ref, attempt: 2 }, API),
    ];
    const { end } = await guarded(graph, MERGED_2, events, 2);
    assert.equal(outcome(end), 'succeeded');
  });

  it('passes a later resolution that rewrites a Gauger line of which an earlier resolution wrote a copy more', async () => {
    const graph: Graph = {
      ...trunk,
      // The first resolution wrote the `ok` assertion once more than the two sides held it.
      [KEPT]: {
        parents: [GAUGED, MAIN_1],
        files: { [API]: [...mergedOnce[API], OK], [SRC]: code(0) },
      },
      [MAIN_2]: { parents: [MAIN_1], files: { [API]: answersAgain, [SRC]: code(0) } },
      // The second rewrote every copy of it.
      [MERGED_2]: {
        parents: [KEPT, MAIN_2],
        files: {
          [API]: [
            ...answersAgain,
            "test('creates', () => {",
            STATUS,
            '  assert.equal(res.body.ok, true);',
            '});',
          ],
          [SRC]: code(0),
        },
      },
    };
    const events = [
      ...ordered,
      ...gauged(1, START, GAUGED),
      ...implementing(GAUGED),
      kept(MAIN_1, ref, API),
      ...implementing(KEPT, 2),
      kept(MAIN_2, { ...ref, attempt: 2 }, API),
    ];
    const { end } = await guarded(graph, MERGED_2, events, 2);
    assert.equal(outcome(end), 'succeeded');
  });

  it("refuses a line only the Gauger's test held that the attempt dropped before the merge left the test file unmerged: regression test", async () => {
    const title = "test('creates', () => {";
    const skipped = ["test.skip('creates', () => {", ...without(creates, title)];
    const graph: Graph = {
      ...trunk,
      [BREWED]: {
        parents: [GAUGED],
        files: { [API]: [...answers('200'), ...skipped], [SRC]: code(0) },
      },
      [KEPT]: {
        parents: [BREWED, MAIN_1],
        files: { [API]: [...answers('201', true), ...skipped], [SRC]: code(0) },
      },
    };
    const events = [
      ...ordered,
      ...gauged(1, START, GAUGED),
      ...implementing(GAUGED),
      kept(MAIN_1, ref, API),
    ];
    const { end } = await guarded(graph, KEPT, events);
    assert.deepEqual(end.ending, droppedOnce(title));
  });

  it('refuses only the line a resolution dropped from a test file the merge did not leave unmerged, not what it rewrote in the unmerged one', async () => {
    const OTHER = 'test/other.test.mjs';
    const lists = ["test('lists', () => {", OK, '});'];
    const graph: Graph = {
      ...trunk,
      [GAUGED]: {
        parents: [START],
        files: { [API]: [...answers('200'), ...creates], [OTHER]: lists, [SRC]: code(0) },
      },
      [KEPT]: {
        parents: [GAUGED, MAIN_1],
        files: { [API]: combined, [OTHER]: without(lists, OK), [SRC]: code(0) },
      },
    };
    const events = [
      ...ordered,
      ...gauged(1, START, GAUGED),
      ...implementing(GAUGED),
      kept(MAIN_1, ref, API),
    ];
    const { end } = await guarded(graph, KEPT, events);
    assert.deepEqual(end.ending, {
      kind: 'failed',
      retryable: true,
      reason: `the guard testsUnchanged: the attempt changed or removed a line of the tests of step gauge, ${OTHER}: ${OK.trim()}`,
    });
  });

  it('refuses a line the attempt drops in its own commit after a resolution that kept it in the unmerged test file: regression test', async () => {
    const graph: Graph = {
      ...trunk,
      [KEPT]: { parents: [GAUGED, MAIN_1], files: mergedOnce },
      [BREWED]: {
        parents: [KEPT],
        files: { [API]: [...answers('201', true), ...without(creates, STATUS)], [SRC]: code(0) },
      },
    };
    const events = [
      ...ordered,
      ...gauged(1, START, GAUGED),
      ...implementing(GAUGED),
      kept(MAIN_1, ref, API),
    ];
    const { end } = await guarded(graph, BREWED, events);
    assert.deepEqual(end.ending, droppedOnce(STATUS));
  });

  it('refuses a line the attempt dropped in its own commit before the merge that left the test file unmerged: regression test', async () => {
    const dropped = without(creates, OK);
    const graph: Graph = {
      ...trunk,
      [BREWED]: {
        parents: [GAUGED],
        files: { [API]: [...answers('200'), ...dropped], [SRC]: code(0) },
      },
      // A resumed worktree's merge starts from its own HEAD, the attempt's commit.
      [KEPT]: {
        parents: [BREWED, MAIN_1],
        files: { [API]: [...answers('201', true), ...dropped], [SRC]: code(0) },
      },
    };
    const events = [
      ...ordered,
      ...gauged(1, START, GAUGED),
      ...implementing(GAUGED),
      kept(MAIN_1, ref, API),
    ];
    const { end } = await guarded(graph, KEPT, events);
    assert.deepEqual(end.ending, droppedOnce(OK));
  });

  it('refuses a line a resolution dropped from a test file that only the merge of a later base tip left unmerged: regression test', async () => {
    const lost = { [API]: [...answers('201', true), ...without(creates, OK)] };
    const graph: Graph = {
      ...trunk,
      [MAIN_2]: { parents: [MAIN_1], files: { [API]: answers('201', true), [SRC]: code(1) } },
      // The first merge left only the code unmerged, and its resolution lost the Gauger's line.
      [KEPT]: { parents: [GAUGED, MAIN_1], files: { ...lost, [SRC]: code(0) } },
      [MERGED_2]: { parents: [KEPT, MAIN_2], files: { ...lost, [SRC]: code(1) } },
    };
    const events = [
      ...ordered,
      ...gauged(1, START, GAUGED),
      ...implementing(GAUGED),
      kept(MAIN_1),
      ...implementing(KEPT, 2),
      kept(MAIN_2, { ...ref, attempt: 2 }, API),
    ];
    const { end } = await guarded(graph, MERGED_2, events, 2);
    assert.deepEqual(end.ending, droppedOnce(OK));
  });

  it('refuses a line a resolution dropped from a test file main never changed, when the merge left more files unmerged than the ledger names: regression test', async () => {
    const graph: Graph = {
      ...trunk,
      [MAIN_2]: { parents: [START], files: { [API]: answers('200'), [SRC]: code(1) } },
      [KEPT]: {
        parents: [GAUGED, MAIN_2],
        files: { [API]: [...answers('200'), ...without(creates, STATUS)], [SRC]: code(1) },
      },
    };
    const events = [
      ...ordered,
      ...gauged(1, START, GAUGED),
      ...implementing(GAUGED),
      kept(MAIN_2, ref, SRC, 1),
    ];
    const { end } = await guarded(graph, KEPT, events);
    assert.deepEqual(end.ending, droppedOnce(STATUS));
  });
});

/** Five assertion lines, as `value` makes them: a test file whose rewrite by main takes five lines. */
const rows = (value: number) =>
  [1, 2, 3, 4, 5].map((each) => `  assert.equal(res.body.v${each}, ${value});`);
const wide = (value: number, asynchronous = false) => [
  `test('answers', ${asynchronous ? 'async ' : ''}() => {`,
  ...rows(value),
  '});',
];
const wider = ["test('creates', () => {", ...rows(0), '});'];

describe('guardTests passes what a merge of a recorded base tip took, never more (ADR 1798c)', () => {
  it('passes an attempt after a recorded merge of the base that rewrote five lines of the Gauger, changing no test: regression test', async () => {
    const graph: Graph = {
      [START]: { parents: [], files: { [API]: wide(0), [SRC]: code(0) } },
      [GAUGED]: { parents: [START], files: { [API]: [...wide(0), ...wider], [SRC]: code(0) } },
      [MAIN_1]: { parents: [START], files: { [API]: wide(1, true), [SRC]: code(0) } },
      [MERGED_1]: {
        parents: [GAUGED, MAIN_1],
        files: { [API]: [...wide(1, true), ...wider], [SRC]: code(0) },
      },
    };
    const events = [
      ...ordered,
      ...gauged(1, START, GAUGED),
      ...implementing(MERGED_1),
      merged(MAIN_1, MERGED_1),
    ];
    const { end } = await guarded(graph, MERGED_1, events);
    assert.equal(outcome(end), 'succeeded');
  });

  it('passes a merge of a commit that a recorded base tip holds: regression test', async () => {
    const graph: Graph = {
      ...trunk,
      [MAIN_2]: { parents: [MAIN_1], files: { [API]: answers('201', true), [SRC]: code(1) } },
      [MERGED_1]: { parents: [GAUGED, MAIN_1], files: mergedOnce },
    };
    // The ledger recorded main's second change, which holds the first.
    const events = [
      ...ordered,
      ...gauged(1, START, GAUGED),
      ...implementing(MERGED_1),
      kept(MAIN_2),
    ];
    const { end } = await guarded(graph, MERGED_1, events);
    assert.equal(outcome(end), 'succeeded');
  });

  it("passes a merge of a base tip the ledger recorded for another step of the batch, the Gauger's round: regression test", async () => {
    const graph: Graph = {
      ...trunk,
      [MERGED_1]: { parents: [GAUGED, MAIN_1], files: mergedOnce },
    };
    const events = [
      ...ordered,
      ...gauged(1, START, GAUGED),
      kept(MAIN_1, { ...ref, stepId: 'gauge' }),
      ...implementing(MERGED_1),
    ];
    const { end } = await guarded(graph, MERGED_1, events);
    assert.equal(outcome(end), 'succeeded');
  });

  it("refuses the line a merge of the brewer's own branch took, which no recorded base tip holds", async () => {
    const graph: Graph = {
      ...trunk,
      // The brewer's branch from the batch's start rewrote the older test, as main did.
      [OWN]: { parents: [START], files: { [API]: answers('201', true), [SRC]: code(0) } },
      [MERGED_1]: { parents: [GAUGED, OWN], files: mergedOnce },
    };
    const events = [...ordered, ...gauged(1, START, GAUGED), ...implementing(MERGED_1)];
    const { end } = await guarded(graph, MERGED_1, events);
    assert.deepEqual(end.ending, droppedOnce(STATUS));
  });

  it('refuses the line a merge of a branch the brewer grew from a recorded base tip took', async () => {
    const graph: Graph = {
      ...trunk,
      // Main's first change, then a commit of the brewer's: its branch is no base tip, nor holds none.
      [OWN]: { parents: [MAIN_1], files: { [API]: answers('201', true), [SRC]: code(1) } },
      [MERGED_1]: { parents: [GAUGED, OWN], files: { ...mergedOnce, [SRC]: code(1) } },
    };
    const events = [...ordered, ...gauged(1, START, GAUGED), ...implementing(GAUGED), kept(MAIN_1)];
    const { end } = await guarded(graph, MERGED_1, events);
    assert.deepEqual(end.ending, droppedOnce(STATUS));
  });

  it("excuses what the recorded merge took and refuses what a merge of the brewer's own branch took after it", async () => {
    const graph: Graph = {
      ...trunk,
      [MERGED_1]: { parents: [GAUGED, MAIN_1], files: mergedOnce },
      // The brewer's branch from the start rewrote the other assertion line the Gauger repeated.
      [OWN]: {
        parents: [START],
        files: {
          [API]: ["test('answers', () => {", STATUS, '  assert.equal(res.body.ok, true);', '});'],
          [SRC]: code(0),
        },
      },
      [MERGED_2]: {
        parents: [MERGED_1, OWN],
        files: { [API]: [...answersAgain, ...creates], [SRC]: code(0) },
      },
    };
    const events = [
      ...ordered,
      ...gauged(1, START, GAUGED),
      ...implementing(GAUGED),
      merged(MAIN_1, MERGED_1),
    ];
    const { end } = await guarded(graph, MERGED_2, events);
    // Main's rewrite of the `200` line is main's; the `ok` line is not.
    assert.deepEqual(end.ending, droppedOnce(OK));
  });

  it('refuses the line a merge took when the ledger recorded the base tip for another batch only', async () => {
    const graph: Graph = {
      ...trunk,
      [MERGED_1]: { parents: [GAUGED, MAIN_1], files: mergedOnce },
    };
    const elsewhere = { batchId: '99-1', stepId: 'implement', attempt: 1 };
    const events = [
      ...ordered,
      ...gauged(1, START, GAUGED),
      ...implementing(MERGED_1),
      eventBuilders['batch.ordered']({
        batchId: '99-1',
        order: { issue: 99 },
        routeBy: deadlineAt,
      }),
      recipeChosenBy.label({ batchId: '99-1', recipe: 'nip', reason: 'l' }),
      eventBuilders['step.scheduled']({ ...elsewhere, deadlineAt }),
      merged(MAIN_1, MERGED_1, elsewhere),
    ];
    const { end } = await guarded(graph, MERGED_1, events);
    assert.deepEqual(end.ending, droppedOnce(STATUS));
  });
});
