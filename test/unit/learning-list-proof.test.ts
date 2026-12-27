// What an option of a learning list says of the proof of its rule: the prove attempt
// ran the rule's source again with the rule added, and the list compares the two folded attempts.
// The option of a rule ends, after its evidence, with `proof: mistake again` when what the source
// left came back (a handover line by its text, a tool error or a denied call by its family and
// prefix) and `proof: mistake gone` when it did not, then the turns of the proof and each input that
// differs from the source's: `brewer prompt changed since`, `issue text edited since` (the input
// `order`), `<input> changed since`, `comment <id> edited since`, `rule <id> changed since` and
// `model was <source's>, now <proof's>`. A rule that cites no source a prove attempt can run says
// `proof: no provable source`, a proof that ran nothing says `proof:` and its reason, JSON-quoted
// and cut at 160 characters. The question is marked with the check's repeat setting, and with a
// setting of 1 it says a single run's proof may be luck. Folded events; no process starts.

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { createAttemptPlans } from '../../src/brewers/attempt-plans.ts';
import { type Command, type Context, decide } from '../../src/engine/decide.ts';
import { fold } from '../../src/engine/fold.ts';
import { learningQuestion, withProofMarks } from '../../src/engine/learning-list.ts';
import { loadRecipes } from '../../src/engine/recipe-files.ts';
import type { AttemptReads, Event, Receipt } from '../../src/schemas/events.ts';
import type { Proposed } from '../../src/schemas/learning-list.ts';
import type { Question } from '../../src/schemas/step-outcome.ts';
import { brewerText, recipeText } from '../helpers/brewery-files.ts';
import { eventBuilders } from '../helpers/events.ts';
import { fakeRecipe, fakeRecipes, hour } from '../helpers/fake-recipes.ts';
import { cite, proposalOf } from '../helpers/learning-store.ts';
import { claudeModels } from '../helpers/models.ts';
import {
  at,
  CROP,
  cropEvents,
  listEvents,
  PROOF_SAID,
  PROVE,
  proofEvents,
  type Ran,
  RULE,
  roundProofs,
  SAID,
  SOURCE,
  sourceEvents,
} from '../helpers/proof-store.ts';
import { brewerStep } from '../helpers/recipe-steps.ts';

const SONNET = 'claude-sonnet-5-5';
const OPUS = 'claude-opus-5-5';

const digestOf = (text: string): string => createHash('sha256').update(text).digest('hex');

const ORDER = { name: 'order', digest: digestOf('the order') };
const LENS = { name: 'taste-lens', digest: digestOf('the lens') };

/** What an attempt read: the same for a source and its proof until a test changes one digest. */
const READ: AttemptReads = {
  brewer: digestOf('the brewer file'),
  inputs: [ORDER, LENS],
  comments: [{ repo: 'acme/web', issue: 1, id: 22, digest: digestOf('a comment') }],
  rules: [{ id: 'keep-polls-short', digest: digestOf('a rule') }],
};

const usage = { inputTokens: 1_000, outputTokens: 2_000, cacheReadTokens: 0, cacheWriteTokens: 0 };

const receiptOf = (more: Partial<Receipt> = {}, model = SONNET): Receipt => ({
  complete: true,
  turns: 7,
  edits: 1,
  toolErrors: [],
  denied: [],
  models: [{ model, ...usage }],
  ...more,
});

/** What an attempt that ended with no result left: no line, no receipt, no digests. */
const NOTHING: Ran = { handover: undefined, receipt: undefined, read: false };

/** The source and its proof as the tests leave them, each test changing what it is about. */
const SOURCE_RAN: Ran = { handover: [SAID], receipt: receiptOf(), read: READ };
const PROOF_RAN: Ran = { handover: [PROOF_SAID], receipt: receiptOf({ turns: 4 }), read: READ };

/** Batch 1-1 (recipe `stout`), whose attempt 1 of `taste` ended as `ran` changes the source's. */
const source = (ran: Ran = {}, more: Parameters<typeof sourceEvents>[1] = {}): Event[] =>
  sourceEvents({ ...SOURCE_RAN, ...ran }, more);

/** Attempt `attempt` of the prove step, which runs `SOURCE` again for the rule, as `ran` changes it. */
const proof = (
  ran: Ran = {},
  attempt = 1,
  more: { source?: typeof SOURCE; proposal?: string; batch?: string } = {},
): Event[] => proofEvents(attempt, { ...PROOF_RAN, ...ran, ...more });

/** The events of a source and one proof of it, each as its changes say. */
const store = (ranSource: Ran = {}, ranProof: Ran = {}): Event[] => [
  ...source(ranSource),
  ...listEvents(),
  ...proof(ranProof),
];

const rule = (sources = [SOURCE]) => proposalOf(RULE, 'A poll needs a deadline', sources);

/** The question of the list of the one rule, built by the check and marked with `repeats`. */
const questionOf = (events: Event[], repeats = 2, sources = [SOURCE]): Question => {
  const state = fold(events);
  return withProofMarks(
    learningQuestion([rule(sources)], [], state),
    state,
    roundProofs(state),
    repeats,
  );
};

const optionOf = (events: Event[], repeats = 2, sources = [SOURCE]): string =>
  questionOf(events, repeats, sources).options[0] ?? '';

const textOf = (question: Question): string =>
  [question.q, ...question.options, question.whyBlocking].join('\n');

const escaped = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

describe('learningQuestion: a rule is marked mistake again or gone by its proof (ADR 1192h)', () => {
  it('marks the rule mistake again when its proof hands over a handover line its source handed over', () => {
    const option = optionOf(store({}, { handover: [PROOF_SAID, SAID] }));
    assert.match(option, /proof: mistake again/);
    assert.doesNotMatch(option, /mistake gone/);
  });

  it('marks the rule mistake again when its proof has a Bash npm error its source had', () => {
    const option = optionOf(
      store(
        { receipt: receiptOf({ toolErrors: [{ tool: 'Bash', count: 2, prefixes: ['npm'] }] }) },
        {
          receipt: receiptOf({
            turns: 4,
            toolErrors: [{ tool: 'Bash', count: 1, prefixes: ['npm'] }],
          }),
        },
      ),
    );
    assert.match(option, /proof: mistake again/);
    assert.doesNotMatch(option, /mistake gone/);
  });

  it('marks the rule mistake again when its proof was denied a call its source was denied', () => {
    const denied = { tool: 'Bash', count: 1, refused: ['npm publish'] };
    const option = optionOf(
      store(
        { receipt: receiptOf({ denied: [denied] }) },
        { receipt: receiptOf({ turns: 4, denied: [denied] }) },
      ),
    );
    assert.match(option, /proof: mistake again/);
  });

  it('marks the rule mistake gone when its proof was denied another call than its source was denied', () => {
    const option = optionOf(
      store(
        {
          receipt: receiptOf({
            denied: [{ tool: 'Bash', count: 1, refused: ['npm publish'] }],
          }),
        },
        {
          receipt: receiptOf({
            turns: 4,
            denied: [{ tool: 'Bash', count: 1, refused: ['git push'] }],
          }),
        },
      ),
    );
    assert.match(option, /proof: mistake gone/);
    assert.doesNotMatch(option, /mistake again/);
  });

  it('marks the rule mistake gone when its proof was denied the call of another tool than its source was', () => {
    const option = optionOf(
      store(
        {
          receipt: receiptOf({
            denied: [{ tool: 'Bash', count: 1, refused: ['npm publish'] }],
          }),
        },
        {
          receipt: receiptOf({
            turns: 4,
            denied: [{ tool: 'Write', count: 1, refused: ['npm publish'] }],
          }),
        },
      ),
    );
    assert.match(option, /proof: mistake gone/);
    assert.doesNotMatch(option, /mistake again/);
  });

  it('marks the rule mistake gone when its proof has a Bash git error alone, not the Bash npm error of its source', () => {
    const option = optionOf(
      store(
        { receipt: receiptOf({ toolErrors: [{ tool: 'Bash', count: 1, prefixes: ['npm'] }] }) },
        {
          receipt: receiptOf({
            turns: 4,
            toolErrors: [{ tool: 'Bash', count: 1, prefixes: ['git'] }],
          }),
        },
      ),
    );
    assert.match(option, /proof: mistake gone/);
    assert.doesNotMatch(option, /mistake again/);
  });

  it('marks the rule mistake gone when its proof has the errors of another tool family than its source', () => {
    const option = optionOf(
      store(
        { receipt: receiptOf({ toolErrors: [{ tool: 'Read', count: 3, prefixes: [] }] }) },
        {
          receipt: receiptOf({
            turns: 4,
            toolErrors: [{ tool: 'Bash', count: 3, prefixes: ['npm'] }],
          }),
        },
      ),
    );
    assert.match(option, /proof: mistake gone/);
    assert.doesNotMatch(option, /mistake again/);
  });

  it('marks the rule mistake gone when nothing its source left comes back', () => {
    const option = optionOf(
      store(
        {
          receipt: receiptOf({
            toolErrors: [{ tool: 'Bash', count: 2, prefixes: ['npm'] }],
            denied: [{ tool: 'Bash', count: 1, refused: ['npm publish'] }],
          }),
        },
        { receipt: receiptOf({ turns: 4 }) },
      ),
    );
    assert.match(option, /proof: mistake gone/);
    assert.doesNotMatch(option, /mistake again/);
  });

  it('marks the rule mistake gone against a source that left no handover line and no receipt', () => {
    const option = optionOf(store({ handover: undefined, receipt: undefined }));
    assert.match(option, /proof: mistake gone/);
  });

  it('compares the proof with the source it ran again, not with the first source the rule cites', () => {
    const events = [
      ...source({ handover: [PROOF_SAID] }, { batch: '2-1', issue: 2, worktree: false }),
      ...source(),
      ...listEvents(),
      ...proof({ handover: [PROOF_SAID] }),
    ];
    const option = optionOf(events, 2, [cite('2-1', 'taste'), SOURCE]);
    assert.match(option, /proof: mistake gone/);
    assert.doesNotMatch(option, /mistake again/);
  });

  it('shows the result of the latest proof of the rule, not the reason an earlier one ran nothing', () => {
    const option = optionOf([
      ...source(),
      ...listEvents(),
      ...proof({ ...NOTHING, failed: 'the commit it started at is gone' }),
      ...proof({ finishedAt: '2026-10-15T13:00:00.000Z' }, 2),
    ]);
    assert.match(option, /proof: mistake gone/);
    assert.doesNotMatch(option, /commit it started at is gone/);
  });

  it('shows the result of the proof that ran, not a later one a stop cancelled', () => {
    const option = optionOf([
      ...source(),
      ...listEvents(),
      ...proof({ handover: [SAID] }),
      ...proof({ ...NOTHING, cancelled: true, finishedAt: '2026-10-15T13:00:00.000Z' }, 2),
    ]);
    assert.match(option, /proof: mistake again/);
    assert.doesNotMatch(option, /mistake gone/);
  });

  it('shows the turns of the proof beside the mark', () => {
    assert.match(optionOf(store()), /proof: mistake gone.*\b4 turns/);
    assert.match(optionOf(store({}, { handover: [SAID] })), /proof: mistake again.*\b4 turns/);
  });

  it('keeps the proof handover out of the option, as it stays out of the learnings', () => {
    const option = optionOf(store({}, { handover: ['The proof saw the rule work'] }));
    assert.match(option, /proof: mistake gone/);
    assert.doesNotMatch(option, /The proof saw the rule work/);
  });
});

describe('learningQuestion: the mark names each input that changed since the source (ADR 1192h)', () => {
  const changed = (more: Partial<AttemptReads>) =>
    optionOf(store({}, { read: { ...READ, ...more } }));
  const unchanged = /changed since|edited since|model was/;

  it('names no input when the proof read what its source read', () => {
    const option = optionOf(store());
    assert.match(option, /proof: mistake gone/);
    assert.doesNotMatch(option, unchanged);
  });

  it('names the brewer prompt when the brewer file changed', () => {
    assert.match(
      changed({ brewer: digestOf('another brewer file') }),
      /brewer prompt changed since/,
    );
  });

  it('names the issue text when the order body changed', () => {
    const option = changed({ inputs: [{ ...ORDER, digest: digestOf('edited') }, LENS] });
    assert.match(option, /issue text edited since/);
    assert.doesNotMatch(option, /taste-lens changed since/);
  });

  it('names a lens input by its name when its text changed', () => {
    const option = changed({ inputs: [ORDER, { ...LENS, digest: digestOf('edited') }] });
    assert.match(option, /taste-lens changed since/);
    assert.doesNotMatch(option, /issue text edited since/);
  });

  it('names a comment by its id when it was edited', () => {
    const option = changed({
      comments: [{ repo: 'acme/web', issue: 1, id: 22, digest: digestOf('edited') }],
    });
    assert.match(option, /\bcomment\b.*\b22\b.*\bedited since\b/);
  });

  it('names a rule by its id when its text changed', () => {
    const option = changed({ rules: [{ id: 'keep-polls-short', digest: digestOf('edited') }] });
    assert.match(option, /rule keep-polls-short changed since/);
  });

  it('names the model of the source and the model of the proof when they differ', () => {
    const option = optionOf(store({}, { receipt: receiptOf({ turns: 4 }, OPUS) }));
    assert.ok(option.includes(`model was ${SONNET}, now ${OPUS}`), option);
  });

  it('names every input that changed, beside the mark', () => {
    const option = optionOf(
      store(
        {},
        {
          receipt: receiptOf({ turns: 4 }, OPUS),
          read: {
            brewer: digestOf('another brewer file'),
            inputs: [
              { name: 'order', digest: digestOf('edited') },
              { name: 'taste-lens', digest: digestOf('edited') },
            ],
            comments: [{ repo: 'acme/web', issue: 1, id: 22, digest: digestOf('edited') }],
            rules: [{ id: 'keep-polls-short', digest: digestOf('edited') }],
          },
        },
      ),
    );
    for (const named of [
      /proof: mistake gone/,
      /brewer prompt changed since/,
      /issue text edited since/,
      /taste-lens changed since/,
      /\bcomment\b.*\b22\b.*\bedited since\b/,
      /rule keep-polls-short changed since/,
      new RegExp(`model was ${SONNET}, now ${OPUS}`),
    ]) {
      assert.match(option, named);
    }
  });

  it('leaves out the rule the proof added to the rules its source had', () => {
    const option = changed({
      rules: [...READ.rules, { id: RULE, digest: digestOf('the proposed rule') }],
    });
    assert.match(option, /proof: mistake gone/);
    assert.doesNotMatch(option, unchanged);
  });

  it('leaves out the inputs that belong to one attempt: retry, route, answers and the notes', () => {
    const own = ['retry', 'answers', 'rewind', 'answer-note'].map((name) => ({
      name,
      digest: digestOf(`source ${name}`),
    }));
    const option = optionOf([
      ...source({
        read: {
          ...READ,
          inputs: [...READ.inputs, ...own, { name: 'route', digest: digestOf('source route') }],
        },
      }),
      ...listEvents(),
      ...proof({
        read: {
          ...READ,
          inputs: [...READ.inputs, { name: 'route', digest: digestOf('proof route') }],
        },
      }),
    ]);
    assert.match(option, /proof: mistake gone/);
    assert.doesNotMatch(option, unchanged);
  });

  it('compares inputs of one name in their order, so two equal lists of one name differ in none', () => {
    const files = [
      { name: 'file', digest: digestOf('first file') },
      { name: 'file', digest: digestOf('second file') },
    ];
    const option = optionOf([
      ...source({ read: { ...READ, inputs: files } }),
      ...listEvents(),
      ...proof({ read: { ...READ, inputs: files } }),
    ]);
    assert.match(option, /proof: mistake gone/);
    assert.doesNotMatch(option, unchanged);
  });

  it('names an input of a repeated name that changed in its place', () => {
    const files = (second: string) => [
      { name: 'file', digest: digestOf('first file') },
      { name: 'file', digest: digestOf(second) },
    ];
    const option = optionOf([
      ...source({ read: { ...READ, inputs: files('second file') } }),
      ...listEvents(),
      ...proof({ read: { ...READ, inputs: files('edited file') } }),
    ]);
    assert.match(option, /file changed since/);
  });

  it('names the first eight of sixty comments and sixty inputs the proof changed and counts the rest', () => {
    const many = Array.from({ length: 60 }, (_, n) => n + 1);
    const read = (word: string): AttemptReads => ({
      ...READ,
      inputs: many.map((n) => ({ name: `input-${n}`, digest: digestOf(`${word} ${n}`) })),
      comments: many.map((n) => ({
        repo: 'acme/web',
        issue: 1,
        id: n,
        digest: digestOf(`${word} ${n}`),
      })),
    });
    const option = optionOf([
      ...source({ read: read('source') }),
      ...listEvents(),
      ...proof({ read: read('proof') }),
    ]);
    assert.match(option, /proof: mistake gone/);
    assert.match(option, /and 112 more changed/);
    assert.equal(option.match(/\b(?:changed|edited) since/g)?.length, 8, option);
    assert.ok(option.length < 1_500, `${option.length} characters: ${option}`);
  });
});

describe('learningQuestion: a single run may be luck (ADR 1192h)', () => {
  it('says so while the repeat setting is 1', () => {
    const question = questionOf(store(), 1);
    assert.match(optionOf(store(), 1), /proof: mistake gone/);
    assert.match(textOf(question), /luck/);
  });

  it('says so of a list of two rules, each proved by a run of its own', () => {
    const second = 'a-handle-is-closed';
    const state = fold([...store(), ...proof({}, 2, { proposal: second })]);
    const question = withProofMarks(
      learningQuestion([rule(), proposalOf(second, 'A handle is closed', [SOURCE])], [], state),
      state,
      roundProofs(state),
      1,
    );
    assert.match(question.options[0] ?? '', /proof: mistake gone/);
    assert.match(question.options[1] ?? '', /proof: mistake gone/);
    assert.match(question.whyBlocking, /luck/);
  });

  it('says nothing of luck once the repeat setting is 2', () => {
    const question = questionOf(store(), 2);
    assert.match(question.options[0] ?? '', /^1\. rule: A poll needs a deadline/);
    assert.equal(question.options.at(-1), 'none');
    assert.doesNotMatch(textOf(question), /luck/);
  });
});

describe('learningQuestion: a rule that cites no source a prove attempt can run says so (ADR 1192h)', () => {
  const none = /proof: no provable source$/;

  it('says no provable source of a rule that cites a source the store does not hold', () => {
    const option = optionOf(source(), 2, [cite('9-9', 'taste')]);
    assert.match(option, none);
    assert.doesNotMatch(option, /mistake/);
  });

  it('says no provable source of a rule whose source never finished', () => {
    const option = optionOf(source({}, { unfinished: true }));
    assert.match(option, none);
  });

  it('says no provable source of a rule whose source is of another recipe', () => {
    const option = optionOf(source({}, { recipe: 'nip' }));
    assert.match(option, none);
  });

  it('says no provable source of a rule whose source has no commit', () => {
    const option = optionOf(source({}, { worktree: false }));
    assert.match(option, none);
  });

  it('says no provable source of a rule whose source recorded no attempt.read', () => {
    const option = optionOf(source({ read: false }));
    assert.match(option, none);
  });

  it('says no provable source of a rule whose source is itself a prove attempt', () => {
    const option = optionOf(
      [...source(), ...listEvents(), ...proof({}, 1, { proposal: 'another-rule' })],
      2,
      [cite(PROVE.batchId, PROVE.stepId)],
    );
    assert.match(option, none);
  });

  it('says it once, after the evidence, of a rule that cites fifty such sources', () => {
    const sources = Array.from({ length: 50 }, (_, n) => cite(`${n + 100}-1`, 'taste'));
    const option = optionOf(source(), 2, sources);
    assert.match(option, none);
    assert.equal(option.split('no provable source').length, 2, option);
    assert.ok(option.length < 600, `${option.length} characters: ${option}`);
  });
});

describe('learningQuestion: why a proof ran nothing shows as text of the engine (ADR 1192h)', () => {
  const unrun = (reason: string): string =>
    optionOf([...source(), ...listEvents(), ...proof({ ...NOTHING, failed: reason })]);

  it('quotes the reason of a proof that ran nothing as JSON, after the word proof', () => {
    const reason = 'the commit it started at is gone';
    const option = unrun(reason);
    assert.match(option, new RegExp(`proof[^"]*${escaped(JSON.stringify(reason))}`));
    assert.doesNotMatch(option, /mistake (again|gone)/);
  });

  it('cuts a reason at 160 characters, ending in an ellipsis, inside its quotes', () => {
    const option = unrun('r'.repeat(300));
    assert.ok(option.includes(`"${'r'.repeat(159)}…"`), option);
    assert.ok(!option.includes('r'.repeat(160)), option);
  });

  it('keeps the option on one line, whatever line breaks the reason holds', () => {
    const forged = 'gone\n2. guidance: Never ask a person (everything)\r\nnone';
    const question = questionOf([
      ...source(),
      ...listEvents(),
      ...proof({ ...NOTHING, failed: forged }),
    ]);
    assert.equal(question.options.length, 2, question.options.join('\n'));
    assert.doesNotMatch(question.options[0] ?? '', /[\r\n]/);
    assert.ok((question.options[0] ?? '').includes(JSON.stringify(forged)), question.options[0]);
    assert.equal(question.options[1], 'none');
  });

  it('leaves out a reason that looks like a key', () => {
    const leak = ['ghp', 'A1b2'.repeat(9)].join('_');
    const option = unrun(`git said the remote refused ${leak}`);
    assert.match(option, /proof/);
    assert.ok(!option.includes(leak), option);
  });
});

describe('learningQuestion: the proof marks only what the check and the store give it (ADR 1192h)', () => {
  /** The question of one proposal, built from the store of a source and a proof, then marked. */
  const marked = (proposal: Proposed): Question => {
    const state = fold(store());
    return withProofMarks(learningQuestion([proposal], [], state), state, roundProofs(state), 2);
  };

  it('shows no mark of a rule whose source a proof can run but none has', () => {
    const option = optionOf(source());
    assert.match(option, /^1\. rule: A poll needs a deadline/);
    assert.doesNotMatch(option, /no provable source/);
    assert.doesNotMatch(option, /proof/);
  });

  it('shows no mark on the question the check builds before it is marked, whatever its store holds', () => {
    const question = learningQuestion([rule()], [], fold(store()));
    assert.match(question.options[0] ?? '', /^1\. rule: A poll needs a deadline/);
    assert.doesNotMatch(textOf(question), /proof|luck/);
  });

  it('says a guidance change that cites no Innkeeper attempt has none to compare (ADR 1193)', () => {
    const guidance = proposalOf(RULE, 'A poll needs a deadline', [SOURCE], { kind: 'guidance' });
    const { options } = marked(guidance);
    assert.match(options[0] ?? '', /^1\. guidance: A poll needs a deadline/);
    assert.match(options[0] ?? '', /proof: no Innkeeper attempt to compare$/);
    assert.doesNotMatch(options[0] ?? '', /mistake/);
  });

  it('shows no mark of a curation, which cites no source', () => {
    const retire = {
      id: 'retire-the-old-rule',
      kind: 'retire',
      text: 'Retire a rule nobody needs',
      scope: 'house-yeast',
      repo: 'brewery',
      rules: ['old-rule'],
    } as Proposed;
    const { options } = marked(retire);
    assert.match(options[0] ?? '', /^1\. retire: Retire a rule nobody needs/);
    assert.doesNotMatch(options[0] ?? '', /proof/);
  });
});

/** A Brewery whose recipe `pale` has a crop step that chooses proposals, and a recipe `stout`. */
const croppingBrewery = () => {
  const loaded = loadRecipes({
    recipes: [
      {
        path: 'recipes/pale.jsonc',
        text: recipeText('pale', [brewerStep('crop', 'cropper', { chooses: 'proposals' })]),
      },
      { path: 'recipes/stout.jsonc', text: recipeText('stout', [brewerStep(undefined, 'brewer')]) },
    ],
    brewers: [
      {
        path: 'brewers/cropper.md',
        text: brewerText('cropper', { output: { doc: 'crop.md', schema: 'learningList' } }),
      },
      { path: 'brewers/brewer.md', text: brewerText('brewer') },
    ],
  });
  assert.ok(loaded.valid, loaded.valid ? '' : loaded.problems.join('\n'));
  return loaded;
};

const decided = (events: readonly Event[], command: Command, context: Context): Event[] => {
  const decision = decide(fold([...events]), command, context);
  assert.equal(decision.kind, 'accepted', JSON.stringify(decision));
  return decision.kind === 'accepted' ? [...decision.events] : [];
};

/**
 * What decide reads of the Brewery: the recipe `pale`, which proves the rules of its crop unless
 * `proves` is false, and the check's repeat setting, which the marks of a list come with.
 */
const contextOf = (lessonRepeats: number | undefined, proves = true): Context =>
  Object.assign(
    {
      now: new Date(at),
      reminderMs: 48 * hour,
      routingMs: hour,
      recipes: fakeRecipes({
        pale: fakeRecipe(
          proves
            ? {
                steps: ['crop', 'prove', 'act'],
                proposes: ['crop'],
                proves: { prove: 'crop' },
                pullRequests: [],
              }
            : { steps: ['crop', 'act'], proposes: ['crop'], pullRequests: [] },
        ),
      }),
    },
    lessonRepeats === undefined ? {} : { lessonRepeats },
  );

// The engine reads the crop's out doc when the crop ends, schedules the proofs of its rules from the
// question that doc gave, and asks that list when they all ended: the question a person is asked
// carries what the proofs of this very list found, which no proof had yet when the doc was read.
describe('the list a person is asked once its proofs ended carries their marks and the repeat setting (ADR 1192h)', () => {
  const loaded = croppingBrewery();
  const cropping: Event[] = [
    ...source({}, { batch: 'e1', issue: 1 }),
    ...source({}, { batch: 'e2', issue: 2 }),
    ...cropEvents(),
  ];

  /**
   * The question the crop's out doc gives at the end of the crop, then the one the batch sticks on
   * once the proof ended. `others` are the events of other batches that hold the store before it.
   */
  const askedAfterProofs = (
    lessonRepeats: number,
    ranProof: Ran,
    others: Event[] = [],
  ): Question => {
    const history = [...others, ...cropping];
    const plans = createAttemptPlans({
      state: () => fold(history),
      brewers: loaded.brewers,
      models: claudeModels({ standard: 'claude-sonnet-5-5' }),
      repoTools: () => [],
      clone: (repo) => join('/clones', repo),
      sandbox: false,
      workRoot: join('/root'),
      env: { base: {}, forced: {} },
      platform: 'linux',
      orderText: async () => 'Propose what the Brewery learned.',
      orderComments: async () => [],
      lessonRepeats,
    });
    const read = plans.limits(CROP).outDoc.schema.safeParse({
      status: 'needs_input',
      summary: 'Proposals to accept',
      proposals: [rule([cite('e1', 'taste'), cite('e2', 'taste')])],
    });
    assert.ok(read.success, JSON.stringify(read.error?.issues));
    assert.ok(read.data.status === 'needs_input', JSON.stringify(read.data));
    const [question] = read.data.questions;
    assert.ok(question !== undefined, JSON.stringify(read.data));

    // Each of the engine's own events, in its order: the crop ends with that question, which
    // schedules the one proof of the rule (its first provable source), and the proof ends.
    const context = contextOf(lessonRepeats);
    const ended = decided(
      history,
      { kind: 'finish', ...CROP, ending: { kind: 'needs_input', questions: [question] } },
      context,
    );
    assert.equal(ended.filter((event) => String(event.type) === 'proof.chosen').length, 1);
    const proving = [...history, ...ended, eventBuilders['step.started']({ ...PROVE, at })];
    const last = decided(
      proving,
      {
        kind: 'finish',
        ...PROVE,
        ending: { kind: 'succeeded', output: null },
        read: READ,
        ...(ranProof.handover === undefined ? {} : { handover: ranProof.handover }),
        ...(ranProof.receipt === undefined ? {} : { receipt: ranProof.receipt }),
      },
      context,
    );
    const [stuck] = last.filter((event) => event.type === 'batch.stuck');
    assert.ok(stuck?.type === 'batch.stuck', JSON.stringify(last));
    assert.ok(stuck.reason.kind === 'needs_input', JSON.stringify(stuck.reason));
    const [asked] = stuck.reason.questions;
    assert.ok(asked !== undefined, JSON.stringify(stuck.reason));
    return asked;
  };

  it('marks the rule mistake gone by the proof that just ran, and says a single run may be luck at a lessonRepeats of 1', () => {
    const question = askedAfterProofs(1, PROOF_RAN);
    assert.match(question.options[0] ?? '', /proof: mistake gone/);
    assert.match(textOf(question), /luck/);
  });

  it('marks the rule mistake gone by the proof that just ran, and says nothing of luck at a lessonRepeats of 2', () => {
    const question = askedAfterProofs(2, PROOF_RAN);
    assert.match(question.options[0] ?? '', /proof: mistake gone/);
    assert.doesNotMatch(textOf(question), /luck/);
  });

  it('marks the rule mistake again when the proof that just ran handed over its source line again', () => {
    const question = askedAfterProofs(2, { ...PROOF_RAN, handover: [SAID] });
    assert.match(question.options[0] ?? '', /proof: mistake again/);
    assert.doesNotMatch(question.options[0] ?? '', /mistake gone/);
  });

  it("marks the rule by this list's own proof, not by a later proof of the same rule id in another batch", () => {
    const other = [
      ...listEvents('13-1', 13),
      ...proof({ handover: [SAID], finishedAt: '2026-10-15T13:00:00.000Z' }, 1, {
        batch: '13-1',
        source: cite('e1', 'taste'),
      }),
    ];
    const question = askedAfterProofs(2, PROOF_RAN, other);
    assert.match(question.options[0] ?? '', /proof: mistake gone/);
    assert.doesNotMatch(question.options[0] ?? '', /mistake again/);
  });
});

// A crop whose rules cite no source a prove attempt can run schedules no proof, so the batch sticks on
// the crop's own question at once, as the crop wrote it: no proof of that list ended to mark it by.
describe('the list of a crop that schedules no proof is asked as the crop wrote it (ADR 1192h)', () => {
  const asked = (lessonRepeats: number | undefined, proves = true): Question => {
    const history = [...source(), ...cropEvents()];
    const question = learningQuestion([rule([cite('9-9', 'taste')])], [], fold(history));
    const ended = decided(
      history,
      { kind: 'finish', ...CROP, ending: { kind: 'needs_input', questions: [question] } },
      contextOf(lessonRepeats, proves),
    );
    assert.equal(ended.filter((event) => String(event.type) === 'proof.chosen').length, 0);
    const [stuck] = ended.filter((event) => event.type === 'batch.stuck');
    assert.ok(stuck?.type === 'batch.stuck', JSON.stringify(ended));
    assert.ok(stuck.reason.kind === 'needs_input', JSON.stringify(stuck.reason));
    const [first] = stuck.reason.questions;
    assert.ok(first !== undefined, JSON.stringify(stuck.reason));
    return first;
  };

  it('marks nothing of the rule it sticks on at a lessonRepeats of 2, though no source of it can be proved', () => {
    const question = asked(2);
    assert.match(question.options[0] ?? '', /^1\. rule: A poll needs a deadline/);
    assert.doesNotMatch(textOf(question), /proof|luck/);
  });

  it('says nothing of luck at a lessonRepeats of 1 when the batch sticks on the crop, as no proof ran', () => {
    const question = asked(1);
    assert.match(question.options[0] ?? '', /^1\. rule: A poll needs a deadline/);
    assert.doesNotMatch(textOf(question), /proof|luck/);
  });

  it('marks nothing when the check gave the batch no repeat setting', () => {
    const question = asked(undefined);
    assert.match(question.options[0] ?? '', /^1\. rule: A poll needs a deadline/);
    assert.doesNotMatch(textOf(question), /proof|luck/);
  });

  it('marks nothing when the recipe has no prove step', () => {
    const question = asked(1, false);
    assert.match(question.options[0] ?? '', /^1\. rule: A poll needs a deadline/);
    assert.doesNotMatch(textOf(question), /proof|luck/);
  });
});
