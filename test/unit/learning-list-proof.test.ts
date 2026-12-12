// What an option of a learning list says of the proof of its rule (ADR 1192h): the prove attempt
// ran the rule's source again with the rule added, and the list compares the two folded attempts.
// The option of a rule ends, after its evidence, with `proof: mistake again` when what the source
// left came back (a handover line by its text, a tool error or a denied call by its family and
// prefix) and `proof: mistake gone` when it did not, then the turns of the proof and each input that
// differs from the source's: `brewer prompt changed since`, `issue text edited since` (the input
// `order`), `<input> changed since`, `comment <id> edited since`, `rule <id> changed since` and
// `model was <source's>, now <proof's>`. A rule that cites no source a prove attempt can run says
// `proof: no provable source`, a proof that ran nothing says `proof:` and its reason, JSON-quoted
// and cut at 160 characters. The marks come with the repeat setting of the check (the fourth
// argument), and with a setting of 1 the question says a single run's proof may be luck. Folded
// events; no process starts.

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { createAttemptPlans } from '../../src/brewers/attempt-plans.ts';
import { type Command, type Context, decide } from '../../src/engine/decide.ts';
import { fold } from '../../src/engine/fold.ts';
import { learningQuestion } from '../../src/engine/learning-list.ts';
import { loadRecipes } from '../../src/engine/recipe-files.ts';
import type { AttemptReads, Event, Receipt } from '../../src/schemas/events.ts';
import type { Proposed } from '../../src/schemas/learning-list.ts';
import type { Question } from '../../src/schemas/step-outcome.ts';
import { brewerText, recipeText } from '../helpers/brewery-files.ts';
import {
  attemptReadEvent,
  eventBuilders,
  proofChosenEvent,
  recipeChosenBy,
} from '../helpers/events.ts';
import { fakeRecipe, fakeRecipes, hour } from '../helpers/fake-recipes.ts';
import { cite, proposalOf } from '../helpers/learning-store.ts';
import { claudeModels } from '../helpers/models.ts';
import { brewerStep } from '../helpers/recipe-steps.ts';

const at = '2026-10-15T12:00:00.000Z';
const sha = 'c'.repeat(40);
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

/** What one attempt left, as its events record it. */
interface Ran {
  handover?: string[] | undefined;
  receipt?: Receipt | undefined;
  read?: AttemptReads | false;
  /** It ended without a result, for this reason. */
  failed?: string;
  /** A stop ended it, with no result and no reason. */
  cancelled?: true;
  finishedAt?: string;
}

const SAID = 'Name every stub in the order';
const OTHER = 'The proof never made that mistake';

const SOURCE: Ran = { handover: [SAID], receipt: receiptOf() };
const PROOF: Ran = { handover: [OTHER], receipt: receiptOf({ turns: 4 }) };

interface Ref {
  batchId: string;
  stepId: string;
  attempt: number;
}

/** One attempt's events: scheduled, started, what it read, and its end unless `unfinished`. */
const attemptOf = (
  ref: Ref,
  { handover, receipt, read = READ, failed, cancelled, finishedAt = at }: Ran,
  more: {
    worktree?: boolean;
    chosen?: { proposal: string; source: { batch: string; step: string; attempt: number } };
    unfinished?: boolean;
  } = {},
): Event[] => {
  const model = receipt?.models?.[0]?.model;
  return [
    eventBuilders['step.scheduled']({ ...ref, deadlineAt: at }),
    ...(more.chosen === undefined ? [] : [proofChosenEvent({ ...ref, ...more.chosen })]),
    eventBuilders['step.started']({
      ...ref,
      at,
      ...(more.worktree === true
        ? {
            worktree: {
              repo: 'acme/web',
              path: `work/${ref.batchId}`,
              branch: `foedrum/${ref.batchId}`,
              commit: sha,
            },
          }
        : {}),
    }),
    ...(read === false ? [] : [attemptReadEvent({ ...ref, at, ...read })]),
    ...(more.unfinished === true
      ? []
      : [
          eventBuilders['step.finished']({
            ...ref,
            at: finishedAt,
            ...(handover === undefined ? {} : { handover }),
            ...(receipt === undefined ? {} : { receipt }),
            ...(model === undefined ? {} : { claude: { version: '2.1.0', model } }),
            ...(failed === undefined
              ? {}
              : { outcome: { kind: 'failed' as const, retryable: false, reason: failed } }),
            ...(cancelled === true ? { outcome: { kind: 'cancelled' as const } } : {}),
          }),
        ]),
  ];
};

/** Batch `batch` of the recipe `recipe`, whose attempt 1 of `step` was `ran`, run in a worktree. */
const sourceEvents = (
  batch: string,
  issue: number,
  ran: Ran,
  { recipe = 'stout', step = 'taste', worktree = true, unfinished = false } = {},
): Event[] => [
  eventBuilders['batch.ordered']({ batchId: batch, order: { issue }, routeBy: at }),
  recipeChosenBy.label({ batchId: batch, recipe, reason: 'label' }),
  ...attemptOf({ batchId: batch, stepId: step, attempt: 1 }, ran, { worktree, unfinished }),
];

/** The batch of the list, whose prove attempts run the rule again. */
const LIST = 'list-1';
const listEvents: Event[] = [
  eventBuilders['batch.ordered']({ batchId: LIST, order: { issue: 100 }, routeBy: at }),
  recipeChosenBy.label({ batchId: LIST, recipe: 'pale', reason: 'label' }),
];

const ID = 'poll-needs-a-deadline';
const A = cite('1-1', 'taste');

/** Attempt `attempt` of the prove step, which runs `source` again for the rule `proposal`. */
const proofEvents = (ran: Ran, attempt = 1, source = A, proposal = ID): Event[] =>
  attemptOf({ batchId: LIST, stepId: 'prove', attempt }, ran, { chosen: { proposal, source } });

/** The events of a source `source` and one proof of it `proof`, each the default with its changes. */
const store = (source: Ran = {}, proof: Ran = {}): Event[] => [
  ...sourceEvents('1-1', 1, { ...SOURCE, ...source }),
  ...listEvents,
  ...proofEvents({ ...PROOF, ...proof }),
];

const rule = (sources = [A]) => proposalOf(ID, 'A poll needs a deadline', sources);

/** The question of the list of the one rule, as the check with `repeats` builds it. */
const questionOf = (events: Event[], repeats = 2, sources = [A]): Question =>
  learningQuestion([rule(sources)], [], fold(events), repeats);

const optionOf = (events: Event[], repeats = 2, sources = [A]): string =>
  questionOf(events, repeats, sources).options[0] ?? '';

const textOf = (question: Question): string =>
  [question.q, ...question.options, question.whyBlocking].join('\n');

const escaped = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

describe('learningQuestion: a rule is marked mistake again or gone by its proof (ADR 1192h)', () => {
  it('marks the rule mistake again when its proof hands over a handover line its source handed over', () => {
    const option = optionOf(store({}, { handover: [OTHER, SAID] }));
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
      ...sourceEvents('2-1', 2, { ...SOURCE, handover: [OTHER] }, { worktree: false }),
      ...sourceEvents('1-1', 1, SOURCE),
      ...listEvents,
      ...proofEvents({ ...PROOF, handover: [OTHER] }),
    ];
    const option = optionOf(events, 2, [cite('2-1', 'taste'), A]);
    assert.match(option, /proof: mistake gone/);
    assert.doesNotMatch(option, /mistake again/);
  });

  it('shows the result of the latest proof of the rule, not the reason an earlier one ran nothing', () => {
    const option = optionOf([
      ...sourceEvents('1-1', 1, SOURCE),
      ...listEvents,
      ...proofEvents({ failed: 'the commit it started at is gone', read: false, finishedAt: at }),
      ...proofEvents({ ...PROOF, finishedAt: '2026-10-15T13:00:00.000Z' }, 2),
    ]);
    assert.match(option, /proof: mistake gone/);
    assert.doesNotMatch(option, /commit it started at is gone/);
  });

  it('shows the result of the proof that ran, not a later one a stop cancelled', () => {
    const option = optionOf([
      ...sourceEvents('1-1', 1, SOURCE),
      ...listEvents,
      ...proofEvents({ ...PROOF, handover: [SAID] }),
      ...proofEvents({ cancelled: true, read: false, finishedAt: '2026-10-15T13:00:00.000Z' }, 2),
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
      rules: [...READ.rules, { id: ID, digest: digestOf('the proposed rule') }],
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
      ...sourceEvents('1-1', 1, {
        ...SOURCE,
        read: {
          ...READ,
          inputs: [...READ.inputs, ...own, { name: 'route', digest: digestOf('source route') }],
        },
      }),
      ...listEvents,
      ...proofEvents({
        ...PROOF,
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
      ...sourceEvents('1-1', 1, { ...SOURCE, read: { ...READ, inputs: files } }),
      ...listEvents,
      ...proofEvents({ ...PROOF, read: { ...READ, inputs: files } }),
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
      ...sourceEvents('1-1', 1, { ...SOURCE, read: { ...READ, inputs: files('second file') } }),
      ...listEvents,
      ...proofEvents({ ...PROOF, read: { ...READ, inputs: files('edited file') } }),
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
      ...sourceEvents('1-1', 1, { ...SOURCE, read: read('source') }),
      ...listEvents,
      ...proofEvents({ ...PROOF, read: read('proof') }),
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
    const option = optionOf(sourceEvents('1-1', 1, SOURCE), 2, [cite('9-9', 'taste')]);
    assert.match(option, none);
    assert.doesNotMatch(option, /mistake/);
  });

  it('says no provable source of a rule whose source never finished', () => {
    const option = optionOf(sourceEvents('1-1', 1, SOURCE, { unfinished: true }));
    assert.match(option, none);
  });

  it('says no provable source of a rule whose source is of another recipe', () => {
    const option = optionOf(sourceEvents('1-1', 1, SOURCE, { recipe: 'nip' }));
    assert.match(option, none);
  });

  it('says no provable source of a rule whose source has no commit', () => {
    const option = optionOf(sourceEvents('1-1', 1, SOURCE, { worktree: false }));
    assert.match(option, none);
  });

  it('says no provable source of a rule whose source recorded no attempt.read', () => {
    const option = optionOf(sourceEvents('1-1', 1, { ...SOURCE, read: false }));
    assert.match(option, none);
  });

  it('says no provable source of a rule whose source is itself a prove attempt', () => {
    const option = optionOf(
      [
        ...sourceEvents('1-1', 1, SOURCE),
        ...listEvents,
        ...proofEvents(PROOF, 1, A, 'another-rule'),
      ],
      2,
      [cite(LIST, 'prove')],
    );
    assert.match(option, none);
  });

  it('says it once, after the evidence, of a rule that cites fifty such sources', () => {
    const sources = Array.from({ length: 50 }, (_, n) => cite(`${n + 100}-1`, 'taste'));
    const option = optionOf(sourceEvents('1-1', 1, SOURCE), 2, sources);
    assert.match(option, none);
    assert.equal(option.split('no provable source').length, 2, option);
    assert.ok(option.length < 600, `${option.length} characters: ${option}`);
  });
});

describe('learningQuestion: why a proof ran nothing shows as text of the engine (ADR 1192h)', () => {
  const unrun = (reason: string): string =>
    optionOf([
      ...sourceEvents('1-1', 1, SOURCE),
      ...listEvents,
      ...proofEvents({ failed: reason, read: false }),
    ]);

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
      ...sourceEvents('1-1', 1, SOURCE),
      ...listEvents,
      ...proofEvents({ failed: forged, read: false }),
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
  it('shows no mark of a rule whose source a proof can run but none has', () => {
    const option = optionOf(sourceEvents('1-1', 1, SOURCE));
    assert.match(option, /^1\. rule: A poll needs a deadline/);
    assert.doesNotMatch(option, /no provable source/);
  });

  it('shows no mark of a list built with no repeat setting, whatever its store holds', () => {
    const question = learningQuestion([rule()], [], fold(store()));
    assert.match(question.options[0] ?? '', /^1\. rule: A poll needs a deadline/);
    assert.doesNotMatch(textOf(question), /proof|luck/);
  });

  it('shows no mark of a rule in a list built with no store', () => {
    const question = learningQuestion([rule()], [], undefined, 1);
    assert.match(question.options[0] ?? '', /^1\. rule: A poll needs a deadline/);
    assert.doesNotMatch(question.options[0] ?? '', /proof/);
  });

  it('shows no mark of a guidance change, which no prove attempt runs', () => {
    const guidance = proposalOf(ID, 'A poll needs a deadline', [A], { kind: 'guidance' });
    const { options } = learningQuestion([guidance], [], fold(store()), 2);
    assert.match(options[0] ?? '', /^1\. guidance: A poll needs a deadline/);
    assert.doesNotMatch(options[0] ?? '', /proof/);
  });

  it('shows no mark of a curation, which cites no source', () => {
    const retire: Proposed = {
      id: 'retire-the-old-rule',
      kind: 'retire',
      text: 'Retire a rule nobody needs',
      scope: 'house-yeast',
      rules: ['old-rule'],
    };
    const { options } = learningQuestion([retire], [], fold(store()), 2);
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

// The engine reads the crop's out doc when the crop ends, schedules the proofs of its rules from the
// question that doc gave, and asks that list when they all ended: the question a person is asked
// carries what the proofs of this very list found, which no proof had yet when the doc was read.
describe('the list a person is asked once its proofs ended carries their marks and the repeat setting (ADR 1192h)', () => {
  const loaded = croppingBrewery();
  const ref = { batchId: '12-1', stepId: 'crop', attempt: 1 };
  const prove = { batchId: '12-1', stepId: 'prove', attempt: 1 };
  const cropping: Event[] = [
    ...sourceEvents('e1', 1, SOURCE),
    ...sourceEvents('e2', 2, SOURCE),
    eventBuilders['batch.ordered']({ batchId: '12-1', order: { issue: 12 }, routeBy: at }),
    recipeChosenBy.label({ batchId: '12-1', recipe: 'pale', reason: 'label' }),
    eventBuilders['step.scheduled']({ ...ref, deadlineAt: at }),
    eventBuilders['step.started']({ ...ref, at }),
  ];

  const decided = (events: readonly Event[], command: Command, context: Context): Event[] => {
    const decision = decide(fold([...events]), command, context);
    assert.equal(decision.kind, 'accepted', JSON.stringify(decision));
    return decision.kind === 'accepted' ? [...decision.events] : [];
  };

  /** The question the crop's out doc gives at the end of the crop, then the one the batch sticks on. */
  const askedAfterProofs = (lessonRepeats: number, proof: Ran): Question => {
    const plans = createAttemptPlans({
      state: () => fold(cropping),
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
    const read = plans.limits(ref).outDoc.schema.safeParse({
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
    const context: Context = Object.assign(
      {
        now: new Date(at),
        reminderMs: 48 * hour,
        routingMs: hour,
        recipes: fakeRecipes({
          pale: fakeRecipe({
            steps: ['crop', 'prove', 'act'],
            proposes: ['crop'],
            proves: { prove: 'crop' },
            pullRequests: [],
          }),
        }),
      },
      // The setting the check reads, for a decide that asks the list again once its proofs ended.
      { lessonRepeats },
    );
    const ended = decided(
      cropping,
      { kind: 'finish', ...ref, ending: { kind: 'needs_input', questions: [question] } },
      context,
    );
    assert.equal(ended.filter((event) => String(event.type) === 'proof.chosen').length, 1);
    const proving = [...cropping, ...ended, eventBuilders['step.started']({ ...prove, at })];
    const last = decided(
      proving,
      {
        kind: 'finish',
        ...prove,
        ending: { kind: 'succeeded', output: null },
        read: READ,
        ...(proof.handover === undefined ? {} : { handover: proof.handover }),
        ...(proof.receipt === undefined ? {} : { receipt: proof.receipt }),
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
    const question = askedAfterProofs(1, PROOF);
    assert.match(question.options[0] ?? '', /proof: mistake gone/);
    assert.match(textOf(question), /luck/);
  });

  it('marks the rule mistake gone by the proof that just ran, and says nothing of luck at a lessonRepeats of 2', () => {
    const question = askedAfterProofs(2, PROOF);
    assert.match(question.options[0] ?? '', /proof: mistake gone/);
    assert.doesNotMatch(textOf(question), /luck/);
  });

  it('marks the rule mistake again when the proof that just ran handed over its source line again', () => {
    const question = askedAfterProofs(2, { ...PROOF, handover: [SAID] });
    assert.match(question.options[0] ?? '', /proof: mistake again/);
    assert.doesNotMatch(question.options[0] ?? '', /mistake gone/);
  });
});
