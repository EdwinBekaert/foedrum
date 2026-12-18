// The pull requests a serve that starts afresh counts as said opened (#1753): those the stored
// events put on tap, whatever the ledger recorded. Pure: states folded from events.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { announcedIn, lastingLines } from '../../src/cli/serve-lines.ts';
import { fold } from '../../src/engine/fold.ts';
import type { Event } from '../../src/schemas/events.ts';
import { eventBuilders, recipeChosenBy } from '../helpers/events.ts';

const at = '2026-10-17T12:00:00.000Z';
const web = (number: number) => `https://github.com/acme/web/pull/${number}`;

const ordered = (batchId: string, issue: number): Event[] => [
  eventBuilders['batch.ordered']({ batchId, order: { issue }, routeBy: at }),
  recipeChosenBy.label({ batchId, recipe: 'stout', reason: 'label' }),
  eventBuilders['step.scheduled']({ batchId, stepId: 'brew', attempt: 1, deadlineAt: at }),
];
const tapped = (batchId: string, ...pullRequests: string[]): Event =>
  eventBuilders['batch.on_tap']({ batchId, pullRequests });

describe('announcedIn', () => {
  const brewing = fold([...ordered('12-1', 12), ...ordered('13-1', 13)]);
  /** The lines of the two batches going on tap with `pullRequests`, under a serve that starts from `events`. */
  const saidOn = (events: Event[], ...pullRequests: Event[]): string[] =>
    lastingLines(brewing, fold(pullRequests, brewing), announcedIn(events));

  it('holds each pull request of every batch the stored events put on tap, out of order', () => {
    const events = [tapped('13-1', web(9)), tapped('12-1', web(7)), tapped('12-1', web(7), web(8))];
    assert.deepStrictEqual(
      saidOn(events, tapped('12-1', web(7), web(8)), tapped('13-1', web(9))),
      [],
    );
  });

  it('says a pull request no stored event put on tap, and one that another batch had', () => {
    const events = [tapped('12-1', web(7)), tapped('13-1', web(8))];
    assert.deepStrictEqual(saidOn(events, tapped('12-1', web(7), web(8)), tapped('13-1', web(9))), [
      `#12  stout  opened pull request ${web(8)}`,
      `#13  stout  opened pull request ${web(9)}`,
    ]);
  });

  it('says a pull request the ledger recorded and no event put on tap, as a serve stopped before it left', () => {
    const recorded = eventBuilders['effect.applied']({
      key: JSON.stringify(['12-1', 'pull_request']),
      result: web(7),
    });
    assert.deepStrictEqual(saidOn([recorded], tapped('12-1', web(7))), [
      `#12  stout  opened pull request ${web(7)}`,
    ]);
  });
});
