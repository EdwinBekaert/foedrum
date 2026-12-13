// The commits an attempt made, the shell, with a fake git that records every call: it asks in
// the clone, on the attempt's branch, from the start commit as a full sha,
// so nothing the brewer wrote in its worktree decides the answer, and git's failure is an answer,
// never a throw.

import assert from 'node:assert/strict';
import { devNull } from 'node:os';
import { describe, it } from 'node:test';
import {
  changedPaths,
  countCommits,
  scanAttemptCommits,
} from '../../src/workspace/attempt-commits-git.ts';
import { attemptBranch } from '../../src/workspace/attempt-worktrees.ts';
import type { Git, GitOptions, GitResult } from '../../src/workspace/git.ts';
import { type Graph, type GraphCommit, graphGit } from '../helpers/attempt-graph-git.ts';
import { mergedHistoryGit } from '../helpers/merged-history-git.ts';

const START = 'c'.repeat(40);
const clone = '/work/acme.api/clone.git';
const branch = 'foedrum/12-1/brew/1';

const ok = (stdout = ''): GitResult => ({ code: 0, stdout, stderr: '' });
const exited = (code: number | null, stderr = ''): GitResult => ({ code, stdout: '', stderr });

/** A git that answers each call by its subcommand and records it with its options. */
const recordingGit = (answers: Record<string, GitResult>) => {
  const calls: { cwd: string; args: readonly string[]; options: GitOptions | undefined }[] = [];
  const git: Git = async (cwd, args, options) => {
    calls.push({ cwd, args, options });
    return answers[args[0] ?? ''] ?? exited(2, 'unexpected call');
  };
  return { git, calls };
};

describe('countCommits', () => {
  it("asks in the clone whether the start is an ancestor of the attempt's branch, then counts the commits after it", async () => {
    const { git, calls } = recordingGit({ 'merge-base': ok(), 'rev-list': ok('3\n') });
    const signal = new AbortController().signal;
    assert.deepEqual(await countCommits(git)(clone, branch, START, [], signal), {
      kind: 'counted',
      count: 3,
    });
    assert.deepEqual(
      calls.map(({ cwd, args }) => [cwd, ...args]),
      [
        [clone, 'merge-base', '--is-ancestor', START, `refs/heads/${branch}`],
        [clone, 'rev-list', '--count', `${START}..refs/heads/${branch}`],
      ],
    );
    assert.ok(calls.every(({ options }) => options?.signal === signal));
  });

  it('runs git in the clone with no hook or fsmonitor (ADR 0137)', async () => {
    const { git, calls } = recordingGit({ 'merge-base': ok(), 'rev-list': ok('3\n') });
    await countCommits(git)(clone, branch, START, []);
    assert.equal(calls.length, 2);
    for (const { options } of calls) {
      assert.equal(options?.env, undefined);
      assert.deepEqual(options?.config, {
        'core.hooksPath': devNull,
        'core.fsmonitor': 'false',
      });
    }
  });

  it('counts none when the branch is at the start', async () => {
    const { git } = recordingGit({ 'merge-base': ok(), 'rev-list': ok('0\n') });
    assert.deepEqual(await countCommits(git)(clone, branch, START, []), {
      kind: 'counted',
      count: 0,
    });
  });

  it('runs no git for a SHA-256 start: Foedrum supports SHA-1 repositories (ADR 0254)', async () => {
    const start = 'd'.repeat(64);
    const { git, calls } = recordingGit({ 'merge-base': ok(), 'rev-list': ok('1\n') });
    assert.deepEqual(await countCommits(git)(clone, branch, start, []), {
      kind: 'uncounted',
      reason: `${start} is a SHA-256 commit id: Foedrum supports SHA-1 repositories only`,
    });
    assert.equal(calls.length, 0);
  });

  it('says the start was rewritten when it is no ancestor of the branch, and counts nothing', async () => {
    const { git, calls } = recordingGit({ 'merge-base': exited(1) });
    assert.deepEqual(await countCommits(git)(clone, branch, START, []), { kind: 'rewritten' });
    assert.equal(calls.length, 1);
  });

  it("gives git's first line when either call fails", async () => {
    const failing = recordingGit({ 'merge-base': exited(128, '\nfatal: not a git repository\n') });
    assert.deepEqual(await countCommits(failing.git)(clone, branch, START, []), {
      kind: 'uncounted',
      reason: 'git merge-base failed: fatal: not a git repository',
    });
    const silent = recordingGit({ 'merge-base': exited(128) });
    assert.deepEqual(await countCommits(silent.git)(clone, branch, START, []), {
      kind: 'uncounted',
      reason: 'git merge-base failed: git exited with 128',
    });
    const killed = recordingGit({ 'merge-base': ok(), 'rev-list': exited(null) });
    assert.deepEqual(await countCommits(killed.git)(clone, branch, START, []), {
      kind: 'uncounted',
      reason: 'git rev-list failed: git did not finish in time',
    });
  });

  it('does not read a count that is no number', async () => {
    const { git } = recordingGit({ 'merge-base': ok(), 'rev-list': ok('three\n') });
    assert.deepEqual(await countCommits(git)(clone, branch, START, []), {
      kind: 'uncounted',
      reason: 'git rev-list gave no count: "three"',
    });
  });

  it('runs no git for a start that is no full commit sha, so nothing reaches git as an option', async () => {
    const { git, calls } = recordingGit({});
    for (const since of ['--output=x', 'HEAD~1', 'c'.repeat(39), 'c'.repeat(41)]) {
      assert.deepEqual(await countCommits(git)(clone, branch, since, []), {
        kind: 'uncounted',
        reason: `${since} is no full commit sha`,
      });
    }
    assert.deepEqual(calls, []);
  });

  it('counts on every branch attemptBranch makes, a target batch and a step id with a dot among them (review of #208)', async () => {
    const other = attemptBranch({ batchId: 'web-12-2', stepId: 'red.proof', attempt: 3 });
    const { git, calls } = recordingGit({ 'merge-base': ok(), 'rev-list': ok('1\n') });
    assert.deepEqual(await countCommits(git)(clone, other, START, []), {
      kind: 'counted',
      count: 1,
    });
    assert.equal(calls[0]?.args[3], `refs/heads/${other}`);
  });

  it('runs no git for a branch that is no attempt branch', async () => {
    const { git, calls } = recordingGit({});
    for (const other of ['main', '--all', 'foedrum/../main', 'foedrum/12-1/brew/1 x']) {
      assert.deepEqual(await countCommits(git)(clone, other, START, []), {
        kind: 'uncounted',
        reason: `${JSON.stringify(other)} is no attempt branch`,
      });
    }
    assert.deepEqual(calls, []);
  });
});

describe('countCommits and the merges of the base tips the batch recorded', () => {
  const sha = (char: string) => char.repeat(40);
  /** The base after the start: two commits, and a third that a later merge brings. */
  const B0 = sha('1');
  const B1 = sha('2');
  const B2 = sha('3');
  /** Commits of the brewer. */
  const OWN = sha('4');
  const SIDE = sha('5');
  /** Merges. */
  const MERGE = sha('6');
  const MERGE_2 = sha('7');
  const trunk: Graph = {
    [START]: { parents: [] },
    [B0]: { parents: [START] },
    [B1]: { parents: [B0] },
    [B2]: { parents: [B1] },
  };
  const tipRef = `refs/heads/${branch}`;
  const counted = (count: number) => ({ kind: 'counted', count });

  /** What the count says of the attempt's branch that ends at `tip` in `graph`, with `tips` recorded. */
  const countAt = async (graph: Graph, tip: string, tips: readonly string[]) => {
    const { git, calls } = graphGit(graph, { [tipRef]: tip });
    const seen = await countCommits(git)(clone, branch, START, tips);
    return { seen, calls };
  };

  it("leaves out the merge a recorded base tip made at the start, and the commits it brought: a Gauger's round that committed nothing counts none (#319)", async () => {
    const graph = { ...trunk, [MERGE]: { parents: [START, B1] } };
    assert.deepEqual((await countAt(graph, MERGE, [B1])).seen, counted(0));
  });

  it('leaves out the merge of a commit that a recorded base tip holds, and what it brought', async () => {
    const graph = { ...trunk, [MERGE]: { parents: [START, B0] } };
    assert.deepEqual((await countAt(graph, MERGE, [B1])).seen, counted(0));
  });

  it("counts the brewer's commit after the merge of a recorded base tip, and nothing the merge brought", async () => {
    const graph = {
      ...trunk,
      [MERGE]: { parents: [START, B1] },
      [OWN]: { parents: [MERGE] },
    };
    assert.deepEqual((await countAt(graph, OWN, [B1])).seen, counted(1));
  });

  it("counts the brewer's commit before the merge of a recorded base tip, and nothing the merge brought", async () => {
    const graph = {
      ...trunk,
      [OWN]: { parents: [START] },
      [MERGE]: { parents: [OWN, B1] },
    };
    assert.deepEqual((await countAt(graph, MERGE, [B1])).seen, counted(1));
  });

  it("leaves out each of two merges of the base, one of an older tip and one of the recorded tip, with the brewer's commit between them counted", async () => {
    const graph = {
      ...trunk,
      [MERGE]: { parents: [START, B1] },
      [OWN]: { parents: [MERGE] },
      [MERGE_2]: { parents: [OWN, B2] },
    };
    assert.deepEqual((await countAt(graph, MERGE_2, [B2])).seen, counted(1));
  });

  it('leaves out a long run of merges of the base: one per commit of a base that grew by sixty', async () => {
    const graph: Record<string, GraphCommit> = { [START]: { parents: [] } };
    const base = Array.from({ length: 60 }, (_, at) =>
      `b${String(at).padStart(2, '0')}`.padEnd(40, '0'),
    );
    const merges = Array.from({ length: 60 }, (_, at) =>
      `d${String(at).padStart(2, '0')}`.padEnd(40, '0'),
    );
    for (const [at, id] of base.entries()) graph[id] = { parents: [base[at - 1] ?? START] };
    for (const [at, id] of merges.entries()) {
      graph[id] = { parents: [merges[at - 1] ?? START, base[at] ?? START] };
    }
    const last = merges.at(-1) ?? START;
    // Only the base's last commit is recorded: each merge's second parent is an ancestor of it.
    assert.deepEqual((await countAt(graph, last, [base.at(-1) ?? START])).seen, counted(0));
  });

  it('leaves out a long run of merges of the base when every commit of it is a recorded tip', async () => {
    const graph: Record<string, GraphCommit> = { [START]: { parents: [] } };
    const base = Array.from({ length: 60 }, (_, at) =>
      `b${String(at).padStart(2, '0')}`.padEnd(40, '0'),
    );
    const merges = Array.from({ length: 60 }, (_, at) =>
      `d${String(at).padStart(2, '0')}`.padEnd(40, '0'),
    );
    for (const [at, id] of base.entries()) graph[id] = { parents: [base[at - 1] ?? START] };
    for (const [at, id] of merges.entries()) {
      graph[id] = { parents: [merges[at - 1] ?? START, base[at] ?? START] };
    }
    assert.deepEqual((await countAt(graph, merges.at(-1) ?? START, base)).seen, counted(0));
  });

  describe('on a base that holds a pull-request merge of its own', () => {
    /** A pull request's last commit, and the merge that brought it into the base after the start. */
    const PR = sha('8');
    const PR_MERGE = sha('9');
    const prBase: Graph = {
      [START]: { parents: [] },
      [PR]: { parents: [START] },
      [PR_MERGE]: { parents: [START, PR] },
    };

    it("counts none for the merge of a recorded base tip that is a pull-request merge: the base's own merge is not taken off twice", async () => {
      const graph = { ...prBase, [MERGE]: { parents: [START, PR_MERGE] } };
      assert.deepEqual((await countAt(graph, MERGE, [PR_MERGE])).seen, counted(0));
    });

    it("counts the brewer's commit after the merge of a recorded base tip that is a pull-request merge as one", async () => {
      const graph = {
        ...prBase,
        [MERGE]: { parents: [START, PR_MERGE] },
        [OWN]: { parents: [MERGE] },
      };
      assert.deepEqual((await countAt(graph, OWN, [PR_MERGE])).seen, counted(1));
    });

    it("counts the brewer's commit before the merge of a recorded base tip that is a pull-request merge as one", async () => {
      const graph = {
        ...prBase,
        [OWN]: { parents: [START] },
        [MERGE]: { parents: [OWN, PR_MERGE] },
      };
      assert.deepEqual((await countAt(graph, MERGE, [PR_MERGE])).seen, counted(1));
    });

    it('counts none for the merge of a recorded base tip that holds a pull-request merge in its history', async () => {
      const graph = {
        ...prBase,
        [B2]: { parents: [PR_MERGE] },
        [MERGE]: { parents: [START, B2] },
        [OWN]: { parents: [MERGE] },
      };
      assert.deepEqual((await countAt(graph, MERGE, [B2])).seen, counted(0));
      assert.deepEqual((await countAt(graph, OWN, [B2])).seen, counted(1));
    });

    it('counts none for the merges of two recorded base tips that are each a pull-request merge', async () => {
      const PR_2 = sha('a');
      const PR_MERGE_2 = sha('b');
      const graph = {
        ...prBase,
        [PR_2]: { parents: [PR_MERGE] },
        [PR_MERGE_2]: { parents: [PR_MERGE, PR_2] },
        [MERGE]: { parents: [START, PR_MERGE] },
        [MERGE_2]: { parents: [MERGE, PR_MERGE_2] },
      };
      assert.deepEqual((await countAt(graph, MERGE_2, [PR_MERGE, PR_MERGE_2])).seen, counted(0));
    });

    it('regression test: counts none when the base merge of the pull request resolved something of its own: it is the base, not the brewer', async () => {
      const graph = {
        ...prBase,
        [PR_MERGE]: { parents: [START, PR], resolved: true },
        [MERGE]: { parents: [START, PR_MERGE] },
      };
      assert.deepEqual((await countAt(graph, MERGE, [PR_MERGE])).seen, counted(0));
    });
  });

  it('reads the merges in the clone, in the git environment of the count and with its signal', async () => {
    const graph = { ...trunk, [MERGE]: { parents: [START, B1] } };
    const { git, calls } = graphGit(graph, { [tipRef]: MERGE });
    const signal = new AbortController().signal;
    assert.deepEqual(await countCommits(git)(clone, branch, START, [B1], signal), counted(0));
    assert.ok(calls.some(({ args }) => args[0] === 'diff-tree'));
    for (const { cwd, options } of calls) {
      assert.equal(cwd, clone);
      assert.equal(options?.signal, signal);
      assert.equal(options?.env, undefined);
      assert.deepEqual(options?.config, {
        'core.hooksPath': devNull,
        'core.fsmonitor': 'false',
      });
    }
  });

  it("regression test: counts a merge whose resolution is its own, though its second parent is a recorded base tip: the brewer's work", async () => {
    const graph = { ...trunk, [MERGE]: { parents: [START, B1], resolved: true } };
    assert.deepEqual((await countAt(graph, MERGE, [B1])).seen, counted(3));
  });

  it('regression test: counts a merge of a branch the brewer made itself, whose commits no recorded base tip holds', async () => {
    const graph = {
      ...trunk,
      [OWN]: { parents: [START] },
      [SIDE]: { parents: [START] },
      [MERGE]: { parents: [OWN, SIDE] },
    };
    assert.deepEqual((await countAt(graph, MERGE, [B1])).seen, counted(3));
  });

  it("regression test: counts the brewer's commit on a branch it built on a recorded base tip, merged in: the tip is not the merge's second parent", async () => {
    const graph = {
      ...trunk,
      [SIDE]: { parents: [B1] },
      [MERGE]: { parents: [START, SIDE] },
    };
    const { seen } = await countAt(graph, MERGE, [B1]);
    assert.equal(seen.kind, 'counted');
    // At least the brewer's commit and its merge: the base's commits under it are not the guarantee.
    assert.ok(seen.kind === 'counted' && seen.count >= 2, JSON.stringify(seen));
  });

  it('regression test: counts every commit after the start, a merge and what it brought, when the batch recorded no base tip', async () => {
    const graph = { ...trunk, [MERGE]: { parents: [START, B1] } };
    assert.deepEqual((await countAt(graph, MERGE, [])).seen, counted(3));
  });

  it('regression test: counts the commits after the start of a branch with no merge, with a base tip recorded', async () => {
    const graph = { ...trunk, [OWN]: { parents: [START] }, [SIDE]: { parents: [OWN] } };
    assert.deepEqual((await countAt(graph, SIDE, [B1])).seen, counted(2));
  });

  it('regression test: says the start was rewritten when it is no ancestor of the branch, with a base tip recorded', async () => {
    // The branch is a root of its own: the start is no ancestor of it.
    const graph = { ...trunk, [OWN]: { parents: [] } };
    assert.deepEqual((await countAt(graph, OWN, [B1])).seen, { kind: 'rewritten' });
  });

  it("says why when git cannot read a merge's resolution, never throwing", async () => {
    const graph = { ...trunk, [MERGE]: { parents: [START, B1] } };
    const { git } = graphGit(graph, { [tipRef]: MERGE }, ['diff-tree']);
    const seen = await countCommits(git)(clone, branch, START, [B1]);
    assert.equal(seen.kind, 'uncounted');
    assert.match(seen.kind === 'uncounted' ? seen.reason : '', /fatal: bad object/);
  });

  it('runs no git for a base tip that is no full commit sha, so nothing reaches git as an option', async () => {
    const { git, calls } = recordingGit({});
    for (const tip of ['--output=x', 'HEAD~1', 'c'.repeat(39), 'c'.repeat(64)]) {
      const seen = await countCommits(git)(clone, branch, START, [B1, tip]);
      assert.equal(seen.kind, 'uncounted');
      assert.match(seen.kind === 'uncounted' ? seen.reason : '', /is no full commit sha|SHA-256/);
    }
    assert.deepEqual(calls, []);
  });
});

describe('scanAttemptCommits (ADR 0187)', () => {
  // Built at run time, so no scanner takes this file for one that holds a token.
  const token = ['ghp', 'A1b2'.repeat(9)].join('_');
  const OLD = 'a'.repeat(40);
  const NEW = 'd'.repeat(40);
  const TIP = 'e'.repeat(40);
  /** The history of the attempt's branch, oldest first: what each commit adds to which file. */
  const history = [
    { sha: OLD, file: 'old.txt', added: token },
    { sha: START, file: 'start.txt', added: 'start' },
    { sha: NEW, file: 'keys.test.ts', added: 'const key = "plain";' },
    { sha: TIP, file: 'tip.txt', added: 'tip' },
  ];
  type Commit = (typeof history)[number];
  const header = ({ sha }: Commit) =>
    `commit ${sha}\nauthor B <b@example.com> 1792484716 +0200\ncommitter B <b@example.com> 1792484716 +0200\n\n    Add\n`;
  const patch = ({ sha, file, added }: Commit) =>
    `\0${sha}\n\ndiff --git a/${file} b/${file}\n--- /dev/null\n+++ b/${file}\n@@ -0,0 +1 @@\n+${added}\n`;

  /**
   * A git over `commits`: the tip of the attempt's branch is the last one, and a log of
   * `<tip> ^<since>` shows the commits after `since`, newest first, as git would.
   */
  const historyGit = (commits: readonly Commit[]) => {
    const calls: { cwd: string; args: readonly string[]; options: GitOptions | undefined }[] = [];
    const git: Git = async (cwd, args, options) => {
      calls.push({ cwd, args, options });
      const tip = commits.at(-1)?.sha ?? '';
      if (args[0] === 'rev-parse') return ok(`${tip}\n`);
      const since = args.find((arg) => arg.startsWith('^'))?.slice(1);
      const from = commits.findIndex(({ sha }) => sha === since);
      const shown = commits.slice(from + 1).reverse();
      if (args[0] === 'rev-list') return ok('');
      if (args[0] !== 'log') return exited(2, 'unexpected call');
      if (args.includes('--patch')) return ok(shown.map(patch).join(''));
      if (args.includes('--format=raw')) return ok(shown.map(header).join('\n'));
      return ok(shown.map(({ sha }) => `\0${sha}\nAdd\n`).join(''));
    };
    return { git, calls };
  };

  it("scans the commits after the start to the tip of the attempt's branch, in the clone, as the push does", async () => {
    const committed = [...history.slice(0, 2), { ...history[2], added: `const key = '${token}';` }];
    const { git, calls } = historyGit(committed as Commit[]);
    const signal = new AbortController().signal;
    assert.deepEqual(await scanAttemptCommits(git)(clone, branch, START, signal), {
      kind: 'scanned',
      findings: [{ commit: NEW, place: 'keys.test.ts', line: 1, kind: 'GitHub token' }],
    });
    assert.deepEqual(calls[0]?.args, [
      'rev-parse',
      '--verify',
      '--quiet',
      '--end-of-options',
      `refs/heads/${branch}^{commit}`,
    ]);
    const scans = calls.filter(({ args }) => args[0] === 'log');
    assert.equal(scans.length, 3);
    for (const { cwd, args, options } of scans) {
      assert.equal(cwd, clone);
      assert.deepEqual(args.slice(-3), ['--end-of-options', NEW, `^${START}`]);
      // The push's environment: objects as committed, no transport.
      assert.equal(options?.env?.GIT_NO_REPLACE_OBJECTS, '1');
      assert.equal(options?.config?.['protocol.allow'], 'never');
      assert.equal(options?.signal, signal);
    }
  });

  it("finds nothing in clean commits, and nothing in a commit before the attempt's start, which is not the attempt's", async () => {
    const { git } = historyGit(history);
    assert.deepEqual(await scanAttemptCommits(git)(clone, branch, START), {
      kind: 'scanned',
      findings: [],
    });
    // The same history scanned from before the old commit finds it: the start is what keeps it out.
    assert.deepEqual(await scanAttemptCommits(git)(clone, branch, 'f'.repeat(40)), {
      kind: 'scanned',
      findings: [{ commit: OLD, place: 'old.txt', line: 1, kind: 'GitHub token' }],
    });
  });

  it("scans a conflict round's commits without reading the base commit its merge brought in, a file of which the clone lacks (Brewery #57)", async () => {
    const OWN = '1'.repeat(40);
    const THEIRS = '2'.repeat(40);
    const MERGE = '3'.repeat(40);
    const { git, reads } = mergedHistoryGit([
      { sha: MERGE, parents: [OWN, THEIRS] },
      { sha: THEIRS, parents: [START], file: 'main.txt', added: 'main', blobless: true },
      { sha: OWN, parents: [START], file: 'own.txt', added: 'own' },
      { sha: START, parents: [] },
    ]);
    assert.deepEqual(await scanAttemptCommits(git)(clone, branch, START), {
      kind: 'scanned',
      findings: [],
    });
    assert.deepEqual(
      reads.map(({ shown }) => shown),
      [[MERGE, OWN], [MERGE, OWN], [OWN]],
    );
  });

  it('says why when git fails, never throwing, and runs no git for a start or branch it would read as an option', async () => {
    const failing: Git = async (_cwd, args) =>
      args[0] === 'rev-parse' ? ok(`${TIP}\n`) : exited(128, 'fatal: bad object\n');
    assert.deepEqual(await scanAttemptCommits(failing)(clone, branch, START), {
      kind: 'unscanned',
      reason: 'git rev-list failed: fatal: bad object',
    });
    const unresolved: Git = async () => exited(1);
    assert.deepEqual(await scanAttemptCommits(unresolved)(clone, branch, START), {
      kind: 'unscanned',
      reason: `The revision refs/heads/${branch} is no commit in ${clone}`,
    });
    const { git, calls } = recordingGit({});
    assert.deepEqual(await scanAttemptCommits(git)(clone, branch, '--output=x'), {
      kind: 'unscanned',
      reason: '--output=x is no full commit sha',
    });
    assert.deepEqual(await scanAttemptCommits(git)(clone, '--all', START), {
      kind: 'unscanned',
      reason: '"--all" is no attempt branch',
    });
    assert.deepEqual(calls, []);
  });
});

describe('changedPaths (ADR 0381)', () => {
  it('lists in the clone the paths the commits after the start changed and left, whole names', async () => {
    const { git, calls } = recordingGit({ diff: ok('src/a.ts\0src/b c.ts\0') });
    const signal = new AbortController().signal;
    assert.deepEqual(await changedPaths(git)(clone, branch, START, signal), {
      kind: 'listed',
      paths: ['src/a.ts', 'src/b c.ts'],
    });
    assert.deepEqual(
      calls.map(({ cwd, args }) => [cwd, ...args]),
      [
        [
          clone,
          'diff',
          '--name-only',
          '-z',
          '--no-renames',
          '--diff-filter=d',
          START,
          `refs/heads/${branch}`,
        ],
      ],
    );
    assert.equal(calls[0]?.options?.signal, signal);
    // No hook or fsmonitor of the clone's runs.
    assert.deepEqual(calls[0]?.options?.config, {
      'core.hooksPath': devNull,
      'core.fsmonitor': 'false',
    });
  });

  it("gives git's first line when it fails, and runs no git for a start or branch it must not name", async () => {
    const failing = recordingGit({ diff: exited(128, 'fatal: bad revision\n') });
    assert.deepEqual(await changedPaths(failing.git)(clone, branch, START), {
      kind: 'unlisted',
      reason: 'git diff failed: fatal: bad revision',
    });
    const refused = recordingGit({ diff: ok('src/a.ts\0') });
    assert.equal((await changedPaths(refused.git)(clone, '--all', START)).kind, 'unlisted');
    assert.equal((await changedPaths(refused.git)(clone, branch, 'HEAD')).kind, 'unlisted');
    assert.deepEqual(refused.calls, []);
  });
});
