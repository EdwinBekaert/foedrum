// What a stop on cleaned text shows (ADR 1729): the lines of a part that changed, cut to what a stop
// holds, and the surfaces that say it: `foedrum stuck`, `foedrum status` and the status comment. A
// stranger's lines are shown as plain text on one line, with no secret and no mention in them. Pure:
// batches and states built by hand; no store, no process.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { describeLane, statusRow } from '../../src/cli/status.ts';
import { formatStuck } from '../../src/cli/stuck.ts';
import { laneLabel } from '../../src/engine/lane-labels.ts';
import {
  type CleanedPart,
  changedLines,
  cleanedShown,
  cleanedWhat,
  cleaningLines,
  ORDER_CLEANED_QUESTION,
} from '../../src/engine/order-secrets.ts';
import { renderStatus } from '../../src/engine/status-comment.ts';
import { stopFingerprint } from '../../src/engine/stop-fingerprint.ts';
import { decidesWhat, stuckLines } from '../../src/engine/stuck-text.ts';
import { CleanedShown } from '../../src/schemas/events.ts';
import {
  cleanedReason,
  cleaningOf,
  INJECTION,
  REASON,
  shownPart,
} from '../helpers/order-cleaning.ts';
import { commentPart, githubToken, issuePart } from '../helpers/order-secrets.ts';
import { blockOf, partsOf, stateOf, stuckBatch } from '../helpers/stuck-reasons.ts';

describe('changedLines', () => {
  it('gives the lines between the first and the last that differ, before and after', () => {
    assert.deepStrictEqual(
      changedLines(
        `Looks good.\n${INJECTION}\nThe button is blue.`,
        'Looks good.\nThe button is blue.',
      ),
      { before: [INJECTION], after: [] },
    );
  });

  it('keeps a line that differs on each side of what stays the same at both ends', () => {
    assert.deepStrictEqual(changedLines('a\nb\nc', 'a\nX\nc'), { before: ['b'], after: ['X'] });
  });

  it('gives the added lines, with nothing before them', () => {
    assert.deepStrictEqual(changedLines('a\nb', 'a\nnew\nb'), { before: [], after: ['new'] });
  });

  it('counts a line the text repeats once, not twice', () => {
    assert.deepStrictEqual(changedLines('x\nx', 'x'), { before: ['x'], after: [] });
  });

  it("shows a changed title as the issue's first line", () => {
    assert.deepStrictEqual(changedLines('Old title\nBody.', 'New title\nBody.'), {
      before: ['Old title'],
      after: ['New title'],
    });
  });
});

describe('cleanedShown', () => {
  const part = (own: Partial<CleanedPart & { refusal: string }> = {}): CleanedPart => ({
    part: commentPart(501),
    by: 'mallory',
    at: '2026-11-10T10:05:00Z',
    before: `Looks good.\n${INJECTION}`,
    after: 'Looks good.',
    reason: REASON,
    ...own,
  });

  it('shows who wrote the part, the lines that changed and why, as the stop keeps them', () => {
    assert.deepStrictEqual(cleanedShown(part()), {
      part: commentPart(501),
      by: 'mallory',
      before: [INJECTION],
      after: [],
      reason: REASON,
    });
  });

  it('names nobody for a deleted account, and shows what GitHub said when it refused the edit', () => {
    const { by: _, ...deleted } = part();
    const shown = cleanedShown({ ...deleted, refusal: 'GitHub answered 403 to editing it' });
    assert.ok(!('by' in shown));
    assert.equal(shown.refusal, 'GitHub answered 403 to editing it');
    assert.ok(!('refusal' in cleanedShown(part())));
  });

  it('keeps the first lines of a change of more than a stop shows, and counts the rest', () => {
    const lines = Array.from({ length: 7 }, (_, n) => `line ${n}`);
    const shown = cleanedShown(part({ before: lines.join('\n'), after: '' }));
    assert.deepStrictEqual(shown.before, [...lines.slice(0, 4), '[and 3 more lines]']);
    assert.deepStrictEqual(shown.after, ['']);
  });

  it('shows all the lines of a change of exactly as many as a stop shows', () => {
    const lines = Array.from({ length: 5 }, (_, n) => `line ${n}`);
    assert.deepStrictEqual(
      cleanedShown(part({ before: lines.join('\n'), after: '' })).before,
      lines,
    );
  });

  it('cuts a line longer than a stop shows, and says so', () => {
    const [line = ''] = cleanedShown(
      part({ before: `${'x'.repeat(250)}\nend`, after: 'end' }),
    ).before;
    assert.ok(line.length <= 200, `${line.length}`);
    assert.match(line, /\[cut: /);
  });

  it('puts the reason and what GitHub said on one line, cut to what the stop holds', () => {
    const shown = cleanedShown(
      part({ reason: `asks an agent\nto ignore its rules ${'y'.repeat(400)}`, refusal: 'a\nb' }),
    );
    assert.ok(!shown.reason.includes('\n') && shown.reason.length <= 300, shown.reason);
    assert.ok(shown.reason.startsWith('asks an agent to ignore its rules'));
    assert.equal(shown.refusal, 'a b');
    assert.ok(CleanedShown.safeParse(shown).success);
  });
});

describe('cleaningLines and cleanedWhat', () => {
  const shownAs = (text: string) => `«${text}»`;

  it('says per part who wrote it and why, then its lines before with - and after with +', () => {
    const lines = cleaningLines(
      cleaningOf({
        parts: [shownPart(issuePart, { before: ['old'], after: ['new one', 'new two'] })],
      }),
      shownAs,
      (login) => `@${login}`,
    );
    assert.deepStrictEqual(lines, [
      `the issue by @mallory: «${REASON}»`,
      '- «old»',
      '+ «new one»',
      '+ «new two»',
    ]);
  });

  it('names a deleted account, what GitHub said, and how many parts more changed', () => {
    const { by: _, ...deleted } = shownPart(commentPart(7), { refusal: 'it said no' });
    const lines = cleaningLines(cleaningOf({ parts: [deleted], more: 3 }), (text) => text);
    assert.deepStrictEqual(lines, [
      `comment 7 by a deleted account: ${REASON}; GitHub refused the edit: it said no`,
      `- ${INJECTION}`,
      'and 3 more',
    ]);
  });

  it('says Foedrum made the edit, or that GitHub refused it and the lines are the engineer to change', () => {
    assert.match(cleanedWhat(cleaningOf()), /^Foedrum edited it/);
    assert.match(
      cleanedWhat(cleaningOf({ parts: [shownPart(commentPart(501), { refusal: 'no' })] })),
      /^GitHub refused Foedrum the edit.*by hand$/,
    );
  });
});

describe('a claimed issue whose text Foedrum cleaned, as people see it', () => {
  const held = (refused = false) =>
    stuckBatch(
      cleanedReason({
        parts: [
          shownPart(commentPart(501), {
            before: [INJECTION, `@octocat ${githubToken()}`, 'one line'],
            ...(refused
              ? { refusal: 'GitHub answered 403 to editing the comment 501 of acme/app' }
              : {}),
          }),
        ],
      }),
      ['answer', 'cancel'],
      { id: 'app-7', issue: 7, repo: 'acme/app' },
    );

  it('foedrum stuck says who wrote the part, links the issue and shows each line on one line', () => {
    const text = formatStuck(stateOf(held()));
    for (const fact of ['plan', 'mallory', 'comment 501', REASON, `- ${INJECTION}`]) {
      assert.ok(text.includes(fact), `${fact} in ${text}`);
    }
    assert.ok(text.includes('https://github.com/acme/app/issues/7'), text);
    assert.ok(!text.includes(' '), 'a line separator of the text starts no line of its own');
    assert.ok(text.includes('- one line'), text);
    assert.match(text, /Foedrum edited it/);
  });

  it('foedrum stuck asks the one question with continue and stop, and offers no keep', () => {
    const text = formatStuck(stateOf(held()));
    assert.ok(text.includes(`  1. ${ORDER_CLEANED_QUESTION} (continue, stop)`), text);
    const { options } = partsOf(blockOf(text, 'app-7'));
    assert.deepStrictEqual(
      options.map((line) => line.split(' ').slice(0, 3).join(' ')),
      ['foedrum answer app#7', 'foedrum answer app#7', 'foedrum cancel app#7'],
    );
    assert.ok(!options.some((line) => /\bkeep\b/.test(line)), options.join('\n'));
    assert.ok(!/revoke the secret/i.test(text), text);
  });

  it('foedrum stuck says what GitHub said when it refused the edit, and that the lines are to change', () => {
    const text = formatStuck(stateOf(held(true)));
    assert.match(text, /GitHub refused the edit: GitHub answered 403 to editing the comment 501/);
    assert.match(text, /yours to change or remove by hand/);
  });

  it('foedrum status says it on the batch line, and waits for an answer', () => {
    const { detail } = describeLane(held(), 'app-7');
    for (const fact of ['plan', 'acme/app#7', 'text aimed at an AI agent', 'Foedrum edited it']) {
      assert.ok(detail.includes(fact), `${fact} in ${detail}`);
    }
    const [, , state] = statusRow(stateOf(held()), held());
    assert.equal(state, 'waiting for you');
  });

  it('the status comment shows the lines as plain text, with no secret and no mention, and names continue and stop', () => {
    const text = renderStatus(held());
    for (const fact of ['mallory', 'comment 501', REASON, INJECTION]) {
      assert.ok(text.includes(fact), `${fact} in ${text}`);
    }
    assert.ok(text.includes('<https://github.com/acme/app/issues/7>'), text);
    assert.ok(!text.includes(githubToken()), 'the secret is not in the comment');
    assert.ok(!text.includes('@octocat'), 'the mention is not in the comment');
    const next = text.split('\n').find((line) => line.startsWith('Next:')) ?? '';
    assert.ok(next.includes('`foedrum answer 7 continue`'), next);
    assert.ok(next.includes('`foedrum answer 7 stop`'), next);
    assert.ok(!next.includes('keep'), next);
  });

  it('carries the label and the fingerprint of a stop that waits for an answer, as a secret does', () => {
    assert.equal(laneLabel(held()), 'foedrum:awaiting-answer');
    assert.equal(stopFingerprint(cleanedReason()), 'sanitize:plan');
  });

  it('names continue and stop as the lines to type, and what the engineer decides', () => {
    const words = stuckLines(cleanedReason(), ['answer'], '7').map(({ command }) => command);
    assert.deepStrictEqual(words, ['foedrum answer 7 continue', 'foedrum answer 7 stop']);
    assert.match(decidesWhat(cleanedReason()), /the text aimed at an AI agent out of it/);
    assert.doesNotMatch(
      decidesWhat({ kind: 'sanitize', stepId: 'plan', found: [], more: 0 }),
      /AI agent/,
    );
  });
});
