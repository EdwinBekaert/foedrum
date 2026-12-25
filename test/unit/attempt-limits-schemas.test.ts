// Which schema an attempt's out doc is read with, by the name its brewer gives, and that each schema
// built per attempt is given what the attempt holds.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { attemptLimits } from '../../src/brewers/attempt-session.ts';
import { BrewerFrontmatter } from '../../src/schemas/brewer.ts';
import { Effort, ModelLevel } from '../../src/schemas/models.ts';
import {
  AuditOutDoc,
  FiningOutDoc,
  GaugeOutDoc,
  LabTechOutDoc,
  MutantsOutDoc,
  NipOutDoc,
  OutDocFrontmatter,
  PolishingOutDoc,
  PullRequestOutDoc,
  RefutationOutDoc,
  StocktakingOutDoc,
  SurveyOutDoc,
  TastingOutDoc,
} from '../../src/schemas/out-doc.ts';
import { PilotFindingsOutDoc } from '../../src/schemas/pilot-findings.ts';
import { PilotScopeOutDoc } from '../../src/schemas/pilot-scope.ts';
import { SanitizedOutDoc } from '../../src/schemas/sanitized.ts';
import { planTouching } from '../helpers/sub-order-plan.ts';

const brewer = (schema: string) => ({
  ...BrewerFrontmatter.parse({
    name: 'brewmaster',
    description: 'Brews.',
    version: 1,
    output: { doc: 'brew.md', schema },
    produces: 'report',
    tools: { allow: ['Read'], deny: [] },
    access: 'read',
    tree: 'task',
    deadline: '30m',
    maxAttempts: 2,
  }),
  model: ModelLevel.parse('standard'),
  effort: Effort.parse('larger'),
});

const done = { status: 'done', summary: 'Done', assumptions: [] };

/** The messages `schema` refuses `doc` with; none when it takes it. */
const refusals = (
  schema: ReturnType<typeof attemptLimits>['outDoc']['schema'],
  doc: object,
): string[] => schema.safeParse(doc).error?.issues.map(({ message }) => message) ?? [];

describe('attemptLimits: the schema of each out doc name', () => {
  const fixed = {
    tasting: TastingOutDoc,
    pullRequest: PullRequestOutDoc,
    fining: FiningOutDoc,
    polishing: PolishingOutDoc,
    nip: NipOutDoc,
    gauge: GaugeOutDoc,
    survey: SurveyOutDoc,
    mutants: MutantsOutDoc,
    labTech: LabTechOutDoc,
    stocktaking: StocktakingOutDoc,
    refutation: RefutationOutDoc,
    sanitized: SanitizedOutDoc,
    pilotScope: PilotScopeOutDoc,
    pilotFindings: PilotFindingsOutDoc,
    audit: AuditOutDoc,
    outDoc: OutDocFrontmatter,
    constructor: OutDocFrontmatter,
  };
  for (const [name, schema] of Object.entries(fixed)) {
    it(`reads ${name} with its own`, () => {
      assert.equal(attemptLimits({ brewer: brewer(name) }).outDoc.schema, schema);
    });
  }

  it('holds pilot findings to the points of the approved scope', () => {
    const { schema } = attemptLimits({
      brewer: brewer('pilotFindings'),
      approved: [{ number: 1, text: 'Does it run?', tokenHint: 'small' }],
    }).outDoc;
    assert.deepEqual(refusals(schema, { ...done, findings: [{ point: 1, text: 'runs' }] }), []);
    assert.deepEqual(refusals(schema, { ...done, findings: [{ point: 2, text: 'runs' }] }), [
      'Point 2 is not in the approved scope',
    ]);
  });

  it("holds a panel's answer to the points and the room of its batch", () => {
    const { schema } = attemptLimits({
      brewer: brewer('pilotPanel'),
      panel: { points: [1], room: 3 },
    }).outDoc;
    assert.deepEqual(refusals(schema, { ...done, moreTrials: [1] }), []);
    assert.deepEqual(refusals(schema, { ...done, moreTrials: [2] }), [
      'Point 2 is not in the scope',
    ]);
  });

  it("holds a walk-through's plan to its step's limit of done-when checks", () => {
    const { schema } = attemptLimits({
      brewer: brewer('stocktake-plan'),
      choices: ['amber'],
      open: 1,
      doneWhenChecks: 1,
    }).outDoc;
    const plan = planTouching(['src/a.ts']);
    const walkThrough = (doneWhen: string[]) => ({
      ...plan,
      subOrders: plan.subOrders.map((subOrder) => ({ ...subOrder, doneWhen })),
      decisions: [{ finding: 1, action: 'fix', order: 'api', why: 'worth it' }],
    });
    assert.deepEqual(refusals(schema, walkThrough(['a test passes'])), []);
    assert.deepEqual(refusals(schema, walkThrough(['a test passes', 'lint passes'])), [
      'Too many checks: a doneWhen lists at most 1. A sub-order that needs more is too big: split it',
    ]);
  });

  it('has a Hop scout answer each question it was given', () => {
    const { schema } = attemptLimits({
      brewer: brewer('scouting'),
      questions: ['Which version?'],
    }).outDoc;
    assert.deepEqual(refusals(schema, done), [
      'A done scout answers each question it was given, 1 of them, in their order',
    ]);
  });
});
