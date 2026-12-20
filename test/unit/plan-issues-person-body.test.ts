// The text of the issue a person's entry opens as: it says it is for a person and why,
// and names no recipe and no ADR id, which only a brewed sub-order has. Pure: the body is built from
// the batch and the plan's entry.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { fold } from '../../src/engine/fold.ts';
import { bodyOf } from '../../src/engine/plan-issues.ts';
import { MAX_PLAN_LINE, type PlannedSubOrder } from '../../src/schemas/plan.ts';
import { findingsStopEvents } from '../helpers/findings-stop.ts';

const entry = (touches: string[]): PlannedSubOrder => ({
  id: 'page',
  title: 'Name the five Tasters',
  repo: 'acme/api',
  size: { lines: 3, mechanism: 'one page of rules' },
  doneWhen: ['the page names five Tasters'],
  touches: touches.map((path) => ({ path })),
  dependencies: [],
  recipe: 'tdd',
  why: 'a test can pin it',
  ready: true,
});

const batch = fold(findingsStopEvents()).batches.get('b1');
assert.ok(batch !== undefined);

describe("the body of a person's issue (ADR 1266)", () => {
  it('says it is for a person and why no batch brews it, with what it changes and when it is done', () => {
    const body = bodyOf(batch, 100, 'plan', entry(['.claude/rules/demo.md']), 0);
    assert.match(body, /Entry `page` of #100, from the plan of batch `b1`, for a person/);
    assert.match(body, /Changes in acme\/api: one page of rules, about 3 lines/);
    assert.match(body, /Done when: the page names five Tasters/);
    assert.match(body, /Why a person: no brewer may change a file under `\.claude\/`/);
  });

  it('names no recipe and no ADR id', () => {
    const body = bodyOf(batch, 100, 'plan', entry(['.claude/rules/demo.md']), 0);
    assert.doesNotMatch(body, /Recipe|recipe:|tdd|ADR id/);
  });

  it('is the brewed sub-order’s body for an entry that touches a path beside .claude/: regression test', () => {
    const body = bodyOf(batch, 100, 'plan', entry(['.claude-plugin/plugin.json']), 0);
    assert.match(body, /Sub-order `page` of #100/);
    assert.match(body, /Recipe `tdd`: a test can pin it/);
    assert.match(body, /ADR id `0100a`/);
    assert.doesNotMatch(body, /for a person/);
  });
});

// Built at run time, so no scanner takes this file for one that holds a key.
const leaked = ['ghp', 'A1b2'.repeat(9)].join('_');

// The Done-when line batch foedrum-1881's plan wrote, 259 characters, under the schema's 300.
const WHOLE_LINE =
  'Fake-runner tests: confirmed fixed is marked fixed; moved keeps new file:line; unanswered or unconfirmed fixed stays open; changed-files input lists a changed path, not an unchanged one; non-hex earlier commit runs no git; file at <owner>.<name>/findings.json';

describe("the body of a sub-order's issue holds each plan line whole (issue #1958)", () => {
  it("a sub-order's issue body holds its whole Done-when line, as batch foedrum-1881's plan wrote it", () => {
    assert.equal(WHOLE_LINE.length, 259);
    const body = bodyOf(
      batch,
      100,
      'plan',
      { ...entry(['src/engine/findings.ts']), doneWhen: [WHOLE_LINE] },
      0,
    );
    assert.ok(
      body.includes(
        'non-hex earlier commit runs no git; file at &lt;owner&gt;.&lt;name&gt;/findings.json',
      ),
    );
    assert.ok(!body.includes('…'));
  });

  it("a plan line at the schema's 300 characters reaches the sub-order's issue body whole", () => {
    const mechanism = 'm'.repeat(MAX_PLAN_LINE);
    const body = bodyOf(
      batch,
      100,
      'plan',
      { ...entry(['src/a.ts']), size: { lines: 3, mechanism } },
      0,
    );
    assert.ok(body.includes(`Builds in acme/api: ${mechanism}, about 3 lines`));
    assert.ok(!body.includes('…'));
  });

  const fields: [string, (line: string) => Partial<PlannedSubOrder>, string][] = [
    ['Done-when', (check) => ({ doneWhen: [check] }), 'Done when: '],
    ['recipe why', (why) => ({ why }), 'Recipe `tdd`: '],
    [
      'test-first-off reason',
      (testFirstOff) => ({ testFirst: false, testFirstOff }),
      "Test-first off, so its batch skips its recipe's test-first steps: ",
    ],
    ['not-ready note', (refinement) => ({ ready: false, refinement }), 'Not ready: '],
  ];
  for (const [name, change, label] of fields) {
    it(`the ${name} at the schema's 300 characters reaches the sub-order's issue body whole`, () => {
      const line = 'w'.repeat(MAX_PLAN_LINE);
      const body = bodyOf(batch, 100, 'plan', { ...entry(['src/a.ts']), ...change(line) }, 0);
      assert.ok(body.includes(`${label}${line}`), body);
      assert.ok(!body.includes('…'));
    });
  }

  it("a person's entry holds its mechanism and Done-when whole", () => {
    const line = 'p'.repeat(MAX_PLAN_LINE);
    const body = bodyOf(
      batch,
      100,
      'plan',
      {
        ...entry(['.claude/rules/demo.md']),
        size: { lines: 3, mechanism: line },
        doneWhen: [line],
      },
      0,
    );
    assert.ok(body.includes(`Changes in acme/api: ${line}, about 3 lines`));
    assert.ok(body.includes(`Done when: ${line}`));
    assert.ok(!body.includes('…'));
  });

  it('escapes a plan line of 300 characters for GitHub and keeps all of it', () => {
    const body = bodyOf(
      batch,
      100,
      'plan',
      { ...entry(['src/a.ts']), doneWhen: ['<'.repeat(MAX_PLAN_LINE)] },
      0,
    );
    assert.ok(body.includes(`Done when: ${'&lt;'.repeat(MAX_PLAN_LINE)}`));
    assert.ok(!body.includes('…'));
  });

  it('a short Done-when is still escaped for GitHub: regression test', () => {
    const body = bodyOf(
      batch,
      100,
      'plan',
      { ...entry(['src/a.ts']), doneWhen: ['file at <owner>/@team'] },
      0,
    );
    assert.ok(body.includes('- Done when: file at &lt;owner&gt;/&#64;team'));
  });

  it('a 40-character hexadecimal run in a plan line is left out of the body, as no commit of this repository: regression test', () => {
    // Built at run time, so no scanner takes this file for one that holds a key.
    const hex = 'deadbeef'.repeat(5);
    const body = bodyOf(
      batch,
      100,
      'plan',
      { ...entry(['src/a.ts']), doneWhen: [`fixed in ${hex} for good`] },
      0,
    );
    assert.ok(!body.includes(hex));
    assert.match(
      body,
      /- Done when: \\\[left out: a text of step plan that looks like a secret\\\]/,
    );
  });

  it('a secret past the old 200-character cut is still left out of the body: regression test', () => {
    const body = bodyOf(
      batch,
      100,
      'plan',
      { ...entry(['src/a.ts']), doneWhen: [`${'x'.repeat(250)} ${leaked}`] },
      0,
    );
    assert.ok(!body.includes(leaked));
    assert.match(
      body,
      /- Done when: \\\[left out: a text of step plan that looks like a secret\\\]/,
    );
  });
});
