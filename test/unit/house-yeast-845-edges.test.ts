// The branches beside the everywhere house-yeast setting that the batch's merge reaches: the round
// text of a guest tasting, a batch with no claimed pull request, the pilot findings out doc, and a
// resumed attempt's curations. No process starts.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { laterRoundText } from '../../src/brewers/attempt-rounds.ts';
import { attemptLimits } from '../../src/brewers/attempt-session.ts';
import { fold } from '../../src/engine/fold.ts';
import { carriedFindings } from '../../src/engine/guest-rounds.ts';
import { BrewerFrontmatter } from '../../src/schemas/brewer.ts';
import { Effort, ModelLevel } from '../../src/schemas/models.ts';
import { PILOT_FINDINGS, PilotFindingsOutDoc } from '../../src/schemas/pilot-findings.ts';
import { cropperPlans, cropResumed, cropResumedRef } from '../helpers/cropper-clones.ts';
import { eventBuilders } from '../helpers/events.ts';
import { ruleText } from '../helpers/rule-file.ts';

describe('laterRoundText of a guest tasting', () => {
  it('tells a round that reads from a head to read only the commits since it', () => {
    const text = laterRoundText({ kind: 'guest', since: 'abc123', judges: false });
    assert.match(text, /\{change\} holds only the commits since abc123/);
    assert.doesNotMatch(text, /earlierFindings/);
  });

  it('tells a round with earlier findings to judge each, and one with no head to read it all', () => {
    const text = laterRoundText({ kind: 'guest', since: undefined, judges: true });
    assert.match(text, /\{change\} holds the whole change/);
    assert.match(text, /\{earlierFindings\} holds the findings/);
  });
});

describe('carriedFindings of a batch that claimed no pull request', () => {
  it('carries none, there being no round around it', () => {
    const state = fold([
      eventBuilders['batch.ordered']({ batchId: 'web-3', order: { issue: 3, repo: 'acme/web' } }),
    ]);
    const batch = state.batches.get('web-3');
    assert.ok(batch);
    assert.deepStrictEqual(carriedFindings(state, batch), []);
  });
});

describe('attemptLimits of a brewer that writes pilot findings', () => {
  it('reads its out doc with the pilot findings schema', () => {
    const brewer = {
      ...BrewerFrontmatter.parse({
        name: 'prober',
        description: 'Probes.',
        version: 1,
        output: { doc: 'findings.md', schema: PILOT_FINDINGS },
        produces: 'report',
        tools: { allow: ['Read'], deny: [] },
        access: 'read',
        tree: 'task',
        deadline: '30m',
        maxAttempts: 2,
      }),
      model: ModelLevel.parse('standard'),
      effort: Effort.parse('larger'),
    };
    assert.equal(attemptLimits({ brewer }).outDoc.schema, PilotFindingsOutDoc);
  });
});

describe('a resumed attempt of a step that reads learnings', () => {
  const listing = (rules: string[]) => ({
    status: 'needs_input',
    summary: 'Proposals to accept',
    proposals: [
      {
        id: 'retire-brew-rule',
        kind: 'retire',
        text: 'No attempt was given it in 14 attempts of 6 batches',
        scope: 'every lens',
        repo: 'brewery',
        rules,
      },
    ],
  });
  const schemaOf = async () => {
    const plans = cropperPlans({
      files: [{ path: 'house-yeast/brew-rule.md', text: ruleText('brew-rule', 'brew body') }],
      events: cropResumed(),
    });
    const limits = plans.limits(cropResumedRef);
    const plan = await plans.plan({ ref: cropResumedRef, limits });
    assert.equal(plan.call.session.kind, 'resume');
    return limits.outDoc.schema;
  };

  it("holds the curations of its list to the Brewery's rules, which it listed again", async () => {
    const schema = await schemaOf();
    const read = schema.safeParse(listing(['brew-rule']));
    assert.ok(read.success, JSON.stringify(read.error?.issues));
    assert.ok(read.data.status === 'needs_input', JSON.stringify(read.data));
    assert.deepEqual(
      read.data.questions[0]?.lessons?.map(({ id }) => id),
      ['retire-brew-rule'],
    );
  });

  it('refuses a curation of a rule the Brewery does not hold', async () => {
    const schema = await schemaOf();
    const read = schema.safeParse(listing(['no-such-rule']));
    assert.ok(read.success, JSON.stringify(read.error?.issues));
    assert.equal(read.data.status, 'done');
    assert.match(read.data.summary, /no rule no-such-rule of brewery/);
  });
});
