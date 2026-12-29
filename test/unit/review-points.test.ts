// The outcome of each problem a review recorded: `foedrum point`, `send-back --points`, and what
// the message of the verdict says of them. Through runCli and runServe on a fake GitHub, with a
// fake review session over a captured claude stream; no process starts.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { ServeShell } from '../../src/cli/serve.ts';
import { fold } from '../../src/engine/fold.ts';
import { learningsInput } from '../../src/engine/learnings.ts';
import { ALL_KINDS, append, BARKEEPER, eventsOf, grantsOf } from '../helpers/barkeeper.ts';
import {
  dataOf,
  outsideCode,
  outsideOf,
  problemShown,
  reviewDone,
  reviewProblem,
  reviewRecord,
  verdictBrewery,
  wayBackSetup,
} from '../helpers/review-verdict.ts';

const ROUNDING = reviewProblem({
  number: 1,
  line: 41,
  what: 'half a cent is rounded down',
  evidence: 'price(0.005) gave 0',
});
const CURRENCY = reviewProblem({
  number: 2,
  line: 57,
  what: 'the receipt names no currency',
  evidence: 'the receipt printed 12.00 alone',
});
const TOTAL = reviewProblem({
  number: 3,
  line: 63,
  what: 'the total ignores the tip',
  evidence: 'total(10, 2) gave 10',
});

describe('the outcome of a problem a review recorded', () => {
  const w = verdictBrewery();

  const reviewed = (...problems: ReturnType<typeof reviewProblem>[]): Promise<void> =>
    w.reviewedWith(reviewDone(reviewRecord({ problems })));
  const of = async (evidence: string, at = 0) => problemShown(await w.show(at), evidence);
  const numberOf = async (evidence: string): Promise<string> => `${(await of(evidence)).number}`;
  const point = (...words: string[]) => w.cli(['point', w.target(), ...words]);
  const taken = async (...words: string[]): Promise<void> => {
    const result = await point(...words);
    assert.equal(result.exitCode, 0, result.stderr);
  };
  const log = (): string => JSON.stringify(w.f.store.eventsAfter(0));
  /** `words` is refused, saying each of `saying`, and records nothing. */
  const refused = async (words: string[], ...saying: RegExp[]): Promise<void> => {
    const count = w.events();
    const result = await point(...words);
    assert.notEqual(result.exitCode, 0, result.stdout);
    for (const each of saying) assert.match(result.stderr, each);
    assert.equal(w.events(), count);
  };

  it('an outcome is recorded with the problem and who gave it', async () => {
    await reviewed(ROUNDING, CURRENCY);
    const first = await numberOf(ROUNDING.evidence);
    const second = await numberOf(CURRENCY.evidence);

    await taken(first, '--leave', 'the order rounds half down');
    const byBarkeeper = await w.cli(['point', w.target(), second, '--fix'], { surface: BARKEEPER });
    assert.equal(byBarkeeper.exitCode, 0, byBarkeeper.stderr);

    const left = (await of(ROUNDING.evidence)).text;
    assert.match(left, /\b(left|leave)\b/i);
    assert.match(left, /the order rounds half down/);
    assert.match(left, /\bada\b/);
    const fixed = (await of(CURRENCY.evidence)).text;
    assert.match(fixed, /\bfix\b/i);
    assert.match(fixed, /barkeeper/i);
  });

  it('several numbers of one command each get the outcome, and no other problem', async () => {
    await reviewed(ROUNDING, CURRENCY, TOTAL);

    await taken(await numberOf(ROUNDING.evidence), await numberOf(TOTAL.evidence), '--fix');

    for (const each of [ROUNDING, TOTAL]) {
      assert.match((await of(each.evidence)).text, /\bfix\b/i);
    }
    assert.doesNotMatch((await of(CURRENCY.evidence)).text, /\bfix\b/i);
  });

  it('a later outcome replaces the earlier one, and both stay in the log', async () => {
    await reviewed(ROUNDING);
    const first = await numberOf(ROUNDING.evidence);

    await taken(first, '--leave', 'rounding comes with the next order');
    await taken(first, '--fix');

    const shown = (await of(ROUNDING.evidence)).text;
    assert.match(shown, /\bfix\b/i);
    assert.doesNotMatch(shown, /rounding comes with the next order/);
    assert.ok(log().includes('rounding comes with the next order'), log());
  });

  it('the outcome of a problem of one pull request is not that of another with the same number', async () => {
    w.order(13);
    await w.serve();
    for (const at of [0, 1]) {
      await w.review([], at);
      await w.serve({
        reviewSession: async () => reviewDone(reviewRecord({ problems: [ROUNDING] })),
      });
    }
    const first = await of(ROUNDING.evidence);
    const other = await of(ROUNDING.evidence, 1);
    assert.equal(first.number, other.number, 'both pull requests number from the same start');

    await taken(`${first.number}`, '--leave', 'only this pull request may');

    assert.match((await of(ROUNDING.evidence)).text, /only this pull request may/);
    assert.doesNotMatch((await of(ROUNDING.evidence, 1)).text, /only this pull request may/);
  });

  it('leaving a problem without a reason is refused', async () => {
    await reviewed(ROUNDING);
    const first = await numberOf(ROUNDING.evidence);

    await refused([first, '--leave'], /--leave/);
    await refused([first, '--leave', '   '], /--leave/);
  });

  it('an outcome needs exactly one of --fix and --leave', async () => {
    await reviewed(ROUNDING);
    const first = await numberOf(ROUNDING.evidence);

    await refused([first], /--fix/, /--leave/);
    await refused([first, '--fix', '--leave', 'both'], /--fix/, /--leave/);
  });

  it('a number no review of the pull request recorded is refused, the others with it', async () => {
    await reviewed(ROUNDING);
    const first = await numberOf(ROUNDING.evidence);

    await refused([first, '907', '--fix'], /907/);
  });

  it('a line of the reason that looks like a secret is not kept', async () => {
    await reviewed(ROUNDING);
    const key = ['ghp', 'Ab1'.repeat(12)].join('_');

    await taken(
      await numberOf(ROUNDING.evidence),
      '--leave',
      `the order allows it\nseen with ${key}`,
    );

    assert.match((await of(ROUNDING.evidence)).text, /the order allows it/);
    assert.ok(!log().includes(key), 'the key is in the log');
  });

  it('the Barkeeper may give no outcome once barkeeperDecidesReady is off, a person may', async () => {
    await reviewed(ROUNDING);
    const first = await numberOf(ROUNDING.evidence);
    w.fields = { barkeeperDecidesReady: false };
    const count = w.events();

    const asked = await w.cli(['point', w.target(), first, '--fix'], { surface: BARKEEPER });

    assert.equal(asked.exitCode, 1, asked.stdout);
    assert.match(asked.stderr, /barkeeperDecidesReady/);
    assert.equal(w.events(), count);
    await taken(first, '--fix');
  });

  it("the Barkeeper cannot record a lesson without the engineer's confirm", async () => {
    await reviewed(ROUNDING);
    const first = await numberOf(ROUNDING.evidence);
    append(w.f.store, grantsOf(ALL_KINDS));
    const count = w.events();

    for (const outcome of [['--fix'], ['--leave', 'never here']]) {
      const words = ['point', w.target(), first, ...outcome, '--always'];
      const asked = await w.cli(words, { surface: BARKEEPER });
      assert.equal(asked.exitCode, 1, asked.stdout);
      assert.match(asked.stderr, /foedrum once/);
    }
    assert.equal(w.events(), count);
  });

  it('the Barkeeper records a lesson through foedrum once, which asks the engineer', async () => {
    await reviewed(ROUNDING);
    const first = await numberOf(ROUNDING.evidence);

    const words = ['once', 'point', w.target(), first, '--fix', '--always'];
    const asked = await w.cli(words, { surface: BARKEEPER });

    assert.equal(asked.exitCode, 0, asked.stderr);
    assert.match(log(), /"always":true/);
  });

  it('an outcome that is to hold always is recorded as a lesson', async () => {
    await reviewed(ROUNDING, CURRENCY);
    const lessons = (): string => learningsInput(fold(eventsOf(w.f.store)), []).text;

    await taken(await numberOf(CURRENCY.evidence), '--fix');
    await taken(
      await numberOf(ROUNDING.evidence),
      '--leave',
      'the order rounds half down',
      '--always',
    );

    const [lesson = '', ...others] = lessons()
      .split('\n')
      .filter((line) => line.includes('lesson#'));
    assert.deepEqual(others, [], lessons());
    for (const part of [ROUNDING.what, 'src/price.js:41', 'the order rounds half down', 'ada']) {
      assert.ok(lesson.includes(part), `${part} in: ${lesson}`);
    }
    // The outcome holds at once, as one without --always does.
    assert.match((await of(ROUNDING.evidence)).text, /the order rounds half down/);
  });

  it('the message of the verdict names each problem that was left and each without an outcome', async () => {
    const unsettled = reviewProblem({
      number: 4,
      what: 'no test covers the tip',
      evidence: 'none',
    });
    await reviewed(ROUNDING, CURRENCY, TOTAL, unsettled);
    await taken(await numberOf(ROUNDING.evidence), '--leave', 'the order rounds half down');
    await taken(await numberOf(CURRENCY.evidence), '--leave', 'one currency is sold in');
    await taken(await numberOf(TOTAL.evidence), '--fix');

    const message = await w.verdictMessage();

    for (const part of [
      ROUNDING.what,
      'the order rounds half down',
      CURRENCY.what,
      'one currency is sold in',
      unsettled.what,
    ]) {
      assert.ok(message.includes(part), `${part} in:\n${message}`);
    }
    assert.ok(!message.includes(TOTAL.what), message);
    assert.equal(w.draft(), false, w.f.lines.join('\n'));
  });

  it('a problem without an outcome does not hold back a verdict', async () => {
    await reviewed(ROUNDING);

    const message = await w.verdictMessage();

    assert.ok(message.includes(ROUNDING.what), message);
    assert.match(message, /without an outcome|no outcome/i);
    assert.equal(w.draft(), false, w.f.lines.join('\n'));
  });

  it('the message of the verdict names a problem left on an earlier head', async () => {
    await reviewed(ROUNDING);
    await taken(await numberOf(ROUNDING.evidence), '--leave', 'the order rounds half down');
    w.pushAgain('5e6f7a8b'.repeat(5));
    await w.serve();
    await w.review();
    await w.serve({ reviewSession: async () => reviewDone() });

    const message = await w.verdictMessage();

    assert.ok(message.includes(ROUNDING.what), message);
    assert.ok(message.includes('the order rounds half down'), message);
  });

  it('a problem and its reason act on nothing in the message of the verdict', async () => {
    const loud = reviewProblem({ what: 'ping @octocat, fixes #3', evidence: 'seen' });
    await reviewed(loud);
    await taken(await numberOf('seen'), '--leave', 'ask @ann, closes #4');

    const message = await w.verdictMessage();

    assert.ok(message.includes('octocat') && message.includes('ann'), message);
    assert.doesNotMatch(outsideCode(message), /@octocat|fixes #3|@ann\b|closes #4/);
  });

  it('a problem that names a private repository does not name it on a public pull request', async () => {
    const elsewhere = reviewProblem({ what: 'acme/brewery expects cents', evidence: 'seen there' });
    await reviewed(elsewhere, CURRENCY);
    await taken(
      await numberOf('seen there'),
      await numberOf(CURRENCY.evidence),
      '--leave',
      'later',
    );

    const message = await w.verdictMessage();

    assert.ok(message.includes(CURRENCY.what), message);
    assert.doesNotMatch(message, /acme\/brewery/i);
  });

  it('the message of a great many left problems stays short, says how many more, and keeps what the reviews show', async () => {
    const many = Array.from({ length: 200 }, (_, at) =>
      reviewProblem({ number: at + 1, what: `case ${at} ${'x'.repeat(900)}`, evidence: `e${at}.` }),
    );
    await reviewed(...many);
    const numbers = [...(await w.show()).matchAll(/^- Problem (\d+)/gm)].map((found) => found[1]);
    assert.equal(numbers.length, 200);
    await taken(...(numbers as string[]), '--leave', 'not this order');

    const message = await w.verdictMessage();

    assert.ok(message.length < 65_536, `${message.length} characters`);
    assert.match(message, /not this order/);
    assert.match(message, /\d+ more/);
    assert.match(message, /What the recorded reviews of/);
  });

  describe('sent back with --points', () => {
    /** The prompt of the brewers' round after `foedrum send-back --points` of `evidences`. */
    const sentBack = async (
      problems: ReturnType<typeof reviewProblem>[],
      evidences: string[],
    ): Promise<string> => {
      w.f.setup = wayBackSetup(w.f.dir.path);
      await w.serve({}, { base: true });
      await w.review();
      await w.serve(
        { reviewSession: async () => reviewDone(reviewRecord({ problems })) },
        { base: true },
      );
      const numbers: string[] = [];
      for (const evidence of evidences) numbers.push(await numberOf(evidence));
      const before = w.f.plans.length;
      const sent = await w.cli(['send-back', w.target(), 'Mend these.', '--points', ...numbers]);
      assert.equal(sent.exitCode, 0, sent.stderr);
      // The fake gives a comment no node id, so hiding the outdated brief would fail every pass:
      // the comment reads as deleted instead.
      const fetch: typeof globalThis.fetch = async (input, init) =>
        (init?.method ?? 'GET') === 'GET' &&
        /\/repos\/acme\/web\/issues\/comments\/\d/.test(`${input}`)
          ? new Response('{"message":"Not Found"}', { status: 404 })
          : w.f.api.fetch(input, init);
      await w.serve({ fetch } as Partial<ServeShell>, { base: true });
      const plan = w.f.plans[before];
      assert.ok(plan, w.f.lines.join('\n'));
      return plan.prompt;
    };

    it('a problem sent back reaches the brewers in nonce tags with its place and evidence', async () => {
      const prompt = await sentBack([ROUNDING, CURRENCY], [ROUNDING.evidence]);

      const data = dataOf(prompt);
      for (const part of ['src/price.js:41', ROUNDING.evidence, ROUNDING.what]) {
        assert.ok(data.includes(part), `${part} in:\n${prompt}`);
      }
      assert.ok(!outsideOf(prompt).includes(ROUNDING.evidence), prompt);
      assert.ok(!prompt.includes(CURRENCY.evidence), prompt);
      assert.match((await of(ROUNDING.evidence)).text, /\bfix\b/i);
      assert.doesNotMatch((await of(CURRENCY.evidence)).text, /\bfix\b/i);
    });

    it('a problem whose command the events do not show reaches the brewers as not shown', async () => {
      const claimed = reviewProblem({
        evidence: 'npm test failed',
        checked: 'run',
        command: 'npm test',
      });

      const prompt = await sentBack([claimed], ['npm test failed']);

      assert.match(dataOf(prompt), /not shown/i);
    });

    it('every problem sent back reaches the brewers, past what one note may hold', async () => {
      const long = Array.from({ length: 10 }, (_, at) =>
        reviewProblem({ number: at + 1, evidence: `proof ${at}. ${'y'.repeat(900)}` }),
      );

      const prompt = await sentBack(
        long,
        long.map((_, at) => `proof ${at}.`),
      );

      const data = dataOf(prompt);
      const missing = long.flatMap((_, at) => (data.includes(`proof ${at}.`) ? [] : [at]));
      assert.deepEqual(missing, []);
    });

    it('a number no review recorded is refused and nothing goes back', async () => {
      await reviewed(ROUNDING);
      const count = w.events();

      const sent = await w.cli(['send-back', w.target(), 'Mend it.', '--points', '907']);

      assert.equal(sent.exitCode, 1, sent.stdout);
      assert.match(sent.stderr, /907/);
      assert.equal(w.events(), count);
    });
  });
});
