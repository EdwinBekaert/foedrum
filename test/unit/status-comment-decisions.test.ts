// The Decisions section of the status comment: every decision of the batch and every rewind, in the
// order given, with who typed it as the events recorded it (never the driver's login), how it came
// and what it says. Text a person wrote goes through the secret check line by line and is escaped as
// any text an issue wrote; an entry is cut at a set length, and the oldest entries past the most the
// section shows are counted. The section is absent while the batch has no decision.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { renderStatus } from '../../src/engine/status-comment.ts';
import type { Event } from '../../src/schemas/events.ts';
import { answering, asking, cache } from '../helpers/decision-events.ts';
import { attemptOf, batchOf, rewoundTo } from '../helpers/rewind-events.ts';
import { renderStatusAs } from '../helpers/status-render.ts';

const steps = ['implement', 'taste'];
const typist = 'ada as foedrum-consultant';

/** The status comment of the batch after `events`, as lines. */
const statusOf = (events: readonly Event[]): string[] =>
  renderStatus(batchOf(events), steps).split('\n');

/** The lines of the Decisions section of `lines`, none when it has none. */
const sectionOf = (lines: readonly string[]): string[] | undefined => {
  const at = lines.indexOf('**Decisions**');
  if (at < 0) return undefined;
  const end = lines.indexOf('', at);
  return lines.slice(at + 1, end < 0 ? undefined : end);
};

describe('the Decisions section of the status comment', () => {
  it('the status comment lists every decision and rewind in order with who typed it', () => {
    const events = [
      ...asking('implement', 6, [cache]),
      ...answering('implement', [{ q: cache.q, answer: 'indirect' }], { by: typist }),
      ...attemptOf('implement', 7),
      // A rewind with no note is no decision, and still shows between the two that are.
      rewoundTo('implement'),
      ...attemptOf('implement', 8),
      rewoundTo('implement', 'Keep the old status line as it is'),
    ];
    const lines = renderStatusAs(batchOf(events), steps, 'acme-driver').split('\n');
    const section = sectionOf(lines);
    assert.ok(section !== undefined, lines.join('\n'));
    const text = section.join('\n');
    // After the steps, which come first in the comment.
    assert.ok(
      lines.findIndex((line) => line.includes('`implement`')) < lines.indexOf('**Decisions**'),
    );
    const order = [
      /Decision 1\b/,
      /an answer by ada as foedrum-consultant/,
      /implement[^\n]*#6/,
      new RegExp(cache.q),
      /indirect/,
      /rewound to `?implement`? by octocat/,
      /Decision 2\b/,
      /a rewind's note by octocat/,
      /Keep the old status line as it is/,
    ].map((pattern) => text.search(pattern));
    assert.ok(
      order.every((found) => found >= 0),
      `${order.join(',')}\n${text}`,
    );
    assert.deepEqual(
      order,
      [...order].sort((a, b) => a - b),
      text,
    );
    // The recorded typist, never the login of the driver that renders the comment.
    assert.doesNotMatch(text, /acme-driver/);
  });

  it('the status comment has no decisions section before the first decision', () => {
    const before = attemptOf('implement', 1);
    assert.equal(sectionOf(statusOf(before)), undefined);
    assert.ok(!statusOf(before).join('\n').includes('Decision'));
    // The first decision brings the section.
    const after = [...before, rewoundTo('implement', 'Keep it')];
    assert.match((sectionOf(statusOf(after)) ?? []).join('\n'), /Decision 1\b[^\n]*Keep it/);
  });

  it('the status comment leaves a secret-looking line of a note out', () => {
    // Built at run time, so no scanner takes this file for one that holds a token.
    const token = ['ghp', 'A1b2'.repeat(9)].join('_');
    const events = [
      ...attemptOf('implement', 1),
      rewoundTo('implement', `Use the pool\n${token}\nkeep the rest`),
    ];
    const text = (sectionOf(statusOf(events)) ?? []).join('\n');
    assert.doesNotMatch(text, /ghp|A1b2/);
    assert.match(text, /left out/);
    assert.match(text, /Use the pool/);
    assert.match(text, /keep the rest/);
  });

  it('the status comment leaves a secret-looking line of a question and of its answer out', () => {
    const inQuestion = ['ghp', 'C3d4'.repeat(9)].join('_');
    const inAnswer = ['ghp', 'E5f6'.repeat(9)].join('_');
    const asked = { ...cache, q: `${cache.q}\n${inQuestion}` };
    const events = [
      ...asking('implement', 6, [asked]),
      ...answering('implement', [{ q: asked.q, answer: `indirect\n${inAnswer}` }]),
    ];
    const comment = statusOf(events).join('\n');
    assert.doesNotMatch(comment, /C3d4|E5f6/);
    const text = (sectionOf(statusOf(events)) ?? []).join('\n');
    assert.ok(text.includes(cache.q), text);
    assert.match(text, /indirect/);
    assert.match(text, /left out/);
  });

  it('the status comment leaves a secret-looking line of an answer’s note out', () => {
    const planted = ['ghp', 'G7h8'.repeat(9)].join('_');
    const events = [
      ...asking('implement', 6, [cache]),
      ...answering('implement', [{ q: cache.q, answer: 'indirect' }], {
        note: `Use the pool\n${planted}\nkeep the rest`,
      }),
    ];
    const comment = statusOf(events).join('\n');
    assert.doesNotMatch(comment, /G7h8/);
    const note =
      sectionOf(statusOf(events))?.find((line) => line.includes("an answer's note")) ?? '';
    assert.match(note, /Use the pool/);
    assert.match(note, /keep the rest/);
    assert.match(note, /left out/);
  });

  it('shows the text a person wrote escaped, as any text an issue wrote', () => {
    const events = [...attemptOf('implement', 1), rewoundTo('implement', '@team <b>stop</b>')];
    const text = (sectionOf(statusOf(events)) ?? []).join('\n');
    assert.match(text, /&#64;team &lt;b&gt;stop&lt;\/b&gt;/);
    assert.doesNotMatch(text, /@team|<b>/);
  });

  it('shows who typed an entry escaped, so a name mentions nobody and marks nothing up', () => {
    const events = [
      ...asking('implement', 6, [cache]),
      ...answering('implement', [{ q: cache.q, answer: 'indirect' }], {
        by: 'ada@acme-team as __ops__',
      }),
    ];
    const text = (sectionOf(statusOf(events)) ?? []).join('\n');
    assert.ok(text.includes('an answer by ada&#64;acme-team as \\_\\_ops\\_\\_ to '), text);
    assert.doesNotMatch(text, /@acme|__ops__/);
  });

  it('cuts the words of an entry at 600 characters, ending them in an ellipsis', () => {
    const events = [...attemptOf('implement', 1), rewoundTo('implement', 'x'.repeat(2000))];
    assert.deepEqual(sectionOf(statusOf(events)), [
      `- Decision 1, a rewind's note by octocat to \`implement\`: ${'x'.repeat(599)}…`,
    ]);
  });

  it('cuts the question and the answer of an entry at 600 characters together', () => {
    const events = [
      ...asking('implement', 6, [cache]),
      ...answering('implement', [{ q: cache.q, answer: 'x'.repeat(2000) }]),
    ];
    // The question, shown whole, takes its length from the answer's share; the ellipsis takes one.
    const shown = 'x'.repeat(600 - cache.q.length - 1);
    assert.deepEqual(sectionOf(statusOf(events)), [
      `- Decision 1, an answer by octocat to \`implement\` \\#6: Q: ${cache.q} A: ${shown}…`,
    ]);
  });

  it('gives a long question half of an entry’s 600 characters, and its long answer the rest', () => {
    const q = 'q'.repeat(2000);
    const events = [
      ...asking('implement', 6, [{ ...cache, q }]),
      ...answering('implement', [{ q, answer: 'z'.repeat(2000) }]),
    ];
    // Each half ends in an ellipsis, which takes one of its 300 characters.
    assert.deepEqual(sectionOf(statusOf(events)), [
      `- Decision 1, an answer by octocat to \`implement\` \\#6: Q: ${'q'.repeat(299)}… A: ${'z'.repeat(299)}…`,
    ]);
  });

  it('the status comment shows the answer of a decision whose question is long', () => {
    const q = `${cache.q} ${'The plan names two ways, and the code supports one of them. '.repeat(30)}`;
    const answer = 'Pass it through the constructor';
    const events = [
      ...asking('implement', 6, [{ ...cache, q }]),
      ...answering('implement', [{ q, answer }]),
    ];
    const entry = sectionOf(statusOf(events))?.find((line) => line.includes('Decision 1')) ?? '';
    // The entry names what was asked and what the person said, and says that it was cut.
    assert.ok(entry.includes(cache.q), entry);
    assert.ok(entry.includes(answer), entry);
    assert.match(entry, /…/);
    assert.ok(entry.length < 1500, `${entry.length}`);
  });

  it('the status comment cuts a long decision and counts the decisions left out', () => {
    const long = [...attemptOf('implement', 1), rewoundTo('implement', 'word '.repeat(4000))];
    const cut = (sectionOf(statusOf(long)) ?? []).join('\n');
    assert.match(cut, /Decision 1\b/);
    assert.match(cut, /…/);
    assert.ok(cut.length < 4000, `${cut.length}`);

    // More decisions than any section shows: the newest stay, and the rest are counted.
    const total = 200;
    const many = Array.from({ length: total }, (_, at) => [
      ...attemptOf('implement', at + 1),
      rewoundTo('implement', `note-${String(at + 1).padStart(3, '0')}`),
    ]).flat();
    const section = sectionOf(statusOf(many)) ?? [];
    const text = section.join('\n');
    assert.match(text, /\bDecision 200\b[^\n]*note-200/);
    assert.doesNotMatch(text, /note-001/);
    assert.doesNotMatch(text, /\bDecision 1\b/);
    const shown = section.filter((line) => /\bDecision \d+\b/.test(line)).length;
    assert.ok(shown > 0 && shown < total, `${shown}`);
    const counted = section.find((line) => !line.includes('Decision') && /\d/.test(line));
    assert.ok(counted !== undefined, text);
    assert.equal(Number(/\d+/.exec(counted)?.[0]), total - shown, counted);
    assert.match(counted, /more|older|left out/);
  });
});
