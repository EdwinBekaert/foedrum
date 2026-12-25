// `foedrum rewind`'s commits: `owner/name=<commit>` takes at least 7 hex characters or a
// full sha, and each is resolved in its repository's clone before the rewind is recorded, so the
// event keeps the full sha. Git is a fake: never a real one.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  firstParentLine,
  type ResolvedCommits,
  resolveRewindCommits,
} from '../../src/cli/rewind-commits.ts';
import { RepoCommit, RewindCommand } from '../../src/schemas/commands.ts';
import type { GitResult } from '../../src/workspace/git.ts';
import { type Graph, graphGit } from '../helpers/attempt-graph-git.ts';
import { fakeGit } from '../helpers/attempt-worktrees.ts';

// Built at run time: a full sha written out would look like a key to the commit secret scan.
const full = (short: string, fill: string) => `${short}${fill.repeat(40 - short.length)}`;
const SHORT = 'b3c7031';
const APP_SHA = full(SHORT, '4');
const LIB_SHA = full('a1b2c3d', '5');

const NO_REVISION = 'fatal: Needed a single revision\n';
const refusal = (result: ResolvedCommits): string => {
  assert.ok('refused' in result, `not refused: ${JSON.stringify(result)}`);
  return result.refused;
};

describe('the commit of a rewind, owner/name=<commit> (ADR 0459)', () => {
  const invalid = 'Must be owner/name=<commit of at least 7 hex characters>';
  const messageOf = (text: string): string | undefined => {
    const parsed = RepoCommit.safeParse(text);
    return parsed.success ? undefined : parsed.error.issues[0]?.message;
  };

  it('takes a commit of 7 hex characters as typed, for the resolver to resolve', () => {
    const parsed = RepoCommit.safeParse(`acme/app=${SHORT}`);
    assert.ok(parsed.success);
    assert.deepStrictEqual(parsed.data, ['acme/app', SHORT]);
  });

  it('takes a commit between 7 and 40 hex characters as typed', () => {
    const parsed = RepoCommit.safeParse(`acme/app=${SHORT}0123456789`);
    assert.ok(parsed.success);
    assert.deepStrictEqual(parsed.data, ['acme/app', `${SHORT}0123456789`]);
  });

  it('refuses a commit of 6 hex characters, with the line that says what it takes', () => {
    assert.equal(messageOf('acme/app=b3c703'), invalid);
  });

  it('refuses a commit that is no hex, even of 7 characters or more, with the same line', () => {
    assert.equal(messageOf('acme/app=mainline'), invalid);
    assert.equal(messageOf('acme/app=--upload-pack=x'), invalid);
  });

  it('refuses a text with no repository or no commit, with the same line', () => {
    assert.equal(messageOf('acme/app'), invalid);
    assert.equal(messageOf(`=${SHORT}`), invalid);
    assert.equal(messageOf(`app=${SHORT}`), invalid);
  });

  describe('in the rewind command', () => {
    const parse = (...commits: string[]) =>
      RewindCommand.safeParse({ command: 'rewind', issue: '#12', step: 'plan', commits });
    const issuesOf = (...commits: string[]) => {
      const parsed = parse(...commits);
      return parsed.success
        ? []
        : parsed.error.issues.map(({ path, message }) => ({ path, message }));
    };

    it('takes two short commits, the second as typed', () => {
      const parsed = parse(`acme/app=${SHORT}`, 'acme/lib=a1b2c3d');
      assert.ok(parsed.success);
      assert.deepStrictEqual(parsed.data.commits, [
        ['acme/app', SHORT],
        ['acme/lib', 'a1b2c3d'],
      ]);
    });

    it('refuses a commit of fewer than 7 characters at its own place among the commits', () => {
      assert.deepStrictEqual(issuesOf(`acme/app=${SHORT}`, 'acme/lib=a1b2c3'), [
        { path: ['commits', 1], message: invalid },
      ]);
    });

    it('refuses each commit that is no hex, one issue at each place', () => {
      assert.deepStrictEqual(
        issuesOf('acme/app=mainline', `acme/lib=${LIB_SHA}`, 'acme/web=HEAD~1'),
        [
          { path: ['commits', 0], message: invalid },
          { path: ['commits', 2], message: invalid },
        ],
      );
    });
  });

  describe('as it stays', () => {
    it('takes a full sha as typed', () => {
      const parsed = RepoCommit.safeParse(`acme/app=${APP_SHA}`);
      assert.ok(parsed.success);
      assert.deepStrictEqual(parsed.data, ['acme/app', APP_SHA]);
    });

    it('refuses a commit longer than 40 hex characters', () => {
      assert.equal(RepoCommit.safeParse(`acme/app=${APP_SHA}0`).success, false);
    });

    it('refuses a commit of 7 characters or more that is no hex', () => {
      assert.equal(RepoCommit.safeParse('acme/app=mainline').success, false);
    });
  });
});

describe('resolveRewindCommits (ADR 0459)', () => {
  const appClone = '/work/acme.app/clone';
  const libClone = '/work/acme.lib/clone';
  const clones: Record<string, string> = { 'acme/app': appClone, 'acme/lib': libClone };

  /** What `git rev-parse --verify --end-of-options <commit>^{commit}` answers: the full sha. */
  const known: Record<string, string> = {
    [SHORT]: APP_SHA,
    [APP_SHA]: APP_SHA,
    a1b2c3d: LIB_SHA,
    [LIB_SHA]: LIB_SHA,
  };
  const revParse = (answers: Record<string, GitResult> = {}) =>
    fakeGit((_cwd, args) => {
      const typed = (args.at(-1) ?? '').replace(/\^\{commit\}$/, '');
      const answer = answers[typed];
      if (answer !== undefined) return answer;
      const sha = known[typed];
      return sha === undefined
        ? { code: 128, stdout: '', stderr: NO_REVISION }
        : { code: 0, stdout: `${sha}\n`, stderr: '' };
    });
  const sources = (git: ReturnType<typeof revParse>['git'], present = [appClone, libClone]) => ({
    git,
    cloneOf: (repo: string) => clones[repo],
    exists: (path: string) => present.includes(path),
  });

  it('records the full sha of a short commit, resolved in the clone of its repository', async () => {
    const { git, calls } = revParse();
    assert.deepStrictEqual(await resolveRewindCommits([['acme/app', SHORT]], sources(git)), {
      commits: [['acme/app', APP_SHA]],
    });
    // After --end-of-options, so a commit never reads as an option (as doctor's map reads a base).
    assert.deepStrictEqual(calls, [
      [appClone, 'rev-parse', '--verify', '--end-of-options', `${SHORT}^{commit}`],
    ]);
  });

  it('passes a full sha unchanged, once git has found it in the clone', async () => {
    const { git, calls } = revParse();
    assert.deepStrictEqual(await resolveRewindCommits([['acme/app', APP_SHA]], sources(git)), {
      commits: [['acme/app', APP_SHA]],
    });
    assert.deepStrictEqual(calls, [
      [appClone, 'rev-parse', '--verify', '--end-of-options', `${APP_SHA}^{commit}`],
    ]);
  });

  it('resolves each repository in its own clone and keeps their order', async () => {
    const { git, calls } = revParse();
    assert.deepStrictEqual(
      await resolveRewindCommits(
        [
          ['acme/lib', 'a1b2c3d'],
          ['acme/app', SHORT],
        ],
        sources(git),
      ),
      {
        commits: [
          ['acme/lib', LIB_SHA],
          ['acme/app', APP_SHA],
        ],
      },
    );
    assert.deepStrictEqual(calls.map(([cwd]) => cwd).sort(), [appClone, libClone]);
  });

  it('keeps the repository as it was typed, for the batch to compare', async () => {
    const { git } = revParse();
    const typed = { 'Acme/App': appClone };
    assert.deepStrictEqual(
      await resolveRewindCommits([['Acme/App', SHORT]], {
        ...sources(git),
        cloneOf: (repo) => typed[repo as keyof typeof typed],
      }),
      { commits: [['Acme/App', APP_SHA]] },
    );
  });

  it('refuses an unknown commit with git’s reason, naming the repository and the commit', async () => {
    const { git } = revParse();
    const result = await resolveRewindCommits([['acme/app', 'deadbee']], sources(git));
    const reason = refusal(result);
    assert.match(reason, /acme\/app/);
    assert.match(reason, /deadbee/);
    assert.match(reason, /fatal: Needed a single revision/);
    assert.equal('commits' in result, false);
  });

  it('refuses an ambiguous prefix with the first line git gives, not the hints under it', async () => {
    const ambiguous = [
      'error: short object ID abcdef1 is ambiguous',
      'hint: The candidates are:',
      'hint:   abcdef1234 commit 2026-11-01 - one',
      NO_REVISION,
    ].join('\n');
    const { git } = revParse({ abcdef1: { code: 128, stdout: '', stderr: ambiguous } });
    const result = await resolveRewindCommits([['acme/app', 'abcdef1']], sources(git));
    const reason = refusal(result);
    assert.match(reason, /acme\/app/);
    assert.match(reason, /error: short object ID abcdef1 is ambiguous/);
    assert.doesNotMatch(reason, /candidates/);
    assert.equal('commits' in result, false);
  });

  it('refuses all when one of several commits is unknown, and names that one', async () => {
    const { git } = revParse();
    const result = await resolveRewindCommits(
      [
        ['acme/app', SHORT],
        ['acme/lib', 'deadbee'],
      ],
      sources(git),
    );
    const reason = refusal(result);
    assert.match(reason, /acme\/lib/);
    assert.match(reason, /deadbee/);
    assert.equal('commits' in result, false);
  });

  it('refuses a repository the Brewery’s files give no clone, without running git', async () => {
    const { git, calls } = revParse();
    const result = await resolveRewindCommits([['acme/docs', SHORT]], sources(git));
    assert.match(refusal(result), /acme\/docs.*no clone|no clone.*acme\/docs/);
    assert.deepStrictEqual(calls, []);
  });

  it('refuses a repository whose clone is not there yet, without running git', async () => {
    const { git, calls } = revParse();
    const result = await resolveRewindCommits([['acme/app', SHORT]], sources(git, []));
    assert.match(refusal(result), /acme\/app.*no clone|no clone.*acme\/app/);
    assert.deepStrictEqual(calls, []);
  });

  it('refuses with the line that says git was stopped, when git did not finish', async () => {
    const { git } = revParse({
      [SHORT]: {
        code: null,
        stdout: '',
        stderr: 'git timed out after 10000 ms',
        killed: 'timed-out',
      },
    });
    const reason = refusal(await resolveRewindCommits([['acme/app', SHORT]], sources(git)));
    assert.match(reason, /acme\/app/);
    assert.match(reason, /git timed out after 10000 ms/);
  });

  it('refuses a git that succeeds and prints no sha, rather than recording an empty one', async () => {
    const { git } = revParse({ [SHORT]: { code: 0, stdout: '\n', stderr: '' } });
    const result = await resolveRewindCommits([['acme/app', SHORT]], sources(git));
    assert.match(refusal(result), /acme\/app/);
    assert.equal('commits' in result, false);
  });
});

describe('the first-parent line a rewind of the Barkeeper is checked against', () => {
  const appClone = '/work/acme.app/clone';
  const BASE_REF = 'refs/remotes/origin/main';
  const sourcesOf = (result: GitResult, present = [appClone]) => {
    const { git, calls } = fakeGit(() => result);
    const sources = {
      git,
      cloneOf: (repo: string) => (repo === 'acme/app' ? appClone : undefined),
      exists: (path: string) => present.includes(path),
      baseOf: () => BASE_REF,
    };
    return { calls, sources };
  };
  const listed: GitResult = { code: 0, stdout: `${APP_SHA}\n${LIB_SHA}\n`, stderr: '' };
  const from = full('c0ffee1', '6');

  /** The reason `read` gives instead of a line. */
  const reasonOf = (read: Awaited<ReturnType<typeof firstParentLine>>): string => {
    assert.ok('refused' in read, `not refused: ${JSON.stringify(read)}`);
    return read.refused;
  };

  // The base moved from `from` to NEWER.
  const NEWER = full('ba5e001', '7');
  /** The line up to APP_SHA in a clone that holds `graph`, whose base is at `base`. */
  const readIn = async (graph: Graph, base: string | undefined, start = from) => {
    const { git, calls } = graphGit(
      { [from]: { parents: [] }, [NEWER]: { parents: [from] }, ...graph },
      base === undefined ? {} : { [BASE_REF]: base },
    );
    const { sources } = sourcesOf(listed);
    const line = await firstParentLine('acme/app', start, APP_SHA, { ...sources, git });
    return { line, calls };
  };

  it('reads the commits after one up to another along first parents, in the repository’s clone', async () => {
    const { line, calls } = await readIn(
      { [LIB_SHA]: { parents: [from] }, [APP_SHA]: { parents: [LIB_SHA, NEWER] } },
      NEWER,
    );
    assert.deepStrictEqual(line, [APP_SHA, LIB_SHA]);
    assert.ok(calls.length > 0, 'git read no line');
    for (const { cwd, options } of calls) {
      assert.equal(cwd, appClone);
      assert.equal(options?.timeoutMs, 10_000);
    }
  });

  it('leaves out the base’s commits a rebase put on the line', async () => {
    const { line } = await readIn(
      { [LIB_SHA]: { parents: [NEWER] }, [APP_SHA]: { parents: [LIB_SHA] } },
      NEWER,
    );
    assert.deepStrictEqual(line, [APP_SHA, LIB_SHA]);
  });

  it('is empty when the line to the tip does not pass the start', async () => {
    const start = full('01dc0de', '8');
    const { line } = await readIn(
      { [start]: { parents: [from] }, [APP_SHA]: { parents: [from] } },
      from,
      start,
    );
    assert.deepStrictEqual(line, []);
  });

  it('is empty when the tip is the start: regression test', async () => {
    const { line } = await readIn({ [APP_SHA]: { parents: [from] } }, from, APP_SHA);
    assert.deepStrictEqual(line, []);
  });

  it('keeps the commits a merge brought into the base: regression test', async () => {
    const merged = full('3e53ed0', '9');
    const { line } = await readIn(
      {
        [LIB_SHA]: { parents: [from] },
        [APP_SHA]: { parents: [LIB_SHA] },
        [merged]: { parents: [NEWER, APP_SHA] },
      },
      merged,
    );
    assert.deepStrictEqual(line, [APP_SHA, LIB_SHA]);
  });

  it('refuses when the clone does not hold the base', async () => {
    const { line } = await readIn({ [APP_SHA]: { parents: [from] } }, undefined);
    assert.match(reasonOf(line), /acme\/app/);
  });

  it('refuses a repository whose base the files do not name, without running git', async () => {
    const { sources, calls } = sourcesOf(listed);
    const unnamed = { ...sources, baseOf: () => undefined };
    const reason = reasonOf(await firstParentLine('acme/app', from, APP_SHA, unnamed));
    assert.match(reason, /acme\/app/);
    assert.deepStrictEqual(calls, []);
  });

  it('refuses with git’s reason when git fails', async () => {
    const { sources } = sourcesOf({ code: 128, stdout: '', stderr: 'fatal: bad object\n' });
    const reason = reasonOf(await firstParentLine('acme/app', from, APP_SHA, sources));
    assert.match(reason, /acme\/app/);
    assert.match(reason, /fatal: bad object/);
  });

  it('refuses when git did not finish', async () => {
    const { sources } = sourcesOf({
      code: null,
      stdout: `${APP_SHA}\n`,
      stderr: 'git timed out after 10000 ms',
      killed: 'timed-out',
    });
    const reason = reasonOf(await firstParentLine('acme/app', from, APP_SHA, sources));
    assert.match(reason, /git timed out after 10000 ms/);
  });

  it('refuses a repository with no clone, without running git', async () => {
    const { sources, calls } = sourcesOf(listed);
    const reason = reasonOf(await firstParentLine('acme/docs', from, APP_SHA, sources));
    assert.match(reason, /acme\/docs/);
    assert.deepStrictEqual(calls, []);
  });

  it('refuses a repository whose clone is not there yet, without running git', async () => {
    const { sources, calls } = sourcesOf(listed, []);
    const reason = reasonOf(await firstParentLine('acme/app', from, APP_SHA, sources));
    assert.match(reason, /acme\/app/);
    assert.deepStrictEqual(calls, []);
  });
});
