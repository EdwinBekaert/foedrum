// Which failures say GitHub could not be reached, how the mark words one, how long a batch waits
// between tries, and a worktree whose commit cannot be fetched for that reason. Fakes only.
// Design: docs/design/engine/drivers.md.

import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { createNetworkWaits, firstWaitMs, longestWaitMs } from '../../src/engine/network-waits.ts';
import { cannotReachGitHub, whyUnreachable } from '../../src/github/unreachable.ts';
import { openAttemptWorktrees } from '../../src/workspace/attempt-worktrees-git.ts';
import { gitEnv, gitFailure } from '../../src/workspace/git.ts';
import {
  attempt,
  BASE,
  catFileAnswer,
  failed,
  fakeGit,
  ok,
  porcelain,
  suiteFolders,
} from '../helpers/attempt-worktrees.ts';

const gh = (said: string): string => `gh could not ask GitHub for GET /repos/acme/app: ${said}`;
const fetch = (said: string): string => `git fetch failed: ${said}`;
const https = (why: string): string =>
  fetch(`fatal: unable to access 'https://github.com/acme/app/': ${why}`);
const ssh = (why: string): string => fetch(`ssh: ${why}`);
const port = (why: string): string => ssh(`connect to host github.com port 22: ${why}`);

describe('cannotReachGitHub (#2131)', () => {
  const unreached: readonly string[] = [
    gh('error connecting to api.github.com'),
    gh('Get "https://api.github.com/x": dial tcp 140.82.112.6:443: connect: refused'),
    gh('Get "https://api.github.com/x": dial udp 127.0.0.53:53: connect: refused'),
    gh('Get "https://api.github.com/x": read tcp 10.0.0.2: i/o timeout'),
    gh('Get "https://api.github.com/x": net/http: TLS handshake timeout'),
    gh('Get "https://api.github.com/x": context deadline exceeded'),
    gh('read: connection reset by peer'),
    gh('Get "https://api.github.com/x": EOF'),
    gh('Post "https://api.github.com/graphql": unexpected EOF'),
    'GitHub did not answer within 30000 ms',
    'GitHub answered 502 to GET /repos/acme/app',
    https('Could not resolve host: github.com'),
    https('Failed to connect to github.com port 443: Connection refused'),
    https("Couldn't connect to server"),
    https('Resolving timed out after 5000 milliseconds'),
    https('SSL connection timeout'),
    https('OpenSSL SSL_read: Connection reset by peer'),
    https('Recv failure: Operation was reset'),
    https('Empty reply from server'),
    https('OpenSSL SSL_connect: SSL_ERROR_SYSCALL in connection to github.com:443'),
    https('The requested URL returned error: 503'),
    fetch('error: RPC failed; HTTP 502 curl 22'),
    // git's words for a connection that failed once the transfer had begun.
    fetch(
      'error: RPC failed; curl 28 Operation too slow. Less than 1000 bytes/sec transferred the last 10 seconds',
    ),
    fetch('error: RPC failed; curl 56 Recv failure: Connection reset by peer'),
    fetch('remote: Internal Server Error'),
    ssh('Could not resolve hostname github.com: Name or service not known'),
    port('Connection timed out'),
    port('Connection refused'),
    port('Network is unreachable'),
    port('No route to host'),
    port('Operation timed out'),
    fetch('git timed out after 300000 ms'),
    https('Could not resolve host: github.com').replace('git fetch', 'git ls-remote'),
    // How Windows words a connection that was cut, to gh and to git.
    gh(
      'Get "https://api.github.com/x": read tcp 10.0.0.2:50000->140.82.112.6:443: wsarecv: An existing connection was forcibly closed by the remote host.',
    ),
    gh(
      'Post "https://api.github.com/graphql": write tcp 10.0.0.2:50000->140.82.112.6:443: wsasend: An established connection was aborted by the software in your host machine.',
    ),
    https('OpenSSL SSL_read: Connection was reset, errno 10054'),
  ];
  for (const reason of unreached) {
    it(`counts: ${reason}`, () => {
      assert.equal(cannotReachGitHub(reason), true);
    });
  }

  const reached: readonly string[] = [
    gh('To get started with GitHub CLI, please run:  gh auth login'),
    gh('HTTP 404: Not Found'),
    'claude could not start: error connecting to api.anthropic.com',
    'claude did not answer within 30000 ms',
    'GitHub answered 403 to GET /repos/acme/app',
    'GitHub answered 404 to GET /repos/acme/app',
    https('The requested URL returned error: 403'),
    fetch("fatal: could not read Username for 'https://github.com': terminal prompts disabled"),
    fetch('error: RPC failed; HTTP 403 curl 22'),
    // A failure of this machine during the transfer says nothing of GitHub.
    fetch('error: RPC failed; curl 23 Failure writing output to destination'),
    port('Permission denied'),
    fetch('git@github.com: Permission denied (publickey).'),
    // A local git command, and a push, are no fetch of an attempt's start.
    'git worktree add failed: git timed out after 300000 ms',
    "git push failed: fatal: unable to access 'https://github.com/a/b/': Could not resolve host: x",
  ];
  for (const reason of reached) {
    it(`does not count: ${reason}`, () => {
      assert.equal(cannotReachGitHub(reason), false);
    });
  }
});

describe('whyUnreachable (#2131)', () => {
  const lead = 'the attempt could not get its worktree: ';

  it('starts at why git over https did not reach GitHub', () => {
    assert.equal(
      whyUnreachable(lead + https('Could not resolve host: github.com')),
      'GitHub cannot be reached: Could not resolve host: github.com',
    );
  });

  it('starts at why gh did not reach GitHub', () => {
    assert.equal(
      whyUnreachable(lead + gh('error connecting to api.github.com')),
      'GitHub cannot be reached: error connecting to api.github.com',
    );
  });

  it('starts at what follows a failed fetch that names no URL', () => {
    assert.equal(
      whyUnreachable(lead + fetch('git timed out after 300000 ms')),
      'GitHub cannot be reached: git timed out after 300000 ms',
    );
  });

  it('keeps a reason that has nothing before why as it is', () => {
    assert.equal(
      whyUnreachable('GitHub did not answer within 30000 ms'),
      'GitHub cannot be reached: GitHub did not answer within 30000 ms',
    );
  });
});

describe('createNetworkWaits (#2131)', () => {
  const at = (ms: number): Date => new Date(ms);

  it('waits 30 seconds first and at most 10 minutes', () => {
    assert.equal(firstWaitMs, 30_000);
    assert.equal(longestWaitMs, 600_000);
  });

  it('doubles each wait up to the longest, and starts short again once one is over', () => {
    const waits = createNetworkWaits();
    let now = 0;
    const waited = [1, 2, 3, 4, 5, 6, 7].map(() => {
      waits.failed('b1', 'down', at(now));
      const delay = waits.delayMs('b1', at(now));
      now += delay;
      return delay / 1000;
    });
    assert.deepStrictEqual(waited, [30, 60, 120, 240, 480, 600, 600]);
    waits.over('b1');
    assert.equal(waits.delayMs('b1', at(now)), 0);
    waits.failed('b1', 'down', at(now));
    assert.equal(waits.delayMs('b1', at(now)), 30_000);
  });

  it('counts a failure during a wait as part of the same try', () => {
    const waits = createNetworkWaits();
    waits.failed('b1', 'first', at(0));
    waits.failed('b1', 'beside it', at(1000));
    assert.equal(waits.delayMs('b1', at(1000)), 29_000);
    assert.deepStrictEqual(
      waits.all().map(([batchId, { reason }]) => [batchId, reason]),
      [['b1', 'first']],
    );
  });

  it('knows the tries made since the latest failure, of a batch that waits alone', () => {
    const waits = createNetworkWaits();
    waits.tried('b2', 'implement#2');
    assert.equal(waits.isTry('b2', 'implement#2'), false);
    waits.failed('b1', 'down', at(0));
    waits.tried('b1', 'implement#2');
    assert.equal(waits.isTry('b1', 'implement#2'), true);
    waits.failed('b1', 'down', at(30_000));
    assert.equal(waits.isTry('b1', 'implement#2'), false);
  });
});

// What git writes when a command in a partial clone cannot fetch a file the clone lacks.
const lazyFetch = (...why: string[]): string =>
  [
    "Preparing worktree (new branch 'foedrum/12-1/implement/1')",
    ...why,
    `fatal: could not fetch ${BASE} from promisor remote`,
    '',
  ].join('\n');
const noHostForGit =
  "fatal: unable to access 'https://github.com/acme/app/': Could not resolve host: github.com";

describe('a git command that cannot fetch a file a partial clone lacks (#2131)', () => {
  const why = (stderr: string): string => gitFailure({ code: 128, stderr });

  for (const said of [noHostForGit, 'ssh: Could not resolve hostname github.com: unknown']) {
    it(`says the fetch failed: ${said}`, () => {
      assert.equal(why(lazyFetch(said)), `git fetch failed: ${said}`);
    });
  }

  it('keeps the first line when GitHub refused that fetch', () => {
    const refused =
      "fatal: unable to access 'https://github.com/acme/app/': The requested URL returned error: 403";
    assert.equal(
      why(lazyFetch(refused)),
      "Preparing worktree (new branch 'foedrum/12-1/implement/1')",
    );
  });

  it('keeps the first line of a failure that names no such fetch', () => {
    assert.equal(why(`To github.com:acme/app\n${noHostForGit}\n`), 'To github.com:acme/app');
  });

  it('counts it when a worktree is added at a commit the clone already has', async () => {
    const dir = suiteFolders('unreachable-lazy')();
    const clone = join(dir, 'clone');
    mkdirSync(join(clone, '.git', 'worktrees'), { recursive: true });
    const { git } = fakeGit((_cwd, args) => {
      if (args[0] === 'cat-file') return catFileAnswer(args, true);
      if (args[0] === 'rev-parse') return failed('');
      if (args[0] === 'worktree' && args[1] === 'list') return ok(porcelain([{ path: clone }]));
      if (args[0] === 'worktree' && args[1] === 'add') return failed(lazyFetch(noHostForGit));
      return undefined;
    });
    const manager = openAttemptWorktrees({
      git,
      workRoot: join(dir, 'work'),
      repo: 'acme/app',
      clone,
      own: {
        url: 'https://github.com/acme/app.git',
        root: join(dir, 'work', 'git'),
        id: () => 'f1',
      },
    });

    await assert.rejects(manager.fromCommit(attempt, BASE), (error: Error) => {
      assert.equal(error.message, `git worktree add failed: git fetch failed: ${noHostForGit}`);
      return cannotReachGitHub(error.message);
    });
  });
});

// The forms are git's English words, and git writes them in the machine's language otherwise.
describe('the language git answers in (#2131)', () => {
  it('is English whatever language the machine asks for, with its locale left as it is', () => {
    const env = gitEnv({ LANG: 'de_DE.UTF-8', LANGUAGE: 'de' });

    assert.equal(env.LANGUAGE, 'en');
    assert.equal(env.LANG, 'de_DE.UTF-8');
    assert.equal(env.LC_ALL, undefined);
  });
});

describe('fromCommit when the fetch of the commit cannot reach GitHub (#2131)', () => {
  const nextFolder = suiteFolders('unreachable-worktrees');

  it('throws what git said, and does not answer that the commit is gone', async () => {
    const dir = nextFolder();
    const clone = join(dir, 'clone');
    mkdirSync(join(clone, '.git', 'worktrees'), { recursive: true });
    const said =
      "fatal: unable to access 'https://github.com/acme/app/': Could not resolve host: x";
    const { git } = fakeGit((_cwd, args) => {
      if (args[0] === 'fetch') return failed(`${said}\n`);
      if (args[0] === 'cat-file') return catFileAnswer(args, false);
      if (args[0] === 'rev-parse') return failed('');
      if (args[0] === 'worktree' && args[1] === 'list') return ok(porcelain([{ path: clone }]));
      return undefined;
    });
    const manager = openAttemptWorktrees({
      git,
      workRoot: join(dir, 'work'),
      repo: 'acme/app',
      clone,
      own: {
        url: 'https://github.com/acme/app.git',
        root: join(dir, 'work', 'git'),
        id: () => 'f1',
      },
    });

    await assert.rejects(manager.fromCommit(attempt, BASE), {
      message: `git fetch failed: ${said}`,
    });
  });
});
