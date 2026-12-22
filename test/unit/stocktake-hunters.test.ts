// A stocktake's hunters (#1987): Stocktaker steps of one lens that a recipe's `classes` tell apart.
// The sceptic reads the out doc of each child of the group `stocktaking`, each finding names the
// step that found it, and a recipe regroups its hunters with no brewer file changed. Fixture recipes
// over Foedrum's default brewers through wireDriver on fakes: no process starts.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { AttemptStart } from '../../src/engine/brewer-runner.ts';
import type { Ending } from '../../src/engine/decide.ts';
import { brewerStep } from '../helpers/recipe-steps.ts';
import {
  filedFinding,
  filedIn,
  findingsFile,
  GATED,
  group,
  loadedWith,
  madeBy,
  PLAIN,
  report,
  SECURITY,
  SHORT_SECURITY,
  sceptic,
  takeStock,
} from '../helpers/security-stocktake.ts';
import { serveFixture } from '../helpers/serve-fixture.ts';
import {
  blocksOf,
  type Docs,
  inputsNamed,
  instructionsOf,
  promptOf,
} from '../helpers/stocktake-prompts.ts';

const AT_STEP = { model: 'standard', effort: 'larger' } as const;
const threatModel = brewerStep('threat-model', 'watchman', AT_STEP);
const hunts = (id: string, classes: string[]) =>
  brewerStep(id, 'stocktaker-hunter', {
    ...AT_STEP,
    lens: 'diff/security',
    classes,
    when: `threat-model.${id}`,
  });
// Their ids sort against the recipe's order, which the sceptic reads them in.
const zulu = hunts('zulu', ['Command execution', 'Secrets']);
const mike = hunts('mike', ['Supply chain']);
const alpha = hunts('alpha', ['Paths', 'Access control']);
const regrouped = (...hunters: unknown[]) => [threatModel, group(...hunters), sceptic, report];

const done = { status: 'done', summary: 'Done', assumptions: [] };

type Said = Record<string, string | number | boolean>;

interface Answers {
  /** The hunters whose threat-model field is no. */
  no?: string[];
  /** What a hunter says of the earlier findings, by step id. */
  claims?: Record<string, Said[]>;
  /** What the sceptic says of the earlier findings. */
  answers?: Said[];
  /** What the sceptic adds to its answer to a hunter's finding, by step id. */
  added?: Record<string, Said>;
}

/** How each step of a recipe of the hunters `hunted` ends. */
const answering =
  (hunted: readonly string[], { no = [], claims = {}, answers, added = {} }: Answers = {}) =>
  ({ ref: { stepId } }: AttemptStart): Ending => {
    const succeeded = (more: object): Ending => ({
      kind: 'succeeded',
      output: { ...done, ...more },
    });
    if (stepId === 'threat-model') {
      return succeeded({ fields: Object.fromEntries(hunted.map((id) => [id, !no.includes(id)])) });
    }
    if (stepId === 'refute') {
      const findings = hunted
        .filter((id) => !no.includes(id))
        .map((id) => ({
          ...madeBy(id),
          refuted: false,
          reason: 'nothing rules it out',
          ...added[id],
        }));
      return succeeded({ findings, ...(answers === undefined ? {} : { earlier: answers }) });
    }
    const earlier = claims[stepId];
    return succeeded({ findings: [madeBy(stepId)], ...(earlier === undefined ? {} : { earlier }) });
  };

/** The out docs of the threat model and of the hunters `ids`. */
const docsOf = (...ids: string[]): Docs => ({
  'threat-model': done,
  ...Object.fromEntries(
    ids.map((id) => [id, { ...done, findings: [{ ...madeBy(id), what: `FINDING-${id}` }] }]),
  ),
});

/** The line of the report comment that holds `text`. */
const commentLine = (
  { api }: Awaited<ReturnType<typeof takeStock>>,
  text: string,
): string | undefined =>
  (api.comments.get('acme/brewery#12') ?? [])
    .find(({ body }) => body.includes('Stocktake of `acme/web`'))
    ?.body.split('\n')
    .find((line) => line.includes(text));

describe('a Stocktaker step that names its attack classes (#1987)', () => {
  const f = serveFixture();

  it("a Stocktaker step's classes reach its brewer as the classes input", async () => {
    const classed = brewerStep('security', 'stocktaker', {
      ...AT_STEP,
      lens: 'diff/security',
      classes: ['Paths', 'Secrets'],
    });
    const loaded = loadedWith([group(classed), sceptic, report]);
    const taken = await takeStock(f, { recipe: SECURITY, loaded });
    const prompt = await promptOf(taken, loaded, 'security');
    const given = inputsNamed(prompt, 'classes');
    assert.equal(given.length, 1, prompt);
    assert.match(given[0] ?? '', /\bPaths\b/);
    assert.match(given[0] ?? '', /\bSecrets\b/);
    assert.doesNotMatch(given[0] ?? '', /Command execution/);
  });

  it('gives a Stocktaker step with no classes its whole lens and no classes input', async () => {
    const loaded = loadedWith(PLAIN);
    const taken = await takeStock(f, { recipe: SECURITY, loaded });
    const prompt = await promptOf(taken, loaded, 'security');
    assert.deepEqual(inputsNamed(prompt, 'classes'), []);
    const [lens = ''] = inputsNamed(prompt, 'lens');
    assert.match(lens, /\*\*Command execution\.\*\*/);
    assert.match(lens, /\*\*Injection into GitHub Actions workflows\.\*\*/);
  });

  it("gives the Watchman each hunter's classes beside its field and lens", async () => {
    const loaded = loadedWith(regrouped(zulu, alpha));
    const taken = await takeStock(f, {
      recipe: SECURITY,
      loaded,
      answer: answering(['zulu', 'alpha']),
    });
    const prompt = await promptOf(taken, loaded, 'threat-model');
    const [hunters = ''] = inputsNamed(prompt, 'hunters');
    const lineOf = (field: string) =>
      hunters.split('\n').find((line) => new RegExp(`^${field}\\b`).test(line)) ?? '';
    for (const text of ['diff/security', 'Command execution', 'Secrets']) {
      assert.ok(lineOf('zulu').includes(text), `zulu lacks ${text}: ${hunters}`);
    }
    for (const text of ['diff/security', 'Paths', 'Access control']) {
      assert.ok(lineOf('alpha').includes(text), `alpha lacks ${text}: ${hunters}`);
    }
    assert.doesNotMatch(lineOf('zulu'), /Paths|Access control/);
    assert.doesNotMatch(lineOf('alpha'), /Command execution|Secrets/);
  });
});

describe('the sceptic reads the group stocktaking (#1987)', () => {
  const f = serveFixture();

  it("a group input gives the sceptic every hunter's out doc and leaves a skipped one out", async () => {
    const loaded = loadedWith(regrouped(zulu, mike, alpha));
    const taken = await takeStock(f, {
      recipe: SECURITY,
      loaded,
      answer: answering(['zulu', 'mike', 'alpha'], { no: ['mike'] }),
    });
    const prompt = await promptOf(taken, loaded, 'refute', docsOf('zulu', 'mike', 'alpha'));
    for (const id of ['zulu', 'alpha']) {
      const holding = blocksOf(prompt).filter((block) => block.includes(`FINDING-${id}`));
      assert.equal(holding.length, 1, `${id} is in ${holding.length} inputs`);
    }
    assert.ok(!prompt.includes('FINDING-mike'), 'the skipped hunter is in the prompt');
    assert.ok(prompt.indexOf('FINDING-zulu') < prompt.indexOf('FINDING-alpha'), 'recipe order');
    assert.doesNotMatch(instructionsOf(prompt), /FINDING-/);
  });

  it('plans the sceptic with no out doc when every hunter was skipped', async () => {
    const loaded = loadedWith(GATED);
    const taken = await takeStock(f, {
      recipe: SECURITY,
      loaded,
      answer: ({ ref }) =>
        ref.stepId === 'watch'
          ? { kind: 'succeeded', output: { ...done, fields: { web: false, paths: false } } }
          : undefined,
    });
    const prompt = await promptOf(taken, loaded, 'refute');
    assert.equal(inputsNamed(prompt, 'order').length, 1, prompt);
    assert.deepEqual(
      blocksOf(prompt).filter((block) => block.includes('out doc of step')),
      [],
    );
  });
});

describe('a regrouped security stocktake (#1987)', () => {
  const f = serveFixture();

  it('a regrouped security-stocktake recipe runs with no brewer file changed', async () => {
    const loaded = loadedWith(regrouped(zulu, alpha));
    const taken = await takeStock(f, {
      recipe: SECURITY,
      loaded,
      answer: answering(['zulu', 'alpha']),
    });
    assert.deepEqual(taken.started, ['threat-model', 'zulu', 'alpha', 'refute']);
    const own = await promptOf(taken, loaded, 'zulu', docsOf());
    const [classes = ''] = inputsNamed(own, 'classes');
    assert.match(classes, /Command execution/);
    assert.doesNotMatch(classes, /Access control/);
    const refuting = await promptOf(taken, loaded, 'refute', docsOf('zulu', 'alpha'));
    assert.match(refuting, /FINDING-zulu/);
    assert.match(refuting, /FINDING-alpha/);
    assert.deepEqual(
      filedIn(taken.written).findings.map((each) => {
        const { step } = each as { step?: string };
        return `${step} ${each.lens} ${each.what}`;
      }),
      ['zulu diff/security WHAT-zulu', 'alpha diff/security WHAT-alpha'],
    );
    assert.match(commentLine(taken, 'through') ?? '', /through `zulu`, `alpha`\./);
  });

  it('gives a hunter the threat model as data', async () => {
    const loaded = loadedWith(regrouped(zulu));
    const taken = await takeStock(f, { recipe: SECURITY, loaded, answer: answering(['zulu']) });
    const prompt = await promptOf(taken, loaded, 'zulu', {
      'threat-model': { ...done, summary: 'BOUNDARY-upload' },
    });
    assert.equal(blocksOf(prompt).filter((block) => block.includes('BOUNDARY-upload')).length, 1);
    assert.doesNotMatch(instructionsOf(prompt), /BOUNDARY-upload/);
  });

  it('runs only the hunter step a lenses line names', async () => {
    const taken = await takeStock(f, {
      recipe: SECURITY,
      loaded: loadedWith(regrouped(zulu, alpha)),
      body: 'acme/web\nlenses: alpha\n',
      answer: answering(['zulu', 'alpha']),
    });
    assert.deepEqual(taken.started, ['threat-model', 'alpha', 'refute']);
  });

  it('refuses a lenses line that names the lens the hunters share, which is no step of the recipe', async () => {
    const taken = await takeStock(f, {
      recipe: SECURITY,
      loaded: loadedWith(regrouped(zulu, alpha)),
      body: 'acme/web\nlenses: security\n',
      answer: answering(['zulu', 'alpha']),
    });
    assert.deepEqual(taken.started, []);
    const reasons = taken.store
      .eventsAfter(0)
      .flatMap(({ event }) =>
        event.type === 'step.finished' && event.outcome.kind === 'failed'
          ? [event.outcome.reason]
          : [],
      );
    assert.match(reasons.join('\n'), /security/);
  });
});

describe('findings by step (#1987)', () => {
  const f = serveFixture();
  const header = { commit: SHORT_SECURITY, lenses: ['zulu', 'alpha'] };
  const remote = () =>
    findingsFile({ [SECURITY]: header }, [
      filedFinding(SECURITY, 'EARLIER-zulu', { step: 'zulu' }),
      filedFinding(SECURITY, 'EARLIER-alpha', { step: 'alpha' }),
    ]);
  const pair = (answers: Answers = {}) => ({
    recipe: SECURITY,
    loaded: loadedWith(regrouped(zulu, alpha)),
    remote,
    answer: answering(['zulu', 'alpha'], answers),
  });

  it("two hunters of one lens recheck only their own step's earlier findings", async () => {
    const taking = pair();
    const taken = await takeStock(f, taking);
    const first = await promptOf(taken, taking.loaded, 'zulu', docsOf());
    assert.match(first, /\b1\. [^\n]*EARLIER-zulu/);
    assert.doesNotMatch(first, /EARLIER-alpha/);
    // Its number is its place among all of them, by which the sceptic answers the claim.
    const second = await promptOf(taken, taking.loaded, 'alpha', docsOf());
    assert.match(second, /\b2\. [^\n]*EARLIER-alpha/);
    assert.doesNotMatch(second, /EARLIER-zulu/);
    const refuting = await promptOf(taken, taking.loaded, 'refute', docsOf('zulu', 'alpha'));
    assert.match(refuting, /\b1\. [^\n]*EARLIER-zulu[\s\S]*\b2\. [^\n]*EARLIER-alpha/);
  });

  it("takes no claim of a hunter on another step's earlier finding", async () => {
    const claim = (id: number) => ({
      id,
      state: 'fixed',
      file: 'src/gone.ts',
      line: 40,
      reason: 'CLAIM',
    });
    const answer = (id: number) => ({ id, fixed: true, reason: 'ANSWER' });
    const { written } = await takeStock(
      f,
      pair({ claims: { zulu: [claim(1), claim(2)] }, answers: [answer(1), answer(2)] }),
    );
    const fixed = new Map(filedIn(written).findings.map((each) => [each.what, each.fixed]));
    assert.equal(fixed.get('EARLIER-zulu'), true);
    assert.equal(fixed.get('EARLIER-alpha'), false);
  });

  it('keeps an earlier finding of a step the recipe no longer has, open', async () => {
    const taken = await takeStock(f, {
      ...pair(),
      remote: () =>
        findingsFile({ [SECURITY]: header }, [
          filedFinding(SECURITY, 'EARLIER-retired', { step: 'retired' }),
        ]),
    });
    const kept = filedIn(taken.written).findings.find(({ what }) => what === 'EARLIER-retired');
    assert.equal(kept?.fixed, false);
    assert.equal((kept as { step?: string } | undefined)?.step, 'retired');
    assert.ok(commentLine(taken, 'EARLIER-retired'), 'the report leaves it out');
  });
});

describe('a finding that needs validation (#1987)', () => {
  const f = serveFixture();

  it('a needs-validation finding carries no severity in the report', async () => {
    const taken = await takeStock(f, {
      recipe: SECURITY,
      loaded: loadedWith(regrouped(zulu, alpha)),
      answer: answering(['zulu', 'alpha'], {
        added: { zulu: { needsValidation: 'FACT-whether the proxy strips the header' } },
      }),
    });
    const unsettled = commentLine(taken, 'WHAT-zulu') ?? '';
    assert.match(unsettled, /needs validation/i);
    assert.match(unsettled, /FACT-whether the proxy strips the header/);
    assert.doesNotMatch(unsettled, /\b(blocker|major|minor)\b/);
    assert.match(commentLine(taken, 'WHAT-alpha') ?? '', /\*\*major\*\*/);
    const filed = filedIn(taken.written).findings.find(({ what }) => what === 'WHAT-zulu');
    assert.equal(
      (filed as { needsValidation?: string } | undefined)?.needsValidation,
      'FACT-whether the proxy strips the header',
    );
  });
});
