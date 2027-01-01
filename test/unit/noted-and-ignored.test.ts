// The limits of three readings (#2241): which note of an earlier approval still stands, what a
// person's ignore covers, and which Brett attempt only recorded its survivors.

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import {
  earlierFindingsInput,
  earlierRoundsOf,
  earlierRoundsOfSteps,
  rewoundFindingsInput,
  roundsBeforeRewind,
} from '../../src/brewers/attempt-rounds.ts';
import type { GroupOf } from '../../src/brewers/attempt-routes.ts';
import { FOEDRUM_DEFAULTS, readBreweryFiles } from '../../src/engine/brewery-files.ts';
import { type CommandLog, createCommandLog } from '../../src/engine/command-log.ts';
import type { Ending } from '../../src/engine/decide.ts';
import type { EventStore } from '../../src/engine/event-store.ts';
import { ignoredIn } from '../../src/engine/follow-on-issues.ts';
import { lensRounds } from '../../src/engine/lens-rounds.ts';
import { openLines } from '../../src/engine/merge-brief-post.ts';
import type { Recipe } from '../../src/engine/recipes.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import { notedSurvivors } from '../../src/engine/survivors.ts';
import type { Event } from '../../src/schemas/events.ts';
import type { TastingFinding } from '../../src/schemas/out-doc.ts';
import { recipeText } from '../helpers/brewery-files.ts';
import { eventBuilders, recipeChosenBy } from '../helpers/events.ts';
import { fakeRecipe, fakeRecipes } from '../helpers/fake-recipes.ts';
import { done } from '../helpers/follow-on-endings.ts';
import { brewerStep } from '../helpers/recipe-steps.ts';
import { attemptOf, batchOf, orderedEvents, rewoundTo } from '../helpers/rewind-events.ts';
import { inputText, roundPrompt } from '../helpers/round-prompts.ts';
import { blockedOn, clampSurvivor as clamp } from '../helpers/survivor-rounds.ts';

/** A minor the change brought in. */
const named: TastingFinding = {
  file: 'src/new.ts',
  line: 3,
  severity: 'minor',
  why: 'Odd name',
  introduced: true,
  confidence: 0.9,
};

/** The end of a Taster's attempt with `verdict` and `findings`; one that asks for changes has majors. */
const tasted = (verdict: 'approve' | 'changes', findings: TastingFinding[]) => ({
  kind: 'succeeded' as const,
  output: {
    status: 'done',
    summary: 'Tasted',
    assumptions: [],
    verdict,
    // Through JSON, as the event log keeps it: a finding's optional keys are left out.
    findings: JSON.parse(
      JSON.stringify(
        findings.map((each) => (verdict === 'changes' ? { ...each, severity: 'major' } : each)),
      ),
    ),
  },
});

describe("an earlier approval's notes in the merge brief", () => {
  /** The brief's lines of `acceptance` after `events`. */
  const lines = (events: Parameters<typeof batchOf>[0]): string[] =>
    openLines(
      { batch: batchOf(events), recipe: undefined, ids: ['acceptance'] },
      (text) => text,
      () => false,
    );
  const line = (place: string, why: string): string =>
    `- \`acceptance\`: open: minor in ${place}: ${why}`;

  it('lists those nothing answered, and no other finding of an earlier round', () => {
    const { file: _, line: _line, ...whole } = named;
    const answered = { ...named, file: 'src/answered.ts', why: 'Answered since' };
    const unmet = { ...named, file: 'src/unmet.ts', why: 'Half built', unmet: 'part' as const };
    const askedFor = { ...named, file: 'src/asked.ts', why: 'Asked for a change' };
    const route = { route: { from: 'audit', why: 'findings' as const } };
    const events = [
      ...attemptOf('implement', 1),
      ...attemptOf('acceptance', 1, {}, tasted('changes', [askedFor])),
      ...attemptOf(
        'acceptance',
        2,
        {},
        tasted('approve', [named, answered, unmet, { ...whole, why: 'No log' }]),
      ),
      ...attemptOf('implement', 2, route, {
        kind: 'succeeded',
        output: {
          status: 'done',
          summary: 'Answered',
          assumptions: [],
          dispositions: [
            {
              step: 'acceptance',
              file: 'src/answered.ts',
              line: 3,
              disposition: 'dismissed',
              why: 'The order sets it',
            },
          ],
        },
      }),
      // A finding with no file is never the same as another.
      ...attemptOf('acceptance', 3, {}, tasted('approve', [{ ...whole, why: 'No metric' }])),
    ];
    assert.deepStrictEqual(lines(events), [
      '- `acceptance`: open: minor: No metric',
      line('src/new.ts:3', 'Odd name'),
      '- `acceptance`: open: minor: No log',
    ]);
  });

  /** `count` findings, each in a file of its own under `name`. */
  const numbered = (name: string, count: number, introduced: boolean): TastingFinding[] =>
    Array.from({ length: count }, (_, at) => ({
      ...named,
      file: `src/${name}${at + 1}.ts`,
      introduced,
    }));
  /** The brief's lines after `notes` notes, then `marks` marked findings, then a bare approval. */
  const crowded = (notes: number, marks: number): string[] =>
    lines([
      ...attemptOf('acceptance', 1, {}, tasted('approve', numbered('new', notes, true))),
      ...attemptOf('acceptance', 2, {}, tasted('approve', numbered('old', marks, false))),
      ...attemptOf('acceptance', 3, {}, tasted('approve', [])),
    ]);
  const filedOf = (listed: readonly string[]) =>
    listed.filter((each) => each.includes(': pre-existing: '));

  it('counts no filed finding among those it says are not filed', () => {
    const listed = crowded(8, 11);
    assert.equal(filedOf(listed).length, 10);
    assert.equal(
      listed.at(-1),
      '- `acceptance`: and 9 more, those marked as there before the change are not filed',
    );
    assert.equal(listed.length, 11);
  });

  it('gives the room the filed findings leave to the first of the others', () => {
    const listed = crowded(8, 9);
    assert.equal(listed[0], line('src/new1.ts:3', 'Odd name'));
    assert.equal(filedOf(listed).length, 9);
    assert.equal(listed.at(-1), '- `acceptance`: and 7 more');
    assert.equal(listed.length, 11);
  });

  it('takes none of the room for the others with the filed findings listed before them', () => {
    const listed = lines([
      ...attemptOf('acceptance', 1, {}, tasted('approve', numbered('old', 9, false))),
      ...attemptOf('acceptance', 2, {}, tasted('approve', numbered('new', 1, true))),
      ...attemptOf('acceptance', 3, {}, tasted('approve', [])),
    ]);
    assert.equal(filedOf(listed).length, 9);
    assert.deepStrictEqual(listed.slice(9), [line('src/new1.ts:3', 'Odd name')]);
  });

  for (const [round, after] of [
    ['its latest round', []],
    ['an earlier round', attemptOf('acceptance', 2, {}, tasted('approve', []))],
  ] as const) {
    it(`neither lists as open nor promises to file an ignored finding of ${round}`, () => {
      const old = { ...named, file: 'src/old.ts', why: 'No jitter', introduced: false };
      const other = { ...named, why: 'No log' };
      const kept = { ...old, file: 'src/kept.ts' };
      const { confidence: _, ...stopped } = old;
      const { confidence: _also, ...left } = other;
      const batch = batchOf([
        ...attemptOf('acceptance', 1, {}, tasted('approve', [old, other, kept])),
        ...after,
      ]);
      const ignored = [stopped, left].map((finding) => ({
        stepId: 'acceptance',
        by: 'ann',
        finding,
      }));
      assert.deepStrictEqual(
        openLines(
          { batch: { ...batch, ignored }, recipe: undefined, ids: ['acceptance'] },
          (text) => text,
          () => false,
        ),
        [
          '- `acceptance`: pre-existing: minor in src/kept.ts:3, there before the change: No jitter, filed in the leftovers issue once this merges',
        ],
      );
    });
  }

  it("keeps one lens's note where another lens raised a finding at its place later", () => {
    const listed = lines([
      ...attemptOf('acceptance', 1, {}, tasted('approve', [{ ...named, lens: 'diff/design' }])),
      ...attemptOf(
        'acceptance',
        2,
        {},
        tasted('approve', [{ ...named, lens: 'diff/correctness', why: 'Two owners' }]),
      ),
    ]);
    assert.deepStrictEqual(
      listed.map((each) => each.slice(each.lastIndexOf(': ') + 2)),
      ['Two owners', 'Odd name'],
    );
  });

  it('never lists as open a finding marked before the change that is past the cap', () => {
    const marked = Array.from({ length: 11 }, (_, at) => ({
      ...named,
      file: `src/old${at + 1}.ts`,
      introduced: false,
    }));
    const listed = lines([
      ...attemptOf('acceptance', 1, {}, tasted('approve', marked)),
      ...attemptOf('acceptance', 2, {}, tasted('approve', [])),
    ]);
    assert.deepStrictEqual(
      listed.filter((each) => each.includes(': open: ')),
      [],
    );
  });
});

describe('a note where it is not one', () => {
  it('reads an unmet item of an approval as open, to be judged again', () => {
    const unmet = { ...named, unmet: 'part' as const };
    const { text } = earlierFindingsInput('acceptance', [
      { step: 'acceptance#1', findings: [unmet], dispositions: [], noted: true },
    ]);
    assert.match(text, /\n {2}open$/);
  });

  it("reads an approval's finding as open for the brewer a person rewound to", () => {
    const batch = batchOf([
      ...attemptOf('acceptance', 1, {}, tasted('approve', [named])),
      rewoundTo('implement'),
    ]);
    const found = roundsBeforeRewind(batch, ['acceptance']);
    assert.ok(found);
    const { text } = rewoundFindingsInput('implement', found.from, found.rounds);
    assert.match(text, /Odd name\n {2}open$/);
  });
});

describe("an approval's finding in a group (#2241)", () => {
  const groupOf: GroupOf = (stepId) =>
    ['correctness', 'acceptance'].includes(stepId) ? { group: 'tasting', lenses: [] } : undefined;
  const from = (step: string) => ({ route: { from: step, why: 'findings' as const } });
  const approval = attemptOf('acceptance', 1, {}, tasted('approve', [named]));
  const together = [
    ...approval,
    ...attemptOf('correctness', 1, {}, tasted('changes', [{ ...named, file: 'src/other.ts' }])),
  ];
  /** How the next round of `stepId` reads its round after `events`: the line under its finding. */
  const said = (events: readonly Event[], stepId = 'acceptance'): string | undefined => {
    const ref = { batchId: '12-1', stepId, attempt: 2 };
    const rounds = earlierRoundsOf(batchOf(events), ref, groupOf);
    return earlierFindingsInput(stepId, rounds).text.split('\n').at(-1);
  };

  it('is open when a sibling sent the group back and no disposition answered it', () => {
    const events = [...together, ...attemptOf('implement', 2, from('correctness'))];
    assert.equal(said(events), '  open');
    const rounds = earlierRoundsOfSteps(batchOf(events), ['acceptance'], groupOf);
    assert.match(earlierFindingsInput('acceptance', rounds).text, /\n {2}open$/);
  });

  it('is noted when the group went on and a later step sent the batch back', () => {
    const events = [
      ...approval,
      ...attemptOf('brett', 1),
      ...attemptOf('implement', 2, from('brett')),
    ];
    assert.equal(said(events), '  noted');
  });

  it('is noted when nothing ran after the group', () => {
    assert.equal(said(approval), '  noted');
  });

  it("is noted for a step in no group, whatever a grouped step's round back follows", () => {
    const events = [
      ...attemptOf('review', 1, {}, tasted('approve', [named])),
      ...attemptOf('acceptance', 1, from('brett')),
    ];
    assert.equal(said(events, 'review'), '  noted');
  });

  const taster = (id: string, more: Record<string, unknown> = {}) =>
    brewerStep(id, 'taster', { lens: `diff/${id}`, ...more });
  const onFindings = { goto: 'implement', maxRounds: 3 };
  const files = {
    ...readBreweryFiles(join(FOEDRUM_DEFAULTS, 'no-such-brewery')),
    recipes: [
      {
        path: 'recipes/nip.jsonc',
        text: recipeText(
          'nip',
          [
            brewerStep('implement', 'cellarman'),
            {
              id: 'tasting',
              parallel: [taster('correctness'), taster('acceptance')],
              onFindings,
            },
            { action: 'openPullRequest' },
          ],
          { testFirst: false },
        ),
      },
      {
        // The same Tasters, in no group.
        path: 'recipes/solo.jsonc',
        text: recipeText(
          'solo',
          [
            brewerStep('implement', 'cellarman'),
            taster('correctness', { onFindings }),
            taster('acceptance', { onFindings }),
            { action: 'openPullRequest' },
          ],
          { testFirst: false },
        ),
      },
    ],
  };

  /** What the prompt of acceptance's second attempt says under its finding, after `events`. */
  const prompted = async (events: readonly Event[]): Promise<string | undefined> => {
    const ref = { batchId: '12-1', stepId: 'acceptance', attempt: 2 };
    const worktree = { repo: 'acme/api', path: '/work/a', branch: 'a', commit: 'c'.repeat(40) };
    const prompt = await roundPrompt(
      files,
      [
        ...orderedEvents,
        ...events,
        eventBuilders['step.scheduled']({ ...ref, deadlineAt: '2026-12-25T13:00:00.000Z' }),
        eventBuilders['step.started']({
          ...ref,
          worktree,
          session: {
            id: '0f8fad5b-d9cb-469f-a165-70867728950e',
            agent: 'claude_sub',
            worktree: worktree.path,
          },
        }),
      ],
      ref,
      async () => ({ code: 0, stdout: 'diff --git a/x b/x\n', stderr: '' }),
    );
    return inputText(prompt, 'earlierFindings').split('\n').at(-1);
  };

  it("is open in the next round's prompt, by the recipe's own group", async () => {
    const events = [...together, ...attemptOf('implement', 2, from('correctness'))];
    assert.equal(await prompted(events), '  open');
    assert.equal(await prompted(approval), '  noted');
  });

  it("is open in the next round's prompt by the group of the recipe its round ran under, not of the one chosen since", async () => {
    const events = [
      ...together,
      ...attemptOf('implement', 2, from('correctness')),
      recipeChosenBy.human({ batchId: '12-1', recipe: 'solo' }),
    ];
    assert.equal(await prompted(events), '  open');
  });
});

describe("what a person's ignore covers", () => {
  const again = { ...named, why: 'The name is still odd' };
  const anew = { ...named, why: 'The name now shadows another' };
  const batch = batchOf([
    ...attemptOf('acceptance', 1, {}, tasted('changes', [named])),
    ...attemptOf('acceptance', 2, {}, tasted('changes', [again])),
    ...attemptOf('acceptance', 3, {}, tasted('changes', [anew])),
  ]);
  const covered = (stepId: string, finding: TastingFinding): boolean[] => {
    const { confidence: _, ...stopped } = { ...finding, severity: 'major' as const };
    const ignored = [{ stepId, by: 'ann', finding: stopped }];
    const rounds = lensRounds(batch, 'acceptance');
    const is = ignoredIn({ ...batch, ignored }, 'acceptance', rounds);
    return [named, again, anew].map((each, nth) => is(nth, each));
  };

  it('covers its place up to the round that raised it as read, and no later one', () => {
    assert.deepStrictEqual(covered('acceptance', again), [true, true, false]);
  });

  it('covers no other finding of its lens at its place in the round that raised it as read', () => {
    const read = { ...named, why: 'The name\nis odd' };
    const other = { ...named, why: 'The name shadows another' };
    const both = batchOf(attemptOf('acceptance', 1, {}, tasted('changes', [read, other])));
    const finding = { file: 'src/new.ts', line: 3, severity: 'major' as const, introduced: true };
    const ignored = [
      { stepId: 'acceptance', by: 'ann', finding: { ...finding, why: 'The name is odd' } },
    ];
    const is = ignoredIn({ ...both, ignored }, 'acceptance', lensRounds(both, 'acceptance'));
    assert.deepStrictEqual(
      [read, other].map((each) => is(0, each)),
      [true, false],
    );
  });

  it("covers nothing for another step's ignore, or for words no round raised", () => {
    assert.deepStrictEqual(covered('audit', again), [false, false, false]);
    assert.deepStrictEqual(covered('acceptance', { ...named, why: 'Unheard' }), [
      false,
      false,
      false,
    ]);
  });
});

describe('which Brett attempt only recorded its survivors', () => {
  const recipe = (more: Partial<Parameters<typeof fakeRecipe>[0]> = {}) =>
    fakeRecipe({
      steps: ['implement', 'brett', 'taste'],
      blockingBrett: ['brett'],
      routes: { brett: { findings: 'implement' } },
      maxRounds: 0,
      ...more,
    });
  const recipes = fakeRecipes({
    spent: recipe(),
    unrouted: recipe({ routes: {} }),
    grouped: recipe({
      steps: ['implement', 'checks', 'taste'],
      groups: { checks: ['brett', 'other'] },
    }),
  });
  const now = new Date('2026-12-24T09:00:00.000Z');
  let store: EventStore;
  let log: CommandLog;

  beforeEach(() => {
    store = openSqliteEventStore(':memory:');
    log = createCommandLog({ store, recipes });
  });
  afterEach(() => store.close());

  const accept = (command: Parameters<CommandLog['issue']>[0]): void => {
    const decision = log.issue(command, now);
    assert.equal(decision.kind, 'accepted', JSON.stringify(decision));
  };
  const finish = (stepId: string, ending: Ending, mutants: (typeof clamp)[] = []): void => {
    const ref = { batchId: '12-1', stepId, attempt: 1 };
    const worktree = { repo: 'acme/web', path: '/w', branch: stepId, commit: 'c'.repeat(40) };
    accept({
      kind: 'record',
      event: eventBuilders['step.started']({ at: '2026-12-24T08:00:00.000Z', ...ref, worktree }),
    });
    accept({ kind: 'finish', ...ref, ending, mutants });
  };
  /** What is said of Brett's attempt of a batch of `name` that ends as `ending`. */
  const said = (name: string, ending: Ending, mutants = [clamp]): string | undefined => {
    accept({ kind: 'order', batchId: '12-1', order: { issue: 12 } });
    accept({ kind: 'route', batchId: '12-1', recipe: name, reason: 'label', source: 'label' });
    finish('implement', done());
    finish('brett', ending, mutants);
    const attempt = log.state().batches.get('12-1')?.steps.get('brett')?.attempts.get(1);
    assert.ok(attempt?.phase === 'finished');
    return notedSurvivors(attempt);
  };
  const lived = blockedOn(clamp.file, clamp.line, 'the tests let a mutant survive');

  it('is one whose send-backs are used up', () => {
    assert.equal(said('spent', lived), 'went on, noted 1 survivor');
  });

  it('is no one whose recipe lost the step while it ran, which stops the batch', () => {
    // As the loaded recipe does, one asked about a step it has no plan for throws.
    const strict = (made: Recipe): Recipe => ({
      ...made,
      rounds: (batch, stepId, why) => {
        if (!made.has(stepId)) throw new Error(`Recipe has no step ${stepId}`);
        return made.rounds(batch, stepId, why);
      },
    });
    let current = strict(recipe());
    log = createCommandLog({ store, recipes: { find: () => current } });
    accept({ kind: 'order', batchId: '12-1', order: { issue: 12 } });
    accept({ kind: 'route', batchId: '12-1', recipe: 'spent', reason: 'label', source: 'label' });
    finish('implement', done());
    const ref = { batchId: '12-1', stepId: 'brett', attempt: 1 };
    const worktree = { repo: 'acme/web', path: '/w', branch: 'brett', commit: 'c'.repeat(40) };
    accept({
      kind: 'record',
      event: eventBuilders['step.started']({ at: '2026-12-24T08:00:00.000Z', ...ref, worktree }),
    });
    current = strict(fakeRecipe({ steps: ['implement', 'taste'] }));
    accept({ kind: 'finish', ...ref, ending: lived, mutants: [clamp] });
    const lane = log.state().batches.get('12-1')?.lane;
    assert.ok(lane?.kind === 'stuck' && lane.reason.kind === 'blocked', JSON.stringify(lane));
    assert.equal(lane.reason.blockerKind, 'divergence');
  });

  it('is no one without a findings route', () => {
    assert.equal(said('unrouted', lived), undefined);
  });

  it('is one whose send-backs are used up beside a Taster, too', () => {
    assert.equal(said('grouped', lived), 'went on, noted 1 survivor');
  });

  it('is no one with no survivor', () => {
    assert.equal(said('spent', lived, []), undefined);
  });

  it('is no one blocked by another thing than findings', () => {
    const ending: Ending = { kind: 'blocked', blockerKind: 'environment', summary: 'No tool' };
    assert.equal(said('spent', ending), undefined);
  });

  it('is no one whose findings are all under .claude/, which a person decides', () => {
    const ending = blockedOn('.claude/hooks/guard.ts', 1, 'the tests let a mutant survive');
    assert.equal(said('spent', ending), undefined);
  });
});
