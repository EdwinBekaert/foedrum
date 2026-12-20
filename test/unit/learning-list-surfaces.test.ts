// What each surface shows of a learning list's proposal evidence: `foedrum stuck` and
// the status comment show a proposal whole, then its first five distinct sources and how many more,
// each handover line cut at 160 characters; serve's line and the status --watch board show none of it, only the
// count of questions. Each surface reads the option the list's question holds, which is built here
// from a folded store; the expected text is written out from the fixtures, not read back.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { lastingLines } from '../../src/cli/serve-lines.ts';
import { boardRow } from '../../src/cli/status.ts';
import { formatStuck } from '../../src/cli/stuck.ts';
import { learningQuestion } from '../../src/engine/learning-list.ts';
import type { Receipt } from '../../src/schemas/events.ts';
import {
  cite,
  numberedRuns,
  numberedSources,
  proposalOf,
  RULE_PLACE_SHOWN,
  storeOf,
  WHY_SHOWN,
} from '../helpers/learning-store.ts';
import { statusCommentOf } from '../helpers/status-comment.ts';
import { stateOf, stuckBatch } from '../helpers/stuck-reasons.ts';

const HEAD = `1. rule: A stub throws not implemented (${RULE_PLACE_SHOWN}) ${WHY_SHOWN}`;
const ANSWER = ['answer', 'retry', 'skip', 'recipe', 'rewind', 'cancel'] as const;

/** A batch Stuck on the list of `proposals`, whose evidence is that of `store`. */
const stuckOnList = (
  proposals: ReturnType<typeof proposalOf>[],
  store: ReturnType<typeof storeOf>,
) =>
  stuckBatch(
    {
      kind: 'needs_input',
      stepId: 'crop',
      questions: [learningQuestion(proposals, [], store)],
    },
    ANSWER,
  );

const wide = () => proposalOf('wide', 'A stub throws not implemented', numberedSources(50));
/** Fifty sources that each left the line `line <n>`, and fifty that each left one of 400 characters. */
const shortStore = () => storeOf(numberedRuns(50));
const longStore = () => storeOf(numberedRuns(50, 'x'.repeat(400)));

const FIVE_PARTS =
  'evidence 1-1 gauge#1: "line 1" evidence 2-1 gauge#1: "line 2" evidence 3-1 gauge#1: "line 3" evidence 4-1 gauge#1: "line 4" evidence 5-1 gauge#1: "line 5"';
/** The part of source `n` when its handover line is cut: 159 characters of line, `…`, in its quotes. */
const cutPart = (n: number) => `evidence ${n}-1 gauge#1: "${'x'.repeat(159)}…"`;
const FIVE_CUT_PARTS = [1, 2, 3, 4, 5].map(cutPart).join(' ');

/** `text` as the status comment shows it: each Markdown character, such as the `#` of a source and the `*` of a glob, is escaped. */
const inComment = (text: string): string => text.replace(/[\\`*_[\]#|~!]/g, '\\$&');

describe('foedrum stuck: the evidence of a proposal is bounded (ADR 1688)', () => {
  const stuckText = (batch: ReturnType<typeof stuckBatch>) => formatStuck(stateOf(batch));

  it('prints a proposal of fifty sources as its text, its first five sources and the count of more', () => {
    const text = stuckText(stuckOnList([wide()], shortStore()));
    assert.ok(
      text
        .split('\n')
        .includes(
          `  1. Which proposals do you accept? (${HEAD} ${FIVE_PARTS} and 45 more sources, none; recommended: none)`,
        ),
      text,
    );
    assert.doesNotMatch(text, /evidence 6-1|line 50/);
  });

  it('prints each handover line cut at 160 characters, so one proposal of fifty sources stays about a thousand characters', () => {
    const text = stuckText(stuckOnList([wide()], longStore()));
    const expected = `  1. Which proposals do you accept? (${HEAD} ${FIVE_CUT_PARTS} and 45 more sources, none; recommended: none)`;
    const printed = text.split('\n').find((line) => line.startsWith('  1. Which proposals'));
    assert.equal(printed, expected);
    assert.ok((printed?.length ?? Number.POSITIVE_INFINITY) < 1_200, printed);
  });

  it('prints the evidence of a source cited twice once', () => {
    const cited = proposalOf('twice', 'A stub throws not implemented', [
      cite('1-1'),
      cite('2-1'),
      cite('1-1'),
    ]);
    const text = stuckText(stuckOnList([cited], shortStore()));
    assert.ok(
      text
        .split('\n')
        .includes(
          `  1. Which proposals do you accept? (${HEAD} evidence 1-1 gauge#1: "line 1" evidence 2-1 gauge#1: "line 2", none; recommended: none)`,
        ),
      text,
    );
  });
});

describe('the status comment: the evidence of a proposal is bounded, not cut at 200 characters (ADR 1688)', () => {
  const commentOf = (
    proposals: ReturnType<typeof proposalOf>[],
    store: ReturnType<typeof storeOf>,
  ) => statusCommentOf(stuckOnList(proposals, store));

  it('shows a proposal of fifty sources as its text, its first five sources and the count of more', () => {
    const text = commentOf([wide()], shortStore());
    assert.ok(
      text.includes(
        `Options: ${inComment(`${HEAD} ${FIVE_PARTS} and 45 more sources`)}, none (recommended: none)`,
      ),
      text,
    );
    assert.doesNotMatch(text, /evidence 6-1|line 50/);
  });

  it('shows the proposal whole and each handover line cut at 160 characters, with the count of more past the first thousand', () => {
    const long = 'T'.repeat(300);
    const scope = 'S'.repeat(300);
    const text = commentOf(
      [proposalOf('wide', long, numberedSources(50), { kind: 'guidance', scope })],
      longStore(),
    );
    const option = `1. guidance: ${long} (${scope}) ${FIVE_CUT_PARTS} and 45 more sources`;
    assert.ok(text.includes(`Options: ${inComment(option)}, none (recommended: none)`), text);
  });

  it('still ends the largest option the schema allows with the count of more sources', () => {
    // A text and a scope of 300 characters, and five sources that each leave three lines of 300
    // characters and a receipt: the part of each source is the most a source can leave.
    // Words, since a long run of one character reads as a secret and is left out.
    const words = (word: string) =>
      `${word} `
        .repeat(Math.ceil(300 / (word.length + 1)))
        .slice(0, 299)
        .trim();
    const long = words('text');
    const scope = words('scope');
    const receipt: Receipt = {
      complete: true,
      turns: 2,
      edits: 0,
      toolErrors: [{ tool: 'Read', count: 1, prefixes: [] }],
      denied: [],
    };
    const largest = storeOf(
      Array.from({ length: 50 }, (_, n) => ({
        batch: `${n + 1}-1`,
        handover: [words('alpha'), words('beta'), words('gamma')],
        receipt,
      })),
    );
    const text = commentOf(
      [proposalOf('wide', long, numberedSources(50), { kind: 'guidance', scope })],
      largest,
    );
    assert.ok(
      text.includes(`Options: 1. guidance: ${long} (${scope}) evidence 1-1 gauge\\#1: "`),
      text,
    );
    assert.ok(text.includes(' and 45 more sources, none (recommended: none)'), text);
  });

  it('shows the evidence of a source cited twice once', () => {
    const cited = proposalOf('twice', 'A stub throws not implemented', [
      cite('1-1'),
      cite('2-1'),
      cite('1-1'),
    ]);
    const text = commentOf([cited], shortStore());
    assert.ok(
      text.includes(
        `Options: ${inComment(`${HEAD} evidence 1-1 gauge#1: "line 1" evidence 2-1 gauge#1: "line 2"`)}, none (recommended: none)`,
      ),
      text,
    );
  });

  it('still shows ten options of a list of twenty proposals and counts the rest, within the limit of a comment', () => {
    const proposals = Array.from({ length: 20 }, (_, n) =>
      proposalOf(`rule-${n + 1}`, `Rule number ${n + 1}`, numberedSources(50)),
    );
    const text = commentOf(proposals, longStore());
    assert.match(text, /and 11 more options/);
    assert.ok(text.length <= 60_000, `${text.length} characters`);
  });
});

describe("serve's line and the status --watch board: a proposal's evidence stays out of the one line (ADR 0467)", () => {
  const at = new Date('2026-11-01T00:00:00.000Z');
  const batch = () => stuckOnList([wide()], longStore());

  it("shows the board's message as the count of questions and (foedrum stuck), with none of the evidence", () => {
    const state = stateOf(batch());
    const { message } = boardRow(state, batch(), at);
    assert.equal(message, 'needs input at crop: the brewer asked 1 question (foedrum stuck)');
  });

  it("shows serve's lasting line as the count of questions and (foedrum stuck), with none of the evidence", () => {
    const [line = '', ...rest] = lastingLines(stateOf(), stateOf(batch()));
    assert.equal(rest.length, 0, rest.join('\n'));
    assert.match(line, /needs input at crop: the brewer asked 1 question \(foedrum stuck\)$/);
    assert.doesNotMatch(line, /evidence|more sources/);
  });

  const twice = () =>
    stuckOnList(
      [
        proposalOf('twice', 'A stub throws not implemented', [
          cite('1-1'),
          cite('2-1'),
          cite('1-1'),
        ]),
      ],
      shortStore(),
    );

  it("shows the board's message the same for a proposal that cites a source twice", () => {
    const { message } = boardRow(stateOf(twice()), twice(), at);
    assert.equal(message, 'needs input at crop: the brewer asked 1 question (foedrum stuck)');
  });

  it("shows serve's lasting line the same for a proposal that cites a source twice", () => {
    const [line = '', ...rest] = lastingLines(stateOf(), stateOf(twice()));
    assert.equal(rest.length, 0, rest.join('\n'));
    assert.match(line, /needs input at crop: the brewer asked 1 question \(foedrum stuck\)$/);
    assert.doesNotMatch(line, /evidence|more sources/);
  });
});
