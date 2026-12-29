// The edges of what a review's problems feed: a point with no place, too many points, `point`'s
// refusals, rules the Brewery keeps for a repository, a lesson's evidence and line, and the reads
// for what reviews missed. Through runCli and runServe on a fake GitHub, a fake git and claude; no
// process starts.

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { formatRule } from '../../src/brewers/house-yeast.ts';
import type { ServeShell } from '../../src/cli/serve.ts';
import { reviewSessionOf } from '../../src/cli/serve-review.ts';
import { createCommandLog } from '../../src/engine/command-log.ts';
import { fold } from '../../src/engine/fold.ts';
import { learningQuestion } from '../../src/engine/learning-list.ts';
import { learningsInput } from '../../src/engine/learnings.ts';
import { recordMisses } from '../../src/engine/review-misses.ts';
import { LONGEST_SAID } from '../../src/engine/verdict-post.ts';
import { createGitHubClient } from '../../src/github/client.ts';
import { createGitHubReads } from '../../src/github/reads.ts';
import { githubMissReader } from '../../src/github/review-misses.ts';
import type { LearningProposal } from '../../src/schemas/learning-list.ts';
import { fakeGit, ok } from '../helpers/attempt-worktrees.ts';
import { problemDecidedEvent } from '../helpers/events.ts';
import { fakeFetch } from '../helpers/fake-fetch.ts';
import { ghOver } from '../helpers/fake-gh.ts';
import { proposalOf } from '../helpers/learning-store.ts';
import { reviewedBatch } from '../helpers/review-lessons.ts';
import {
  dataOf,
  reviewDone,
  reviewProblem,
  reviewRecord,
  reviewStream,
  verdictBrewery,
  wayBackSetup,
} from '../helpers/review-verdict.ts';

/** After every review these tests run. */
const AFTER = '2026-10-18T00:00:00.000Z';

describe('the edges of the problems a review records', () => {
  const w = verdictBrewery();

  /** Serve brews a pull request a send-back can reach, and its review records `problems`. */
  const reviewedWithWayBack = async (
    problems: ReturnType<typeof reviewProblem>[],
  ): Promise<void> => {
    w.f.setup = wayBackSetup(w.f.dir.path);
    await w.serve({}, { base: true });
    await w.review();
    await w.serve(
      { reviewSession: async () => reviewDone(reviewRecord({ problems })) },
      { base: true },
    );
  };
  const sendBack = (...points: string[]) =>
    w.cli(['send-back', w.target(), 'Mend these.', '--points', ...points]);

  it('a problem with no file and no line reaches the brewers with a place that says so', async () => {
    await reviewedWithWayBack([reviewProblem({ path: '', line: 0 })]);
    const before = w.f.plans.length;

    const sent = await sendBack('1');

    assert.equal(sent.exitCode, 0, sent.stderr);
    // The fake gives a comment no node id, so the outdated brief's comment reads as deleted.
    const fetch: typeof globalThis.fetch = async (input, init) =>
      (init?.method ?? 'GET') === 'GET' &&
      /\/repos\/acme\/web\/issues\/comments\/\d/.test(`${input}`)
        ? new Response('{"message":"Not Found"}', { status: 404 })
        : w.f.api.fetch(input, init);
    await w.serve({ fetch } as Partial<ServeShell>, { base: true });
    const prompt = w.f.plans[before]?.prompt ?? assert.fail(w.f.lines.join('\n'));
    assert.match(dataOf(prompt), /to fix, at \(no file named\):$/m);
  });

  it('a note takes 30 points, and 31 are refused with nothing sent back', async () => {
    const numbers = Array.from({ length: 31 }, (_, at) => at + 1);
    await reviewedWithWayBack(numbers.map((number) => reviewProblem({ number })));
    const count = w.events();

    const many = await sendBack(...numbers.map(String));

    assert.equal(many.exitCode, 1, many.stdout);
    assert.match(many.stderr, /at most 30 points/);
    assert.equal(w.events(), count);
    const fitting = await sendBack(...numbers.slice(1).map(String));
    assert.equal(fitting.exitCode, 0, fitting.stderr);
  });

  it('a reason past what may be said is refused, one that long is kept', async () => {
    await w.reviewedWith(reviewDone(reviewRecord({ problems: [reviewProblem()] })));
    const leave = (why: string) => w.cli(['point', w.target(), '1', '--leave', why]);
    const count = w.events();

    const long = await leave('a'.padEnd(LONGEST_SAID + 1, ' b'));

    assert.equal(long.exitCode, 1, long.stdout);
    assert.match(long.stderr, new RegExp(`at most ${LONGEST_SAID} characters`));
    assert.equal(w.events(), count);
    const fitting = await leave('ab'.padEnd(LONGEST_SAID, ' b'));
    assert.equal(fitting.exitCode, 0, fitting.stderr);
  });

  it('point of a pull request the Brewery did not open is refused', async () => {
    await w.reviewedWith(reviewDone(reviewRecord({ problems: [reviewProblem()] })));
    const count = w.events();

    const asked = await w.cli(['point', 'web#999', '1', '--fix']);

    assert.equal(asked.exitCode, 1, asked.stdout);
    assert.match(asked.stderr, /web#999/);
    assert.equal(w.events(), count);
  });

  it('a review of a repository whose rules the Brewery keeps is given that folder of them', async () => {
    const rule = (id: string, body: string): string =>
      formatRule(
        {
          id,
          scope: {},
          kind: 'semantic',
          source: 'the review of pull request 12',
          because: 'it was seen twice',
          created: '2026-10-01',
          status: 'active',
        },
        body,
      );
    const base = 'b'.repeat(40);
    const { git } = fakeGit((cwd, args) => {
      // The Brewery keeps this repository's rules, so a listing of its tree fails the review.
      if (args.includes('ls-tree') && args.some((arg) => arg.includes('.foedrum/house-yeast'))) {
        return assert.fail('the rules of the repository were read from its tree');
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
        repositories: w.f.setup.repositories.map((each) => ({ ...each, houseYeast: 'brewery' })),
        houseYeast: [
          { path: 'house-yeast/acme/web/cents.md', text: rule('cents', 'MARK-WEB') },
          { path: 'house-yeast/acme/tool/pages.md', text: rule('pages', 'MARK-TOOL') },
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
        head: '1a2b3c4d'.repeat(5),
        inputs: { issue: 'an issue', pullRequest: 'a text', comments: [], brief: 'a brief' },
      },
      new AbortController().signal,
    );

    assert.equal(result.kind, 'done', JSON.stringify(result));
    assert.ok(dataOf(prompt).includes('MARK-WEB'), prompt);
    assert.ok(!prompt.includes('MARK-TOOL'), prompt);
  });

  it('a repository whose issues cannot be read is said, and the others are still read', async () => {
    await w.reviewedWith(reviewDone());
    const issues = w.f.api.issues['acme/web'] ?? [];
    w.f.api.issues['acme/web'] = issues;
    issues.push({
      number: 90,
      labels: [],
      author: 'ann',
      title: 'A bug',
      body: `Missed in acme/web#${w.number()}`,
      created: AFTER,
    });
    const fetch: typeof globalThis.fetch = async (input, init) =>
      /\/repos\/acme\/brewery\/issues\?state=all&sort=updated/i.test(`${input}`)
        ? new Response('{"message":"Not Found"}', { status: 404 })
        : w.f.api.fetch(input, init);

    await w.serve({ fetch } as Partial<ServeShell>);

    const printed = await w.cli(['lenses']);
    assert.match(printed.stdout, /acme\/web#90$/m);
    assert.match(
      w.f.lines.join('\n'),
      /reading the issues of acme\/brewery for what reviews missed/i,
    );
  });

  it('the next read of a repository goes on from the latest update the last one found', async () => {
    await w.reviewedWith(reviewDone());
    const asked: string[] = [];
    const found = (number: number, updated: string) => ({
      number,
      author: 'ann',
      created: AFTER,
      updated,
      body: '',
    });
    const updates: Record<string, ReturnType<typeof found>[]> = {
      'acme/web': [found(90, '2026-10-19T00:00:00.000Z'), found(91, '2026-10-22T00:00:00.000Z')],
      'acme/brewery': [found(12, '2026-10-20T00:00:00.000Z')],
    };
    const options = {
      log: createCommandLog({ store: w.f.store, recipes: w.f.setup.recipes }),
      reader: {
        updated: async (repo: string, since: string) => {
          asked.push(`${repo} ${since}`);
          return updates[repo] ?? [];
        },
      },
      repos: ['acme/web', 'acme/brewery'],
      users: ['ann'],
      cursors: new Map<string, string>(),
      clock: () => new Date(AFTER),
      failed: (what: string) => assert.fail(what),
    };

    await recordMisses(options, new AbortController().signal);
    await recordMisses(options, new AbortController().signal);

    assert.deepEqual(asked.slice(2), [
      'acme/web 2026-10-22T00:00:00.000Z',
      'acme/brewery 2026-10-20T00:00:00.000Z',
    ]);
  });

  it('a read that finds nothing goes on from the same time, and a stopped serve reads none', async () => {
    await w.reviewedWith(reviewDone());
    const asked: string[] = [];
    const busy = { number: 90, author: 'ann', created: AFTER, body: '' };
    const options = {
      log: createCommandLog({ store: w.f.store, recipes: w.f.setup.recipes }),
      reader: {
        updated: async (repo: string, since: string) => {
          asked.push(`${repo} ${since}`);
          return repo === 'acme/web' ? [{ ...busy, updated: '2026-10-22T00:00:00.000Z' }] : [];
        },
      },
      repos: ['acme/web', 'acme/brewery'],
      users: ['ann'],
      cursors: new Map<string, string>(),
      clock: () => new Date(AFTER),
      failed: (what: string) => assert.fail(what),
    };

    await recordMisses(options, new AbortController().signal);
    await recordMisses(options, new AbortController().signal);
    const stopped = new AbortController();
    stopped.abort();
    await recordMisses(options, stopped.signal);

    assert.equal(asked.length, 4, asked.join('\n'));
    // The quiet repository goes on from where both started, not from the busy one's update.
    const start = asked[0]?.split(' ')[1];
    assert.deepEqual([asked[1], asked[3]], [`acme/brewery ${start}`, `acme/brewery ${start}`]);
  });
});

describe('a lesson of a problem with no line and no reason', () => {
  const { line: _line, ...unplaced } = reviewProblem({ number: 1, what: 'wrong case 1' });
  const { why: _why, ...fixed } = problemDecidedEvent({
    batchId: '12-1',
    number: 1,
    outcome: 'fix',
    always: true,
  });
  const state = fold([
    ...reviewedBatch([
      unplaced as ReturnType<typeof reviewProblem>,
      reviewProblem({ number: 2, what: 'wrong case 2' }),
    ]),
    fixed,
    problemDecidedEvent({ batchId: '12-1', number: 2, why: 'a rate', always: true }),
  ]);

  it('is told the cropper with neither', () => {
    const [line] = learningsInput(state, [])
      .text.split('\n')
      .filter((each) => each.includes('lesson#1'));

    assert.equal(
      line,
      '12-1 lesson#1: said by a person (ada): always fix: src/price.js: wrong case 1',
    );
  });

  it('is the evidence of a proposal that cites it, and a lesson the store lacks is none', () => {
    const sources = [
      { batch: '12-1', lesson: 1 },
      { batch: '12-1', lesson: 2 },
      { batch: '12-1', lesson: 9 },
      { batch: '99-1', lesson: 1 },
    ] as unknown as LearningProposal['sources'];
    const proposal = proposalOf('cents', 'Money is counted in cents', sources, { recipe: 'nip' });

    const asked = JSON.stringify(learningQuestion([proposal], [], state).options);

    const shown = asked.replaceAll('\\"', '"');
    assert.ok(
      shown.includes('evidence 12-1 lesson#1: "wrong case 1" (always fix), said by a person'),
      shown,
    );
    assert.ok(
      shown.includes(
        'evidence 12-1 lesson#2: "wrong case 2" (always leave: "a rate"), said by a person',
      ),
      shown,
    );
    assert.doesNotMatch(shown, /evidence (12-1 lesson#9|99-1)/);
  });
});

describe('the read of the issues that may name a miss', () => {
  const since = '2026-10-01T00:00:00.000Z';
  const reading = (answer: { status: number; body: unknown }) => {
    const { fetch } = fakeFetch([answer]);
    const reads = createGitHubReads(createGitHubClient({ exec: ghOver(fetch).exec }));
    return githubMissReader(reads).updated('acme/web', since);
  };

  it('reads no author of a deleted account and no body of an empty issue or a pull request', async () => {
    const times = { created_at: '2026-10-02T00:00:00Z', updated_at: '2026-10-03T00:00:00Z' };

    const found = await reading({
      status: 200,
      body: [
        { number: 5, user: null, body: null, ...times },
        { number: 6, user: { login: 'ann' }, body: 'Missed in it', pull_request: {}, ...times },
      ],
    });

    const read = { created: '2026-10-02T00:00:00.000Z', updated: '2026-10-03T00:00:00.000Z' };
    assert.deepEqual(found, [
      { number: 5, author: '', body: '', ...read },
      { number: 6, author: 'ann', body: '', ...read },
    ]);
  });

  it('fails on a refused read, naming the repository', async () => {
    await assert.rejects(reading({ status: 404, body: { message: 'Not Found' } }), /acme\/web/);
  });
});
