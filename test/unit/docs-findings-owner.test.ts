// Who answers a finding about a doc, and where that answer is read. The docs step takes it only when
// it runs after the step the round goes to and before the Taster; with no such step, the route's step
// answers it as any other. Of a group's round the docs step is told which child raised each finding,
// and what it answers of a round that a code step also took is the next round's earlier answer.
// Played on the shipped recipes and brewers: events folded, prompts planned, no attempt starts.

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { createAttemptPlans } from '../../src/brewers/attempt-plans.ts';
import {
  findingsRouteOf,
  type GroupOf,
  routeInput,
  routeOf,
} from '../../src/brewers/attempt-routes.ts';
import { FOEDRUM_DEFAULTS, readBreweryFiles } from '../../src/engine/brewery-files.ts';
import { type Batch, fold } from '../../src/engine/fold.ts';
import { lensRounds } from '../../src/engine/lens-rounds.ts';
import { loadRecipes } from '../../src/engine/recipe-files.ts';
import type { Event, OpenFinding, ScheduleRoute } from '../../src/schemas/events.ts';
import {
  roundRef,
  scheduledAttempt,
  startedInSession,
  succeededWithOutput,
} from '../helpers/commit-round-events.ts';
import { findingsRecorded, head, ran, running, TIP } from '../helpers/docs-round.ts';
import { claudeModels } from '../helpers/models.ts';
import { shippedBrewer } from '../helpers/shipped-brewer.ts';

const loaded = loadRecipes(readBreweryFiles(join(FOEDRUM_DEFAULTS, 'no-such-brewery')));
assert.ok(loaded.valid, loaded.valid ? '' : loaded.problems.join('\n'));

const finding = (file: string, line: number, why: string): OpenFinding => ({
  file,
  line,
  severity: 'minor',
  why,
  introduced: true,
});
const onPage = finding('docs/design/recipes/tasting.md', 26, 'the page is stale');
const onRecord = finding('docs/adr/0528-a-gauger-round.md', 4, 'the record is not linked');
const onCode = finding('src/poll.ts', 3, 'the poll has no deadline');
const PAGE_LINE = '- minor in docs/design/recipes/tasting.md:26: the page is stale';
const RECORD_LINE = '- minor in docs/adr/0528-a-gauger-round.md:4: the record is not linked';
const at = ({ file, line }: OpenFinding) => ({ file, line });

const route = (from: string): ScheduleRoute => ({ from, why: 'findings' });

/** `stepId`'s attempt `attempt` scheduled, sent by a round of `from` when given, and started. */
const sent = (stepId: string, attempt: number, from?: string): Event[] => [
  scheduledAttempt(stepId, attempt, from === undefined ? undefined : route(from)),
  startedInSession(stepId, attempt, '0f8fad5b-d9cb-469f-a165-70867728950e', TIP),
];

const blockedWith = (
  stepId: string,
  findings: readonly OpenFinding[],
  ofDocs: readonly number[],
): Event => findingsRecorded(roundRef(stepId, 1), findings, ofDocs);

const batchOf = (events: readonly Event[]): Batch => {
  const batch = fold([...events]).batches.get('b1');
  assert.ok(batch !== undefined);
  return batch;
};

const plansOf = (events: Event[]) =>
  createAttemptPlans({
    state: () => fold(events),
    brewers: loaded.valid ? loaded.brewers : assert.fail('no brewers'),
    models: claudeModels({
      light: 'claude-haiku-5-5',
      standard: 'claude-sonnet-5-5',
      strong: 'claude-opus-5-5',
    }),
    repoTools: () => [],
    clone: (repo) => join('/clones', repo),
    sandbox: false,
    workRoot: join('/root'),
    env: { base: { PATH: '/usr/bin' }, forced: {} },
    platform: 'linux',
    orderText: async () => 'Add a --json flag.',
    orderComments: async () => [],
    git: async (_cwd, args) => ({
      code: 0,
      stdout: args.includes('diff') || args.includes('log') ? '' : `${TIP}\n`,
      stderr: '',
    }),
    files: { read: () => ({ kind: 'text', text: '# Guide' }), makeFolder: () => undefined },
    random: (size) => Buffer.alloc(size, 7),
  });

/** The text of the input `name` in the prompt of an attempt; none when it has none. */
const inputOf = async (
  events: Event[],
  stepId: string,
  attempt: number,
  name: string,
): Promise<string | undefined> => {
  const plans = plansOf(events);
  const ref = roundRef(stepId, attempt);
  const { prompt } = await plans.plan({ ref, limits: plans.limits(ref) });
  return new RegExp(
    `<untrusted-input-[0-9a-f]+ [^>]*name="${name}">\\n([\\s\\S]*?)\\n</untrusted-input-`,
  ).exec(String(prompt))?.[1];
};

describe('a round with a docs finding in a recipe with no docs step', () => {
  const events: Event[] = [
    ...head('split-batch'),
    ...ran('write', 1),
    ...running('taste'),
    blockedWith('taste', [onPage, onCode], [0]),
    ...sent('write', 2, 'taste'),
  ];

  it('has the route’s step answer the docs finding with the others', () => {
    assert.deepStrictEqual(plansOf(events).limits(roundRef('write', 2)).findingsRoute, {
      from: 'taste',
      findings: [at(onPage), at(onCode)],
    });
  });

  it('does not tell the route’s step to leave it for a docs step', async () => {
    const text = (await inputOf(events, 'write', 2, 'route')) ?? '';
    assert.match(text, /^Step taste ended: /);
    assert.doesNotMatch(text, /docs step/);
  });
});

describe('a round with a docs finding of a Taster that reads before the docs step', () => {
  const tasted: Event[] = [
    ...head('deep-brew'),
    ...ran('map', 1),
    ...ran('gauge', 1),
    ...running('taste-tests'),
    blockedWith('taste-tests', [onPage], [0]),
  ];
  const gauging: Event[] = [...tasted, ...sent('gauge', 2, 'taste-tests')];

  it('has the route’s step answer it', async () => {
    assert.deepStrictEqual(plansOf(gauging).limits(roundRef('gauge', 2)).findingsRoute, {
      from: 'taste-tests',
      findings: [at(onPage)],
    });
    const text = (await inputOf(gauging, 'gauge', 2, 'route')) ?? '';
    assert.doesNotMatch(text, /docs step/);
  });

  it('leaves the later docs step nothing of it', async () => {
    const events = [...tasted, ...ran('gauge', 2, route('taste-tests')), ...sent('docs', 1)];
    assert.equal(await inputOf(events, 'docs', 1, 'route'), undefined);
  });
});

describe('a group’s round with docs findings and no docs step to take them', () => {
  const groupOf: GroupOf = (stepId) =>
    stepId === 'correctness' || stepId === 'security'
      ? { group: 'tasting', lenses: [`diff/${stepId}`] }
      : undefined;
  const batch = batchOf([
    ...head('nip'),
    ...ran('implement', 1),
    ...running('correctness'),
    ...running('security'),
    blockedWith('correctness', [onCode], []),
    blockedWith('security', [onPage], [0]),
    ...sent('implement', 2, 'correctness'),
  ]);
  const none = () => false;

  it('lists a child’s docs finding with its others, and has the code step answer it', () => {
    const planned = routeOf(
      batch,
      roundRef('implement', 2),
      () => undefined,
      () => undefined,
      groupOf,
      false,
      false,
      none,
    );
    assert.ok(planned !== undefined);
    const { text } = routeInput(planned);
    assert.match(text, /\nStep security, through diff\/security, [^\n]*:\n- minor in docs\//);
    assert.doesNotMatch(text, /about docs/);
    assert.deepStrictEqual(findingsRouteOf(batch, roundRef('implement', 2), groupOf, false, none), {
      from: 'correctness',
      findings: [at(onCode), { step: 'security', ...at(onPage) }],
    });
  });
});

describe('what the docs step is told of a docs-only round of a parallel group', () => {
  const groupOf: GroupOf = (stepId) =>
    ['correctness', 'security', 'acceptance'].includes(stepId)
      ? { group: 'tasting', lenses: [`diff/${stepId}`] }
      : undefined;
  const batch = batchOf([
    ...head('nip'),
    ...ran('implement', 1),
    ...running('correctness'),
    ...running('security'),
    ...running('acceptance'),
    succeededWithOutput('acceptance', 1, TIP, { status: 'done', verdict: 'approve', findings: [] }),
    blockedWith('correctness', [onRecord], [0]),
    blockedWith('security', [onPage], [0]),
    ...sent('docs', 1, 'correctness'),
  ]);

  it('lists another child’s findings under its step, after the routing step’s', () => {
    const planned = routeOf(
      batch,
      roundRef('docs', 1),
      () => undefined,
      () => undefined,
      groupOf,
      false,
      true,
    );
    const lines = planned?.text.split('\n') ?? [];
    assert.deepEqual(lines.slice(lines.indexOf(RECORD_LINE) - 1), [
      'Of its findings, these are about docs, so they are yours:',
      RECORD_LINE,
      'Of step security, in the same parallel group:',
      PAGE_LINE,
    ]);
  });

  it('has the docs brewer give that step in its disposition', () => {
    const text = shippedBrewer('scrivener-docs').instructions.replace(/\s+/g, ' ');
    assert.match(text, /its `step` when \{route\} lists it under another step/);
  });
});

describe('what the docs step answers of a round a code step also took', () => {
  const dismissed = {
    ...at(onPage),
    disposition: 'dismissed',
    why: 'Decision 2 says "the page stays"',
  } as const;
  const fixed = { ...at(onCode), disposition: 'fixed' } as const;
  const answered = (stepId: string, attempt: number, dispositions: readonly object[]): Event =>
    succeededWithOutput(stepId, attempt, TIP, {
      status: 'done',
      dispositions: dispositions.map((each) => ({ ...each })),
    });
  const lone = (docs: readonly object[]): Event[] => [
    ...head('deep-brew'),
    ...ran('implement', 1),
    ...running('taste'),
    blockedWith('taste', [onPage, onCode], [0]),
    ...sent('implement', 2, 'taste'),
    answered('implement', 2, [fixed]),
    ...running('docs'),
    answered('docs', 1, docs),
  ];
  const grouped = (docs: readonly object[]): Batch =>
    batchOf([
      ...head('pint'),
      ...ran('implement', 1),
      ...running('correctness'),
      ...running('security'),
      blockedWith('correctness', [onCode], []),
      blockedWith('security', [onPage], [0]),
      ...sent('implement', 2, 'correctness'),
      answered('implement', 2, [fixed]),
      ...running('docs'),
      answered('docs', 1, docs),
    ]);
  const answersOf = (batch: Batch, stepId: string) =>
    lensRounds(batch, stepId).map(({ dispositions, by }) => ({ dispositions, by }));

  it('adds it to the answers of the code step, for the round', () => {
    assert.deepStrictEqual(answersOf(batchOf(lone([dismissed])), 'taste'), [
      { dispositions: [fixed, dismissed], by: 'implement' },
    ]);
  });

  it('is what the next round reads of the finding, not that it is open', async () => {
    const events = [...lone([dismissed]), ...sent('taste', 2)];
    const earlier = (await inputOf(events, 'taste', 2, 'earlierFindings')) ?? '';
    const lines = earlier.split('\n');
    const at = lines.indexOf(PAGE_LINE);
    assert.ok(at >= 0, earlier);
    assert.equal(lines[at + 1], '  dismissed: Decision 2 says "the page stays"');
  });

  it('takes nothing at a doc’s place from an attempt a failed check sent back', () => {
    const events: Event[] = [
      ...head('deep-brew'),
      ...ran('implement', 1),
      ...running('taste'),
      blockedWith('taste', [onPage, onCode], [0]),
      ...sent('implement', 2, 'taste'),
      answered('implement', 2, [fixed]),
      scheduledAttempt('implement', 3, { from: 'check', why: 'failed' }),
      startedInSession('implement', 3, '0f8fad5b-d9cb-469f-a165-70867728950e', TIP),
      answered('implement', 3, [dismissed]),
    ];
    assert.deepStrictEqual(answersOf(batchOf(events), 'taste'), [
      { dispositions: [fixed], by: 'implement' },
    ]);
  });

  it('counts for the group child that raised the finding, and for no other', () => {
    const batch = grouped([dismissed]);
    assert.deepStrictEqual(answersOf(batch, 'security'), [
      { dispositions: [dismissed], by: 'docs' },
    ]);
    assert.deepStrictEqual(answersOf(batch, 'correctness'), [
      { dispositions: [fixed], by: 'implement' },
    ]);
  });

  it('counts an answer that names the child’s step', () => {
    const named = { step: 'security', ...dismissed };
    assert.deepStrictEqual(answersOf(grouped([named]), 'security'), [
      { dispositions: [named], by: 'docs' },
    ]);
  });

  for (const [title, other] of [
    ['names another step', { ...dismissed, step: 'correctness' }],
    ['is at another file', { ...dismissed, file: 'docs/design/README.md' }],
    ['is at another line', { ...dismissed, line: 27 }],
  ] as const) {
    it(`leaves a finding about a doc open when the answer ${title}`, () => {
      assert.deepStrictEqual(answersOf(grouped([other]), 'security'), [
        { dispositions: [], by: undefined },
      ]);
    });
  }
});
