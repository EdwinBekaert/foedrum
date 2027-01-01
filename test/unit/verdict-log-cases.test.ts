// What the log takes of a verdict and a review, what a whole review does to the verdicts before it,
// and when a verdict's message is due or found posted: over the log of a brewed batch, on a fake
// GitHub; no process starts.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { admit } from '../../src/engine/admit.ts';
import { createCommandLog } from '../../src/engine/command-log.ts';
import { effectKey } from '../../src/engine/effect-key.ts';
import { fixKey } from '../../src/engine/fixes.ts';
import { fold } from '../../src/engine/fold.ts';
import { verdictOn } from '../../src/engine/review-verdict.ts';
import { verdictEffects } from '../../src/engine/verdict-post.ts';
import type { Event } from '../../src/schemas/events.ts';
import { eventBuilders } from '../helpers/events.ts';
import { handHead, verdictBrewery } from '../helpers/review-verdict.ts';

describe('the log of a verdict and a review', () => {
  const w = verdictBrewery();

  const ok = (result: { exitCode: number; stderr: string }): void =>
    assert.equal(result.exitCode, 0, result.stderr);
  const url = (): string => `https://github.com/acme/web/pull/${w.number()}`;
  const log = () => createCommandLog({ store: w.f.store, recipes: w.f.setup.recipes });
  const who = { by: 'ada', via: 'terminal', at: '2026-05-04T10:00:00.000Z' } as const;
  const verdictOf = (head: string): Event =>
    eventBuilders['pull_request.verdict_given']({
      batchId: '12-1',
      pullRequest: url(),
      head,
      ...who,
    });
  const askedOf = (head: string): Event =>
    eventBuilders['pull_request.review_asked']({
      batchId: '12-1',
      pullRequest: url(),
      head,
      ...who,
    });
  const started = (review: number): Event =>
    eventBuilders['pull_request.review_started']({ batchId: '12-1', review, at: who.at });
  const failed = (review: number): Event =>
    eventBuilders['pull_request.review_ended']({
      batchId: '12-1',
      review,
      end: { kind: 'failed', reason: 'no sandbox' },
      at: who.at,
    });
  const ended = (): Event =>
    eventBuilders['pull_request.ended']({ batchId: '12-1', pullRequest: url(), at: who.at });
  const refusal = (...events: Event[]): string => {
    const decided = admit(log().state(), events);
    return decided.kind === 'refused' ? decided.reason : assert.fail('accepted');
  };

  it('takes into the log no verdict of a pull request the batch has not open', async () => {
    await w.serve();
    const verdict = verdictOf(w.head());

    assert.match(refusal({ ...verdict, batchId: '99-1' } as Event), /99-1/);
    assert.match(
      refusal({ ...verdict, pullRequest: 'https://github.com/acme/web/pull/99' } as Event),
      /batch 12-1 has no open pull request .*pull\/99/,
    );
    assert.match(refusal(ended(), verdict), /batch 12-1 has no open pull request/);
  });

  it('takes into the log no start or end of a review out of its turn', async () => {
    await w.serve();
    const asked = askedOf(w.head());

    assert.match(refusal(started(1)), /batch 12-1 has no review 1/);
    assert.match(refusal(asked, failed(1)), /review 1 of 12-1 does not run/);
    assert.match(refusal(asked, started(1), started(1)), /review 1 of 12-1 already started/);
    assert.match(refusal(asked, started(1), failed(1), failed(1)), /does not run/);
  });

  it('ends with a whole review only the verdicts on its head', async () => {
    await w.serve();
    const head = w.head();
    const events = [verdictOf(head), verdictOf(handHead), askedOf(head)];
    const batch = fold(events, log().state()).batches.get('12-1') ?? assert.fail('no batch');

    assert.equal(verdictOn(batch, url(), head), undefined);
    assert.equal(verdictOn(batch, url(), handHead)?.head, handHead);
  });

  const effectsOver = (found: () => Promise<{ id: number; body: string } | undefined>) =>
    verdictEffects({
      host: { find: found, create: async () => assert.fail('posted again') },
      recipes: w.f.setup.recipes,
      visibility: { of: () => 'private', read: async () => {} },
      named: [],
    });

  it('takes a message that is on the pull request already for posted, and posts it not again', async () => {
    await w.serve();
    ok(await w.ready());
    const effects = effectsOver(async () => ({ id: 7, body: 'the message' }));
    const [key = assert.fail('nothing due')] = effects.due(log().state(), '12-1');
    const found = await effects.target.find(effectKey.encode(key), new AbortController().signal);

    assert.deepEqual(found, { result: { comment: 7 } });
  });

  it('has no message due once the pull request ended', async () => {
    await w.serve();
    ok(await w.ready());
    const effects = effectsOver(async () => undefined);

    assert.deepEqual(effects.due(fold([ended()], log().state()), '12-1'), []);
  });

  it('has no message due for a verdict that a whole review asked for later ended', async () => {
    await w.serve();
    ok(await w.ready());
    const effects = effectsOver(async () => undefined);
    assert.equal(effects.due(log().state(), '12-1').length, 1);

    assert.deepEqual(effects.due(fold([askedOf(w.head())], log().state()), '12-1'), []);
  });

  it('has due only the message of the later verdict that replaced one', async () => {
    await w.serve();
    ok(await w.ready());
    const effects = effectsOver(async () => undefined);
    const replaced = fold([verdictOf(w.head())], log().state());

    assert.deepEqual(effects.due(replaced, '12-1'), [{ batchId: '12-1', effect: 'verdict.2' }]);
  });

  it('names in a message no small fix of another pull request of the batch', async () => {
    await w.serve();
    ok(await w.ready());
    // The log's latest push stays the head the verdict was given on.
    const commit = w.head();
    const recorded = (what: string | undefined, result: unknown): Event =>
      eventBuilders['effect.applied']({
        key: effectKey.encode(fixKey('12-1', 1, what)),
        result,
      });
    const elsewhere = fold(
      [
        recorded(undefined, {
          pullRequest: 'https://github.com/acme/api/pull/99',
          head: w.head(),
          brewer: 'nipper',
          order: 'one sentence of another pull request',
        }),
        recorded('change.1', { commit, patch: '+a word' }),
        recorded('answer.1', { commit }),
        recorded('end', { kind: 'pushed', repo: 'acme/api', round: 1, commit }),
      ],
      log().state(),
    );
    const bodies: string[] = [];
    const effects = verdictEffects({
      host: {
        find: async () => undefined,
        create: async (_repo, _number, body) => bodies.push(body),
      },
      recipes: w.f.setup.recipes,
      visibility: { of: () => 'private', read: async () => {} },
      named: [],
    });
    const [key = assert.fail('nothing due')] = effects.due(elsewhere, '12-1');
    await effects.target.apply(effectKey.encode(key));

    assert.match(bodies[0] ?? '', /ready to merge/);
    assert.doesNotMatch(bodies[0] ?? '', /Fixed:/);
  });

  it('looks for no message it never said was due', async () => {
    const effects = effectsOver(async () => undefined);
    await assert.rejects(
      effects.target.find('nothing', new AbortController().signal),
      /No verdict nothing is due/,
    );
  });
});
