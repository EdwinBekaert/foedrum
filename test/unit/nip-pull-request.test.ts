// A nip batch's pull request lists the review findings its brewer did not fix, each with one line on
// why (#1877): the nipper's out doc holds them as `unfixed`, beside the pull request's sections.
// Plain events folded, no process.

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { attemptLimits } from '../../src/brewers/attempt-session.ts';
import { FOEDRUM_DEFAULTS, readBreweryFiles } from '../../src/engine/brewery-files.ts';
import { fold } from '../../src/engine/fold.ts';
import { pullRequestText, stepReports } from '../../src/engine/pull-request.ts';
import { loadRecipes } from '../../src/engine/recipe-files.ts';
import { writingBrewerOf } from '../../src/engine/recipe-writer.ts';
import type { Event } from '../../src/schemas/events.ts';
import { unfixedOf } from '../../src/schemas/out-doc.ts';
import { eventBuilders, recipeChosenBy } from '../helpers/events.ts';
import { shippedBrewer } from '../helpers/shipped-brewer.ts';

const deadlineAt = '2026-12-16T13:00:00.000Z';
const closes = { repo: 'acme/brewery', issue: 30 };
const MAX_BODY = 65_536;

// Built at run time, so no scanner takes this file for one that holds a token.
const token = ['ghp', 'A1b2'.repeat(9)].join('_');

/** Attempt `attempt` of the nip step, done with `fields` in its out doc. */
const nipped = (attempt: number, fields: Record<string, unknown>): Event[] => {
  const ref = { batchId: '30-1', stepId: 'nip', attempt };
  return [
    eventBuilders['step.scheduled']({ ...ref, deadlineAt }),
    eventBuilders['step.started']({ at: '2026-12-16T12:00:00.000Z', ...ref }),
    eventBuilders['step.finished']({
      at: '2026-12-16T12:30:00.000Z',
      ...ref,
      outcome: {
        kind: 'succeeded',
        output: { status: 'done', summary: `Nipped ${attempt}`, assumptions: [], ...fields },
      },
    }),
  ];
};

const batchOf = (...events: Event[][]) => {
  const state = fold([
    eventBuilders['batch.ordered']({
      batchId: '30-1',
      order: { issue: 30 },
      routeBy: deadlineAt,
    }),
    recipeChosenBy.label({ batchId: '30-1', recipe: 'nip', reason: 'label', source: 'label' }),
    ...events.flat(),
  ]);
  return state.batches.get('30-1') ?? assert.fail('no batch 30-1');
};

const bodyOf = (...rounds: Record<string, unknown>[]) =>
  pullRequestText({
    title: 'Fix the wait',
    closes,
    reports: stepReports(batchOf(...rounds.map((fields, at) => nipped(at + 1, fields)))),
    recipe: 'nip',
    writer: 'Nipper',
  }).body;

const slug = {
  file: 'src/wait.ts',
  line: 12,
  severity: 'major',
  finding: 'the wait has no deadline',
  why: 'the order sets none, and a deadline is a new behaviour',
};
const nit = {
  severity: 'minor',
  finding: 'the name reads oddly',
  why: 'it is the name the design page uses',
};
const sections = {
  howItWorks: 'This touches the wait.\n\n```mermaid\nflowchart LR\n  A["a"] --> B["b"]\n```',
  seeIt: '`npm test` passes',
};

/** The out doc schema the shipped nipper names, which reads its out doc as the engine does. */
const nipperSchema = () => attemptLimits({ brewer: shippedBrewer('nipper').brewer }).outDoc.schema;
const done = { status: 'done', summary: 'Nipped', assumptions: [] };

describe("the nipper's out doc lists the findings it did not fix (#1877)", () => {
  it('takes each unfixed finding with its place, severity, text and why, beside the sections', () => {
    const parsed = nipperSchema().safeParse({ ...done, ...sections, unfixed: [slug, nit] });
    assert.equal(parsed.success, true, parsed.error?.message);
  });

  it('takes a done out doc that fixed every finding and lists none', () => {
    assert.equal(nipperSchema().safeParse(done).success, true);
    assert.equal(nipperSchema().safeParse({ ...done, unfixed: [] }).success, true);
  });

  it('refuses an unfixed finding without its why, at unfixed.0.why', () => {
    const { why: _, ...withoutWhy } = slug;
    const parsed = nipperSchema().safeParse({ ...done, unfixed: [withoutWhy] });
    assert.deepEqual(
      parsed.error?.issues.map(({ path }) => path.join('.')),
      ['unfixed.0.why'],
    );
  });

  it('refuses a why of two lines, a blank why and a blocker severity', () => {
    const paths = (fields: Record<string, unknown>) =>
      nipperSchema()
        .safeParse({ ...done, unfixed: [{ ...slug, ...fields }] })
        .error?.issues.map(({ path }) => path.join('.'));
    assert.deepEqual(paths({ why: 'one\ntwo' }), ['unfixed.0.why']);
    assert.deepEqual(paths({ why: '  ' }), ['unfixed.0.why']);
    assert.deepEqual(paths({ severity: 'blocker' }), ['unfixed.0.severity']);
  });

  it('takes a line from 1 and refuses line 0, a negative line and a half line, at unfixed.0.line', () => {
    const outcome = (line: number) =>
      nipperSchema().safeParse({ ...done, unfixed: [{ ...slug, line }] });
    assert.equal(outcome(1).success, true);
    for (const line of [0, -3, 1.5]) {
      assert.deepEqual(
        outcome(line).error?.issues.map(({ path }) => path.join('.')),
        ['unfixed.0.line'],
        `${line}`,
      );
    }
  });

  it('takes 100 unfixed findings and refuses 101, at unfixed', () => {
    const many = (count: number) => Array.from({ length: count }, () => slug);
    assert.equal(nipperSchema().safeParse({ ...done, unfixed: many(100) }).success, true);
    const refused = nipperSchema().safeParse({ ...done, unfixed: many(101) });
    assert.deepEqual(
      refused.error?.issues.map(({ path }) => path.join('.')),
      ['unfixed'],
    );
  });

  it('takes a finding and a why of 1000 characters and refuses one of 1001', () => {
    const long = (field: 'finding' | 'why', length: number) =>
      nipperSchema().safeParse({ ...done, unfixed: [{ ...slug, [field]: 'a'.repeat(length) }] });
    for (const field of ['finding', 'why'] as const) {
      assert.equal(long(field, 1000).success, true, field);
      assert.equal(long(field, 1001).success, false, field);
    }
  });

  it('is the brewer named by the recipe nip, so the pull request says the Nipper wrote no How it works', () => {
    const loaded = loadRecipes(readBreweryFiles(join(FOEDRUM_DEFAULTS, 'no-such-brewery')));
    assert.ok(loaded.valid, loaded.valid ? '' : loaded.problems.join('\n'));
    assert.equal(writingBrewerOf(loaded.recipes, loaded.brewers, 'nip'), 'Nipper');
  });
});

describe('unfixedOf', () => {
  it('reads the unfixed findings of a done out doc, in order', () => {
    assert.deepEqual(unfixedOf({ ...done, unfixed: [slug, nit] }), [slug, nit]);
  });

  it('reads none from a done out doc that lists none', () => {
    assert.deepEqual(unfixedOf(done), []);
  });

  it('reads none from an out doc that did not end done', () => {
    const blocked = {
      status: 'blocked',
      summary: 'Stuck',
      assumptions: [],
      blockerKind: 'findings',
    };
    assert.deepEqual(unfixedOf({ ...blocked, unfixed: [slug] }), []);
  });

  it('reads none from the out doc of another brewer, even when it holds an unfixed list', () => {
    // `changes` is another brewer's key: the nip schema refuses the whole out doc, so the list
    // beside it is not read.
    const foreign = { ...done, changes: [{ file: 'a.ts', why: 'moved' }] };
    assert.deepEqual(unfixedOf({ ...foreign, unfixed: [slug] }), []);
    assert.deepEqual(unfixedOf(foreign), []);
    assert.deepEqual(unfixedOf(undefined), []);
  });
});

describe("a nip batch's pull request body (#1877)", () => {
  it('lists each unfixed finding with its place, its text and its why, after How it works and before how it was brewed', () => {
    const body = bodyOf({ ...sections, unfixed: [slug, nit] });
    const at = (text: string) => body.indexOf(text);
    assert.match(body, /^## Findings not fixed$/m);
    assert.ok(at('## How it works') < at('## Findings not fixed'), body);
    assert.ok(at('## Findings not fixed') < at('## How this was brewed'), body);
    const listed = body.slice(at('## Findings not fixed'), at('## How this was brewed'));
    for (const text of [
      'src/wait.ts:12',
      'the wait has no deadline',
      'the order sets none, and a deadline is a new behaviour',
      'the name reads oddly',
      'it is the name the design page uses',
    ]) {
      assert.ok(listed.includes(text), `no "${text}" in:\n${listed}`);
    }
    // A finding with no place is listed too, after the one before it.
    assert.ok(listed.indexOf('the wait has no deadline') < listed.indexOf('the name reads oddly'));
  });

  it('lists the findings of a nip that wrote no How it works too, and says the Nipper wrote none', () => {
    const body = bodyOf({ unfixed: [slug] });
    assert.match(body, /## Findings not fixed/);
    assert.match(body, /No How it works: the Nipper wrote none\./);
  });

  it('shows no heading for a nip that fixed every finding', () => {
    for (const fields of [{ ...sections, unfixed: [] }, sections]) {
      const body = bodyOf(fields);
      assert.match(body, /^## How it works$/m);
      assert.doesNotMatch(body, /Findings not fixed/);
    }
  });

  it("shows the latest round's findings, which list the whole change, not an earlier round's", () => {
    const body = bodyOf(
      { ...sections, unfixed: [slug] },
      { ...sections, unfixed: [{ ...nit, finding: 'a gap in the page' }] },
    );
    assert.match(body, /a gap in the page/);
    assert.doesNotMatch(body, /the wait has no deadline/);
  });

  it('shows no heading once a later round fixed what an earlier one left', () => {
    const body = bodyOf({ ...sections, unfixed: [slug] }, { ...sections, unfixed: [] });
    assert.match(body, /^## How it works$/m);
    assert.doesNotMatch(body, /Findings not fixed/);
    assert.doesNotMatch(body, /the wait has no deadline/);
  });

  it('leaves out a finding or a why that looks like a secret, naming the step', () => {
    const body = bodyOf({
      unfixed: [{ ...slug, finding: `the key is ${token}`, why: `kept: ${token}` }, nit],
    });
    assert.doesNotMatch(body, /ghp_|A1b2/);
    assert.match(body, /\[left out: a text of step nip that looks like a secret\]/);
    // What holds no secret stays.
    assert.match(body, /the name reads oddly/);
  });

  it('takes a mention and a closing keyword out of a finding and its why, as of any model text', () => {
    const body = bodyOf({
      unfixed: [{ ...slug, finding: 'asked by @someone', why: 'it fixes #99, so it stays' }],
    });
    assert.match(body, /asked by/);
    assert.doesNotMatch(body, /(^|[^A-Za-z0-9])@someone/);
    assert.doesNotMatch(body, /fixes #99/i);
  });

  it('shows no finding as a line of its own that GitHub would read as a heading or a list of the body', () => {
    const body = bodyOf({
      unfixed: [
        { ...slug, finding: '# Closes acme/brewery#1', why: 'the line starts with a hash' },
      ],
    });
    assert.match(body, /## Findings not fixed/);
    assert.match(body, /the line starts with a hash/);
    assert.doesNotMatch(body, /^# /m);
    assert.doesNotMatch(body, /^Closes acme\/brewery#1$/m);
  });

  it('leaves out a mention and a closing keyword that a stray backtick in the finding moves out of its span', () => {
    // GitHub pairs backticks across the whole line, so the stray one pairs with the why's first, and
    // the text the why meant as a span is plain text to it.
    const body = bodyOf({
      unfixed: [
        {
          severity: 'minor',
          finding: 'a stray `',
          why: 'see `@octocat closes #12` here',
        },
      ],
    });
    assert.match(body, /^- the change as a whole \(minor\): a stray ` Not fixed: see /m);
    assert.doesNotMatch(body, /@octocat/);
    assert.doesNotMatch(body, /closes #12/i);
  });

  it('keeps a mention inside a code span of one text of a finding', () => {
    const body = bodyOf({
      unfixed: [{ ...slug, finding: 'the `@octocat` mention', why: 'it is a name in code' }],
    });
    assert.match(body, /the `@octocat` mention Not fixed: it is a name in code$/m);
  });

  it('keeps the body within what GitHub holds when 100 findings are as long as they may be', () => {
    const long = { ...slug, finding: 'a'.repeat(1000), why: 'b'.repeat(1000) };
    const body = bodyOf({ ...sections, unfixed: Array.from({ length: 100 }, () => long) });
    assert.match(body, /## Findings not fixed/);
    assert.ok(body.length <= MAX_BODY, `${body.length}`);
    assert.match(body, /Closes acme\/brewery#30/);
    assert.match(body, /## How this was brewed/);
  });

  it('cuts the place, the finding and the why of a finding to 400 characters each', () => {
    const body = bodyOf({
      unfixed: [{ ...slug, file: 'p'.repeat(450), finding: 'x'.repeat(450), why: 'y'.repeat(450) }],
    });
    for (const letter of ['p', 'x', 'y']) {
      assert.ok(body.includes(letter.repeat(400)), `no 400 of ${letter}`);
      assert.ok(!body.includes(letter.repeat(401)), `more than 400 of ${letter}`);
    }
  });

  it('says how many findings it left out when the list is cut, and counts the lines it shows', () => {
    const long = { ...slug, finding: 'a'.repeat(1000), why: 'b'.repeat(1000) };
    const body = bodyOf({ ...sections, unfixed: Array.from({ length: 100 }, () => long) });
    const listed = body.slice(
      body.indexOf('## Findings not fixed'),
      body.indexOf('## How this was brewed'),
    );
    const shown = listed.split('\n').filter((line) => line.startsWith('- ')).length;
    assert.ok(shown > 0 && shown < 100, `${shown}`);
    assert.match(
      listed,
      new RegExp(
        `^and ${100 - shown} more findings not fixed: the brewer's out doc lists them$`,
        'm',
      ),
    );
  });

  it('lists as many findings as fit in 8000 characters with a line break between them, none more', () => {
    // Each finding is a line of exactly 100 characters: 79 of them with their breaks take 7,978
    // characters, an 80th would take 8,079.
    const bare = `- src/wait.ts:12 (major):  Not fixed: `.length;
    // Words, since a long run of letters is left out as a secret.
    const words = (length: number) => `${'ab '.repeat(length).slice(0, length - 1)}z`;
    const exact = { ...slug, finding: words(100 - bare - 10), why: words(10) };
    const body = bodyOf({ ...sections, unfixed: Array.from({ length: 100 }, () => exact) });
    const listed = body.slice(
      body.indexOf('## Findings not fixed'),
      body.indexOf('## How this was brewed'),
    );
    const lines = listed.split('\n').filter((line) => line.startsWith('- '));
    assert.ok(
      lines.every((line) => line.length === 100),
      lines[0],
    );
    assert.equal(lines.length, 79);
    assert.equal(lines.join('\n').length, 7978);
    assert.match(listed, /^and 21 more findings not fixed: the brewer's out doc lists them$/m);
  });

  it('keeps the last finding when the list lands on exactly 8000 characters, and leaves out the one after it', () => {
    // 78 findings of 100 characters take 7,878 with their breaks, so a 79th of 122 ends on 8,000.
    const bare = `- src/wait.ts:12 (major):  Not fixed: `.length;
    const words = (length: number) => `${'ab '.repeat(length).slice(0, length - 1)}z`;
    const sized = (length: number) => ({
      ...slug,
      finding: words(length - bare - 10),
      why: words(10),
    });
    const unfixed = [...Array.from({ length: 78 }, () => sized(100)), sized(122), sized(100)];
    const body = bodyOf({ ...sections, unfixed });
    const listed = body.slice(
      body.indexOf('## Findings not fixed'),
      body.indexOf('## How this was brewed'),
    );
    const lines = listed.split('\n').filter((line) => line.startsWith('- '));
    assert.deepEqual(
      lines.map((line) => line.length),
      [...Array.from({ length: 78 }, () => 100), 122],
    );
    assert.equal(lines.join('\n').length, 8000);
    assert.match(listed, /^and 1 more findings not fixed: the brewer's out doc lists them$/m);
  });

  it('shows each run of spaces, tabs and line separators in a finding, its place and its why as one space', () => {
    // The out doc's one-line rule refuses \r and \n only, so U+2028 (a line break to GitHub, and \s) reaches the body.
    const separator = String.fromCharCode(0x2028);
    const body = bodyOf({
      unfixed: [
        {
          ...slug,
          file: 'src/a   b.ts',
          finding: ['first', '   second', `\t  third${separator}${separator}fourth`].join(' '),
          why: ['alpha', ` \t  ${separator}beta`].join(' '),
        },
      ],
    });
    assert.match(
      body,
      /^- src\/a b\.ts:12 \(major\): first second third fourth Not fixed: alpha beta$/m,
    );
  });

  it('says nothing of findings left out when every finding is listed', () => {
    const body = bodyOf({ ...sections, unfixed: [slug, nit] });
    assert.match(body, /^## Findings not fixed$/m);
    assert.match(body, /the name reads oddly/);
    assert.doesNotMatch(body, /more findings not fixed/);
  });

  it("shows a Cellarman's batch no such heading: regression test", () => {
    const ref = { batchId: '30-1', stepId: 'implement', attempt: 1 };
    const events = [
      eventBuilders['step.scheduled']({ ...ref, deadlineAt }),
      eventBuilders['step.started']({ at: '2026-12-16T12:00:00.000Z', ...ref }),
      eventBuilders['step.finished']({
        at: '2026-12-16T12:30:00.000Z',
        ...ref,
        outcome: {
          kind: 'succeeded',
          output: { status: 'done', summary: 'Built', assumptions: [], ...sections },
        },
      }),
    ];
    const { body } = pullRequestText({ title: 'Fix', reports: stepReports(batchOf(events)) });
    assert.match(body, /^## How it works$/m);
    assert.doesNotMatch(body, /Findings not fixed/);
  });
});
