// The score of a problem, whether its case was run or only read, and what a review is told: what a
// problem is, and the kept house-yeast rules. Through runServe and runCli on a fake GitHub, the
// review session over a fake git and a fake claude, and the schema; no process starts.

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { formatRule } from '../../src/brewers/house-yeast.ts';
import { reviewPrompt } from '../../src/brewers/review-session.ts';
import { reviewSessionOf } from '../../src/cli/serve-review.ts';
import { ReviewAnswer } from '../../src/schemas/review.ts';
import { fakeGit, ok } from '../helpers/attempt-worktrees.ts';
import {
  dataOf,
  outsideOf,
  problemShown,
  reviewDone,
  reviewProblem,
  reviewRecord,
  reviewStream,
  verdictBrewery,
  wayBackSetup,
} from '../helpers/review-verdict.ts';

/** A command the captured stream of the review ran. */
const RAN = 'git diff --stat HEAD~1 HEAD';

describe('the score of a problem a review records', () => {
  const w = verdictBrewery();

  const shownOf = async (problem: ReturnType<typeof reviewProblem>): Promise<string> =>
    problemShown(await w.show(), problem.evidence).text;

  it('a problem says whether it was run or only read, beside its score', async () => {
    const ran = reviewProblem({
      evidence: 'the diff holds no test',
      checked: 'run',
      command: RAN,
      confidence: 0.85,
    });
    const read = reviewProblem({ number: 2, evidence: 'line 8 compares with >', confidence: 0.35 });
    await w.reviewedWith(reviewDone(reviewRecord({ problems: [ran, read] })));

    const first = await shownOf(ran);
    assert.match(first, /0\.85/);
    assert.match(first, /\b(ran|run)\b/i);
    assert.ok(first.includes(RAN), first);
    assert.doesNotMatch(first, /not shown/i);
    const second = await shownOf(read);
    assert.match(second, /0\.35/);
    assert.match(second, /\bread\b/i);
    assert.doesNotMatch(second, /\bran\b/i);
  });

  it('a problem whose named command is not in the events is marked as not shown and kept', async () => {
    const claimed = reviewProblem({
      evidence: 'the suite failed at line 8',
      checked: 'run',
      command: 'npm test',
    });
    await w.reviewedWith(reviewDone(reviewRecord({ problems: [claimed] })));

    const shown = await shownOf(claimed);
    assert.match(shown, /not shown/i);
    assert.doesNotMatch(shown, /\bran\b|\bwas run\b/i);
  });

  it('a problem that says it was run and names no command is kept and not shown as run', async () => {
    const claimed = reviewProblem({ evidence: 'saw it fail', checked: 'run' });
    await w.reviewedWith(reviewDone(reviewRecord({ problems: [claimed] })));

    const shown = await shownOf(claimed);
    assert.match(shown, /not shown/i);
    assert.doesNotMatch(shown, /\bran\b|\bwas run\b/i);
  });

  it('the command of a problem that looks like a secret is not kept', async () => {
    const key = ['ghp', 'Ab1'.repeat(12)].join('_');
    const leaking = reviewProblem({
      evidence: 'the call answered 401',
      checked: 'run',
      command: `curl -H "x-key: ${key}" localhost`,
    });
    await w.reviewedWith(reviewDone(reviewRecord({ problems: [leaking] })));

    assert.match(await shownOf(leaking), /not shown/i);
    assert.ok(!JSON.stringify(w.f.store.eventsAfter(0)).includes(key), 'the key is in the log');
  });

  it('a high score sends nothing back by itself', async () => {
    w.f.setup = wayBackSetup(w.f.dir.path);
    const sure = reviewProblem({ confidence: 0.99 });
    await w.reviewedWith(reviewDone(reviewRecord({ problems: [sure] })));
    await w.serve();

    assert.match(await shownOf(sure), /0\.99/);
    assert.equal(w.f.plans.length, 1, 'the brewers were asked again');
    await w.verdictMessage();
    assert.equal(w.draft(), false, w.f.lines.join('\n'));
  });

  /** The paths of the issues of the record that holds one problem with `fields`. */
  const refusedAt = (fields: Record<string, unknown>): string[] => {
    const read = ReviewAnswer.safeParse(
      reviewRecord({ problems: [{ ...reviewProblem(), ...fields }] }),
    );
    return read.success ? [] : read.error.issues.map(({ path }) => path.join('.'));
  };

  it('takes a score from 0 to 1 and none outside', () => {
    assert.deepEqual(refusedAt({ confidence: 0 }), []);
    assert.deepEqual(refusedAt({ confidence: 1 }), []);
    assert.deepEqual(refusedAt({ confidence: 1.01 }), ['problems.0.confidence']);
    assert.deepEqual(refusedAt({ confidence: -0.01 }), ['problems.0.confidence']);
  });

  it('asks each problem of a review for its score and whether it was run or read', () => {
    assert.deepEqual(refusedAt({ confidence: undefined }), ['problems.0.confidence']);
    assert.deepEqual(refusedAt({ checked: undefined }), ['problems.0.checked']);
    assert.deepEqual(refusedAt({ checked: 'guessed' }), ['problems.0.checked']);
  });
});

describe('what a review is told', () => {
  const w = verdictBrewery();

  const instructions = (): string =>
    outsideOf(
      reviewPrompt({ issue: 'an issue', pullRequest: 'a text', comments: [], brief: 'a brief' }),
    ).replace(/\s+/g, ' ');

  it('says what is a problem, and leaves out taste and style no rule asks for', () => {
    const said = instructions();
    for (const part of [/goes wrong/i, /issue is not met/i, /untrue/i, /taste/i, /style/i]) {
      assert.match(said, part);
    }
  });

  it('says to follow the kept rules, and to report nothing a rule settles', () => {
    const said = instructions();
    assert.match(said, /house-?yeast/i);
    assert.match(said, /\bfollow\b/i);
    assert.match(said, /\bsettle/i);
  });

  const head = '1a2b3c4d'.repeat(5);
  const base = 'b'.repeat(40);

  const rule = (
    id: string,
    body: string,
    scope: { globs?: string[]; lens?: string } = {},
  ): string =>
    formatRule(
      {
        id,
        scope,
        kind: 'semantic',
        source: 'the review of pull request 12',
        because: 'it was seen twice',
        created: '2026-10-01',
        status: 'active',
      },
      body,
    );

  it('a review gets the kept rules for the files the pull request changes', async () => {
    const kept: Record<string, string> = {
      'money-in-cents': rule('money-in-cents', 'MARK-CENTS', { globs: ['src/**'] }),
      'pages-say-why': rule('pages-say-why', 'MARK-PAGES', { globs: ['docs/**'] }),
      // A review reads for every lens, so a rule one lens of a brew would get is its too.
      'tests-can-fail': rule('tests-can-fail', 'MARK-LENS', { lens: 'test-design' }),
    };
    // The pull request's own head adds a rule, which is not kept yet.
    const added: Record<string, string> = {
      'trust-the-change': rule('trust-the-change', 'MARK-ADDED'),
    };
    const blobs = new Map<string, string>();
    const { git, options } = fakeGit((cwd, args) => {
      if (args.includes('ls-tree') && args.some((arg) => arg.includes('.foedrum/house-yeast'))) {
        const rules = args.some((arg) => arg.includes(head)) ? added : kept;
        return ok(
          Object.entries(rules)
            .map(([id, text]) => {
              const blob = Buffer.from(id).toString('hex').padEnd(40, '0').slice(0, 40);
              blobs.set(blob, text);
              return `100644 blob ${blob}\t.foedrum/house-yeast/${id}.md\0`;
            })
            .join(''),
        );
      }
      if (args.includes('--batch')) {
        const asked = (options.at(-1)?.stdin ?? '').split('\n').filter((line) => line !== '');
        return ok(
          asked
            .map((blob) => {
              const text = blobs.get(blob) ?? '';
              return `${blob} blob ${Buffer.byteLength(text)}\n${text}\n`;
            })
            .join(''),
        );
      }
      if (args.includes('diff')) return ok('src/price.js\0');
      if (args.includes('--git-common-dir')) return ok(`${join(cwd, '.git')}\n`);
      if (args.includes('merge-base') || args.includes('rev-parse')) return ok(`${base}\n`);
      return undefined;
    });
    let prompt = '';
    const session = reviewSessionOf({
      setup: {
        ...w.f.setup,
        houseYeast: [
          { path: 'house-yeast/plain-words.md', text: rule('plain-words', 'MARK-BREWERY') },
        ],
      },
      git,
      platform: 'linux',
      setupExec: async () => assert.fail('the repository has no setup'),
      exec: async (_file, _args, given) => {
        prompt = given.stdin ?? '';
        const answered = { type: 'result', structured_output: reviewRecord() };
        const stdout = `${reviewStream}\n${JSON.stringify(answered)}\n`;
        return { exitCode: 0, stdout, stderr: '', output: '' };
      },
    });

    const result = await session(
      {
        batchId: '12-1',
        pullRequest: 'https://github.com/acme/web/pull/1',
        head,
        inputs: { issue: 'an issue', pullRequest: 'a text', comments: [], brief: 'a brief' },
      },
      new AbortController().signal,
    );

    assert.equal(result.kind, 'done', JSON.stringify(result));
    const data = dataOf(prompt);
    assert.ok(data.includes('MARK-CENTS'), prompt);
    assert.ok(data.includes('MARK-BREWERY'), prompt);
    assert.ok(data.includes('MARK-LENS'), prompt);
    assert.ok(!prompt.includes('MARK-PAGES'), prompt);
    assert.ok(!prompt.includes('MARK-ADDED'), prompt);
  });
});
