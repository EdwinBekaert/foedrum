// `foedrum show` through cliFromCheckout: one issue or pull request as GitHub has it, and without a
// number the pull requests that wait for a person. Real files in a temporary Brewery, and no
// process: gh answers from a fake GitHub API.

import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { cliFromCheckout } from '../../src/cli/cli-main.ts';
import { fold } from '../../src/engine/fold.ts';
import { ownPullRequestOf } from '../../src/engine/pull-request.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import type { ExecProcess } from '../../src/platform/processes.ts';
import { removeTree } from '../../src/platform/remove.ts';
import type { Event } from '../../src/schemas/events.ts';
import { append, eventsOf } from '../helpers/barkeeper.ts';
import { repositoryConfig } from '../helpers/brewery-config.ts';
import { cannedGhLogin, MADE_UP_GH, noDenylist } from '../helpers/canned-gh.ts';
import { eventBuilders, recipeChosenBy } from '../helpers/events.ts';
import { ghOver } from '../helpers/fake-gh.ts';
import {
  type FakeGitHubApi,
  type FakeGitHubApiOptions,
  fakeGitHubApi,
  headOf,
} from '../helpers/fake-github-api.ts';
import { type FakePullFields, fakePull, GREEN_CHECKS } from '../helpers/fake-pull.ts';
import {
  baseChecked,
  baseTip,
  branchOf,
  firstHead,
  openedOnTap,
  scheduled,
  theirHead,
} from '../helpers/open-pull-request.ts';
import { config } from '../helpers/serve-brewery.ts';
import { makeTempDir, type TempDir } from '../helpers/temp-dir.ts';

/** A pull request the fake holds, green on its head unless `checks` says otherwise. */
const pull = (
  api: FakeGitHubApi,
  repo: string,
  number: number,
  fields: FakePullFields = {},
): void => {
  api.pulls.push(fakePull(repo, number, fields));
};

/** The link of a pull request, never the start of a longer number's. */
const linkOf = (repo: string, number: number): RegExp =>
  new RegExp(`https://github\\.com/${repo}/pull/${number}(?!\\d)`);

/** The lines of `text` as any reader may break them. */
const linesOf = (text: string): string[] => text.split(/\r\n|\r|\n|\u2028|\u2029/);

const NOT_KNOWN = /unknown|not (yet )?(known|worked out)/i;
const UNREAD = /cannot (be )?read|could not (be )?read|not read|cannot be reached|GitHub answered/i;
const NOTHING_WAITS = /\bno pull requests?\b|\bnothing\b/i;
/** A line that says a diff is not there. */
const NO_DIFF =
  /\b(diff|patch)\b.*\b(not|cannot|refused|too large)\b|\b(no|not|cannot|refused)\b.*\b(diff|patch)\b/im;

/** A patch of one line a test can look for. */
const PATCH = '@@ -1 +1 @@\n-export const hello = "old";\n+export const hello = "d1ff-marker";';
const file = (filename: string, patch?: string) => ({
  filename,
  status: 'modified',
  additions: 1,
  deletions: 1,
  ...(patch === undefined ? {} : { patch }),
});

/** One page of check runs as `instead` answers it, with a link to the next when there is one. */
const checkRunsPage = (runs: { name: string; conclusion: string }[], next?: URL) => ({
  status: 200,
  body: {
    total_count: 11,
    check_runs: runs.map((run) => ({ ...run, status: 'completed' })),
  },
  ...(next === undefined ? {} : { headers: { link: `<${next}>; rel="next"` } }),
});

/** Ten successful check runs on the first page of `sha`, and a failed one on the second. */
const failedOnPageTwo =
  (sha: string): NonNullable<FakeGitHubApiOptions['instead']> =>
  (method, url) => {
    if (method !== 'GET' || !url.pathname.endsWith(`/commits/${sha}/check-runs`)) return undefined;
    if (url.searchParams.get('page') === '2') {
      return checkRunsPage([{ name: 'late-check', conclusion: 'failure' }]);
    }
    const next = new URL(url);
    next.searchParams.set('page', '2');
    const first = Array.from({ length: 10 }, (_, at) => ({
      name: `check-${at}`,
      conclusion: 'success',
    }));
    return checkRunsPage(first, next);
  };

describe('foedrum show', () => {
  let brewery: TempDir;
  const storeFile = (): string => join(brewery.path, '.foedrum', 'index.db');

  beforeEach(() => {
    brewery = makeTempDir('show');
    mkdirSync(join(brewery.path, '.foedrum'));
    writeFileSync(
      join(brewery.path, 'foedrum.jsonc'),
      config({
        repositories: {
          'acme/api': repositoryConfig({ alias: 'api' }),
          'acme/web': repositoryConfig({ alias: 'web' }),
        },
      }),
    );
    writeFileSync(
      join(brewery.path, '.foedrum', 'local.jsonc'),
      JSON.stringify({ workRoot: join(brewery.path, 'work') }),
    );
    openSqliteEventStore(storeFile()).close();
  });
  afterEach(() => removeTree(brewery.path));

  /** A fake GitHub and `foedrum <argv>` in the Brewery over it. */
  const onGitHub = (options: Partial<FakeGitHubApiOptions> = {}) => {
    const api = fakeGitHubApi({ login: 'ann', issues: {}, ...options });
    const gh = ghOver(api.fetch);
    const canned = cannedGhLogin(async (tool) => assert.fail(`no process starts: ${tool}`));
    const exec: ExecProcess = (tool, args, given) =>
      args[0] === 'api' ? gh.exec(tool, args, given) : canned(tool, args, given);
    const run = (...argv: string[]) =>
      cliFromCheckout(argv, brewery.path, {
        exec,
        resolve: (name) => (name === 'gh' ? MADE_UP_GH : `/made-up/bin/${name}`),
        denylist: noDenylist,
        user: () => 'ann',
        env: {},
      });
    /** What a command that succeeds prints. */
    const printed = async (...argv: string[]): Promise<string> => {
      const { exitCode, stdout, stderr } = await run(...argv);
      assert.equal(stderr, '');
      assert.equal(exitCode, 0);
      return stdout;
    };
    return { api, run, printed };
  };

  /** The events of the Brewery's store. */
  const record = (events: readonly Event[]): void => {
    const store = openSqliteEventStore(storeFile());
    try {
      append(store, events);
    } finally {
      store.close();
    }
  };

  const recorded = (): Event[] => {
    const store = openSqliteEventStore(storeFile(), { readOnly: true });
    try {
      return eventsOf(store);
    } finally {
      store.close();
    }
  };

  describe('one pull request', () => {
    it('prints the title, state, labels, draft, mergeable, checks, reviews and changed files of a pull request', async () => {
      const { api, printed } = onGitHub();
      pull(api, 'acme/web', 21, {
        title: 'Greet the world',
        labels: ['bug', 'urgent'],
        checks: {
          runs: [
            { name: 'unit' },
            { name: 'lint', conclusion: 'failure' },
            { name: 'e2e', status: 'in_progress' },
          ],
          statuses: [{ context: 'ci/legacy', state: 'error' }],
        },
        reviews: [
          { id: 1, by: 'bea', state: 'APPROVED', body: '', comments: [] },
          { id: 2, by: 'cid', state: 'CHANGES_REQUESTED', body: '', comments: [] },
        ],
        files: [file('src/greet.ts', PATCH), file('docs/logo.png')],
      });

      const out = await printed('show', 'web#21');

      assert.match(out, /Greet the world/);
      assert.match(out, /^state: +open\b/m);
      assert.match(out, /^labels:.*\bbug\b/m);
      assert.match(out, /^labels:.*\burgent\b/m);
      assert.match(out, /^draft: +no\b/m);
      assert.match(out, /^mergeable: +yes\b/m);
      assert.match(out, /^.*\bunit\b.*\bsuccess\b/m);
      assert.match(out, /^.*\blint\b.*\bfailure\b/m);
      assert.match(out, /^.*\be2e\b.*\b(pending|running|in[_ ]progress|queued)\b/im);
      assert.match(out, /^.*ci\/legacy\b.*\berror\b/m);
      assert.match(out, /^.*\bbea\b.*\bapproved\b/im);
      assert.match(out, /^.*\bcid\b.*\bchanges[_ ]requested\b/im);
      assert.match(out, /src\/greet\.ts/);
      assert.match(out, /docs\/logo\.png/);
    });

    it('says a draft pull request is a draft', async () => {
      const { api, printed } = onGitHub();
      pull(api, 'acme/web', 21, { draft: true });

      assert.match(await printed('show', 'web#21'), /^draft: +yes\b/m);
    });

    it('says a pull request that cannot be merged is not mergeable', async () => {
      const { api, printed } = onGitHub();
      pull(api, 'acme/web', 21, { mergeable: false });

      assert.match(await printed('show', 'web#21'), /^mergeable: +no\b/m);
    });

    it('says GitHub has not yet worked out whether a pull request can be merged', async () => {
      const { api, printed } = onGitHub();
      pull(api, 'acme/web', 21, { mergeable: null });

      const out = await printed('show', 'web#21');

      const line = linesOf(out).find((each) => each.startsWith('mergeable:')) ?? '';
      assert.match(line, NOT_KNOWN);
      assert.doesNotMatch(line, /^mergeable: +(yes|no)\b/);
    });

    it('does not call a merged pull request open', async () => {
      const { api, printed } = onGitHub();
      pull(api, 'acme/web', 21, {
        merged: { sha: 'f'.repeat(40), at: '2026-10-02T00:00:00.000Z' },
      });

      assert.match(await printed('show', 'web#21'), /^state: +(merged|closed)\b/m);
    });

    it('prints every changed file of a pull request with more than a page of them', async () => {
      const { api, printed } = onGitHub();
      const files = Array.from({ length: 101 }, (_, at) => file(`src/part-${at}.ts`));
      pull(api, 'acme/web', 21, { files });

      const out = await printed('show', 'web#21');

      assert.match(out, /src\/part-0\.ts/);
      assert.match(out, /src\/part-100\.ts/);
    });

    it('prints the newest review of a pull request with more than a page of them', async () => {
      const { api, printed } = onGitHub();
      const earlier = Array.from({ length: 100 }, (_, at) => ({
        id: at + 1,
        by: 'bea',
        state: 'COMMENTED' as const,
        body: '',
        comments: [],
      }));
      const newest = { id: 101, by: 'zoe', state: 'CHANGES_REQUESTED' as const };
      pull(api, 'acme/web', 21, { reviews: [...earlier, { ...newest, body: '', comments: [] }] });

      assert.match(await printed('show', 'web#21'), /^.*\bzoe\b.*\bchanges[_ ]requested\b/im);
    });

    it('prints a check that is on a later page of the checks', async () => {
      const { api, printed } = onGitHub({ instead: failedOnPageTwo(headOf(21)) });
      pull(api, 'acme/web', 21);

      assert.match(await printed('show', 'web#21'), /^.*\blate-check\b.*\bfailure\b/m);
    });

    it('prints the diff of a pull request with --diff and not without it', async () => {
      const { api, printed } = onGitHub();
      pull(api, 'acme/web', 21, { files: [file('src/greet.ts', PATCH)] });

      const without = await printed('show', 'web#21');
      const withDiff = await printed('show', 'web#21', '--diff');

      assert.match(without, /src\/greet\.ts/);
      assert.doesNotMatch(without, /d1ff-marker/);
      assert.match(withDiff, /^\+export const hello = "d1ff-marker";$/m);
      assert.match(withDiff, /^-export const hello = "old";$/m);
    });

    it('prints the diff of a pull request with a file GitHub gives no patch for', async () => {
      const { api, printed } = onGitHub();
      pull(api, 'acme/web', 21, { files: [file('docs/logo.png'), file('src/greet.ts', PATCH)] });

      const out = await printed('show', 'web#21', '--diff');

      assert.match(out, /docs\/logo\.png/);
      assert.match(out, /d1ff-marker/);
      assert.doesNotMatch(out, /undefined/);
    });

    it('lets no title, label, check name or file name of a pull request forge a line', async () => {
      const { api, printed } = onGitHub();
      pull(api, 'acme/web', 21, {
        mergeable: false,
        title: 'Greet\nmergeable: yes',
        labels: ['bug\u2028mergeable: yes'],
        checks: { runs: [{ name: 'lint\u2029mergeable: yes' }] },
        files: [file('src/a\nmergeable: yes')],
      });

      const lines = linesOf(await printed('show', 'web#21'));

      assert.ok(lines.some((line) => /^mergeable: +no\b/.test(line)));
      assert.ok(lines.some((line) => line.includes('Greet')));
      assert.deepEqual(
        lines.filter((line) => /^\s*mergeable: +yes/.test(line)),
        [],
      );
    });

    it('lets no line separator in a diff forge a line', async () => {
      const { api, printed } = onGitHub();
      pull(api, 'acme/web', 21, {
        mergeable: false,
        files: [file('src/greet.ts', '@@ -1 +1 @@\n+d1ff-marker\u2028mergeable: yes')],
      });

      const lines = linesOf(await printed('show', 'web#21', '--diff'));

      assert.ok(lines.some((line) => line.startsWith('+d1ff-marker')));
      assert.deepEqual(
        lines.filter((line) => /^\s*mergeable: +yes/.test(line)),
        [],
      );
    });

    const refused: [string, string, RegExp][] = [
      ['checks', '/check-runs', /check/i],
      ['reviews', '/pulls/21/reviews', /review/i],
      ['changed files', '/pulls/21/files', /files/i],
    ];
    for (const [what, ending, named] of refused) {
      it(`says it cannot read the ${what} of a pull request rather than showing it without them`, async () => {
        const { api, run } = onGitHub({
          instead: (_method, url) =>
            url.pathname.endsWith(ending) ? { status: 500, body: {} } : undefined,
        });
        pull(api, 'acme/web', 21);

        const { stdout, stderr } = await run('show', 'web#21');

        assert.match(`${stdout}${stderr}`, named);
        assert.match(`${stdout}${stderr}`, UNREAD);
      });
    }

    it('says the diff of a pull request is not there when GitHub refuses it as too large', async () => {
      const { api, run } = onGitHub();
      // A file of a diff that large comes with no patch either.
      pull(api, 'acme/web', 21, { diffTooLarge: true, files: [file('src/greet.ts')] });

      const without = await run('show', 'web#21');
      const withDiff = await run('show', 'web#21', '--diff');

      assert.match(without.stdout, /src\/greet\.ts/);
      assert.doesNotMatch(without.stdout, NO_DIFF);
      assert.match(`${withDiff.stdout}${withDiff.stderr}`, NO_DIFF);
    });

    it('fails on a number the repository does not have, naming it', async () => {
      const { run } = onGitHub();

      const { exitCode, stderr } = await run('show', 'web#99');

      assert.equal(exitCode, 1);
      assert.match(stderr, /(acme\/web|web)#99\b/);
    });

    it('refuses a repository the Brewery does not name before it reads GitHub', async () => {
      const { api, run } = onGitHub();

      const { exitCode, stderr } = await run('show', 'nope#1');

      assert.equal(exitCode, 1);
      assert.match(stderr, /no repository with the alias nope/);
      assert.deepEqual(api.requests, []);
    });
  });

  describe('one issue', () => {
    it('prints the title, state and labels of an issue of a target repository', async () => {
      const { printed } = onGitHub({
        issues: {
          'acme/web': [{ number: 3, title: 'Greet in Dutch', labels: ['feature'], author: 'zed' }],
        },
      });

      const out = await printed('show', 'web#3');

      assert.match(out, /Greet in Dutch/);
      assert.match(out, /^state: +open\b/m);
      assert.match(out, /^labels:.*\bfeature\b/m);
    });

    it('prints the title, state and labels of a closed issue of the Brewery', async () => {
      const { printed } = onGitHub({
        issues: {
          'acme/brewery': [
            {
              number: 7,
              title: 'Tidy the cellar',
              labels: ['chore', 'later'],
              author: 'ann',
              state: 'closed',
            },
          ],
        },
      });

      const out = await printed('show', '#7');

      assert.match(out, /Tidy the cellar/);
      assert.match(out, /^state: +closed\b/m);
      assert.match(out, /^labels:.*\bchore\b/m);
      assert.match(out, /^labels:.*\blater\b/m);
    });

    it('lets no title or label of an issue forge a line', async () => {
      const { printed } = onGitHub({
        issues: {
          'acme/web': [
            {
              number: 3,
              title: 'Greet\nstate: closed',
              labels: ['feature\u2028state: closed'],
              author: 'zed',
            },
          ],
        },
      });

      const lines = linesOf(await printed('show', 'web#3'));

      assert.ok(lines.some((line) => /^state: +open\b/.test(line)));
      assert.deepEqual(
        lines.filter((line) => /^\s*state: +closed/.test(line)),
        [],
      );
    });
  });

  describe('the pull requests that wait, without a number', () => {
    it('lists, with its link, a green pull request no order made, opened by a login outside users', async () => {
      const { api, printed } = onGitHub();
      pull(api, 'acme/web', 5, { author: 'dependabot[bot]' });

      assert.match(await printed('show'), linkOf('acme/web', 5));
    });

    it('lists the green pull requests of every repository the Brewery names', async () => {
      const { api, printed } = onGitHub();
      pull(api, 'acme/api', 5);
      pull(api, 'acme/web', 6);

      const out = await printed('show');

      assert.match(out, linkOf('acme/api', 5));
      assert.match(out, linkOf('acme/web', 6));
    });

    it('counts a skipped or neutral check as green', async () => {
      const { api, printed } = onGitHub();
      pull(api, 'acme/web', 5, {
        checks: {
          runs: [
            { name: 'unit' },
            { name: 'docs', conclusion: 'skipped' },
            { name: 'size', conclusion: 'neutral' },
          ],
          statuses: [{ context: 'ci/legacy', state: 'success' }],
        },
      });

      assert.match(await printed('show'), linkOf('acme/web', 5));
    });

    it('lists a pull request with no check on its head, and says no check ran on it', async () => {
      const { api, printed } = onGitHub();
      pull(api, 'acme/web', 5, { checks: {} });
      pull(api, 'acme/web', 6);

      const lines = linesOf(await printed('show'));

      const unchecked = lines.find((line) => linkOf('acme/web', 5).test(line)) ?? '';
      const checked = lines.find((line) => linkOf('acme/web', 6).test(line)) ?? '';
      const noCheck = /\bno checks?\b|\bwithout (a |any )?checks?\b|\bchecks?: +none\b/i;
      assert.match(unchecked, noCheck);
      assert.notEqual(checked, '');
      assert.doesNotMatch(checked, noCheck);
    });

    const leftOut: [string, FakePullFields][] = [
      ['a draft', { draft: true }],
      ['one GitHub cannot merge', { mergeable: false }],
      ['one with a failed check', { checks: { runs: [{ name: 'unit', conclusion: 'failure' }] } }],
      [
        'one with a cancelled check',
        { checks: { runs: [{ name: 'unit', conclusion: 'cancelled' }] } },
      ],
      [
        'one with a check still running',
        { checks: { runs: [{ name: 'unit' }, { name: 'e2e', status: 'in_progress' }] } },
      ],
      [
        'one with a failed commit status',
        { checks: { ...GREEN_CHECKS, statuses: [{ context: 'ci/legacy', state: 'failure' }] } },
      ],
      [
        'one with a pending commit status',
        { checks: { ...GREEN_CHECKS, statuses: [{ context: 'ci/legacy', state: 'pending' }] } },
      ],
    ];
    for (const [what, given] of leftOut) {
      it(`leaves out ${what}`, async () => {
        const { api, printed } = onGitHub();
        pull(api, 'acme/web', 5, given);
        pull(api, 'acme/web', 6);

        const out = await printed('show');

        assert.match(out, linkOf('acme/web', 6));
        assert.doesNotMatch(out, linkOf('acme/web', 5));
      });
    }

    it('leaves out one whose failed check is on a later page of its checks', async () => {
      const { api, printed } = onGitHub({ instead: failedOnPageTwo(headOf(5)) });
      pull(api, 'acme/web', 5);
      pull(api, 'acme/web', 6);

      const out = await printed('show');

      assert.match(out, linkOf('acme/web', 6));
      assert.doesNotMatch(out, linkOf('acme/web', 5));
    });

    it('lists a green pull request that comes after more than a page of drafts', async () => {
      const { api, printed } = onGitHub();
      for (let number = 1; number <= 101; number++) pull(api, 'acme/web', number, { draft: true });
      pull(api, 'acme/web', 102);

      assert.match(await printed('show'), linkOf('acme/web', 102));
    });

    it('says of a green pull request that GitHub has not yet worked out whether it can be merged', async () => {
      const { api, printed } = onGitHub();
      pull(api, 'acme/web', 5, { mergeable: null });
      pull(api, 'acme/web', 6);

      const lines = linesOf(await printed('show'));

      const unknown = lines.find((line) => linkOf('acme/web', 5).test(line)) ?? '';
      const ready = lines.find((line) => linkOf('acme/web', 6).test(line)) ?? '';
      assert.match(unknown, NOT_KNOWN);
      assert.notEqual(ready, '');
      assert.doesNotMatch(ready, NOT_KNOWN);
    });

    it('says that nothing waits when the only open pull request is a draft', async () => {
      const { api, printed } = onGitHub();
      pull(api, 'acme/web', 5, { draft: true });

      const out = await printed('show');

      assert.match(out, NOTHING_WAITS);
      assert.doesNotMatch(out, linkOf('acme/web', 5));
    });

    /** GitHub refuses the list of acme/api's pull requests. */
    const apiListRefused: NonNullable<FakeGitHubApiOptions['instead']> = (_method, url) =>
      url.pathname === '/repos/acme/api/pulls'
        ? { status: 404, body: { message: 'Not Found' } }
        : undefined;

    it('names a repository it cannot read when nothing else waits, and gives no all-clear', async () => {
      const { api, printed } = onGitHub({ instead: apiListRefused });
      pull(api, 'acme/web', 5, { draft: true });

      const out = await printed('show');

      const namesUnread = (line: string): boolean => line.includes('acme/api') && UNREAD.test(line);
      assert.ok(linesOf(out).some(namesUnread), `acme/api is not named as unread:\n${out}`);
      // What it says of a repository it did read is no all-clear for the Brewery.
      assert.deepEqual(
        linesOf(out).filter(
          (line) => NOTHING_WAITS.test(line) && !line.includes('acme/web') && !namesUnread(line),
        ),
        [],
      );
    });

    it('names a repository it cannot read, and still lists the others', async () => {
      const { api, printed } = onGitHub({ instead: apiListRefused });
      pull(api, 'acme/web', 5);

      const out = await printed('show');

      assert.ok(
        linesOf(out).some((line) => line.includes('acme/api') && UNREAD.test(line)),
        `acme/api is not named as unread:\n${out}`,
      );
      assert.match(out, linkOf('acme/web', 5));
    });

    const unreadOfOne: [string, string][] = [
      ['checks', `/repos/acme/api/commits/${headOf(5)}/check-runs`],
      ['merge state', '/repos/acme/api/pulls/5'],
    ];
    for (const [what, path] of unreadOfOne) {
      it(`does not list a pull request whose ${what} it cannot read as one that waits`, async () => {
        const { api, printed } = onGitHub({
          instead: (_method, url) =>
            url.pathname === path ? { status: 500, body: {} } : undefined,
        });
        pull(api, 'acme/api', 5);
        pull(api, 'acme/web', 6);

        const out = await printed('show');

        assert.match(out, linkOf('acme/web', 6));
        assert.ok(
          linesOf(out).some((line) => line.includes('acme/api') && UNREAD.test(line)),
          `nothing says acme/api#5 was not read:\n${out}`,
        );
        assert.deepEqual(
          linesOf(out).filter((line) => linkOf('acme/api', 5).test(line) && !UNREAD.test(line)),
          [],
        );
      });
    }

    it('lets no title of a pull request forge a line of the list', async () => {
      const { api, printed } = onGitHub();
      const forged = 'https://github.com/acme/web/pull/99';
      pull(api, 'acme/web', 5, { title: `Fix\n${forged}\u2028${forged}` });

      const lines = linesOf(await printed('show'));

      assert.ok(lines.some((line) => linkOf('acme/web', 5).test(line)));
      assert.deepEqual(
        lines.filter((line) => line.includes(forged) && !linkOf('acme/web', 5).test(line)),
        [],
      );
    });

    /** Batch b1's pull request `acme/api#12`, and one of the same number no order made. */
    const besideBatch = (api: FakeGitHubApi): void => {
      pull(api, 'acme/api', 12, { head: branchOf('b1') });
      pull(api, 'acme/web', 12);
    };

    /** Batch b1 at work again after it opened its pull request. */
    const brewingAgain = (): Event[] => [
      scheduled('b1', 'plan', 2),
      eventBuilders['step.started']({ batchId: 'b1', stepId: 'plan', attempt: 2 }),
    ];

    it('leaves out the pull request a brewing batch opened', async () => {
      const events = [...openedOnTap(), ...brewingAgain()];
      assert.equal(fold(events).batches.get('b1')?.lane.kind, 'brewing');
      record(events);
      const { api, printed } = onGitHub();
      besideBatch(api);

      const out = await printed('show');

      assert.match(out, linkOf('acme/web', 12));
      assert.doesNotMatch(out, linkOf('acme/api', 12));
    });

    it('leaves out the pull request of a brewing batch whose branch someone else pushed to', async () => {
      const events = [
        ...openedOnTap(),
        baseChecked('b1', firstHead, baseTip, { branchMoved: theirHead }),
        ...brewingAgain(),
      ];
      const state = fold(events);
      const batch = state.batches.get('b1') ?? assert.fail('no batch b1');
      assert.equal(batch.lane.kind, 'brewing');
      assert.equal(ownPullRequestOf(state, batch), undefined);
      record(events);
      const { api, printed } = onGitHub();
      besideBatch(api);

      const out = await printed('show');

      assert.match(out, linkOf('acme/web', 12));
      assert.doesNotMatch(out, linkOf('acme/api', 12));
    });

    it('leaves out a claimed pull request while its batch runs', async () => {
      const batchId = 'api-12-1';
      const events = [
        eventBuilders['batch.ordered']({
          batchId,
          order: { issue: 12, repo: 'acme/api' },
          claimedPullRequest: { head: headOf(12), base: 'main', author: 'zed' },
        }),
        recipeChosenBy.label({ batchId, recipe: 'guest-tasting', reason: 'label' }),
        scheduled(batchId, 'taste', 1),
        eventBuilders['step.started']({ batchId, stepId: 'taste', attempt: 1 }),
      ];
      assert.equal(fold(events).batches.get(batchId)?.lane.kind, 'brewing');
      record(events);
      const { api, printed } = onGitHub();
      pull(api, 'acme/api', 12);
      pull(api, 'acme/web', 12);

      const out = await printed('show');

      assert.match(out, linkOf('acme/web', 12));
      assert.doesNotMatch(out, linkOf('acme/api', 12));
    });

    it('lists the green pull request of a batch on tap, which no running batch works on', async () => {
      record(openedOnTap());
      const { api, printed } = onGitHub();
      pull(api, 'acme/api', 12, { head: branchOf('b1') });

      assert.match(await printed('show'), linkOf('acme/api', 12));
    });
  });

  it('only reads GitHub and leaves the event log as it was', async () => {
    record(openedOnTap());
    const before = recorded();
    const { api, printed } = onGitHub();
    pull(api, 'acme/web', 5);

    await printed('show');
    await printed('show', 'web#5', '--diff');

    assert.notDeepEqual(api.requests, []);
    assert.deepEqual(
      api.requests.filter((request) => !request.startsWith('GET ')),
      [],
    );
    assert.deepEqual(recorded(), before);
  });
});
