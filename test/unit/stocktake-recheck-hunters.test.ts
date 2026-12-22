// What a recheck gives a stocktake's hunters and its walk-through: the changed files only to a step
// the last stocktake ran, a needs-validation finding with no severity, and a mark the sceptic renews
// or clears. Fixture recipes over Foedrum's default brewers on fakes: no process starts.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { AttemptStart } from '../../src/engine/brewer-runner.ts';
import type { Ending } from '../../src/engine/decide.ts';
import {
  type EarlierClaim,
  earlierStocktake,
  recheckedFindings,
} from '../../src/engine/stocktake.ts';
import { walkThroughText } from '../../src/engine/stocktake-decisions.ts';
import { RefutationOutDoc } from '../../src/schemas/out-doc.ts';
import { brewerStep } from '../helpers/recipe-steps.ts';
import {
  filedFinding,
  findingsFile,
  group,
  loadedWith,
  madeBy,
  report,
  SECURITY,
  SHORT_SECURITY,
  sceptic,
  takeStock,
} from '../helpers/security-stocktake.ts';
import { serveFixture } from '../helpers/serve-fixture.ts';
import { blocksOf, inputsNamed, promptOf } from '../helpers/stocktake-prompts.ts';
import { reported } from '../helpers/stocktake-walk.ts';

const AT_STEP = { model: 'standard', effort: 'larger' } as const;
const threatModel = brewerStep('threat-model', 'watchman', AT_STEP);
const hunts = (id: string, classes: string[]) =>
  brewerStep(id, 'stocktaker-hunter', {
    ...AT_STEP,
    lens: 'diff/security',
    classes,
    when: `threat-model.${id}`,
  });
const recipe = [
  threatModel,
  group(hunts('zulu', ['Secrets']), hunts('alpha', ['Paths'])),
  sceptic,
  report,
];

const answer = ({ ref: { stepId } }: AttemptStart): Ending => {
  const done = { status: 'done', summary: 'Done', assumptions: [] };
  // The sceptic's findings are none: no assertion here reads the report.
  const more =
    stepId === 'threat-model'
      ? { fields: { zulu: true, alpha: true } }
      : { findings: stepId === 'refute' ? [] : [madeBy(stepId)] };
  return { kind: 'succeeded', output: { ...done, ...more } };
};

describe('which hunter a recheck gives the changed files', () => {
  const f = serveFixture();

  it('gives them to a hunter the last stocktake ran, and none to one that reads for the first time', async () => {
    const taking = {
      recipe: SECURITY,
      loaded: loadedWith(recipe),
      remote: () =>
        findingsFile({ [SECURITY]: { commit: SHORT_SECURITY, lenses: ['zulu'] } }, [
          filedFinding(SECURITY, 'EARLIER-zulu', { step: 'zulu' }),
        ]),
      answer,
    };
    const taken = await takeStock(f, taking);
    const docs = { 'threat-model': { status: 'done', summary: 'Done', assumptions: [] } };
    const ran = await promptOf(taken, taking.loaded, 'zulu', docs);
    assert.equal(inputsNamed(ran, 'changedFiles').length, 1, ran);
    const first = await promptOf(taken, taking.loaded, 'alpha', docs);
    assert.equal(inputsNamed(first, 'earlierFindings').length, 1, first);
    assert.deepEqual(inputsNamed(first, 'changedFiles'), []);
  });

  it('tells the Watchman of the attack classes when only some of its hunters name them', async () => {
    const whole = brewerStep('alpha', 'stocktaker', {
      ...AT_STEP,
      lens: 'diff/security',
      when: 'threat-model.alpha',
    });
    const mixed = group(whole, hunts('zulu', ['Secrets']));
    const loaded = loadedWith([threatModel, mixed, sceptic, report]);
    const taken = await takeStock(f, { recipe: SECURITY, loaded, answer });
    const prompt = await promptOf(taken, loaded, 'threat-model');
    const [hunters] = blocksOf(prompt).filter((block) => block.includes('zulu: diff/security'));
    assert.match(hunters?.split('\n')[0] ?? '', /attack classes/);
  });
});

describe('the steps the last stocktake ran', () => {
  it('are none when its findings file names none', async () => {
    const text = JSON.stringify({
      repo: 'acme/web',
      recipes: { [SECURITY]: { commit: SHORT_SECURITY } },
      findings: [],
    });
    const source = { orderText: async () => '', earlierText: async () => text };
    const told: (readonly string[])[] = [];
    const resolve = async () => '6'.repeat(40);
    await earlierStocktake(source, 'acme/web', resolve, SECURITY, (steps) => told.push(steps));
    assert.deepEqual(told, [[]]);
  });
});

describe('a finding that needs validation, past the report', () => {
  it('shows the walk-through no severity, and the fact it needs on the same line', () => {
    const text = walkThroughText([
      reported('WHAT-open', { needsValidation: 'FACT-one\nFACT-two' }),
    ]);
    assert.equal(text.split('\n').length, 1, text);
    assert.match(text, /^1\. needs validation /);
    assert.match(text, / Needs: FACT-one FACT-two$/);
    assert.doesNotMatch(text, /\bmajor\b/);
  });

  const marked = reported('WHAT-marked', { needsValidation: 'FACT-old' });
  const claim: EarlierClaim = {
    id: 1,
    state: 'standing',
    file: 'src/wait.ts',
    line: 13,
    reason: 'CLAIM',
  };
  const said = { id: 1, fixed: false, reason: 'ANSWER' };
  const markAfter = (...given: Parameters<typeof recheckedFindings>) =>
    recheckedFindings(...given)[0]?.needsValidation;

  it('loses its mark when the sceptic answers the claim on it with none', () => {
    const [found] = recheckedFindings([marked], [claim], [said]);
    assert.equal(found !== undefined && 'needsValidation' in found, false);
  });

  it('takes the fact the sceptic still needs for it', () => {
    const renewed = { ...said, needsValidation: 'FACT-new' };
    assert.equal(markAfter([marked], [claim], [renewed]), 'FACT-new');
  });

  it('keeps its mark when no Stocktaker claimed it, whatever the sceptic answers', () => {
    assert.equal(markAfter([marked], [], [said]), 'FACT-old');
  });

  it('keeps its mark when the sceptic gave the claim no answer', () => {
    assert.equal(markAfter([marked], [claim], []), 'FACT-old');
  });

  it("takes the fact in the sceptic's answer on an earlier finding, and refuses an empty one", () => {
    const doc = (needsValidation: string) => ({
      status: 'done',
      summary: 'Rechecked',
      assumptions: [],
      findings: [],
      earlier: [{ ...said, needsValidation }],
    });
    assert.deepEqual(RefutationOutDoc.parse(doc('FACT-new')), doc('FACT-new'));
    const refused = RefutationOutDoc.safeParse(doc(''));
    assert.deepEqual(
      refused.error?.issues.map(({ path }) => path),
      [['earlier', 0, 'needsValidation']],
    );
  });
});
