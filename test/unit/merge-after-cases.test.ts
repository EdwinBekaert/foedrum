// The cases of `foedrum merge-after` beside its specification: what a text says of a pull request
// in another repository, what is held while it waits, and the refusals and reads the specification
// does not reach. Through runCli and runServe on a fake GitHub, and the pure parts directly; no
// process starts.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { waitingIn } from '../../src/cli/notify.ts';
import type { CliContext } from '../../src/cli/run.ts';
import { commandLines } from '../../src/cli/serve-lines.ts';
import { commentId } from '../../src/engine/claim-effects.ts';
import { createCommandLog } from '../../src/engine/command-log.ts';
import { effectKey } from '../../src/engine/effect-key.ts';
import { fold } from '../../src/engine/fold.ts';
import { mergeAfterEffects, recordAwaited, waitPath } from '../../src/engine/merge-after.ts';
import { mergeWaits } from '../../src/engine/merge-wait.ts';
import { readyForReviewEffects } from '../../src/engine/ready-for-review.ts';
import { statusEffects } from '../../src/engine/status-comment.ts';
import { githubClaimHost } from '../../src/github/claims.ts';
import { createGitHubClient } from '../../src/github/client.ts';
import { githubPullRequestReads } from '../../src/github/pull-requests.ts';
import { createGitHubReads } from '../../src/github/reads.ts';
import { githubTargetTracker } from '../../src/github/tracker.ts';
import type { Event } from '../../src/schemas/events.ts';
import { eventsOf } from '../helpers/barkeeper.ts';
import { repositoryChecks, repositoryConfig } from '../helpers/brewery-config.ts';
import { eventBuilders, mergeAfterClearedEvent, mergeAfterSetEvent } from '../helpers/events.ts';
import { ghOver } from '../helpers/fake-gh.ts';
import type { FakeApiPull } from '../helpers/fake-github-api.ts';
import { fakeRecipe, fakeRecipes } from '../helpers/fake-recipes.ts';
import { fixPullRequest, openedOnTap } from '../helpers/open-pull-request.ts';
import { verdictBrewery, webSetup } from '../helpers/review-verdict.ts';
import { t0 } from '../helpers/serve-fixture.ts';

/** What a text says of a pull request it may not name. */
const UNNAMED = 'a pull request in a private repository';
const VAULT = /vault(#|\/pull\/)5|acme\/vault/i;
const OTHER_URL = 'https://github.com/acme/web/pull/90';

const ok = (result: { exitCode: number; stderr: string }): void =>
  assert.equal(result.exitCode, 0, result.stderr);

/** `w` with what `merge-after` reads of GitHub. */
const commandsOf = (w: ReturnType<typeof verdictBrewery>) => {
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
  return { github, mergeAfter };
};

describe('a wait for a pull request of another repository', () => {
  const w = verdictBrewery();
  const { github, mergeAfter } = commandsOf(w);

  /** The web pull request brewed, then a private repository `vault` with a pull request. */
  const withVault = async (): Promise<FakeApiPull> => {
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
    const other: FakeApiPull = {
      repo: 'acme/vault',
      number: 5,
      author: 'bob',
      head: 'feature/other',
      base: 'main',
      title: 'Another change',
      body: '',
      sha: 'd'.repeat(40),
    };
    w.f.api.pulls.push(other);
    return other;
  };
  const waitForVault = async (): Promise<void> => {
    ok(await mergeAfter([w.target(), 'vault#5']));
    await w.serve();
  };
  const publicTexts = (): string => [w.f.api.pulls[0]?.body ?? '', ...w.comments()].join('\n');

  it('no public text names the private repository, while it waits and once it is closed', async () => {
    const other = await withVault();
    w.visibility('acme/brewery', 'public');

    await waitForVault();

    assert.ok(publicTexts().includes(`waits for ${UNNAMED} to merge`), publicTexts());
    assert.ok(w.status().includes(`waits for ${UNNAMED} to merge`), w.status());
    assert.doesNotMatch(publicTexts(), VAULT);
    assert.doesNotMatch(w.status(), VAULT);
    const shown = await w.cli(['status'], github());
    assert.match(shown.stdout, VAULT);

    other.closed = true;
    await w.serve();

    const closed = `waits for ${UNNAMED}, which was closed without a merge`;
    assert.ok(
      w.comments().some((body) => body.includes(closed)),
      publicTexts(),
    );
    assert.ok(w.status().includes(closed), w.status());
    assert.doesNotMatch(publicTexts(), VAULT);
    assert.doesNotMatch(w.status(), VAULT);
  });

  it('a wait for a repository that left the Brewery can still be taken back', async () => {
    await withVault();
    await waitForVault();
    w.fields = {};
    const other = 'https://github.com/acme/vault/pull/5';

    ok(await mergeAfter([w.target(), other, '--clear']));

    const cleared = eventsOf(w.f.store).flatMap((event) =>
      event.type === 'pull_request.merge_after_cleared' ? [event.other] : [],
    );
    assert.deepEqual(cleared, [other]);
  });
});

describe('a wait, beside its specification', () => {
  const w = verdictBrewery();
  const { github, mergeAfter } = commandsOf(w);

  const lines = (): string => w.f.lines.join('\n');
  const urlOf = (): string => `https://github.com/acme/web/pull/${w.number()}`;
  /** The brewed pull request, with one someone else opened beside it. */
  const brewed = async (): Promise<FakeApiPull> => {
    await w.serve();
    const other: FakeApiPull = {
      repo: 'acme/web',
      number: 90,
      author: 'bob',
      head: 'feature/other',
      base: 'main',
      title: 'Another change',
      body: '',
      sha: 'd'.repeat(40),
    };
    w.f.api.pulls.push(other);
    return other;
  };
  const waitFor = async (): Promise<void> => {
    ok(await mergeAfter([w.target(), 'web#90']));
    await w.serve();
  };
  const briefs = (): number =>
    eventsOf(w.f.store).filter(
      (event) => event.type === 'effect.applied' && /"brief\.\d+"\]$/.test(event.key),
    ).length;
  const reads = (): string[] =>
    eventsOf(w.f.store).flatMap((event) =>
      event.type === 'pull_request.awaited_read' ? [event.state] : [],
    );
  const refused = async (args: string[], saying: RegExp): Promise<void> => {
    const count = w.events();
    const asked = await mergeAfter(args);
    assert.equal(asked.exitCode, 1, asked.stdout);
    assert.match(asked.stderr, saying);
    assert.equal(w.events(), count);
  };

  it('a wait set before the checks passed holds back the merge brief and the verdict message', async () => {
    w.checks = 'pending';
    await brewed();
    await waitFor();
    assert.equal(briefs(), 0, lines());
    w.checks = 'passed';
    ok(await w.ready());
    await w.serve();

    assert.equal(briefs(), 0, lines());
    assert.deepEqual(w.verdicts(), []);

    w.f.api.merge('acme/web', 90, { sha: 'f'.repeat(40), at: t0.toISOString() });
    await w.serve();

    assert.equal(briefs(), 1, lines());
    assert.equal(w.verdicts().length, 1, lines());
  });

  it('a draft that waits and that a person marks ready is turned back into a draft', async () => {
    await brewed();
    await waitFor();
    const [pull] = w.f.api.pulls;
    assert.ok(pull);
    pull.draft = false;

    await w.serve();
    await w.serve();

    assert.equal(w.draft(), true, lines());
  });

  it('a pull request may wait for one of the Brewery’s own repository', async () => {
    w.fields = { brewery: 'acme/brewery' };
    const other = await brewed();
    other.repo = 'acme/brewery';

    ok(await mergeAfter([w.target(), 'https://github.com/acme/brewery/pull/90']));

    assert.equal(mergeAfterOthers().at(-1), 'https://github.com/acme/brewery/pull/90');
  });

  it('a pull request that ended while it waited is not turned into a draft', async () => {
    await brewed();
    ok(await w.ready());
    await w.serve();
    assert.equal(w.draft(), false, lines());
    ok(await mergeAfter([w.target(), 'web#90']));
    const { due } = readyForReviewEffects({ host: {} as never, recipes: w.f.setup.recipes });
    const waiting = eventsOf(w.f.store);
    const ended = eventBuilders['pull_request.ended']({
      batchId: '12-1',
      pullRequest: urlOf(),
      state: 'merged',
    });

    // While it is open, the wait makes a draft of it.
    assert.equal(due(fold(waiting), '12-1').length, 1);
    assert.deepEqual(due(fold([...waiting, ended]), '12-1'), []);
  });

  it('a wait that stands already is not set again', async () => {
    await brewed();
    await waitFor();

    await refused([w.target(), 'web#90'], /waits for .*\/pull\/90 already/);
  });

  it('a wait recorded while GitHub was read is not recorded twice', async () => {
    await brewed();
    const { queue } = github();
    assert.ok(queue);
    const asked = await mergeAfter([w.target(), 'web#90'], {
      queue: (config) => ({
        ...queue(config),
        tracker: {
          ...queue(config).tracker,
          pullRequest: async () => {
            const log = createCommandLog({ store: w.f.store, recipes: w.f.setup.recipes });
            const event = mergeAfterSetEvent({
              batchId: '12-1',
              pullRequest: urlOf(),
              other: OTHER_URL,
            });
            log.issue({ kind: 'record', event }, t0);
            return 'open';
          },
        },
      }),
    });

    assert.equal(asked.exitCode, 1, asked.stdout);
    assert.match(asked.stderr, /waits for .* already/);
  });

  it('a repository this Brewery has no alias for, or another host, is refused', async () => {
    await brewed();

    await refused([w.target(), 'nope#90'], /alias nope/);
    await refused(
      [w.target(), 'https://example.com/acme/web/pull/90'],
      /is on example\.com, not on github\.com/,
    );
  });

  it('a pull request named by its URL is recorded as the Brewery spells its repository', async () => {
    await brewed();

    ok(await mergeAfter([w.target(), 'https://github.com/Acme/Web/pull/90']));

    assert.equal(mergeAfterOthers().at(-1), OTHER_URL);
  });
  const mergeAfterOthers = (): string[] =>
    eventsOf(w.f.store).flatMap((event) =>
      event.type === 'pull_request.merge_after_set' ? [event.other] : [],
    );

  it('the log refuses a circle, a wait it does not hold and another batch’s pull request', async () => {
    await brewed();
    const log = createCommandLog({ store: w.f.store, recipes: w.f.setup.recipes });
    const reason = (
      event: ReturnType<typeof mergeAfterSetEvent | typeof mergeAfterClearedEvent>,
    ) => {
      const decision = log.issue({ kind: 'record', event }, t0);
      return decision.kind === 'refused' ? decision.reason : 'recorded';
    };
    const own = { batchId: '12-1', pullRequest: urlOf() };

    assert.match(reason(mergeAfterSetEvent({ ...own, other: urlOf() })), /cannot wait for itself/);
    assert.match(reason(mergeAfterClearedEvent({ ...own, other: OTHER_URL })), /does not wait/);
    assert.notEqual(
      reason(mergeAfterSetEvent({ ...own, pullRequest: OTHER_URL, other: urlOf() })),
      'recorded',
    );
  });

  it('a closed one that is opened again is waited for again, with no more to decide', async () => {
    const other = await brewed();
    await waitFor();
    other.closed = true;
    await w.serve();
    other.closed = false;
    await w.serve();

    assert.deepEqual(reads(), ['closed', 'open']);
    assert.doesNotMatch(w.status(), /closed without a merge/);
  });

  it('an awaited pull request that cannot be read is said, and the wait stays', async () => {
    await brewed();
    await waitFor();
    w.f.api.pulls.splice(1, 1);

    await w.serve();

    assert.match(lines(), /reading https:\/\/github\.com\/acme\/web\/pull\/90/);
    assert.deepEqual(reads(), []);
    assert.equal(w.draft(), true, lines());
  });
});

describe('the parts of a wait', () => {
  const pullRequest = 'https://github.com/acme/web/pull/1';
  const waiting: Event[] = [
    eventBuilders['batch.ordered']({ batchId: '12-1' }),
    mergeAfterSetEvent({ batchId: '12-1', pullRequest, other: OTHER_URL }),
  ];

  it('its comment is found again by its marker, and none is made up for another key', async () => {
    let found: { id: number } | undefined;
    const { due, target } = mergeAfterEffects({
      host: {
        find: async () => found as never,
        create: async () => assert.fail('nothing is created'),
      },
      visibility: { of: () => 'private', read: async () => {} },
    });
    const [key] = due(fold(waiting), '12-1');
    assert.ok(key);
    const encoded = effectKey.encode(key);
    const signal = new AbortController().signal;

    assert.equal(await target.find(encoded, signal), undefined);
    found = { id: 7 };
    assert.deepEqual(await target.find(encoded, signal), { result: { comment: commentId(7) } });
    await assert.rejects(async () => target.find('none', signal), /No wait comment none is due/);
  });

  const read = async (
    abort: boolean,
    events: Event[] = waiting,
  ): Promise<{ failures: string[]; issued: number }> => {
    const stop = new AbortController();
    const failures: string[] = [];
    let issued = 0;
    await recordAwaited(
      {
        log: {
          state: () => fold(events),
          issue: () => {
            issued += 1;
            return { kind: 'refused', reason: 'no' };
          },
        } as never,
        tracker: {
          pullRequest: async () => {
            if (abort) stop.abort();
            return 'merged';
          },
        },
        clock: () => t0,
        failed: (what, error) => failures.push(`${what}: ${(error as Error).message}`),
      },
      stop.signal,
    );
    return { failures, issued };
  };

  it('a read the log refuses is said', async () => {
    assert.deepEqual(await read(false), {
      failures: [`recording how ${OTHER_URL} stands: no`],
      issued: 1,
    });
  });

  it('a read that ends once serve stops records nothing', async () => {
    assert.deepEqual(await read(true), { failures: [], issued: 0 });
  });

  it('a cancelled batch’s waits are read no more', async () => {
    const cancelled = [...waiting, eventBuilders['batch.cancelled']({ batchId: '12-1' })];

    assert.deepEqual(await read(false, cancelled), { failures: [], issued: 0 });
  });

  it('the wait of a pull request that ended is read no more', async () => {
    const ended = eventBuilders['pull_request.ended']({
      batchId: '12-1',
      pullRequest,
      state: 'closed',
    });

    assert.deepEqual(await read(false, [...waiting, ended]), { failures: [], issued: 0 });
  });

  it('a wait of a pull request that ended closes no circle and gets no comment', () => {
    const ended = eventBuilders['pull_request.ended']({
      batchId: '12-1',
      pullRequest,
      state: 'closed',
    });
    const state = fold([...waiting, ended]);
    const { due } = mergeAfterEffects({
      host: {
        find: async () => assert.fail('nothing is read'),
        create: async () => assert.fail('nothing is created'),
      },
      visibility: { of: () => 'private', read: async () => {} },
    });

    assert.deepEqual(waitPath(fold(waiting), pullRequest, OTHER_URL), [pullRequest, OTHER_URL]);
    assert.equal(waitPath(state, pullRequest, OTHER_URL), undefined);
    assert.deepEqual(due(state, '12-1'), []);
  });

  it('two waits that lead to the same pull request are no circle', () => {
    const url = (number: number): string => `https://github.com/acme/web/pull/${number}`;
    const edges = [
      [1, 2],
      [1, 3],
      [2, 4],
      [3, 4],
    ] as const;
    const state = fold([
      eventBuilders['batch.ordered']({ batchId: '12-1' }),
      ...edges.map(([from, to]) =>
        mergeAfterSetEvent({ batchId: '12-1', pullRequest: url(from), other: url(to) }),
      ),
    ]);

    assert.equal(waitPath(state, url(1), url(5)), undefined);
    assert.deepEqual(waitPath(state, url(1), url(4)), [url(1), url(2), url(4)]);
  });

  it('a log that takes back a wait it never set folds to no wait', () => {
    const state = fold([
      eventBuilders['batch.ordered']({ batchId: '12-1' }),
      mergeAfterClearedEvent({ batchId: '12-1', pullRequest, other: OTHER_URL }),
    ]);

    assert.deepEqual(state.batches.get('12-1')?.mergeAfter, []);
  });

  it('a status comment with no read of who can read a repository names none but its own', async () => {
    let body = '';
    const effects = statusEffects({
      brewery: 'acme/brewery',
      comments: {
        find: async () => undefined,
        read: async () => undefined,
        create: async (_repo, _issue, text) => {
          body = text;
          return 1;
        },
        edit: async () => 'edited',
      },
      recipes: fakeRecipes({ ale: fakeRecipe({ steps: ['plan'], pullRequests: [] }) }),
      clock: () => t0,
    });
    const other = 'https://github.com/acme/vault/pull/5';
    const [key] = effects.due(
      fold([...openedOnTap(), mergeAfterSetEvent({ pullRequest: fixPullRequest, other })]),
      'b1',
    );
    assert.ok(key);

    await effects.target.apply(effectKey.encode(key));

    assert.ok(body.includes(`waits for ${UNNAMED} to merge`), body);
    assert.doesNotMatch(body, VAULT);
  });

  const THIRD_URL = 'https://github.com/acme/web/pull/91';
  /** The pull request on tap, which waits for `OTHER_URL` and `THIRD_URL`; `closed` were closed. */
  const waitsForTwo = (...closed: readonly string[]) =>
    fold([
      ...openedOnTap(),
      ...[OTHER_URL, THIRD_URL].map((other) =>
        mergeAfterSetEvent({ pullRequest: fixPullRequest, other }),
      ),
      ...closed.map((other) =>
        eventBuilders['pull_request.awaited_read']({
          pullRequest: fixPullRequest,
          other,
          state: 'closed',
        }),
      ),
    ]);

  it('asks for a decision though only a later one of two awaited ones was closed', () => {
    const state = waitsForTwo(THIRD_URL);
    const batch = state.batches.get('b1');
    assert.ok(batch);

    assert.equal(mergeWaits(state, batch).get(fixPullRequest), 'closed');
  });

  it('tells each of two closed waits of one pull request under a key of its own', () => {
    const told = waitingIn(waitsForTwo(OTHER_URL, THIRD_URL), {
      brewery: 'acme/brewery',
      hostname: 'github.com',
    }).filter(({ kind }) => kind === 'closed');

    assert.equal(told.length, 2);
    assert.equal(new Set(told.map(({ key }) => key)).size, 2);
  });

  it('reads who can see a repository before its comment names the awaited one', async () => {
    let known = false;
    let body = '';
    const { due, target } = mergeAfterEffects({
      host: {
        find: async () => undefined,
        create: async (_repo, _number, text) => {
          body = text;
          return 1;
        },
      },
      // Unknown until a read succeeds, as after a first read that failed.
      visibility: {
        of: () => (known ? 'public' : undefined),
        read: async () => {
          known = true;
        },
      },
    });
    const other = 'https://github.com/acme/vault/pull/5';
    const events = [
      eventBuilders['batch.ordered']({ batchId: '12-1' }),
      mergeAfterSetEvent({ batchId: '12-1', pullRequest, other }),
    ];
    const [key] = due(fold(events), '12-1');
    assert.ok(key);

    await target.apply(effectKey.encode(key), new AbortController().signal);

    assert.ok(body.includes(`waits for ${other} to merge`), body);
  });

  it('serve says who set a wait and who took it back', () => {
    const typed = [
      mergeAfterSetEvent({ batchId: '12-1', pullRequest, other: OTHER_URL, by: 'ada' }),
      mergeAfterClearedEvent({ batchId: '12-1', pullRequest, other: OTHER_URL, by: 'grace' }),
    ];

    const said = commandLines(fold(waiting), typed).join('\n');

    assert.match(said, /waits for .*\/pull\/90 to merge, set by ada/);
    assert.match(said, /wait for .*\/pull\/90 taken back by grace/);
  });
});
