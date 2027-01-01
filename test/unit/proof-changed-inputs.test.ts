// A proof runs with the inputs it can make, and its rule's option names each input whose digest
// differs from its source's: an input no state holds
// any more (a state copy that is gone, a placeholder, one the engine added to the
// source's list) is left out, not a throw; a resumed source is rebuilt from the first attempt of its
// session, with the answers its session was given and the comments its attempts heard. Only a source
// the store does not hold fails the plan. The files, the order's text and its comments are fakes;
// folded events, createAttemptPlans and the learning list's marks; no process starts.

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { createAttemptPlans } from '../../src/brewers/attempt-plans.ts';
import type { OutDocRead } from '../../src/brewers/runner.ts';
import { openDriver } from '../../src/engine/driver.ts';
import { fold } from '../../src/engine/fold.ts';
import { learningQuestion, withProofMarks } from '../../src/engine/learning-list.ts';
import { createOrderCheck, type OrderCheck } from '../../src/engine/order-changes.ts';
import { loadRecipes } from '../../src/engine/recipe-files.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import { LEFT_OUT } from '../../src/engine/state-branch.ts';
import type { OrderComment } from '../../src/github/order-text.ts';
import type { Event, HeardComments } from '../../src/schemas/events.ts';
import type { Lesson } from '../../src/schemas/lesson.ts';
import { brewerText, recipeText } from '../helpers/brewery-files.ts';
import { defaultLimits } from '../helpers/brewing.ts';
import {
  attemptReadEvent,
  eventBuilders,
  proofApprovedEvent,
  proofChosenEvent,
  recipeChosenBy,
} from '../helpers/events.ts';
import { fakeLock } from '../helpers/fake-lock.ts';
import { fakeRecipe, fakeRecipes } from '../helpers/fake-recipes.ts';
import { proposalOf } from '../helpers/learning-store.ts';
import { claudeModels } from '../helpers/models.ts';
import { brewerStep } from '../helpers/recipe-steps.ts';
import { WHY } from '../helpers/rule-why.ts';

const workRoot = join('/root');
const stateRoot = join(workRoot, 'state');
const deadlineAt = '2026-10-17T13:00:00.000Z';
const draftSession = ['0f8fad5b', 'd9cb', '469f', 'a165', '70867728950e'].join('-');
const noteSession = ['1a2b3c4d', 'd9cb', '469f', 'a165', '70867728951f'].join('-');
const proveSession = ['2b3c4d5e', 'd9cb', '469f', 'a165', '70867728952a'].join('-');
const body = 'Add a --json flag.';
// A prompt's nonce, built at run time: a literal of that length reads as a key.
const nonce = 'ab'.repeat(16);
const base = 'a'.repeat(40);
const head = 'b'.repeat(40);
const proposal = 'poll-needs-a-deadline';
const FIRST_DRAFT = '# Draft of the first round';
const SECOND_DRAFT = '# Draft of the second round';

const digestOf = (text: string): string => createHash('sha256').update(text).digest('hex');
const hour = (h: number) => `2026-10-15T${String(h).padStart(2, '0')}:00:00.000Z`;
const treeOf = (batchId: string, stepId: string) => join('/work', `${batchId}-${stepId}-1`);
const heard = (id: number): HeardComments => ({ repo: 'acme/brewery', issue: 12, id });
const comment = (id: number, text = `Comment ${id}.`): OrderComment => ({
  repo: 'acme/brewery',
  issue: 12,
  id,
  by: 'ada',
  association: 'OWNER',
  at: '2026-11-05T19:44:00Z',
  text,
});

const copy = (text: string): OutDocRead => ({ kind: 'text', text });
const keptAs = (stepId: string, attempt: number) =>
  join(stateRoot, 'batches', '12-1', `${stepId}-${attempt}.md`);
const bothDrafts: Record<string, OutDocRead> = {
  [keptAs('draft', 1)]: copy(FIRST_DRAFT),
  [keptAs('draft', 2)]: copy(SECOND_DRAFT),
};

const asks = [
  { name: 'order', from: 'order' },
  { name: 'draft', from: 'step:draft' },
];

/** Recipe `amber` (draft, then note, whose brewer asks for `inputs`) and recipe `learn`, which proves. */
const loadedWith = (inputs: readonly { name: string; from: string }[] = asks) => {
  const loaded = loadRecipes({
    recipes: [
      {
        path: 'recipes/amber.jsonc',
        text: recipeText('amber', [brewerStep('draft', 'drafter'), brewerStep('note', 'scribe')], {
          testFirst: false,
        }),
      },
      {
        path: 'recipes/learn.jsonc',
        text: recipeText('learn', [
          brewerStep('crop', 'cropper', { chooses: 'proposals' }),
          { id: 'prove', prove: 'crop' },
        ]),
      },
    ],
    brewers: [
      {
        path: 'brewers/drafter.md',
        text: brewerText('drafter', { output: { doc: 'draft.md', schema: 'outDoc' } }),
      },
      {
        path: 'brewers/scribe.md',
        text: brewerText('scribe', {
          houseYeast: false,
          output: { doc: 'note.md', schema: 'outDoc' },
          inputs: [...inputs],
        }),
      },
      {
        path: 'brewers/cropper.md',
        text: brewerText('cropper', { output: { doc: 'crop.md', schema: 'learningList' } }),
      },
    ],
  });
  assert.ok(loaded.valid, loaded.valid ? '' : loaded.problems.join('\n'));
  return loaded;
};

interface Run {
  from: number;
  to?: number;
  commit: string;
  session: string;
  heard?: HeardComments[];
  /** It resumes its session: no worktree of its own, as the one it continues made it. */
  resumes?: boolean;
  answered?: boolean;
  failed?: boolean;
}

/** What an attempt recorded reading: inputs by name and comments by id, digests of their text. */
interface Recorded {
  inputs: { name: string; digest: string }[];
  comments?: { id: number; digest: string }[];
}

/** Attempt `attempt` of `stepId` of batch 12-1 as `run` says, with the digests it `recorded`. */
const ran = (
  stepId: string,
  attempt: number,
  run: Run,
  recorded?: Recorded,
  brewer = 'b'.repeat(64),
): Event[] => {
  const ref = { batchId: '12-1', stepId, attempt };
  const path = treeOf('12-1', stepId);
  return [
    eventBuilders['step.scheduled']({
      ...ref,
      deadlineAt,
      ...(run.resumes === true && run.answered !== true ? { retry: true } : {}),
      ...(run.answered === true ? { answered: true } : {}),
    }),
    eventBuilders['step.started']({
      ...ref,
      at: hour(run.from),
      session: {
        id: run.session,
        agent: 'claude_sub',
        worktree: path,
        ...(run.resumes === true ? { resumes: run.session } : {}),
      },
      ...(run.resumes === true
        ? {}
        : {
            worktree: {
              repo: 'acme/api',
              path,
              branch: `foedrum/12-1/${stepId}/${attempt}`,
              commit: run.commit,
            },
          }),
    }),
    ...(recorded === undefined
      ? []
      : [
          attemptReadEvent({
            ...ref,
            brewer,
            inputs: recorded.inputs,
            comments: (recorded.comments ?? []).map((each) => ({
              repo: 'acme/brewery',
              issue: 12,
              ...each,
            })),
            rules: [],
          }),
        ]),
    ...(run.to === undefined
      ? []
      : [
          eventBuilders['step.finished']({
            ...ref,
            at: hour(run.to),
            outcome:
              run.failed === true
                ? { kind: 'failed', retryable: true, reason: 'it stopped' }
                : { kind: 'succeeded', output: null },
            ...(run.heard === undefined ? {} : { commentsHeard: run.heard }),
          }),
        ]),
  ];
};

interface World {
  /** The note attempt that the proof runs again resumes the session of one that failed. */
  resumed?: { heard?: HeardComments[]; answered?: boolean; recorded?: Recorded };
  /**
   * A note attempt that resumes the session once more after the resumed one, which then failed:
   * with the answer a person gave it, when it has one, and the comments it heard.
   */
  after?: { heard?: HeardComments[]; answer?: string; recorded?: Recorded };
  /** What the note attempt that started its session recorded reading, or the only one. */
  recorded?: Recorded;
  /** The comments the first attempt of the session heard. */
  heard?: HeardComments[];
  /** The proof is of attempt `source` of the step note. */
  source?: number;
  brewer?: string;
}

const ordered = (): Event[] => [
  eventBuilders['batch.ordered']({ batchId: '12-1', order: { issue: 12 }, routeBy: deadlineAt }),
  recipeChosenBy.label({ batchId: '12-1', recipe: 'amber', reason: 'label' }),
];

/**
 * Batch 12-1 of recipe amber, whose change started at `base`: draft#1, then note#1 at `head`, which
 * heard the comments up to #5, then a second round of the draft. With `resumed`, note#1 failed, and
 * note#2 continues its session after the second draft and a person's answers.
 */
const sourceOf = ({
  resumed,
  after,
  recorded,
  heard: first = [heard(5)],
  brewer,
}: World = {}): Event[] => [
  ...ordered(),
  ...ran('draft', 1, { from: 9, to: 10, commit: base, session: draftSession }),
  ...ran(
    'note',
    1,
    {
      from: 11,
      to: 12,
      commit: head,
      session: noteSession,
      heard: first,
      failed: resumed !== undefined,
    },
    recorded,
    brewer,
  ),
  ...ran('draft', 2, { from: 12, to: 13, commit: head, session: draftSession }),
  ...(resumed === undefined
    ? []
    : [
        ...(resumed.answered === true
          ? [eventBuilders['input.received']({ batchId: '12-1', stepId: 'note' })]
          : []),
        ...ran(
          'note',
          2,
          {
            from: 14,
            to: 15,
            commit: head,
            session: noteSession,
            resumes: true,
            ...(resumed.answered === true ? { answered: true } : {}),
            ...(resumed.heard === undefined ? {} : { heard: resumed.heard }),
            failed: after !== undefined,
          },
          resumed.recorded,
          brewer,
        ),
      ]),
  ...(resumed === undefined || after === undefined
    ? []
    : [
        ...(after.answer === undefined
          ? []
          : [
              eventBuilders['input.received']({
                batchId: '12-1',
                stepId: 'note',
                answers: [{ q: 'Ship it later?', answer: after.answer }],
              }),
            ]),
        ...ran(
          'note',
          3,
          {
            from: 16,
            to: 17,
            commit: head,
            session: noteSession,
            resumes: true,
            ...(after.answer === undefined ? {} : { answered: true }),
            ...(after.heard === undefined ? {} : { heard: after.heard }),
          },
          after.recorded,
          brewer,
        ),
      ]),
];

const lesson = (attempt: number): Lesson => ({
  id: proposal,
  text: 'A poll needs a deadline',
  kind: 'rule',
  sources: [{ batch: '12-1', step: 'note', attempt }],
  repo: 'acme/api',
  scope: { globs: ['src/**'] },
  ruleKind: 'semantic',
  recipe: 'amber',
  ...WHY,
});

const proveRef = { batchId: 'b1', stepId: 'prove', attempt: 1 };

/** Brewery batch b1, whose prove#1 runs note#`attempt` of 12-1 again, started at `head`. */
const proving = (attempt = 1): Event[] => {
  const path = treeOf('b1', 'prove');
  const question = {
    q: 'Which of these should become rules?',
    options: [proposal, 'none'],
    recommended: 'none',
    whyBlocking: 'A person accepts a rule',
    lessons: [lesson(attempt)],
    rules: [{ id: proposal, recipe: 'amber' }],
  };
  return [
    eventBuilders['batch.ordered']({ batchId: 'b1', order: { issue: 100 }, routeBy: deadlineAt }),
    recipeChosenBy.label({ batchId: 'b1', recipe: 'learn', reason: 'label' }),
    eventBuilders['step.scheduled']({ batchId: 'b1', stepId: 'crop', attempt: 1, deadlineAt }),
    eventBuilders['step.started']({ batchId: 'b1', stepId: 'crop', attempt: 1, at: hour(16) }),
    eventBuilders['step.finished']({
      batchId: 'b1',
      stepId: 'crop',
      attempt: 1,
      at: hour(16),
      outcome: { kind: 'needs_input', questions: [question] },
    }),
    eventBuilders['step.scheduled']({ ...proveRef, deadlineAt }),
    proofChosenEvent({
      ...proveRef,
      proposal,
      source: { batch: '12-1', step: 'note', attempt },
    }),
    eventBuilders['step.started']({
      ...proveRef,
      at: hour(17),
      session: { id: proveSession, agent: 'claude_sub', worktree: path },
      worktree: { repo: 'acme/api', path, branch: 'foedrum/b1/prove/1', commit: head },
    }),
  ];
};

interface Wiring {
  kept?: Record<string, OutDocRead>;
  comments?: OrderComment[];
  orderCheck?: OrderCheck;
  testLine?: string;
}

const plansFor = (events: Event[], loaded = loadedWith(), wiring: Wiring = {}) =>
  createAttemptPlans({
    state: () => fold(events),
    brewers: loaded.brewers,
    models: claudeModels({ standard: 'claude-sonnet-5-5' }),
    repoTools: () => [],
    clone: (repo) => join('/clones', repo),
    sandbox: false,
    workRoot,
    env: { base: {}, forced: {} },
    platform: 'linux',
    orderText: async () => body,
    orderComments: async () => wiring.comments ?? [comment(4), comment(5), comment(6)],
    ...(wiring.orderCheck === undefined ? {} : { orderCheck: wiring.orderCheck }),
    ...(wiring.testLine === undefined ? {} : { repoTestLine: () => wiring.testLine }),
    files: {
      read: (file) => (wiring.kept ?? bothDrafts)[file] ?? { kind: 'missing' },
      makeFolder: () => {},
    },
    random: () => Buffer.from(nonce, 'hex'),
  });

const planOf = (events: Event[], loaded = loadedWith(), wiring: Wiring = {}) => {
  const plans = plansFor(events, loaded, wiring);
  return plans.plan({ ref: proveRef, limits: plans.limits(proveRef) });
};

/** The input blocks of a prompt named `name`: each one's text. */
const textsOf = (prompt: string, name: string): string[] =>
  [
    ...prompt.matchAll(
      new RegExp(
        `<untrusted-input-${nonce} source="[^"]*" name="${name}">\\n([\\s\\S]*?)\\n</untrusted-input-${nonce}>`,
        'g',
      ),
    ),
  ].map(([, text = '']) => text);

/** The brewer file's digest as a plan records it: the same for every world of one brewer. */
const brewerDigestOf = async (loaded = loadedWith(), wiring: Wiring = {}): Promise<string> => {
  const { read } = await planOf([...sourceOf(), ...proving()], loaded, wiring);
  assert.ok(read, 'the plan recorded no digests');
  return read.brewer;
};

/** What the note attempt read of a plain world: the order and the first draft, comments up to #5. */
const plainRead = (): Recorded => ({
  inputs: [
    { name: 'order', digest: digestOf(body) },
    { name: 'draft', digest: digestOf(FIRST_DRAFT) },
  ],
  comments: [4, 5].map((id) => ({ id, digest: digestOf(`Comment ${id}.`) })),
});

/**
 * The option of the rule once the proof ended with the inputs `planned.read` says it read, beside its
 * source note#`attempt`, which recorded what its events say.
 */
const optionAfter = (
  events: Event[],
  planned: Awaited<ReturnType<typeof planOf>>,
  attempt = 1,
): string => {
  const all = [
    ...events,
    attemptReadEvent({ ...proveRef, ...planned.read }),
    eventBuilders['step.finished']({ ...proveRef, at: hour(18) }),
  ];
  const state = fold(all);
  const proposed = proposalOf(
    proposal,
    'A poll needs a deadline',
    [{ batch: '12-1', step: 'note', attempt }],
    { recipe: 'amber' },
  );
  const proofs = [...(state.batches.get('b1')?.steps.get('prove')?.attempts.values() ?? [])];
  const question = withProofMarks(learningQuestion([proposed], [], state), state, proofs, 2);
  return question.options[0] ?? '';
};

const CHANGED = /\b(?:changed|edited) since/;

describe('a proof runs with the inputs it can make, and its rule names each input that changed (ADR 1797c)', () => {
  it('leaves out a step input whose state copy is gone, and names it changed', async () => {
    const brewer = await brewerDigestOf();
    const events = [...sourceOf({ recorded: plainRead(), brewer }), ...proving()];
    const planned = await planOf(events, loadedWith(), { kept: {} });
    assert.deepEqual(textsOf(planned.prompt, 'draft'), []);
    assert.ok(textsOf(planned.prompt, 'order').includes(body), planned.prompt);
    assert.deepEqual(
      planned.read?.inputs.map(({ name }) => name),
      ['order'],
    );
    const option = optionAfter(events, planned);
    assert.match(option, /proof: mistake gone/);
    assert.match(option, /draft changed since/);
    assert.doesNotMatch(option, /issue text edited since|comment .* edited since/);
  });

  it('leaves out a step input whose state copy is the left-out line of ADR 1784, and names it changed', async () => {
    const brewer = await brewerDigestOf();
    const events = [...sourceOf({ recorded: plainRead(), brewer }), ...proving()];
    const placeholder = `${LEFT_OUT}the out doc of draft#1 is 300000 bytes, more than the 262144 the state branch keeps]\n`;
    const planned = await planOf(events, loadedWith(), {
      kept: { ...bothDrafts, [keptAs('draft', 1)]: copy(placeholder) },
    });
    assert.deepEqual(textsOf(planned.prompt, 'draft'), []);
    assert.ok(
      !planned.prompt.includes('left out: the out doc'),
      'the placeholder reached the prompt',
    );
    const option = optionAfter(events, planned);
    assert.match(option, /draft changed since/);
    assert.doesNotMatch(option, /issue text edited since/);
  });

  it('runs a source that was given the notes of a retry and a route, and names neither as changed', async () => {
    const brewer = await brewerDigestOf();
    const recorded = {
      ...plainRead(),
      inputs: [
        ...plainRead().inputs,
        { name: 'retry', digest: digestOf('it stopped') },
        { name: 'route', digest: digestOf('findings of the round') },
        { name: 'answers', digest: digestOf('Q: Ship it?\nA: yes') },
      ],
    };
    const events = [...sourceOf({ recorded, brewer }), ...proving()];
    const planned = await planOf(events);
    for (const own of ['retry', 'route', 'answers']) {
      assert.deepEqual(textsOf(planned.prompt, own), [], own);
    }
    assert.deepEqual(textsOf(planned.prompt, 'draft'), [FIRST_DRAFT]);
    const option = optionAfter(events, planned);
    assert.match(option, /proof: mistake gone/);
    assert.doesNotMatch(option, CHANGED);
  });

  it('runs a source that was given an input only the engine adds, which no state holds, and names it changed', async () => {
    const brewer = await brewerDigestOf();
    const recorded = {
      ...plainRead(),
      inputs: [...plainRead().inputs, { name: 'leftOut', digest: digestOf('abc123 Add the flag') }],
    };
    const events = [...sourceOf({ recorded, brewer }), ...proving()];
    const planned = await planOf(events);
    assert.deepEqual(textsOf(planned.prompt, 'leftOut'), []);
    assert.deepEqual(textsOf(planned.prompt, 'draft'), [FIRST_DRAFT]);
    const option = optionAfter(events, planned);
    assert.match(option, /leftOut changed since/);
    assert.doesNotMatch(option, /draft changed since|issue text edited since/);
  });

  it('names the test line when the check config changed since its source, and nothing else: regression test', async () => {
    const loaded = loadedWith([...asks, { name: 'testLine', from: 'test-line' }]);
    const wiring = { testLine: 'npm run check' };
    const brewer = await brewerDigestOf(loaded, wiring);
    const recorded = {
      ...plainRead(),
      inputs: [...plainRead().inputs, { name: 'testLine', digest: digestOf('npm test') }],
    };
    const events = [...sourceOf({ recorded, brewer }), ...proving()];
    const planned = await planOf(events, loaded, wiring);
    assert.ok(
      textsOf(planned.prompt, 'testLine').some((text) => text.includes('npm run check')),
      planned.prompt,
    );
    const option = optionAfter(events, planned);
    assert.match(option, /testLine changed since/);
    assert.doesNotMatch(option, /draft changed since|issue text edited since/);
  });

  it('fails the plan only for a source the store does not hold: regression test', async () => {
    await assert.rejects(planOf([...sourceOf(), ...proving(9)]), /note#9/);
  });
});

describe("a proof reads its source's body only as it was approved", () => {
  const approvedUpTo = '2026-10-15T16:30:00.000Z';
  /** The events of a proof held for its source and continued up to `approvedUpTo`, or never held. */
  const eventsOf = (held: boolean): Event[] => {
    const all = proving();
    const started = all.pop();
    assert.ok(started !== undefined);
    const approved = held ? [proofApprovedEvent({ ...proveRef, upTo: approvedUpTo })] : [];
    return [...sourceOf(), ...all, ...approved, started];
  };

  for (const [name, held, upTo] of [
    [
      "asks about the source up to the proof's own approval, and for no comment",
      true,
      approvedUpTo,
    ],
    ['asks about the source with no approval of its own when none was given', false, undefined],
  ] as const) {
    it(name, async () => {
      const asked: unknown[] = [];
      await planOf(eventsOf(held), loadedWith(), {
        orderCheck: async ({ id }, _signal, proof) => {
          asked.push({ id, proof });
          return undefined;
        },
      });
      assert.deepEqual(asked, [{ id: '12-1', proof: { heardUpTo: 0, approvedUpTo: upTo } }]);
    });
  }

  it('is refused when the source changed since', async () => {
    const at = hour(16);
    const orderCheck: OrderCheck = async () => ({
      changes: [{ what: 'body', by: 'mallory', at }],
      more: 0,
      upTo: at,
    });
    await assert.rejects(planOf(eventsOf(false), loadedWith(), { orderCheck }), {
      message:
        'the input "order" was not read: the issue changed after it was approved, before the brewer read it',
    });
  });
});

describe('a proof of a source that resumed a session runs with its first inputs, its answers and the comments it heard (ADR 1797c)', () => {
  it('reads the inputs as the first attempt of the session read them, not as the resumed one started', async () => {
    const events = [...sourceOf({ resumed: {} }), ...proving(2)];
    const planned = await planOf(events);
    // draft#2 had succeeded by the time note#2 started, but not by the time note#1 did.
    assert.deepEqual(textsOf(planned.prompt, 'draft'), [FIRST_DRAFT]);
    assert.ok(textsOf(planned.prompt, 'order').includes(body), planned.prompt);
  });

  it('reads the comments up to the highest id any attempt of the session heard', async () => {
    const events = [...sourceOf({ resumed: { heard: [heard(7)] } }), ...proving(2)];
    const comments = [4, 5, 6, 7, 8].map((id) => comment(id));
    const planned = await planOf(events, loadedWith(), { comments });
    const orders = textsOf(planned.prompt, 'order');
    for (const id of [4, 5, 6, 7]) {
      assert.ok(orders.includes(`Comment ${id}.`), `comment ${id} is missing`);
    }
    assert.ok(!planned.prompt.includes('Comment 8.'), 'a comment the session never heard');
    assert.deepEqual(planned.commentsHeard, [heard(7)]);
  });

  it('hands over the answers the session was given', async () => {
    const events = [...sourceOf({ resumed: { answered: true } }), ...proving(2)];
    const planned = await planOf(events);
    assert.deepEqual(textsOf(planned.prompt, 'draft'), [FIRST_DRAFT]);
    assert.ok(
      textsOf(planned.prompt, 'answers').some((text) => text.includes('A: yes')),
      planned.prompt,
    );
  });

  it('names nothing the first attempt read and the proof read again, nor a comment a later attempt heard', async () => {
    const brewer = await brewerDigestOf();
    const events = [
      ...sourceOf({
        recorded: plainRead(),
        brewer,
        resumed: {
          heard: [heard(7)],
          recorded: {
            inputs: [{ name: 'retry', digest: digestOf('it stopped') }],
            comments: [6, 7].map((id) => ({ id, digest: digestOf(`Comment ${id}.`) })),
          },
        },
      }),
      ...proving(2),
    ];
    const comments = [4, 5, 6, 7, 8].map((id) => comment(id));
    const planned = await planOf(events, loadedWith(), { comments });
    const option = optionAfter(events, planned, 2);
    assert.match(option, /proof: mistake gone/);
    assert.doesNotMatch(option, CHANGED);
  });

  it('counts an input only the resumed source read once, so the proof that read it again names nothing', async () => {
    const brewer = await brewerDigestOf();
    const events = [
      ...sourceOf({
        // The first attempt of the session read the order alone; the resumed one read the draft.
        recorded: { inputs: [{ name: 'order', digest: digestOf(body) }] },
        brewer,
        resumed: {
          heard: [heard(7)],
          recorded: {
            inputs: [{ name: 'draft', digest: digestOf(FIRST_DRAFT) }],
            comments: [4, 5, 6, 7].map((id) => ({ id, digest: digestOf(`Comment ${id}.`) })),
          },
        },
      }),
      ...proving(2),
    ];
    const comments = [4, 5, 6, 7, 8].map((id) => comment(id));
    const planned = await planOf(events, loadedWith(), { comments });
    assert.deepEqual(textsOf(planned.prompt, 'draft'), [FIRST_DRAFT]);
    const option = optionAfter(events, planned, 2);
    assert.match(option, /proof: mistake gone/);
    assert.doesNotMatch(option, CHANGED);
  });

  it('names an input only the resumed source read when the proof read it differently', async () => {
    const brewer = await brewerDigestOf();
    const events = [
      ...sourceOf({
        recorded: { inputs: [{ name: 'order', digest: digestOf(body) }] },
        brewer,
        resumed: {
          heard: [heard(7)],
          recorded: {
            inputs: [{ name: 'draft', digest: digestOf('# Another draft') }],
            comments: [4, 5, 6, 7].map((id) => ({ id, digest: digestOf(`Comment ${id}.`) })),
          },
        },
      }),
      ...proving(2),
    ];
    const comments = [4, 5, 6, 7, 8].map((id) => comment(id));
    const planned = await planOf(events, loadedWith(), { comments });
    const option = optionAfter(events, planned, 2);
    assert.match(option, /draft changed since/);
    assert.doesNotMatch(option, /issue text edited since|comment \d+ of/);
  });

  it('names a comment a later attempt of the session heard when it was edited since', async () => {
    const brewer = await brewerDigestOf();
    const events = [
      ...sourceOf({
        recorded: plainRead(),
        brewer,
        resumed: {
          heard: [heard(7)],
          recorded: {
            inputs: [{ name: 'retry', digest: digestOf('it stopped') }],
            comments: [6, 7].map((id) => ({ id, digest: digestOf(`Comment ${id}.`) })),
          },
        },
      }),
      ...proving(2),
    ];
    const comments = [4, 5, 6].map((id) => comment(id)).concat(comment(7, 'Comment 7, edited.'));
    const planned = await planOf(events, loadedWith(), { comments });
    const option = optionAfter(events, planned, 2);
    assert.match(option, /comment 7 of acme\/brewery#12 edited since/);
    assert.doesNotMatch(option, /draft changed since|issue text edited since|comment [456] of/);
  });
});

describe('a proof of a resumed source that a later attempt of its session followed reads only what the source read (ADR 1797c)', () => {
  /** note#1 failed, note#2 resumed it and failed, note#3 resumed it again: the proof is of note#2. */
  const followed = (after: NonNullable<World['after']>): Event[] => [
    ...sourceOf({ resumed: { answered: true, heard: [heard(7)] }, after }),
    ...proving(2),
  ];
  const everyComment = [4, 5, 6, 7, 8, 9].map((id) => comment(id));

  it('does not read a comment that only a later attempt of the session heard', async () => {
    const events = followed({ heard: [heard(8)] });
    const planned = await planOf(events, loadedWith(), { comments: everyComment });
    const orders = textsOf(planned.prompt, 'order');
    for (const id of [4, 5, 6, 7]) {
      assert.ok(orders.includes(`Comment ${id}.`), `comment ${id} is missing`);
    }
    assert.ok(!planned.prompt.includes('Comment 8.'), 'a comment only note#3 heard');
    assert.ok(!planned.prompt.includes('Comment 9.'), 'a comment nobody heard');
    assert.deepEqual(planned.commentsHeard, [heard(7)]);
  });

  it('does not hand over the answers a person gave to a later attempt of the session', async () => {
    const events = followed({ answer: 'the-later-round' });
    const planned = await planOf(events);
    const answers = textsOf(planned.prompt, 'answers');
    assert.ok(
      answers.some((text) => text.includes('A: yes')),
      'the answers the source was given are missing',
    );
    assert.ok(
      !planned.prompt.includes('the-later-round'),
      'an answer given after the source ended reached its proof',
    );
  });

  it('names no comment that only a later attempt of the session read, though it was edited since', async () => {
    const brewer = await brewerDigestOf();
    const events = [
      ...sourceOf({
        recorded: plainRead(),
        brewer,
        resumed: {
          heard: [heard(7)],
          recorded: {
            inputs: [{ name: 'retry', digest: digestOf('it stopped') }],
            comments: [6, 7].map((id) => ({ id, digest: digestOf(`Comment ${id}.`) })),
          },
        },
        after: {
          heard: [heard(8)],
          recorded: {
            inputs: [{ name: 'retry', digest: digestOf('it stopped again') }],
            comments: [{ id: 8, digest: digestOf('Comment 8.') }],
          },
        },
      }),
      ...proving(2),
    ];
    const comments = [4, 5, 6, 7].map((id) => comment(id)).concat(comment(8, 'Comment 8, edited.'));
    const planned = await planOf(events, loadedWith(), { comments });
    const option = optionAfter(events, planned, 2);
    assert.match(option, /proof: mistake gone/);
    assert.doesNotMatch(option, CHANGED);
  });
});

describe('a proof of a resumed source whose session began with an attempt stopped at its deadline (ADR 1797c)', () => {
  /** note#1 ran past its deadline, so it recorded no read; note#2 resumed its session and succeeded. */
  const stopped = (brewer: string): Event[] => [
    ...ordered(),
    ...ran('draft', 1, { from: 9, to: 10, commit: base, session: draftSession }),
    ...ran('note', 1, { from: 11, commit: head, session: noteSession }),
    eventBuilders['batch.stuck']({
      batchId: '12-1',
      reason: { kind: 'deadline_passed', stepId: 'note', deadlineAt },
      options: ['retry', 'cancel'],
      remindAt: deadlineAt,
      at: hour(12),
    }),
    ...ran(
      'note',
      2,
      { from: 14, to: 15, commit: head, session: noteSession, resumes: true },
      { inputs: [{ name: 'retry', digest: digestOf('it stopped') }] },
      brewer,
    ),
    ...proving(2),
  ];

  it('runs with the inputs its first attempt read', async () => {
    const planned = await planOf(stopped('b'.repeat(64)));
    assert.deepEqual(textsOf(planned.prompt, 'draft'), [FIRST_DRAFT]);
    assert.ok(textsOf(planned.prompt, 'order').includes(body), planned.prompt);
  });

  it('names no input as changed, as the first attempt recorded none to compare with', async () => {
    const events = stopped(await brewerDigestOf());
    const planned = await planOf(events);
    const option = optionAfter(events, planned, 2);
    assert.match(option, /proof: mistake gone/);
    assert.doesNotMatch(option, CHANGED);
  });
});

/** note#1 was stopped at its deadline at hour 11 and recorded no mark; note#2 resumed its session. */
const limitStopped = (): Event[] => [
  ...ordered(),
  ...ran('draft', 1, { from: 9, to: 10, commit: base, session: draftSession }),
  ...ran('note', 1, { from: 11, commit: head, session: noteSession }),
  eventBuilders['batch.stuck']({
    batchId: '12-1',
    reason: { kind: 'deadline_passed', stepId: 'note', deadlineAt },
    options: ['retry', 'cancel'],
    remindAt: deadlineAt,
    at: hour(12),
  }),
  ...ran('note', 2, {
    from: 14,
    to: 15,
    commit: head,
    session: noteSession,
    resumes: true,
  }),
];

describe('a proof of a source that began its own session reads the answers a person gave before it (ADR 1797c)', () => {
  it('hands over the answers of the round that came before the source', async () => {
    const freshSession = ['3c4d5e6f', 'd9cb', '469f', 'a165', '70867728953b'].join('-');
    const events = [
      ...ordered(),
      ...ran('draft', 1, { from: 9, to: 10, commit: base, session: draftSession }),
      ...ran('note', 1, { from: 11, to: 12, commit: head, session: noteSession, failed: true }),
      eventBuilders['input.received']({ batchId: '12-1', stepId: 'note' }),
      ...ran('note', 2, { from: 14, to: 15, commit: head, session: freshSession }),
      ...proving(2),
    ];
    const planned = await planOf(events);
    assert.ok(
      textsOf(planned.prompt, 'answers').some((text) => text.includes('A: yes')),
      planned.prompt,
    );
  });
});

describe('a proof of a resumed source whose session began with a limit stop reads the comments made before it (ADR 1797c)', () => {
  const at = (time: string, id: number): OrderComment => ({ ...comment(id), at: time });

  it('reads each comment made by the start of the stopped attempt, and no later one', async () => {
    const comments = [
      at('2026-10-15T10:59:00.000Z', 4),
      at('2026-10-15T11:00:00.000Z', 5),
      at('2026-10-15T11:01:00.000Z', 6),
    ];
    const planned = await planOf([...limitStopped(), ...proving(2)], loadedWith(), { comments });
    const orders = textsOf(planned.prompt, 'order');
    assert.ok(orders.includes('Comment 4.'), 'a comment made before the start');
    assert.ok(orders.includes('Comment 5.'), 'a comment made at the start');
    assert.ok(!planned.prompt.includes('Comment 6.'), 'a comment made after the start');
  });

  it('holds the proof for a comment made by that start and edited since, not for a later one', async () => {
    const approved = '2026-11-10T10:00:00Z';
    const edited = '2026-11-10T12:00:00Z';
    const entry = (id: number, created: string) => ({
      id,
      by: 'stranger',
      association: 'NONE',
      created,
      updated: edited,
      body: `Comment ${id}.`,
    });
    const check = createOrderCheck({
      activity: async () => ({
        labelled: [{ label: 'foedrum:brew', by: 'maintainer', at: approved }],
        renamed: [],
        edited: [],
        comments: [entry(1, '2026-11-10T10:10:00Z'), entry(2, '2026-11-10T11:10:00Z')],
      }),
      users: ['maintainer'],
      login: 'brewery-bot',
      filterOf: () => ({ labels: ['foedrum:brew'] }),
    });
    const batch = fold([
      eventBuilders['batch.ordered']({ batchId: '908-1', order: { issue: 908, repo: 'acme/web' } }),
    ]).batches.get('908-1');
    assert.ok(batch !== undefined);
    const stoppedAt = Date.parse('2026-11-10T11:00:00Z');
    const reads = { heardUpTo: 0, approvedUpTo: undefined };
    const held = await check(batch, undefined, { ...reads, heardBefore: stoppedAt });
    assert.deepEqual(held?.changes, [{ what: 'comment', comment: 1, by: 'stranger', at: edited }]);
    assert.equal(await check(batch, undefined, reads), undefined);
  });

  it('passes the stopped attempt start to the order check of the proof', async () => {
    const web = (stepId: string, attempt: number) => ({ batchId: '908-1', stepId, attempt });
    const worktree = {
      repo: 'acme/web',
      path: 'work/908-1',
      branch: 'foedrum/908-1',
      commit: head,
    };
    const session = { id: noteSession, agent: 'claude_sub' as const, worktree: worktree.path };
    const store = openSqliteEventStore(':memory:');
    store.withTransaction((tx) => {
      for (const event of [
        eventBuilders['batch.ordered']({
          batchId: '908-1',
          order: { issue: 908, repo: 'acme/web' },
        }),
        recipeChosenBy.label({ batchId: '908-1', recipe: 'nip', reason: 'label' }),
        eventBuilders['step.scheduled']({ ...web('taste', 1), deadlineAt }),
        eventBuilders['step.started']({ ...web('taste', 1), at: hour(11), session, worktree }),
        eventBuilders['batch.stuck']({
          batchId: '908-1',
          reason: { kind: 'deadline_passed', stepId: 'taste', deadlineAt },
          options: ['retry', 'cancel'],
          remindAt: deadlineAt,
          at: hour(12),
        }),
        eventBuilders['step.scheduled']({ ...web('taste', 2), deadlineAt, retry: true }),
        eventBuilders['step.started']({
          ...web('taste', 2),
          at: hour(14),
          session: { ...session, resumes: noteSession },
        }),
        attemptReadEvent({ ...web('taste', 2), at: hour(14) }),
        eventBuilders['step.finished']({ ...web('taste', 2), at: hour(15) }),
        eventBuilders['batch.ordered']({ batchId: 'b1', order: { issue: 100 } }),
        recipeChosenBy.label({ batchId: 'b1', recipe: 'repitch', reason: 'label' }),
        eventBuilders['step.scheduled']({ ...proveRef, deadlineAt }),
        proofChosenEvent({
          ...proveRef,
          proposal: 'rule-a',
          source: { batch: '908-1', step: 'taste', attempt: 2 },
        }),
      ]) {
        tx.append(event);
      }
    });
    const reads: unknown[] = [];
    const orderCheck: OrderCheck = async (_batch, _signal, proof) => {
      if (proof !== undefined) reads.push(proof);
      return undefined;
    };
    const driver = await openDriver({
      store,
      runner: {
        start: () => ({ ended: new Promise(() => {}), stop: () => {} }),
        progress: () => undefined,
      },
      recipes: fakeRecipes({
        repitch: fakeRecipe({
          steps: ['crop', 'prove'],
          proposes: ['crop'],
          proves: { prove: 'crop' },
          pullRequests: [],
        }),
        nip: fakeRecipe({ steps: ['taste'] }),
      }),
      clock: () => new Date(hour(16)),
      lock: () => fakeLock('cellar'),
      takes: () => true,
      stateBranch: { flush: async () => ({ kind: 'unchanged' }) },
      limits: () => defaultLimits,
      orderCheck,
    });
    try {
      await driver.tick();
      assert.deepEqual(reads, [
        { heardUpTo: 0, heardBefore: Date.parse(hour(11)), approvedUpTo: undefined },
      ]);
    } finally {
      driver.close();
      store.close();
    }
  });
});

describe('the order check of a proof whose source session began with a limit stop, at the stopped start (ADR 1797c)', () => {
  it('holds the proof for a comment made at the very second the stopped attempt started and edited since', async () => {
    const approved = '2026-11-10T10:00:00Z';
    const stopped = '2026-11-10T11:00:00Z';
    const edited = '2026-11-10T12:00:00Z';
    const check = createOrderCheck({
      activity: async () => ({
        labelled: [{ label: 'foedrum:brew', by: 'maintainer', at: approved }],
        renamed: [],
        edited: [],
        comments: [
          {
            id: 7,
            by: 'stranger',
            association: 'NONE',
            created: stopped,
            updated: edited,
            body: 'Comment 7.',
          },
        ],
      }),
      users: ['maintainer'],
      login: 'brewery-bot',
      filterOf: () => ({ labels: ['foedrum:brew'] }),
    });
    const batch = fold([
      eventBuilders['batch.ordered']({ batchId: '908-1', order: { issue: 908, repo: 'acme/web' } }),
    ]).batches.get('908-1');
    assert.ok(batch !== undefined);
    const reads = { heardUpTo: 0, approvedUpTo: undefined };
    const held = await check(batch, undefined, { ...reads, heardBefore: Date.parse(stopped) });
    assert.deepEqual(held?.changes, [{ what: 'comment', comment: 7, by: 'stranger', at: edited }]);
    assert.equal(
      await check(batch, undefined, { ...reads, heardBefore: Date.parse(stopped) - 1 }),
      undefined,
    );
  });
});
