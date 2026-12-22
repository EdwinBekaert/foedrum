// The end of a claimed pull request is recorded in each of its rounds on tap, and serve says it
// once, on the latest of those rounds. Pure: states folded from events.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { announcedIn, lastingBatchLines } from '../../src/cli/serve-lines.ts';
import { fold } from '../../src/engine/fold.ts';
import type { Event } from '../../src/schemas/events.ts';
import { eventBuilders, recipeChosenBy } from '../helpers/events.ts';
import { claimOrigin } from '../helpers/pull-request-claim.ts';

const at = '2026-10-17T12:00:00.000Z';

interface Round {
  batchId: string;
  repo: string;
}
// The later round's id sorts before the earlier one's, so no sort of the ids tells the latest.
const earlier: Round = { batchId: 'web-7-9', repo: 'acme/web' };
const later: Round = { batchId: 'web-7-10', repo: 'acme/web' };
const newest: Round = { batchId: 'web-7-11', repo: 'acme/web' };
const url = ({ repo }: Round): string => `https://github.com/${repo}/pull/7`;

const ordered = ({ batchId, repo }: Round): Event =>
  eventBuilders['batch.ordered']({
    batchId,
    order: { issue: 7, repo },
    routeBy: at,
    claimedPullRequest: claimOrigin(),
  });
const onTap = (round: Round): Event[] => [
  ordered(round),
  recipeChosenBy.label({ batchId: round.batchId, recipe: 'guest-tasting', reason: 'label' }),
  eventBuilders['batch.on_tap']({ batchId: round.batchId, pullRequests: [] }),
];
const ended = (round: Round, state: 'merged' | 'closed' = 'merged'): Event =>
  eventBuilders['pull_request.ended']({ batchId: round.batchId, pullRequest: url(round), state });

/** The lines of a tick that stores `tick` after `history`, by a serve that starts from `history`. */
const said = (history: Event[], tick: Event[]): [string, string][] => {
  const before = fold(history);
  return lastingBatchLines(before, fold(tick, before), announcedIn(history)).map(
    ({ batch, text }) => [batch.id, text],
  );
};
const merged = (round: Round): string => `pull request ${url(round)} was merged`;

describe('the lines of the end of a claimed pull request', () => {
  const rounds = [...onTap(earlier), ...onTap(later)];

  it('prints the end of a claimed pull request once when two of its rounds on tap record it in one tick', () => {
    assert.deepStrictEqual(said(rounds, [ended(later), ended(earlier)]), [
      [later.batchId, merged(later)],
    ]);
  });

  it('prints nothing more when an older round records the end a tick later', () => {
    const first = [ended(later)];
    assert.deepStrictEqual(said(rounds, first), [[later.batchId, merged(later)]]);
    assert.deepStrictEqual(said([...rounds, ...first], [ended(earlier)]), []);
  });

  it('prints nothing more when a newer round records the closing a tick later', () => {
    const closed = `pull request ${url(earlier)} was closed without merging`;
    const first = [ended(earlier, 'closed')];
    assert.deepStrictEqual(
      said(rounds, first).map(([, text]) => text),
      [closed],
    );
    assert.deepStrictEqual(said([...rounds, ...first], [ended(later, 'closed')]), []);
  });

  it('prints a line each for two claimed pull requests that end in one tick', () => {
    const apiEarlier: Round = { batchId: 'api-7', repo: 'acme/api' };
    const apiLater: Round = { batchId: 'api-7-2', repo: 'acme/api' };
    const all = [earlier, apiEarlier, later, apiLater];
    assert.deepStrictEqual(
      said(
        all.flatMap(onTap),
        all.map((round) => ended(round)),
      ),
      [
        [later.batchId, merged(later)],
        [apiLater.batchId, merged(apiLater)],
      ],
    );
  });

  it('prints the end of a claimed pull request after another claimed one ended the same way', () => {
    const api: Round = { batchId: 'api-7', repo: 'acme/api' };
    const history = [...onTap(earlier), ...onTap(api), ended(earlier)];
    assert.deepStrictEqual(said(history, [ended(api)]), [[api.batchId, merged(api)]]);
  });

  it('prints a line for each batch that shares a pull request no round claimed', () => {
    const shared = 'https://github.com/acme/web/pull/20';
    const ids = ['web-11', 'web-12', 'web-13'] as const;
    const opened = ids.flatMap((batchId, i) => [
      eventBuilders['batch.ordered']({
        batchId,
        order: { issue: 11 + i, repo: 'acme/web' },
        routeBy: at,
      }),
      eventBuilders['batch.on_tap']({ batchId, pullRequests: [shared] }),
    ]);
    const [first, second, third] = ids.map((batchId) =>
      eventBuilders['pull_request.ended']({ batchId, pullRequest: shared, state: 'merged' }),
    ) as [Event, Event, Event];
    // One end is stored and two come in one tick, so neither hides another.
    const text = `pull request ${shared} was merged`;
    assert.deepStrictEqual(said([...opened, first], [second, third]), [
      ['web-12', text],
      ['web-13', text],
    ]);
  });

  it('puts the end on the latest round on tap, not on a newer round the end cancels', () => {
    const cancelled = eventBuilders['batch.cancelled']({
      batchId: newest.batchId,
      by: 'foedrum',
      via: 'terminal',
      at,
    });
    const tick = [ended(earlier), ended(later), ended(newest), cancelled];
    assert.deepStrictEqual(said([...rounds, ordered(newest)], tick), [
      [later.batchId, merged(later)],
    ]);
  });

  it('puts the end on the latest round when none of its rounds is on tap', () => {
    const all = [earlier, later, newest];
    assert.deepStrictEqual(
      said(
        all.map(ordered),
        [later, newest, earlier].map((round) => ended(round)),
      ),
      [[newest.batchId, merged(newest)]],
    );
  });

  it('prints the end of a pull request a batch opened itself when that batch claimed another', () => {
    const own = 'https://github.com/acme/web/pull/20';
    const history = [
      ordered(earlier),
      eventBuilders['batch.on_tap']({ batchId: earlier.batchId, pullRequests: [own] }),
    ];
    const end = eventBuilders['pull_request.ended']({
      batchId: earlier.batchId,
      pullRequest: own,
      state: 'merged',
    });
    assert.deepStrictEqual(said(history, [end]), [
      [earlier.batchId, `pull request ${own} was merged`],
    ]);
  });

  it('prints the end of a claimed pull request that a batch which did not claim it ended before', () => {
    const opener = 'web-5';
    const history = [
      eventBuilders['batch.ordered']({
        batchId: opener,
        order: { issue: 5, repo: earlier.repo },
        routeBy: at,
      }),
      eventBuilders['batch.on_tap']({ batchId: opener, pullRequests: [url(earlier)] }),
      eventBuilders['pull_request.ended']({
        batchId: opener,
        pullRequest: url(earlier),
        state: 'merged',
      }),
      ...onTap(earlier),
    ];
    assert.deepStrictEqual(said(history, [ended(earlier)]), [[earlier.batchId, merged(earlier)]]);
  });

  it('prints the merge of a reopened pull request whose closing an older round recorded', () => {
    const history = [...onTap(earlier), ended(earlier, 'closed'), ...onTap(later)];
    assert.deepStrictEqual(said(history, [ended(later)]), [[later.batchId, merged(later)]]);
  });
});
