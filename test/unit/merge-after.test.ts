// `foedrum merge-after`: a pull request waits until another one is merged, and is not ready while
// it waits. Through runCli and runServe on a fake GitHub; no process starts.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createNotifier, type Waiting, waitingIn } from '../../src/cli/notify.ts';
import type { CliContext } from '../../src/cli/run.ts';
import { createCommandLog } from '../../src/engine/command-log.ts';
import { githubClaimHost } from '../../src/github/claims.ts';
import { createGitHubClient } from '../../src/github/client.ts';
import { githubPullRequestReads } from '../../src/github/pull-requests.ts';
import { createGitHubReads } from '../../src/github/reads.ts';
import { githubTargetTracker } from '../../src/github/tracker.ts';
import { BARKEEPER, eventsOf } from '../helpers/barkeeper.ts';
import { repositoryChecks, repositoryConfig } from '../helpers/brewery-config.ts';
import { ghOver } from '../helpers/fake-gh.ts';
import type { FakeApiPull } from '../helpers/fake-github-api.ts';
import { verdictBrewery, webSetup } from '../helpers/review-verdict.ts';
import { t0 } from '../helpers/serve-fixture.ts';

const H2 = '5e6f7a8b'.repeat(5);
const OTHER = 'web#90';
const OTHER_URL = 'https://github.com/acme/web/pull/90';
/** The other pull request as any text may name it. */
const NAMED = /(web#90|web\/pull\/90)(?!\d)/;
/** What a public text says of one it may not name. */
const UNNAMED = '(another pull request|a pull request in a private repository)';
const WAITS_UNNAMED = new RegExp(`(waits? for|merges? after) ${UNNAMED}`, 'i');
const CLOSED_UNNAMED = new RegExp(`${UNNAMED}\\b[^\\n]*closed without (a merge|merging)`, 'i');
const DECISION = /waits? for a decision/i;

describe('a pull request that is to merge after another one', () => {
  const w = verdictBrewery();

  const ok = (result: { exitCode: number; stderr: string }): void =>
    assert.equal(result.exitCode, 0, result.stderr);
  const lines = (): string => w.f.lines.join('\n');
  const urlOf = (at = 0): string => `https://github.com/acme/web/pull/${w.number(at)}`;

  /** What the command reads of GitHub, whichever of the adapters it asks. */
  const github = (): Partial<CliContext> => {
    const client = createGitHubClient({ exec: ghOver(w.f.api.fetch).exec });
    const reads = createGitHubReads(client);
    return {
      claims: () => githubClaimHost(client),
      pullRequests: () => githubPullRequestReads(reads),
      queue: () => ({ tracker: githubTargetTracker(reads), login: async () => 'ann' }),
    };
  };
  const mergeAfter = (args: string[], overrides: Partial<CliContext> = {}) =>
    w.cli(['merge-after', ...args], { ...github(), ...overrides });
  const waitFor = async (other = OTHER, at = 0): Promise<void> => {
    ok(await mergeAfter([w.target(at), other]));
    await w.serve();
  };

  /** A pull request someone else opened, which GitHub lists. */
  const opened = (fields: Partial<FakeApiPull> = {}): FakeApiPull => {
    const pull: FakeApiPull = {
      repo: 'acme/web',
      number: 90,
      author: 'bob',
      head: 'feature/other',
      base: 'main',
      title: 'Another change',
      body: '',
      sha: 'd'.repeat(40),
      ...fields,
    };
    w.f.api.pulls.push(pull);
    return pull;
  };
  const merge = async (number = 90): Promise<void> => {
    w.f.api.merge('acme/web', number, { sha: 'f'.repeat(40), at: t0.toISOString() });
    await w.serve();
  };
  /** Serve brews the pull request and another one is opened beside it. */
  const brewed = async (): Promise<FakeApiPull> => {
    await w.serve();
    return opened();
  };
  /** As `brewed`, the pull request ready with a verdict and green checks. */
  const ready = async (): Promise<FakeApiPull> => {
    const other = await brewed();
    ok(await w.ready());
    await w.serve();
    assert.equal(w.draft(), false, lines());
    return other;
  };

  const status = async (): Promise<string> => {
    const shown = await w.cli(['status'], github());
    ok(shown);
    return shown.stdout;
  };
  const waiting = (): Waiting[] =>
    waitingIn(createCommandLog({ store: w.f.store, recipes: w.f.setup.recipes }).state(), {
      brewery: 'Acme/Brewery',
      hostname: 'github.com',
      recipes: w.f.setup.recipes,
    });
  const toMerge = (): string[] =>
    waiting().flatMap((each) => (each.kind === 'merge' ? [each.url] : []));
  /** The message the notify command gets of what waits now; empty when it gets none. */
  const notified = async (): Promise<string> => {
    let message = '';
    const notifier = createNotifier({
      command: 'tell',
      cwd: w.f.dir.path,
      exec: async (_file, _args, options) => {
        message = options.stdin ?? '';
        return { exitCode: 0, stdout: '', stderr: '', output: '' };
      },
      clock: () => t0,
      zone: 'UTC',
      say: (line) => assert.fail(line),
    });
    for (const each of waiting()) notifier.add(each);
    notifier.pass(undefined, true);
    await notifier.settled();
    return message;
  };
  const laneLabels = (): string[] =>
    w.labels().filter((label) => label.startsWith('foedrum:') && label !== 'foedrum:claimed');
  /** Whether one line of `text` names the other pull request and matches `saying`. */
  const saysOfOther = (text: string, saying: RegExp): boolean =>
    text.split('\n').some((line) => NAMED.test(line) && saying.test(line));
  const waitEvents = (type: string) =>
    eventsOf(w.f.store).filter((event) => (event.type as string) === type);

  it('a pull request that waits for another is not ready with a verdict and green checks', async () => {
    await brewed();
    await waitFor();
    ok(await w.ready());
    await w.serve();

    assert.equal(w.draft(), true, lines());
  });

  it('a pull request that was ready becomes a draft when a wait is set', async () => {
    await ready();

    await waitFor();

    assert.equal(w.draft(), true, lines());
  });

  it('the wait holds until the other is merged, not merely ready', async () => {
    const other = await ready();
    other.draft = false;
    other.checks = { [other.sha ?? '']: { runs: [{ name: 'ci', conclusion: 'success' }] } };
    await waitFor();
    assert.equal(w.draft(), true, lines());

    await merge();

    assert.equal(w.draft(), false, lines());
    assert.ok(toMerge().includes(urlOf()), lines());
  });

  it('the wait holds with barkeeperDecidesReady off', async () => {
    w.f.setup = webSetup(w.f.dir.path, { barkeeperDecidesReady: false });
    w.fields = { barkeeperDecidesReady: false };
    await brewed();
    assert.equal(w.draft(), false, lines());

    await waitFor();
    assert.equal(w.draft(), true, lines());

    await merge();
    assert.equal(w.draft(), false, lines());
  });

  it('the Barkeeper is refused a wait while barkeeperDecidesReady is off', async () => {
    w.f.setup = webSetup(w.f.dir.path, { barkeeperDecidesReady: false });
    w.fields = { barkeeperDecidesReady: false };
    await brewed();
    const count = w.events();

    const asked = await mergeAfter([w.target(), OTHER], { surface: BARKEEPER });

    assert.notEqual(asked.exitCode, 0, asked.stdout);
    assert.match(asked.stderr, /barkeeperDecidesReady/);
    assert.equal(w.events(), count);
  });

  it('the Barkeeper sets a wait with no right of its own', async () => {
    await brewed();

    ok(await mergeAfter([w.target(), OTHER], { surface: BARKEEPER }));

    assert.equal(waitEvents('pull_request.merge_after_set').length, 1);
  });

  it('a new commit leaves the wait in place', async () => {
    const other = await ready();
    await waitFor();
    other.sha = 'c'.repeat(40);
    w.pushByHand(H2);
    await w.serve();
    ok(await w.ready());
    await w.serve();

    assert.equal(w.draft(), true, lines());
    assert.ok(saysOfOther(w.status(), /wait/i), w.status());
  });

  it('a pull request that waits for two is ready only once both are merged', async () => {
    await ready();
    opened({ number: 91, head: 'feature/third' });
    await waitFor('web#91');
    await waitFor();
    for (const awaited of [NAMED, /web\/pull\/91(?!\d)/]) {
      assert.ok(
        w.comments().some((body) => awaited.test(body) && /waits for/.test(body)),
        `${awaited}\n${w.comments().join('\n')}`,
      );
    }

    await merge(91);
    assert.equal(w.draft(), true, lines());

    await merge();
    assert.equal(w.draft(), false, lines());
  });

  it('foedrum status does not name it to merge and says what it waits for', async () => {
    await ready();
    assert.match(await status(), /merge a pull request/);

    await waitFor();

    const shown = await status();
    assert.doesNotMatch(shown, /merge a pull request/);
    assert.match(shown, NAMED);
    assert.match(shown, /wait/i);
  });

  it('the status comment does not name it to merge and says what it waits for', async () => {
    await ready();
    assert.match(w.status(), /is ready to merge/);

    await waitFor();

    assert.doesNotMatch(w.status(), /is ready to merge|merge a pull request/);
    assert.ok(saysOfOther(w.status(), /wait|after/i), w.status());
  });

  it('the lane label of a pull request that waits asks for no merge', async () => {
    await ready();
    assert.deepEqual(laneLabels(), ['foedrum:awaiting-merge']);

    await waitFor();
    assert.deepEqual(laneLabels(), [], `${w.labels()}`);

    ok(await mergeAfter([w.target(), OTHER, '--clear']));
    await w.serve();
    assert.deepEqual(laneLabels(), ['foedrum:awaiting-merge']);
  });

  it('the notify message does not name a pull request that waits', async () => {
    await ready();
    assert.deepEqual(toMerge(), [urlOf()]);

    await waitFor();

    assert.deepEqual(toMerge(), []);
  });

  it('a comment on the pull request says which one it waits for', async () => {
    await brewed();

    await waitFor();

    assert.ok(
      w.comments().some((body) => saysOfOther(body, /wait|after/i)),
      w.comments().join('\n'),
    );
  });

  const closedOther = async (): Promise<FakeApiPull> => {
    const other = await ready();
    await waitFor();
    other.closed = true;
    await w.serve();
    return other;
  };

  it('a pull request whose other was closed without a merge keeps waiting and says so', async () => {
    await closedOther();

    assert.equal(w.draft(), true, lines());
    assert.deepEqual(toMerge(), []);
    assert.ok(saysOfOther(await status(), /closed/i), await status());
    assert.ok(saysOfOther(w.status(), /closed/i), w.status());
    assert.ok(
      w.comments().some((body) => saysOfOther(body, /closed/i)),
      w.comments().join('\n'),
    );
  });

  it('a wait on a closed pull request is named as waiting for a decision', async () => {
    const other = await ready();
    await waitFor();
    assert.doesNotMatch(await status(), DECISION);

    other.closed = true;
    await w.serve();

    assert.ok(saysOfOther(await status(), DECISION), await status());
  });

  it('the status comment of a briefed pull request does not call it ready once the other is closed', async () => {
    const other = await ready();
    assert.match(w.status(), /is ready to merge/);
    await waitFor();

    other.closed = true;
    await w.serve();

    assert.ok(saysOfOther(w.status(), /closed/i), w.status());
    assert.doesNotMatch(w.status(), /is ready to merge/);
  });

  it('foedrum status names a pull request that waits only once, where it says what it waits for', async () => {
    await ready();
    await waitFor();

    const shown = await status();

    assert.equal(shown.split(urlOf()).length - 1, 1, shown);
    assert.match(shown, new RegExp(`${urlOf()} waits for `));
  });

  it('merge-after says whether it set the wait or took it back', async () => {
    await brewed();

    const set = await mergeAfter([w.target(), OTHER]);
    const cleared = await mergeAfter([w.target(), OTHER, '--clear']);

    assert.match(set.stdout, / waits for .*it is not ready until/);
    assert.match(cleared.stdout, / no longer waits for /);
  });

  it('the lane label of a wait on a closed pull request asks for an answer', async () => {
    await closedOther();

    assert.deepEqual(laneLabels(), ['foedrum:awaiting-answer']);
  });

  it('the notify message says that the other was closed and waits for a decision', async () => {
    const other = await ready();
    await waitFor();
    assert.equal(await notified(), '');

    other.closed = true;
    await w.serve();

    const message = await notified();
    assert.match(message, DECISION);
    assert.match(message, /closed without (a merge|merging)/i);
  });

  it('a closed pull request that is opened again and merged ends the wait', async () => {
    const other = await closedOther();
    assert.equal(w.draft(), true, lines());

    other.closed = false;
    await merge();

    assert.equal(w.draft(), false, lines());
  });

  it('a cleared wait makes the pull request ready once its verdict and checks are there', async () => {
    await brewed();
    await waitFor();
    ok(await w.ready());
    await w.serve();
    assert.equal(w.draft(), true, lines());

    ok(await mergeAfter([w.target(), OTHER, '--clear']));
    await w.serve();

    assert.equal(w.draft(), false, lines());
  });

  it('a wait for a pull request that was closed without a merge can be cleared', async () => {
    await closedOther();
    assert.equal(w.draft(), true, lines());

    ok(await mergeAfter([w.target(), OTHER, '--clear']));
    await w.serve();

    assert.equal(w.draft(), false, lines());
  });

  it('a merge of the other leaves a head with no verdict a draft', async () => {
    await ready();
    await waitFor();
    w.pushByHand(H2);
    await w.serve();

    await merge();
    assert.equal(w.draft(), true, lines());

    ok(await w.ready());
    await w.serve();
    assert.equal(w.draft(), false, lines());
  });

  it('a cleared wait leaves a pull request with failed checks a draft', async () => {
    await brewed();
    await waitFor();
    ok(await w.ready());
    w.checks = 'failed';
    await w.serve();

    ok(await mergeAfter([w.target(), OTHER, '--clear']));
    await w.serve();
    assert.equal(w.draft(), true, lines());

    w.checks = 'passed';
    await w.serve();
    assert.equal(w.draft(), false, lines());
  });

  it('--clear takes back only the wait it names', async () => {
    await ready();
    opened({ number: 91, head: 'feature/third' });
    await waitFor('web#91');
    await waitFor();

    ok(await mergeAfter([w.target(), 'web#91', '--clear']));
    await w.serve();

    assert.equal(w.draft(), true, lines());
    assert.ok(saysOfOther(w.status(), /wait|after/i), w.status());
  });

  it('who set a wait and who took it back are recorded', async () => {
    await brewed();
    ok(await mergeAfter([w.target(), OTHER]));
    ok(await mergeAfter([w.target(), OTHER, '--clear'], { user: () => 'bea' }));

    const named = { pullRequest: urlOf(), other: OTHER_URL, via: 'terminal' };
    for (const [type, by] of [
      ['pull_request.merge_after_set', 'ada'],
      ['pull_request.merge_after_cleared', 'bea'],
    ] as const) {
      const [event, ...more] = waitEvents(type);
      assert.deepEqual(more, [], type);
      assert.partialDeepStrictEqual(event, { ...named, by });
    }
  });

  /** Refused, saying `saying`, with nothing recorded. */
  const refuses = async (args: string[], saying: RegExp): Promise<void> => {
    const count = w.events();
    const asked = await mergeAfter(args);
    assert.notEqual(asked.exitCode, 0, asked.stdout);
    assert.match(asked.stderr, saying);
    assert.equal(w.events(), count);
  };

  it('a wait that was never set cannot be cleared', async () => {
    await brewed();
    await refuses([w.target(), OTHER, '--clear'], /does not wait|no wait|not waiting/i);
  });

  it('a wait is refused for a first pull request Foedrum did not open', async () => {
    await brewed();
    opened({ number: 91, head: 'feature/third' });
    await refuses(['web#91', OTHER], /did not open|not opened|no pull request/i);
  });

  it('a wait is refused for a first pull request that ended', async () => {
    await brewed();
    await merge(w.number());
    await refuses([w.target(), OTHER], /merged|ended/i);
  });

  it('a wait for a pull request that is merged already is refused', async () => {
    await brewed();
    await merge();
    await refuses([w.target(), OTHER], /merged/i);
  });

  it('a wait for a closed pull request is refused', async () => {
    const other = await brewed();
    other.closed = true;
    await refuses([w.target(), OTHER], /closed/i);
  });

  it('a wait for a pull request that does not exist is refused', async () => {
    await brewed();
    await refuses([w.target(), 'web#404'], /404|not found|does not exist|no pull request/i);
  });

  it('a wait for a pull request outside the repositories of the Brewery is refused', async () => {
    await brewed();
    opened({ repo: 'acme/elsewhere', number: 3 });
    await refuses([w.target(), 'https://github.com/acme/elsewhere/pull/3'], /repositor|Brewery/);
  });

  it('a wait of a pull request for itself is refused', async () => {
    await brewed();
    await refuses([w.target(), w.target()], /itself|circle|cycle/i);
  });

  it('a wait that closes a circle is refused', async () => {
    w.order(13);
    w.order(14);
    await w.serve();
    assert.equal(w.f.api.pulls.length, 3, lines());
    ok(await mergeAfter([w.target(0), w.target(1)]));
    ok(await mergeAfter([w.target(1), w.target(2)]));
    const count = w.events();

    const asked = await mergeAfter([w.target(2), w.target(0)]);

    assert.notEqual(asked.exitCode, 0, asked.stdout);
    assert.match(asked.stderr, /circle|cycle/i);
    for (const at of [0, 1, 2]) {
      assert.match(asked.stderr, new RegExp(`(web#|web/pull/)${w.number(at)}(?!\\d)`));
    }
    assert.equal(w.events(), count);
  });

  it('a wait the other way round is taken once the first is cleared', async () => {
    w.order(13);
    await w.serve();
    ok(await mergeAfter([w.target(0), w.target(1)]));
    ok(await mergeAfter([w.target(0), w.target(1), '--clear']));

    ok(await mergeAfter([w.target(1), w.target(0)]));
  });

  /** web, and a repository `vault` beside it, which is private, with a pull request. */
  const withVault = async (): Promise<FakeApiPull> => {
    // Brewed while web is the only repository: a Brewery order of a Brewery of two only plans.
    await w.serve();
    const repository = (alias: string) =>
      repositoryConfig({
        alias,
        checks: repositoryChecks({ test: 'npm test' }),
        tools: ['run(npm test*)'],
        ...(alias === 'vault' ? { source: 'managed' as const } : {}),
      });
    const repositories = { 'acme/web': repository('web'), 'acme/vault': repository('vault') };
    w.f.setup = webSetup(w.f.dir.path, { repositories });
    w.fields = { repositories };
    w.visibility('acme/vault', 'private');
    await w.serve();
    return opened({ repo: 'acme/vault', number: 5 });
  };
  const VAULT = /vault(#|\/pull\/)5|acme\/vault/i;
  const publicTexts = (): string => [w.f.api.pulls[0]?.body ?? '', ...w.comments()].join('\n');

  it('a public text does not name a repository it may not name', async () => {
    await withVault();
    w.visibility('acme/brewery', 'public');
    assert.doesNotMatch(publicTexts(), WAITS_UNNAMED);
    assert.doesNotMatch(w.status(), WAITS_UNNAMED);

    await waitFor('vault#5');

    assert.ok(
      w.comments().some((body) => WAITS_UNNAMED.test(body)),
      publicTexts(),
    );
    assert.match(w.status(), WAITS_UNNAMED);
    assert.doesNotMatch(publicTexts(), VAULT);
    assert.doesNotMatch(w.status(), VAULT);
    assert.match(await status(), VAULT);
  });

  it('a public text says that one it may not name was closed, without naming it', async () => {
    const other = await withVault();
    w.visibility('acme/brewery', 'public');
    await waitFor('vault#5');
    assert.doesNotMatch(publicTexts(), CLOSED_UNNAMED);
    assert.doesNotMatch(w.status(), CLOSED_UNNAMED);

    other.closed = true;
    await w.serve();

    assert.ok(
      w.comments().some((body) => CLOSED_UNNAMED.test(body)),
      publicTexts(),
    );
    assert.match(w.status(), CLOSED_UNNAMED);
    assert.doesNotMatch(publicTexts(), VAULT);
    assert.doesNotMatch(w.status(), VAULT);
  });

  it('a status comment in a private repository names the private one it waits for', async () => {
    await withVault();

    await waitFor('vault#5');

    assert.match(w.status(), VAULT);
    assert.doesNotMatch(publicTexts(), VAULT);
  });
});
