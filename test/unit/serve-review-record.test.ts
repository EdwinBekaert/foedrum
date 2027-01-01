// What a review's record shows and what the verdict's message says of it: what the session's events
// do not show, what was not read, how the head merges, and what may not be posted. Through runServe
// and runCli on a fake GitHub, with a fake session over a captured claude stream; no process starts.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { MergeTreeResult } from '../../src/engine/base-check.ts';
import {
  outsideCode,
  readFiles,
  reviewDone,
  reviewRecord,
  reviewStream,
  verdictBrewery,
} from '../helpers/review-verdict.ts';

const CHANGED = ['src/price.js', 'src/receipt.js'];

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
  const { reviewedWith, verdictMessage: verdictOn } = w;

  const lines = (): string => w.f.lines.join('\n');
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

  it('the message counts the changed files past those a record keeps', async () => {
    const changed = Array.from({ length: 3_001 }, (_, at) => `docs/page-${at}.md`);
    await reviewedWith(reviewDone(reviewRecord(), changed));

    assert.match(await verdictOn(), /0 of (the )?3001 changed files/);
  });

  it('a reason a file was not read that names a private repository is not posted', async () => {
    const record = reviewRecord({
      files: [
        { path: 'src/price.js', read: false, why: 'the order of acme/brewery says so' },
        { path: 'src/receipt.js', read: false, why: 'only its import' },
      ],
    });
    await reviewedWith(reviewDone(record));

    const verdict = await verdictOn();
    assert.ok(verdict.includes('only its import'), verdict);
    assert.doesNotMatch(verdict, /acme\/brewery/i);
  });

  it('a closing keyword in what a person says was reviewed or left out is posted harmless', async () => {
    await w.serve();
    const given = await w.ready({ reviewed: 'the code, fixes #3', leftOut: 'docs, closes #4' });
    assert.equal(given.exitCode, 0, given.stderr);
    await w.serve();

    const verdict = w.verdicts().at(-1) ?? assert.fail(lines());
    assert.match(verdict, /the code,/);
    assert.match(verdict, /docs,/);
    assert.doesNotMatch(outsideCode(verdict), /\b(fixes|closes)\b/);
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
          confidence: 0.9,
          checked: 'read',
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
