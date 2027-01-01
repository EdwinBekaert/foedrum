// What reviews missed: an issue with the line `Missed in <owner>/<repo>#<n>`, and what
// `foedrum lenses` prints of it. Through runServe and runCli on a fake GitHub; no process starts.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { reviewDone, verdictBrewery } from '../helpers/review-verdict.ts';

/** Before serve's clock starts, and after every review these tests run. */
const BEFORE = '2026-10-16T00:00:00.000Z';
const AFTER = '2026-10-18T00:00:00.000Z';

describe('what reviews missed', () => {
  const w = verdictBrewery();

  /** An issue of `repo` with `body`, opened by `author` at `created`. */
  const opened = (
    number: number,
    body: string,
    { repo = 'acme/web', author = 'ann', created = AFTER } = {},
  ): void => {
    const issues = w.f.api.issues[repo] ?? [];
    w.f.api.issues[repo] = issues;
    issues.push({ number, labels: [], author, title: 'A bug', body, created });
  };
  const lenses = async (): Promise<string> => {
    const printed = await w.cli(['lenses']);
    assert.equal(printed.exitCode, 0, printed.stderr);
    return printed.stdout;
  };
  const linesWith = (text: string, part: RegExp): string[] =>
    text.split('\n').filter((line) => part.test(line));
  /** `lenses` says that `reviewed` pull requests were reviewed and `missed` of them have a miss. */
  const counts = (text: string, reviewed: number, missed: number): void => {
    const pulls = reviewed === 1 ? 'pull request' : 'pull requests';
    assert.match(text, new RegExp(`^${reviewed} ${pulls} reviewed, ${missed} with a miss$`, 'm'));
  };
  /** The lines that name the issue `ref`, `<repo>#<n>` or its URL. */
  const missesOf = (text: string, repo: string, number: number): string[] =>
    linesWith(text, new RegExp(`${repo}(#|/issues/)${number}\\b`));
  const pullOf = (at = 0): RegExp => new RegExp(`acme/web(#|/pull/)${w.number(at)}\\b`);

  it('an issue with the line Missed in counts as a miss of that review', async () => {
    await w.reviewedWith(reviewDone());
    opened(90, `It broke.\r\n\r\nMissed in acme/web#${w.number()}\r\n`);
    await w.serve();

    const printed = await lenses();

    counts(printed, 1, 1);
    const [miss = '', ...others] = missesOf(printed, 'acme/web', 90);
    assert.deepEqual(others, []);
    assert.match(miss, pullOf());
  });

  it('a pull request named elsewhere, or by someone not in users, counts no miss', async () => {
    await w.reviewedWith(reviewDone());
    const named = `acme/web#${w.number()}`;
    opened(90, `It broke since ${named}.`);
    opened(91, `This was Missed in ${named}`);
    opened(92, `Missed in ${named} and in the next one`);
    opened(93, `Missed in ${named}0`);
    opened(94, `Missed in ${named}`, { author: 'mallory' });
    // The same number in another repository, or in the same name under another owner.
    opened(95, `Missed in acme/brewery#${w.number()}`);
    opened(96, `Missed in other/web#${w.number()}`);
    await w.serve();

    const printed = await lenses();

    counts(printed, 1, 0);
    for (const issue of [90, 91, 92, 93, 94, 95, 96]) {
      assert.deepEqual(missesOf(printed, 'acme/web', issue), [], printed);
    }
  });

  it('an issue opened before the review finished counts no miss', async () => {
    await w.reviewedWith(reviewDone());
    opened(90, `Missed in acme/web#${w.number()}`, { created: BEFORE });
    await w.serve();

    const printed = await lenses();

    counts(printed, 1, 0);
    assert.deepEqual(missesOf(printed, 'acme/web', 90), [], printed);
  });

  it('an issue opened after the first review and before a later one counts as a miss', async () => {
    await w.reviewedWith(reviewDone(), reviewDone());
    const [first, later, ...others] = w.f.store
      .eventsAfter(0)
      .flatMap(({ event }) =>
        event.type === 'pull_request.review_ended' ? [Date.parse(event.at)] : [],
      );
    assert.ok(first !== undefined && later !== undefined && others.length === 0);
    assert.ok(later - first > 1, 'no time between the two reviews');
    const between = new Date(Math.floor((first + later) / 2)).toISOString();
    opened(90, `Missed in acme/web#${w.number()}`, { created: between });
    await w.serve();

    const printed = await lenses();

    counts(printed, 1, 1);
    assert.equal(missesOf(printed, 'acme/web', 90).length, 1, printed);
  });

  it('two issues on one pull request are two misses of one, and one read twice counts once', async () => {
    w.order(13);
    await w.serve();
    for (const at of [0, 1]) {
      await w.review([], at);
      await w.serve({ reviewSession: async () => reviewDone() });
    }
    opened(90, `Missed in acme/web#${w.number()}`);
    opened(91, `Missed in Acme/Web#${w.number()}`, { repo: 'acme/brewery' });
    await w.serve();
    await w.serve();

    const printed = await lenses();

    counts(printed, 2, 1);
    assert.equal(missesOf(printed, 'acme/web', 90).length, 1, printed);
    assert.equal(missesOf(printed, 'acme/brewery', 91).length, 1, printed);
  });

  it('foedrum lenses prints the reviewed pull requests and each miss', async () => {
    w.order(13);
    await w.serve();
    await w.review([], 0);
    await w.serve({ reviewSession: async () => reviewDone() });
    await w.review([], 1);
    await w.serve({ reviewSession: async () => ({ kind: 'failed', reason: 'overloaded' }) });
    // The second one's review failed, so an issue that names it is no miss of a review.
    opened(90, `Missed in acme/web#${w.number(0)}`);
    opened(91, `Missed in acme/web#${w.number(1)}`);
    await w.serve();

    const printed = await lenses();

    // A failed review is no review.
    counts(printed, 1, 1);
    const [miss = '', ...others] = missesOf(printed, 'acme/web', 90);
    assert.deepEqual(others, []);
    assert.match(miss, pullOf(0));
    assert.deepEqual(missesOf(printed, 'acme/web', 91), [], printed);
  });
});
