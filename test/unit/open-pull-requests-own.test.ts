// Which pull requests are a batch's own for the `open-pull-requests` input (#1733): the ones it is on
// tap with and the one its ledger opened, each once. Pure: the state is folded from events.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { type Batch, fold, type State } from '../../src/engine/fold.ts';
import {
  type OpenPullRequest,
  openPullRequestsInput,
  pullRequestsOf,
} from '../../src/engine/open-pull-requests-input.ts';
import type { Event } from '../../src/schemas/events.ts';
import { claimed, onTap } from '../helpers/claimed-orders.ts';
import { ledgerOpened } from '../helpers/pull-request-ledger.ts';

const url = (n: number): string => `https://github.com/acme/web/pull/${n}`;

const batchOf = (state: State, id: string): Batch => {
  const found = state.batches.get(id);
  assert.ok(found !== undefined, `no batch ${id}`);
  return found;
};

const pull = (n: number): OpenPullRequest => ({
  number: n,
  url: url(n),
  title: `Title of pull request ${n}`,
  branch: `feature/${n}`,
  by: 'ada',
  body: `Body of pull request ${n}.`,
  files: [],
});

describe('pullRequestsOf', () => {
  const pullsOf = (events: Event[]): string[] => {
    const state = fold([...claimed('web-7', 7, 19), ...events]);
    return pullRequestsOf(state, batchOf(state, 'web-7'));
  };

  it('is none for a batch with no pull request', () => {
    assert.deepEqual(pullsOf([]), []);
  });

  it('holds the pull request the ledger opened for a batch that is not on tap', () => {
    assert.deepEqual(pullsOf([ledgerOpened('web-7', url(12))]), [url(12)]);
  });

  it('holds a pull request that is both on tap and in the ledger once', () => {
    assert.deepEqual(pullsOf([ledgerOpened('web-7', url(12)), onTap('web-7', url(12))]), [url(12)]);
  });

  it('holds the pull requests it is on tap with and the one its ledger opened besides', () => {
    assert.deepEqual(pullsOf([ledgerOpened('web-7', url(12)), onTap('web-7', url(13), url(14))]), [
      url(13),
      url(14),
      url(12),
    ]);
  });
});

describe('openPullRequestsInput: the batch under review in a fix round', () => {
  it("never lists the pull request its ledger opened, though the batch is not on tap, and names another batch's", () => {
    const state = fold([
      ...claimed('web-7', 7, 19),
      ...claimed('web-8', 8, 20),
      ledgerOpened('web-7', url(12)),
      ledgerOpened('web-8', url(13)),
    ]);
    const input = openPullRequestsInput(
      state,
      batchOf(state, 'web-7'),
      [pull(12), pull(13)],
      ['ada'],
    );
    assert.ok(input !== undefined);
    assert.doesNotMatch(input.text, /Title of pull request 12/);
    assert.match(input.text, /Title of pull request 13/);
    assert.match(input.text, /Brewery issue #20/);
  });
});
