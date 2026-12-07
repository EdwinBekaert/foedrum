// A dry-hop pull request shows the polish's How it works, See it and Before/After, as a Cellarman's
// does, and the checks the polish took away with the tests that hold them now (ADR 1564). Plain
// events folded, no process (ADR 0021).

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { FOEDRUM_DEFAULTS, readBreweryFiles } from '../../src/engine/brewery-files.ts';
import { earlierSectionsInput } from '../../src/engine/earlier-sections.ts';
import { fold } from '../../src/engine/fold.ts';
import { pullRequestText, stepReports } from '../../src/engine/pull-request.ts';
import { loadRecipes } from '../../src/engine/recipe-files.ts';
import type { Event } from '../../src/schemas/events.ts';
import { FiningOutDoc, PolishingOutDoc } from '../../src/schemas/out-doc.ts';
import { eventBuilders, recipeChosenBy } from '../helpers/events.ts';

const deadlineAt = '2026-12-06T13:00:00.000Z';
const closes = { repo: 'acme/brewery', issue: 30 };

/** Attempt `attempt` of the polish, done with `fields` in its out doc. */
const polished = (attempt: number, fields: Record<string, unknown>): Event[] => {
  const ref = { batchId: '30-1', stepId: 'polish', attempt };
  return [
    eventBuilders['step.scheduled']({ ...ref, deadlineAt }),
    eventBuilders['step.started']({ at: '2026-12-06T12:00:00.000Z', ...ref }),
    eventBuilders['step.finished']({
      at: '2026-12-06T12:30:00.000Z',
      ...ref,
      outcome: {
        kind: 'succeeded',
        output: { status: 'done', summary: `Polished ${attempt}`, assumptions: [], ...fields },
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
    recipeChosenBy.label({
      batchId: '30-1',
      recipe: 'dry-hop',
      reason: 'label',
      source: 'label',
    }),
    ...events.flat(),
  ]);
  return state.batches.get('30-1') ?? assert.fail('no batch 30-1');
};

const moved = { file: 'test/unit/doctor-facts.test.ts', why: 'the tool rows, on fakes' };
const deleted = { file: 'test/integration/doctor.test.ts', why: 'held in unit', removed: true };
const held = (n: number) => ({
  check: `test/integration/doctor.test.ts > reports tool ${n}`,
  heldBy: `test/unit/doctor-facts.test.ts > reads tool ${n}`,
});
const sections = {
  howItWorks:
    'This touches the doctor tests.\n\n```mermaid\nflowchart LR\n  I["integration"] --> U["unit"]\n```',
  seeIt: '`npm test` runs the doctor rows in 0.2 s',
  beforeAfter: [{ case: 'doctor rows', before: '41 s, real tools', after: '0.2 s, fakes' }],
};

const bodyOf = (fields: Record<string, unknown>) =>
  pullRequestText({
    title: 'Move the doctor checks to unit tests',
    closes,
    reports: stepReports(batchOf(polished(1, fields))),
    recipe: 'dry-hop',
    writer: 'Finer',
  }).body;

describe("the polishing out doc's pull request sections (#1564)", () => {
  const done = { status: 'done', summary: 'Polished', assumptions: [], changes: [moved] };

  it('takes How it works, See it and Before/After, as the Cellarman writes them', () => {
    const parsed = PolishingOutDoc.safeParse({ ...done, ...sections });
    assert.equal(parsed.success, true, parsed.error?.message);
  });

  it('refuses a See it of two lines, at seeIt', () => {
    const parsed = PolishingOutDoc.safeParse({ ...done, seeIt: 'a\nb' });
    assert.deepEqual(
      parsed.error?.issues.map(({ path }) => path.join('.')),
      ['seeIt'],
    );
  });

  it("refuses the sections on a fine's out doc, which writes none: regression test", () => {
    const parsed = FiningOutDoc.safeParse({ ...done, howItWorks: 'It works.' });
    assert.deepEqual(
      parsed.error?.issues.map((issue) => (issue.code === 'unrecognized_keys' ? issue.keys : [])),
      [['howItWorks']],
    );
    assert.equal(FiningOutDoc.safeParse(done).success, true);
  });
});

describe("a dry-hop batch's pull request body (#1564)", () => {
  it("shows the polish's How it works with its picture, See it and Before/After, and no line saying the Finer wrote none", () => {
    const body = bodyOf({ changes: [moved], ...sections });
    assert.match(body, /^## How it works\n\nThis touches the doctor tests\./);
    assert.match(body, /```mermaid\nflowchart LR\n {2}I\["integration"\] --> U\["unit"\]\n```/);
    assert.match(body, /\| doctor rows \| 41 s, real tools \| 0\.2 s, fakes \|/);
    assert.match(body, /\*\*See it:\*\* `npm test` runs the doctor rows in 0\.2 s/);
    assert.doesNotMatch(body, /No How it works/);
  });

  it('lists each removed check with the test that holds it now, after How it works and before how it was brewed', () => {
    const body = bodyOf({ changes: [moved, deleted], removed: [held(1), held(2)], ...sections });
    const at = (text: string) => body.indexOf(text);
    assert.ok(at('## How it works') < at('## Removed checks'), body);
    assert.ok(at('## Removed checks') < at('## How this was brewed'), body);
    assert.ok(
      body.includes(
        [
          '| Removed check | Held by now |',
          '|---|---|',
          '| test/integration/doctor.test.ts > reports tool 1 | test/unit/doctor-facts.test.ts > reads tool 1 |',
          '| test/integration/doctor.test.ts > reports tool 2 | test/unit/doctor-facts.test.ts > reads tool 2 |',
        ].join('\n'),
      ),
      body,
    );
  });

  it('shows the removed checks of a polish that wrote no How it works too', () => {
    const body = bodyOf({ changes: [moved, deleted], removed: [held(1)] });
    assert.match(body, /## Removed checks/);
    assert.match(body, /No How it works: the Finer wrote none\./);
  });

  it('shows no removed checks heading for a polish that took no check away', () => {
    const body = bodyOf({ changes: [moved], removed: [], ...sections });
    assert.match(body, /## How it works/);
    assert.doesNotMatch(body, /Removed check/);
  });

  it('shows 20 removed checks at most, and says how many more the out doc lists', () => {
    const removed = Array.from({ length: 23 }, (_, i) => held(i + 1));
    const body = bodyOf({ changes: [moved, deleted], removed });
    assert.match(body, /reports tool 20 \|/);
    assert.doesNotMatch(body, /reports tool 21 \|/);
    assert.match(body, /\nand 3 more removed checks: the polish's out doc lists them\n/);
  });

  it('keeps a removed check with a pipe in its own cell', () => {
    const body = bodyOf({
      changes: [moved, deleted],
      removed: [{ check: 'a | b', heldBy: 'test/unit/x.test.ts > c' }],
    });
    assert.match(body, /\| a \\\| b \| test\/unit\/x\.test\.ts > c \|/);
  });

  it('takes the @ out of a mention in a removed check, as in a Before/After cell', () => {
    const body = bodyOf({
      changes: [moved, deleted],
      removed: [{ check: 'asked by @bob', heldBy: 'test/unit/x.test.ts > c' }],
    });
    assert.match(body, /\| asked by bob \| test\/unit\/x\.test\.ts > c \|/);
    assert.doesNotMatch(body, /@bob/);
  });

  it("shows the latest round's removed checks, which list the whole change, not an earlier round's", () => {
    const body = pullRequestText({
      title: 'Move the doctor checks to unit tests',
      closes,
      reports: stepReports(
        batchOf(
          polished(1, { changes: [moved, deleted], removed: [held(1)] }),
          polished(2, { changes: [moved, deleted], removed: [held(2)] }),
        ),
      ),
      recipe: 'dry-hop',
      writer: 'Finer',
    }).body;
    assert.match(body, /reports tool 2 \|/);
    assert.doesNotMatch(body, /reports tool 1 \|/);
  });

  it('shows no removed checks of a polish that ended without being done', () => {
    const body = bodyOf({
      status: 'blocked',
      blockerKind: 'findings',
      changes: [moved, deleted],
      removed: [held(1)],
    });
    assert.match(body, /## How this was brewed/);
    assert.doesNotMatch(body, /Removed check/);
  });
});

describe("the polish's earlier sections on a round back (#1564)", () => {
  it('gives a second polish the sections its first wrote, to return them updated', () => {
    const batch = batchOf(polished(1, { changes: [moved], ...sections }));
    const earlier = earlierSectionsInput(batch, 'polish', 2);
    assert.equal(earlier?.attempt, 1);
    assert.match(earlier.text, /## How it works\n\nThis touches the doctor tests\./);
    assert.match(earlier.text, /## See it\n\n`npm test` runs the doctor rows/);
  });

  it('is an input of the default polish, as of the Cellarman', () => {
    const loaded = loadRecipes(readBreweryFiles(join(FOEDRUM_DEFAULTS, 'no-such-brewery')));
    assert.ok(loaded.valid, loaded.valid ? '' : loaded.problems.join('\n'));
    const polish = loaded.brewers.find('dry-hop', 'polish')?.brewer;
    assert.ok(
      polish?.inputs.some(
        ({ name, from }) => name === 'earlierSections' && from === 'earlier-sections',
      ),
      JSON.stringify(polish?.inputs),
    );
  });
});

describe("the default polish's prompt asks for the pull request's sections (#1564)", () => {
  const instructions = () => {
    const loaded = loadRecipes(readBreweryFiles(join(FOEDRUM_DEFAULTS, 'no-such-brewery')));
    assert.ok(loaded.valid);
    return loaded.brewers.find('dry-hop', 'polish')?.instructions ?? assert.fail('no polish');
  };

  it('names howItWorks with a Mermaid picture when the change has a shape, seeIt and beforeAfter', () => {
    const text = instructions();
    assert.match(text, /`howItWorks`/);
    assert.match(text, /Mermaid/);
    assert.match(text, /integration .*unit/);
    assert.match(text, /`seeIt`/);
    assert.match(text, /`beforeAfter`/);
    assert.match(text, /\{earlierSections\}/);
  });
});
