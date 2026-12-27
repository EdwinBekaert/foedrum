// `foedrum review`: a person asks for a review of a pull request's head, serve runs it as a session
// of its own, and its record says what the session's events show. Through runServe and runCli on a
// fake GitHub, with a fake session over a captured claude stream; no process starts.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { MergeTreeResult } from '../../src/engine/base-check.ts';
import { createCommandLog } from '../../src/engine/command-log.ts';
import type { ReviewRequest, ReviewResult } from '../../src/engine/review-session.ts';
import { BARKEEPER } from '../helpers/barkeeper.ts';
import { linux, windows } from '../helpers/doctor-facts.ts';
import {
  fakeReviews,
  handHead,
  heldReviews,
  outsideCode,
  readFiles,
  reviewDone,
  reviewRecord,
  reviewStream,
  verdictBrewery,
  webSetup,
} from '../helpers/review-verdict.ts';
import { t0 } from '../helpers/serve-fixture.ts';

const CHANGED = ['src/price.js', 'src/receipt.js'];
/** How a record says it was asked for some files alone. */
const NAMED_ONLY = /named files only|only (the )?named files/i;

/** The captured stream with `change` made to each of its content blocks. */
const streamWith = (change: (block: Record<string, unknown>) => void): string =>
  reviewStream
    .split('\n')
    .map((line) => {
      if (line === '') return line;
      const event = JSON.parse(line) as { message?: { content?: unknown } };
      const content = event.message?.content;
      if (Array.isArray(content)) content.forEach(change);
      return JSON.stringify(event);
    })
    .join('\n');

/** The captured stream, whose first command is `command` instead. */
const streamRunning = (command: string): string =>
  streamWith((block) => {
    const input = block.input as { command?: string } | undefined;
    if (input?.command?.startsWith('git log') === true) input.command = command;
  });

describe('a review session of a pull request', () => {
  const w = verdictBrewery();

  const ok = (result: { exitCode: number; stderr: string }): void =>
    assert.equal(result.exitCode, 0, result.stderr);
  const lines = (): string => w.f.lines.join('\n');
  const url = (at = 0): string => `https://github.com/acme/web/pull/${w.number(at)}`;
  /** The lines of `text` that hold `part`, of which there must be one. */
  const linesOf = (text: string, part: string | RegExp): string[] => {
    const found = text
      .split('\n')
      .filter((line) => (typeof part === 'string' ? line.includes(part) : part.test(line)));
    assert.ok(found.length > 0, `no line holds ${part} in:\n${text}`);
    return found;
  };
  const shownAs = (text: string, part: string | RegExp): void => {
    for (const line of linesOf(text, part)) assert.doesNotMatch(line, /not shown/i);
  };
  const notShown = (text: string, part: string | RegExp): void => {
    assert.match(linesOf(text, part).join('\n'), /not shown/i, `${part} in:\n${text}`);
  };

  /** `request` asks for a whole review of `head` of the first pull request. */
  const askedFor = (request: ReviewRequest | undefined, head: string): void => {
    assert.equal(request?.batchId, '12-1');
    assert.equal(request?.pullRequest, url());
    assert.equal(request?.head, head);
    assert.equal(request?.files, undefined);
  };

  /** Serve brews the pull request; then each of `results` is asked for and run, in turn. */
  const reviewedWith = async (...results: ReviewResult[]) => {
    await w.serve();
    for (const result of results) {
      await w.review();
      await w.serve({ reviewSession: async () => result });
    }
  };
  /** The one message of the Barkeeper's verdict on the present head. */
  const verdictOn = async (): Promise<string> => {
    ok(await w.ready());
    await w.serve();
    const posted = w.verdicts().at(-1);
    assert.ok(posted, `${w.comments().join('\n')}\n${lines()}`);
    return posted;
  };

  it('Foedrum starts no review by itself', async () => {
    const { asked, reviewSession } = fakeReviews();
    await w.serve({ reviewSession });
    w.pushByHand();
    await w.serve({ reviewSession });
    assert.deepEqual(asked, []);

    await w.review();
    await w.serve({ reviewSession });
    await w.serve({ reviewSession });
    assert.equal(asked.length, 1, lines());
    askedFor(asked[0], handHead);
  });

  it('a review can be asked for while the checks still run', async () => {
    const { asked, reviewSession } = fakeReviews();
    w.checks = 'pending';
    await w.serve({ reviewSession });
    await w.review();
    await w.serve({ reviewSession });
    assert.equal(asked.length, 1, lines());
    askedFor(asked[0], w.head());
  });

  it('a review of named files covers those files only and says so', async () => {
    const { asked, reviewSession } = fakeReviews(async () => reviewDone(readFiles('src/price.js')));
    await w.serve();
    await w.review(['src/price.js']);
    await w.serve({ reviewSession });

    assert.deepEqual(asked[0]?.files, ['src/price.js']);
    const shown = await w.show();
    assert.match(shown, NAMED_ONLY);
    assert.ok(shown.includes('src/price.js'), shown);
    const verdict = await verdictOn();
    assert.match(verdict, /1 of (the )?2 changed files/);
    assert.ok(verdict.includes('src/receipt.js'), verdict);
  });

  it('the record of a whole review does not say it covered named files only', async () => {
    await reviewedWith(reviewDone());
    const shown = await w.show();
    assert.ok(shown.includes('src/price.js'), shown);
    assert.doesNotMatch(shown, NAMED_ONLY);
  });

  it('serve hands a review the issue, the pull request text, its comments and the brief', async () => {
    const { asked, reviewSession } = fakeReviews();
    await w.serve();
    const pull = w.f.api.pulls[0] ?? assert.fail('no pull request');
    pull.body = `${pull.body}\n\nPulled from the tap by hand.`;
    const key = `acme/web#${w.number()}`;
    w.f.api.comments.set(key, [
      ...(w.f.api.comments.get(key) ?? []),
      { id: 9000, author: 'ann', body: 'Mind the rounding of cents.' },
    ]);
    await w.review();
    await w.serve({ reviewSession });

    const inputs = asked[0]?.inputs;
    assert.ok(inputs, lines());
    assert.match(inputs.issue, /Add a --json flag\./);
    assert.match(inputs.pullRequest, /Pulled from the tap by hand\./);
    assert.match(inputs.comments.join('\n'), /Mind the rounding of cents\./);
    assert.match(inputs.brief, /Checks passed, waits for the Barkeeper's review/);
  });

  it('a review takes every file named after --files', async () => {
    const { asked, reviewSession } = fakeReviews();
    await w.serve();
    await w.review(CHANGED);
    await w.serve({ reviewSession });
    assert.deepEqual(asked[0]?.files, CHANGED);
  });

  it('the Barkeeper asks for a review and reads its record with no right of its own', async () => {
    const { asked, reviewSession } = fakeReviews();
    await w.serve();
    const barkeeper = { surface: BARKEEPER };
    ok(await w.cli(['review', w.target()], barkeeper));
    await w.serve({ reviewSession });
    assert.equal(asked.length, 1, lines());
    const shown = await w.cli(['review', w.target(), '--show'], barkeeper);
    ok(shown);
    assert.ok(shown.stdout.includes('src/price.js'), shown.stdout);
  });

  it('a file outside the repository cannot be named for a review', async () => {
    await w.serve();
    for (const path of ['../brewery/foedrum.jsonc', '/etc/passwd']) {
      const count = w.events();
      const asked = await w.cli(['review', w.target(), '--files', path]);
      assert.notEqual(asked.exitCode, 0, path);
      assert.match(asked.stderr, /--files|outside/i);
      assert.equal(w.events(), count);
    }
  });

  it('a whole review asked for after a verdict puts the pull request back to waiting', async () => {
    const { reviewSession } = fakeReviews();
    await w.serve();
    await verdictOn();
    assert.equal(w.draft(), false, lines());

    await w.review();
    await w.serve({ reviewSession });
    await w.serve({ reviewSession });
    assert.equal(w.draft(), true, lines());

    ok(await w.ready({ reviewed: 'the whole, again' }));
    await w.serve({ reviewSession });
    assert.equal(w.draft(), false, lines());
    assert.match(w.verdicts().at(-1) ?? '', /the whole, again/);
  });

  it('a review takes no brewing slot and waits at the limit of its own', async () => {
    w.f.setup = webSetup(w.f.dir.path, { concurrency: 1 });
    const held = heldReviews();
    w.order(13);
    await w.serve();
    await w.review([], 0);
    await w.review([], 1);

    let tick = 0;
    let third: number | undefined;
    let atLimit: number | undefined;
    await w.serve(
      { reviewSession: held.reviewSession },
      {
        each: async () => {
          tick++;
          // Both reviews run and hold on: an order the intake may only take with a free slot.
          if (held.asked.length === 2) {
            const issue = w.f.api.issue('acme/brewery', 14);
            if (issue !== undefined && issue.labels.length === 0) issue.labels = ['recipe:stout'];
          }
          const state = createCommandLog({ store: w.f.store, recipes: w.f.setup.recipes }).state();
          if (third === undefined && state.batches.get('14-1')?.lane.kind === 'on_tap') {
            await w.review([], 2);
            third = tick;
          }
          if (third !== undefined && tick === third + 5) {
            atLimit = held.asked.length;
            held.end(0);
          }
        },
      },
    );

    assert.equal(atLimit, 2, lines());
    assert.equal(held.asked.length, 3, lines());
    assert.equal(held.asked[2]?.pullRequest, url(2));
  });

  it('a review waits at the limit that reviewConcurrency sets', async () => {
    w.f.setup = webSetup(w.f.dir.path, { reviewConcurrency: 1 });
    const held = heldReviews();
    w.order(13);
    await w.serve();
    await w.review([], 0);
    await w.review([], 1);

    let tick = 0;
    let atLimit: number | undefined;
    await w.serve(
      { reviewSession: held.reviewSession },
      {
        each: async () => {
          if (++tick === 8) {
            atLimit = held.asked.length;
            held.end(0);
          }
        },
      },
    );
    assert.equal(atLimit, 1, lines());
    assert.equal(held.asked.length, 2, lines());
  });

  it('a file or a command the events do not show is marked as not shown', async () => {
    const record = reviewRecord({
      files: [
        { path: 'src/price.js', read: true },
        { path: 'src/tip.js', read: true },
        // The tail of a path that was read is another file.
        { path: 'price.js', read: true },
      ],
      runs: [
        { command: 'git diff --stat HEAD~1 HEAD', result: '2 files changed' },
        { command: 'npm test', result: 'passed' },
        { command: 'git diff --stat HEAD~2 HEAD', result: '3 files changed' },
      ],
      rules: [
        {
          rule: 'an order of 100 euro gets the discount',
          main: 'node check-main.js',
          branch: 'git log --format=%H%x20%s',
        },
      ],
    });
    await reviewedWith(reviewDone(record, ['src/price.js', 'src/tip.js', 'price.js']));

    const shown = await w.show();
    shownAs(shown, 'src/price.js');
    notShown(shown, 'src/tip.js');
    notShown(shown, /(?<![/\w])price\.js/);
    shownAs(shown, 'git diff --stat HEAD~1 HEAD');
    notShown(shown, 'git diff --stat HEAD~2 HEAD');
    notShown(shown, 'npm test');
    notShown(shown, 'node check-main.js');
    const verdict = await verdictOn();
    assert.match(verdict, /1 of (the )?3 changed files/);
    for (const line of verdict.split('\n').filter((each) => each.includes('npm test'))) {
      assert.match(line, /not shown/i);
    }
  });

  it('a file whose read the events show failed is marked as not shown', async () => {
    const stream = streamWith((block) => {
      if (block.tool_use_id === 'toolu_synthetic0086') block.is_error = true;
    });
    await reviewedWith(reviewDone(readFiles(...CHANGED), CHANGED, stream));

    const shown = await w.show();
    shownAs(shown, 'src/price.js');
    notShown(shown, 'src/receipt.js');
  });

  it('the message lists the changed files no review of that head read', async () => {
    const changed = [...CHANGED, 'src/tip.js', 'notes.md'];
    const record = reviewRecord({
      files: [
        { path: 'src/price.js', read: true },
        { path: 'src/receipt.js', read: true },
        { path: 'src/tip.js', read: false, why: 'not looked at' },
      ],
      runs: [{ command: 'git diff --stat HEAD~1 HEAD', result: '2 files changed' }],
    });
    await reviewedWith(reviewDone(record, changed));

    const verdict = await verdictOn();
    assert.match(verdict, /2 of (the )?4 changed files/);
    for (const unread of ['src/tip.js', 'notes.md']) assert.ok(verdict.includes(unread), verdict);
    for (const read of CHANGED) assert.ok(!verdict.includes(read), verdict);
    assert.ok(verdict.includes('git diff --stat HEAD~1 HEAD'), verdict);
  });

  it('a verdict counts the files that every review of its head read together', async () => {
    await reviewedWith(
      reviewDone(readFiles('src/price.js')),
      reviewDone(readFiles('src/receipt.js')),
    );
    assert.match(await verdictOn(), /2 of (the )?2 changed files/);
  });

  it('the message of a great many unread files stays short and says how many more', async () => {
    const changed = Array.from({ length: 3000 }, (_, at) => `docs/design/page-${at}.md`);
    await reviewedWith(reviewDone(reviewRecord(), changed));

    const verdict = await verdictOn();
    assert.ok(verdict.length < 65_536, `${verdict.length} characters`);
    assert.match(verdict, /\d+ more/);
  });

  it('a problem a review found holds nothing back', async () => {
    const record = reviewRecord({
      problems: [
        {
          number: 7,
          path: 'src/price.js',
          line: 8,
          what: 'an order of exactly 100 euro pays full price',
          evidence: 'return sum > 100 ? sum * 0.9 : sum;',
        },
      ],
    });
    await reviewedWith(reviewDone(record));

    const shown = await w.show();
    for (const part of ['exactly 100 euro', 'sum > 100']) {
      assert.ok(shown.includes(part), `${part} in:\n${shown}`);
    }
    // The number of the problem stands with its place, as a word of its own.
    assert.match(linesOf(shown, 'src/price.js:8').join('\n'), /(?<![\w.:/-])7(?![\w:/-])/);
    await verdictOn();
    assert.equal(w.draft(), false, lines());
  });

  it('the record shows an open pull request it could not check the head against as not checked', async () => {
    w.order(13);
    await reviewedWith(reviewDone());

    const other = new RegExp(`(pull/|web#)${w.number(1)}\\b`);
    assert.match(linesOf(await w.show(), other).join('\n'), /not checked/i);
  });

  /**
   * What `--show` prints after serve checked both open pull requests against main and each other,
   * the merge with main answering `main` and the merge of the two heads `pair`.
   */
  const shownAfterMerges = async (
    main: MergeTreeResult,
    pair: MergeTreeResult,
  ): Promise<string> => {
    const mainTips = ['b'.repeat(40), 'f'.repeat(40)];
    const mergeTree = () => async (_head: string, other: string) =>
      mainTips.includes(other) ? main : pair;
    w.order(13);
    await w.serve({ mergeTree }, { base: true });
    w.moveBase();
    await w.serve({ mergeTree }, { base: true });
    await w.review();
    await w.serve({ mergeTree, reviewSession: async () => reviewDone() }, { base: true });
    return w.show();
  };
  /** The lines that say how the head merges with main. */
  const mainLines = (shown: string): string =>
    linesOf(shown, /^(?=.*\bmain\b)(?=.*(clean|conflict|not checked))/i).join('\n');
  /** The lines that say how the head merges with the other open pull request. */
  const otherLines = (shown: string): string =>
    linesOf(
      shown,
      new RegExp(
        `^(?=.*((pull/|web#)${w.number(1)}\\b|other open pull request))(?=.*(clean|conflict|not checked))`,
        'i',
      ),
    ).join('\n');

  it('the record shows a clean merge with main and with the other open pull requests', async () => {
    const shown = await shownAfterMerges({ kind: 'clean' }, { kind: 'clean' });
    for (const found of [mainLines(shown), otherLines(shown)]) {
      assert.match(found, /clean/i);
      assert.doesNotMatch(found, /not checked|conflicts? (with|in)\b/i);
    }
  });

  it('the record shows a conflict with main and with the other open pull requests', async () => {
    const shown = await shownAfterMerges(
      { kind: 'conflicts', files: ['src/config.js'] },
      { kind: 'conflicts', files: ['src/routes.js'] },
    );
    assert.match(mainLines(shown), /conflict[^\n]*src\/config\.js/i);
    assert.match(otherLines(shown), /conflict[^\n]*src\/routes\.js/i);
  });

  it('the record shows each item of the issue and what was not reviewed or not run', async () => {
    const record = reviewRecord({
      items: [
        { item: 'a discount from 100 euro', found: 'built for more than 100 euro only' },
        { item: 'the discount on the receipt', found: 'missing from the receipt' },
      ],
      notDone: [{ what: 'the end-to-end suite', why: 'it needs the network' }],
    });
    await reviewedWith(reviewDone(record));

    const shown = await w.show();
    for (const { item, found } of record.items) {
      assert.ok(shown.includes(item), `${item} in:\n${shown}`);
      assert.ok(shown.includes(found), `${found} in:\n${shown}`);
    }
    assert.match(shown, /the end-to-end suite[\s\S]*it needs the network/);
  });

  it('the record names each changed rule with the case run on main and on the branch', async () => {
    const record = reviewRecord({
      rules: [
        {
          rule: 'an order of 100 euro gets the discount',
          main: 'node case.js main',
          branch: 'node case.js branch',
        },
      ],
    });
    await reviewedWith(reviewDone(record));

    const shown = await w.show();
    for (const part of [
      'an order of 100 euro gets the discount',
      'node case.js main',
      'node case.js branch',
    ]) {
      assert.ok(shown.includes(part), `${part} in:\n${shown}`);
    }
    assert.doesNotMatch(shown, /no rule changed/i);
  });

  it('a record with no changed rule says that no rule changed', async () => {
    await reviewedWith(reviewDone());
    assert.match(await w.show(), /no rule changed/i);
  });

  it('a failed review is recorded with its reason and not started again', async () => {
    const { asked, reviewSession } = fakeReviews(async () => ({
      kind: 'failed',
      reason: 'the model was overloaded',
    }));
    await w.serve();
    await w.review();
    await w.serve({ reviewSession });
    await w.serve({ reviewSession });

    assert.equal(asked.length, 1, lines());
    assert.match(await w.show(), /the model was overloaded/);
  });

  it('a review whose session throws is recorded with its reason and not started again', async () => {
    const { asked, reviewSession } = fakeReviews(async () => {
      throw new Error('claude could not start');
    });
    await w.serve();
    await w.review();
    await w.serve({ reviewSession });
    await w.serve({ reviewSession });

    assert.equal(asked.length, 1, lines());
    assert.match(await w.show(), /claude could not start/);
  });

  it('a review that serve was stopped in is recorded and not started again', async () => {
    const held = heldReviews();
    await w.serve();
    await w.review();
    await w.serve({ reviewSession: held.reviewSession });
    await w.serve({ reviewSession: held.reviewSession });

    assert.equal(held.asked.length, 1, lines());
    assert.match(await w.show(), /stopped/i);
  });

  it('a review of an earlier head does not count for the new one', async () => {
    await reviewedWith(reviewDone());
    w.pushByHand();
    await w.serve();

    const verdict = await verdictOn();
    assert.match(verdict, /nothing was run/i);
    assert.doesNotMatch(verdict, /git diff --stat|2 of (the )?2 changed files/);
  });

  it('a review whose head moves while it runs keeps the commit it read and does not count for the new one', async () => {
    const held = heldReviews();
    await w.serve();
    await w.review();
    const first = w.head();
    let tick = 0;
    await w.serve(
      { reviewSession: held.reviewSession },
      {
        each: async () => {
          tick++;
          if (tick === 5) w.pushByHand();
          if (tick === 15) held.end(0);
        },
      },
    );

    assert.equal(held.asked.length, 1, lines());
    assert.ok((await w.show()).includes(first.slice(0, 8)), await w.show());
    const verdict = await verdictOn();
    assert.match(verdict, /nothing was run/i);
    assert.doesNotMatch(verdict, /git diff --stat/);
  });

  it('a review is refused where no OS sandbox is available', async () => {
    const { asked, reviewSession } = fakeReviews();
    await w.serve();
    for (const facts of [windows, linux({ bwrap: undefined })]) {
      const count = w.events();
      const refused = await w.cli(['review', w.target()], {
        gatherDoctorFacts: async () => facts,
      });
      assert.equal(refused.exitCode, 1, refused.stderr);
      assert.match(refused.stderr, /sandbox/i);
      assert.equal(w.events(), count);
    }
    await w.serve({ reviewSession });
    assert.deepEqual(asked, []);

    // A verdict can still be given, and says so.
    assert.match(await verdictOn(), /nothing was run/i);
  });

  it('a review is refused for a pull request Foedrum did not open', async () => {
    await w.serve();
    const asked = await w.cli(['review', 'web#99']);
    assert.equal(asked.exitCode, 1, asked.stderr);
    assert.match(asked.stderr, /did not open|not opened|no pull request/i);
  });

  it('a review is refused for a pull request that ended', async () => {
    await w.serve();
    w.f.api.merge('acme/web', w.number(), { sha: 'f'.repeat(40), at: t0.toISOString() });
    await w.serve();
    const asked = await w.cli(['review', w.target()]);
    assert.equal(asked.exitCode, 1, asked.stderr);
    assert.match(asked.stderr, /merged|ended|closed/i);
  });

  it('a line of the record that looks like a secret is not posted', async () => {
    const token = ['ghp', 'A'.repeat(36)].join('_');
    const command = `curl -H "x-key: ${token}" localhost`;
    const record = reviewRecord({
      runs: [
        { command, result: `sent ${token}` },
        { command: 'git diff --stat HEAD~1 HEAD', result: '2 files changed' },
      ],
    });
    await reviewedWith(reviewDone(record, [...CHANGED, `keys/${token}`], streamRunning(command)));

    const verdict = await verdictOn();
    assert.ok(verdict.includes('git diff --stat HEAD~1 HEAD'), verdict);
    assert.ok(!w.comments().join('\n').includes(token), verdict);
    assert.ok(!w.status().includes(token), w.status());
  });

  it('a mention or a closing keyword in the record is posted harmless', async () => {
    const command = 'echo @octocat fixes #3';
    const record = reviewRecord({ runs: [{ command, result: '@octocat fixes #3' }] });
    await reviewedWith(reviewDone(record, CHANGED, streamRunning(command)));

    const verdict = await verdictOn();
    assert.ok(verdict.includes('octocat'), verdict);
    assert.doesNotMatch(outsideCode(verdict), /@octocat|fixes #3/);
  });

  it('a private repository the record names is not named on a public pull request', async () => {
    const command = 'gh issue view 12 -R acme/brewery';
    const record = reviewRecord({
      runs: [
        { command, result: 'read' },
        { command: 'git diff --stat HEAD~1 HEAD', result: '2 files changed' },
      ],
    });
    await reviewedWith(reviewDone(record, CHANGED, streamRunning(command)));

    const verdict = await verdictOn();
    assert.ok(verdict.includes('git diff --stat HEAD~1 HEAD'), verdict);
    assert.doesNotMatch(verdict, /acme\/brewery/i);
  });

  it('a private repository the record names is named on a private pull request', async () => {
    w.visibility('acme/web', 'private');
    const command = 'gh issue view 12 -R acme/brewery';
    const record = reviewRecord({ runs: [{ command, result: 'read' }] });
    await reviewedWith(reviewDone(record, CHANGED, streamRunning(command)));

    assert.match(await verdictOn(), /acme\/brewery/i);
  });
});
