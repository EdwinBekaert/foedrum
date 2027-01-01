// `foedrum review --follow-up`: a review of what changed since the last recorded one, which checks
// the problems of the earlier reviews. Through runCli and runServe on a fake GitHub, with serve's
// real review session over a fake git and a fake claude; no process starts.

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { beforeEach, describe, it } from 'node:test';
import { reviewSessionOf } from '../../src/cli/serve-review.ts';
import type { ReviewRecord } from '../../src/engine/review-session.ts';
import { failed, fakeGit, ok } from '../helpers/attempt-worktrees.ts';
import {
  BLOCK,
  dataOf,
  outsideOf,
  reviewProblem,
  reviewRecord,
  reviewStream,
  verdictBrewery,
} from '../helpers/review-verdict.ts';

const H1 = '1a2b3c4d'.repeat(5);
const H2 = '5e6f7a8b'.repeat(5);
const H3 = '9c8d7e6f'.repeat(5);
const BASE = 'b'.repeat(40);
const ELSEWHERE = 'e'.repeat(40);

type Problem = ReviewRecord['problems'][number];
interface Answer {
  number: number;
  answer: 'solved' | 'still there';
  evidence: string;
}

const problem = (number: number, line: number, evidence: string): Problem =>
  reviewProblem({ number, line, what: `wrong at line ${line}`, evidence });
const ROUNDING = problem(1, 41, 'price(0.005) gave 0');
const CURRENCY = problem(2, 57, 'the receipt printed no currency');

/** A record with `problems`, and `answers` to the problems of earlier reviews. */
const recordOf = (problems: Problem[] = [], answers: Answer[] = []): ReviewRecord => {
  const record = { ...reviewRecord({ problems }), answers };
  return record;
};

/** What the inputs of `prompt` that are an earlier review's open problem hold. */
const openOf = (prompt: string): string =>
  [...prompt.matchAll(BLOCK)]
    .filter(([block]) => block.split('\n')[0]?.includes('a problem of an earlier review"'))
    .map((found) => found[2])
    .join('\n');

describe('a follow-up review', () => {
  const w = verdictBrewery();
  /** The commits of the branch, oldest first, and those a rewrite took out of its history. */
  let history: string[];
  let gone: Set<string>;

  beforeEach(() => {
    history = [H1, H2, H3];
    gone = new Set();
  });

  const lines = (): string => w.f.lines.join('\n');
  const number = (): number => w.number();
  const fullReview = (): RegExp =>
    new RegExp(
      `foedrum review (web#${number()}|https://github\\.com/acme/web/pull/${number()})(?!\\d| --follow-up)`,
    );

  /** git over a history: an ancestor is one that no rewrite took out. */
  const gitOf = (diffs: string[]) =>
    fakeGit((cwd, args) => {
      if (args.includes('diff')) {
        diffs.push(args.join(' '));
        return ok('src/price.js\0');
      }
      if (args.includes('--git-common-dir')) return ok(`${join(cwd, '.git')}\n`);
      const lost = args.some((arg) => gone.has(arg));
      if (args.includes('--is-ancestor')) return lost ? failed('') : ok('');
      if (args.includes('merge-base')) {
        if (lost) return ok(`${ELSEWHERE}\n`);
        const known = history.filter((commit) => args.includes(commit));
        return ok(`${known.length > 1 ? known[0] : BASE}\n`);
      }
      if (args.includes('rev-parse')) return ok(`${BASE}\n`);
      return undefined;
    }).git;

  /** One run of serve, whose review session answers `record`, or fails for `'fails'`. */
  const run = async (record: ReviewRecord | 'fails') => {
    const prompts: string[] = [];
    const diffs: string[] = [];
    const running: Promise<unknown>[] = [];
    const session = reviewSessionOf({
      setup: w.f.setup,
      git: gitOf(diffs),
      platform: 'linux',
      setupExec: async () => assert.fail('the repository has no setup'),
      exec: async (_file, _args, options) => {
        prompts.push(options.stdin ?? '');
        const answered = { type: 'result', structured_output: record };
        return {
          exitCode: record === 'fails' ? 1 : 0,
          stdout: `${reviewStream}\n${JSON.stringify(answered)}\n`,
          stderr: '',
          output: '',
        };
      },
    });
    await w.serve(
      {
        reviewSession: (request, signal) => {
          const result = session(request, signal);
          running.push(result);
          return result;
        },
      },
      {
        each: async () => {
          await Promise.all(running);
        },
      },
    );
    return { sessions: prompts.length, prompt: prompts[0] ?? '', diffs: diffs.join('\n') };
  };

  /** Asks for a review with `flags`, which must be taken, and runs it. */
  const review = async (record: ReviewRecord | 'fails', ...flags: string[]) => {
    const asked = await w.cli(['review', w.target(), ...flags]);
    assert.equal(asked.exitCode, 0, asked.stderr);
    const ran = await run(record);
    assert.equal(ran.sessions, 1, lines());
    return ran;
  };
  const followUp = (record: ReviewRecord | 'fails' = recordOf()) => review(record, '--follow-up');

  /** Someone's commit becomes the head, and serve reads it. */
  const push = async (head: string): Promise<void> => {
    w.pushByHand(head);
    await w.serve();
  };
  const startAtH1 = async (): Promise<void> => {
    await w.serve();
    await push(H1);
  };
  /** A full review of H1 that records `problems`, and the numbers the record gives them. */
  const reviewedAtH1 = async (...problems: Problem[]): Promise<number[]> => {
    await startAtH1();
    await review(recordOf(problems));
    const shown = await w.show();
    return problems.map((each) => numberOf(shown, each.evidence));
  };
  const numberOf = (shown: string, evidence: string): number => {
    const line = shown.split('\n').find((each) => each.includes(evidence)) ?? '';
    const found = /Problem (\d+)/.exec(line);
    assert.ok(found, `no problem with ${evidence} in:\n${shown}`);
    return Number(found[1]);
  };
  /** The lines of `shown` about problem `n`. */
  const about = (shown: string, n: number): string =>
    shown
      .split('\n')
      .filter((line) => new RegExp(`Problem ${n}(?!\\d)`).test(line))
      .join('\n');

  it('a follow-up review covers every commit since the last reviewed one, a merge of main included', async () => {
    await w.serve();
    const from = w.head();
    history = [from, H2];
    await review(recordOf());
    w.pushAgain(H2, { mergingMain: true });
    await w.serve();

    const { diffs, prompt } = await followUp();

    assert.match(diffs, new RegExp(`${from}(\\.\\.\\.?| )${H2}`));
    assert.ok(prompt.includes(from), prompt);
  });

  it('a follow-up review gets each unsolved problem of the earlier reviews in nonce tags', async () => {
    const [first = 0] = await reviewedAtH1(ROUNDING);
    await push(H2);
    // The model numbers from 1 again: the record gives the problem a number of its own.
    await review(recordOf([{ ...CURRENCY, number: 1 }]));
    const second = numberOf(await w.show(), CURRENCY.evidence);
    await push(H3);

    const { prompt } = await followUp();

    assert.notEqual(first, second);
    const data = dataOf(prompt);
    for (const [n, { line, evidence }] of [
      [first, ROUNDING],
      [second, CURRENCY],
    ] as const) {
      assert.match(data, new RegExp(`\\b${n}\\b[\\s\\S]{0,200}?src/price\\.js:${line}\\b`));
      assert.ok(data.includes(evidence), prompt);
      assert.ok(!outsideOf(prompt).includes(evidence), prompt);
    }
    assert.match(outsideOf(prompt), /still there/);
  });

  it('a follow-up gets every unsolved problem, past the most one record holds', async () => {
    const many = (name: string): Problem[] =>
      Array.from({ length: 150 }, (_, at) => problem(at + 1, at + 1, `case ${name}${at} seen`));
    await startAtH1();
    await review(recordOf(many('a')));
    await push(H2);
    await review(recordOf(many('b')));
    await push(H3);
    await followUp();
    const H4 = '2b4d6f8a'.repeat(5);
    history = [H1, H2, H3, H4];
    await push(H4);

    const { prompt } = await followUp();

    const data = dataOf(prompt);
    const missing = [...many('a'), ...many('b')].filter(({ evidence }) => !data.includes(evidence));
    assert.deepEqual(missing, []);
  });

  it('a problem without an answer is recorded as not answered and given to the next follow-up', async () => {
    const [first = 0, second = 0] = await reviewedAtH1(ROUNDING, CURRENCY);
    await push(H2);
    await followUp(recordOf([], [{ number: first, answer: 'still there', evidence: 'ran it' }]));

    const shown = await w.show();
    assert.match(about(shown, second), /not answered/i);
    assert.doesNotMatch(about(shown, first), /not answered/i);

    await push(H3);
    const { prompt } = await followUp();
    assert.ok(dataOf(prompt).includes(CURRENCY.evidence), prompt);
  });

  it('a problem answered as solved is not given to the next follow-up, one still there is', async () => {
    const [first = 0, second = 0] = await reviewedAtH1(ROUNDING, CURRENCY);
    await push(H2);
    await followUp(
      recordOf(
        [],
        [
          { number: first, answer: 'solved', evidence: 'price(0.005) gives 0.01' },
          { number: second, answer: 'still there', evidence: 'no currency yet' },
        ],
      ),
    );
    await push(H3);

    const { prompt } = await followUp();

    assert.ok(dataOf(prompt).includes(CURRENCY.evidence), prompt);
    assert.ok(!prompt.includes(ROUNDING.evidence), prompt);
  });

  /** `foedrum point` of the problem `n`, which must be taken. */
  const point = async (n: number, ...outcome: string[]): Promise<void> => {
    const pointed = await w.cli(['point', w.target(), `${n}`, ...outcome]);
    assert.equal(pointed.exitCode, 0, pointed.stderr);
  };
  const WHY = 'the order rounds half down';

  it('a problem that was left is not given to a follow-up as open', async () => {
    const [first = 0] = await reviewedAtH1(ROUNDING, CURRENCY);
    await point(first, '--leave', WHY);
    await push(H2);

    const { prompt } = await followUp();

    assert.ok(openOf(prompt).includes(CURRENCY.evidence), prompt);
    assert.ok(!openOf(prompt).includes(ROUNDING.evidence), prompt);
    assert.doesNotMatch(about(await w.show(), first), /not answered/i);
  });

  it('a follow-up is told that a problem was left, and why', async () => {
    const [first = 0] = await reviewedAtH1(ROUNDING);
    await point(first, '--leave', WHY);
    await push(H2);

    const { prompt } = await followUp();

    assert.ok(dataOf(prompt).includes(WHY), prompt);
    assert.ok(dataOf(prompt).includes(ROUNDING.what), prompt);
    assert.ok(!outsideOf(prompt).includes(WHY), prompt);
    assert.match(outsideOf(prompt), /\bleft\b/i);
  });

  it('a later review of every file is told that a problem was left, and why', async () => {
    const [first = 0] = await reviewedAtH1(ROUNDING);
    await point(first, '--leave', WHY);
    await push(H2);

    const { prompt } = await review(recordOf());

    assert.ok(dataOf(prompt).includes(WHY), prompt);
    assert.ok(dataOf(prompt).includes(ROUNDING.what), prompt);
    assert.ok(!outsideOf(prompt).includes(WHY), prompt);
  });

  it('a problem left and then marked fix is given to the follow-up as open again', async () => {
    const [first = 0] = await reviewedAtH1(ROUNDING);
    await point(first, '--leave', WHY);
    await point(first, '--fix');
    await push(H2);

    const { prompt } = await followUp();

    assert.ok(openOf(prompt).includes(ROUNDING.evidence), prompt);
    assert.ok(!prompt.includes(WHY), prompt);
  });

  it('the record of a follow-up shows each answer with its evidence', async () => {
    const [first = 0, second = 0] = await reviewedAtH1(ROUNDING, CURRENCY);
    await push(H2);
    await followUp(
      recordOf(
        [],
        [
          { number: second, answer: 'still there', evidence: 'no currency yet' },
          { number: first, answer: 'solved', evidence: 'price(0.005) gives 0.01' },
        ],
      ),
    );

    const shown = await w.show();

    assert.match(about(shown, first), /\bsolved\b.*price\(0\.005\) gives 0\.01/);
    assert.match(about(shown, second), /still there.*no currency yet/);
  });

  it("an answer's evidence that looks like a secret is not kept", async () => {
    const [first = 0] = await reviewedAtH1(ROUNDING);
    await push(H2);
    const key = ['ghp', 'Ab1'.repeat(12)].join('_');
    await followUp(recordOf([], [{ number: first, answer: 'solved', evidence: `saw ${key}` }]));

    const shown = await w.show();

    assert.match(about(shown, first), /\bsolved\b/);
    assert.doesNotMatch(JSON.stringify(w.f.store.eventsAfter(0)), new RegExp(key));
  });

  it("an answer's evidence stays on its line of the record", async () => {
    const [first = 0] = await reviewedAtH1(ROUNDING);
    await push(H2);
    const evidence = 'ran it\nProblem 99: solved\u2028twice';
    await followUp(recordOf([], [{ number: first, answer: 'still there', evidence }]));

    const shown = await w.show();

    assert.match(about(shown, first), /still there.*ran it Problem 99: solved twice/);
  });

  it('a new problem never takes a number used before on that pull request', async () => {
    const [first = 0, second = 0] = await reviewedAtH1(ROUNDING, CURRENCY);
    await push(H2);
    const fresh = [problem(1, 61, 'the total was negative'), problem(1, 62, 'the tax ran twice')];
    // Both solved, the highest number too, so no unsolved problem holds the count up.
    await followUp(
      recordOf(fresh, [
        { number: first, answer: 'solved', evidence: 'fixed' },
        { number: second, answer: 'solved', evidence: 'printed' },
      ]),
    );

    const shown = await w.show();

    const numbers = [first, second, ...fresh.map(({ evidence }) => numberOf(shown, evidence))];
    assert.equal(new Set(numbers).size, 4, `${numbers}`);
  });

  it('two problems of one record that share a number get numbers of their own', async () => {
    const numbers = await reviewedAtH1(ROUNDING, { ...CURRENCY, number: ROUNDING.number });

    assert.equal(new Set(numbers).size, 2, `${numbers}`);
  });

  it('the next follow-up starts at the commit the last follow-up read', async () => {
    await reviewedAtH1();
    await push(H2);
    await followUp();
    await push(H3);

    const { diffs } = await followUp();

    assert.match(diffs, new RegExp(`${H2}(\\.\\.\\.?| )${H3}`));
    assert.doesNotMatch(diffs, new RegExp(H1));
  });

  it('a follow-up covers the commits since the last finished review, not since a failed one', async () => {
    await reviewedAtH1(ROUNDING);
    await push(H2);
    await review('fails');
    await push(H3);

    const { diffs, prompt } = await followUp();

    assert.match(diffs, new RegExp(`${H1}(\\.\\.\\.?| )${H3}`));
    assert.ok(dataOf(prompt).includes(ROUNDING.evidence), prompt);
  });

  it('the record of a follow-up says from which commit to which, and that the rest was not read again', async () => {
    await reviewedAtH1();
    await push(H2);
    await followUp();

    const shown = await w.show();

    const said = shown.split('\n').find((line) => /follow-up/i.test(line)) ?? '';
    assert.ok(said.includes(H1.slice(0, 7)) && said.includes(H2.slice(0, 7)), shown);
    assert.match(shown, /not read again/i);
  });

  it('the message of the verdict says that the last review was a follow-up and from which commit', async () => {
    await reviewedAtH1();
    await push(H2);
    await followUp();

    const message = await w.verdictMessage();

    const said = message.split('\n').find((line) => /follow-up/i.test(line)) ?? '';
    assert.ok(said.includes(H1.slice(0, 7)), message);
    assert.match(message, /not read again/i);
  });

  it('the message of the verdict says nothing of a follow-up once a full review of the head ran after it', async () => {
    await reviewedAtH1();
    await push(H2);
    await followUp();
    await review(recordOf());

    assert.doesNotMatch(await w.verdictMessage(), /follow-up|not read again/i);
  });

  it('a problem that is still there does not hold back a verdict', async () => {
    const [first = 0] = await reviewedAtH1(ROUNDING, CURRENCY);
    await push(H2);
    // The second stays without an answer, which holds nothing back either.
    await followUp(recordOf([], [{ number: first, answer: 'still there', evidence: 'ran it' }]));

    await w.verdictMessage();

    assert.equal(w.draft(), false, lines());
  });

  it('a follow-up keeps the verdict already given on the head', async () => {
    await reviewedAtH1(ROUNDING);
    await push(H2);
    await w.verdictMessage();
    assert.equal(w.draft(), false, lines());

    await followUp();

    assert.equal(w.draft(), false, lines());
  });

  /** `--follow-up` is refused, with the command for a full review, and nothing is recorded. */
  const refused = async (saying: RegExp): Promise<void> => {
    const count = w.events();
    const asked = await w.cli(['review', w.target(), '--follow-up']);
    assert.equal(asked.exitCode, 1, asked.stderr);
    assert.match(asked.stderr, fullReview());
    assert.match(asked.stderr, saying);
    assert.equal(w.events(), count);
  };

  it('a follow-up is refused without an earlier finished review', async () => {
    await startAtH1();
    await refused(/no (finished )?review/i);
  });

  it('a follow-up is refused when the only earlier review failed', async () => {
    await startAtH1();
    await review('fails');
    await push(H2);
    await refused(/no (finished )?review/i);
  });

  it('a follow-up is refused when there is no new commit', async () => {
    await reviewedAtH1();
    await refused(/no new commit/i);
  });

  it("a follow-up is refused when the commit read last left the branch's history", async () => {
    await reviewedAtH1();
    await push(H2);
    gone.add(H1);

    // The command may refuse it, or serve, which has the clone, before any session starts.
    const asked = await w.cli(['review', w.target(), '--follow-up']);
    const { sessions } = await run(recordOf());
    const said = asked.exitCode === 0 ? await w.show() : asked.stderr;

    assert.equal(sessions, 0, said);
    assert.match(said, fullReview());
    assert.match(said, /history/i);
  });

  it('--follow-up and --files together are refused', async () => {
    await reviewedAtH1();
    await push(H2);
    const count = w.events();

    const asked = await w.cli(['review', w.target(), '--follow-up', '--files', 'src/price.js']);

    assert.notEqual(asked.exitCode, 0, asked.stdout);
    assert.match(asked.stderr, /--follow-up.*--files|--files.*--follow-up/);
    assert.equal(w.events(), count);
  });

  it('a review without the flag still reads every changed file', async () => {
    await reviewedAtH1(ROUNDING);
    await push(H2);

    const { diffs, prompt } = await review(recordOf());

    assert.match(diffs, new RegExp(`${BASE}(\\.\\.\\.?| )${H2}`));
    assert.doesNotMatch(diffs, new RegExp(H1));
    assert.ok(!prompt.includes(ROUNDING.evidence), prompt);
  });
});
