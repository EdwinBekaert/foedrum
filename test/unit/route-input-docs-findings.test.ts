// What a code round reads of a Taster's findings about docs: a round that mixes them with others
// still goes back to the route's step, and its route input lists them as left for the docs step, so
// the Cellarman does not rewrite a design page the docs step writes from the code as it ends up; the
// findings it must answer leave them out. The next docs attempt reads them in its own route input.
// The end names its docs findings by number in `ofDocs`.

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { createAttemptPlans } from '../../src/brewers/attempt-plans.ts';
import { findingsRouteOf, routeOf } from '../../src/brewers/attempt-routes.ts';
import { fold } from '../../src/engine/fold.ts';
import { loadRecipes } from '../../src/engine/recipe-files.ts';
import type { Event, OpenFinding, ScheduleRoute } from '../../src/schemas/events.ts';
import { OutDocFrontmatter } from '../../src/schemas/out-doc.ts';
import { brewerText, recipeText } from '../helpers/brewery-files.ts';
import { roundRef, scheduledAttempt, startedAttempt } from '../helpers/commit-round-events.ts';
import { eventBuilders, recipeChosenBy } from '../helpers/events.ts';
import { findingsStopEvents } from '../helpers/findings-stop.ts';
import { claudeModels } from '../helpers/models.ts';
import { brewerStep } from '../helpers/recipe-steps.ts';

const TIP = 'c'.repeat(40);
const onPage: OpenFinding = {
  file: 'docs/design/recipes/tasting.md',
  line: 26,
  severity: 'minor',
  why: 'the page still says every finding goes to implement',
  introduced: true,
};
const onCode: OpenFinding = {
  file: 'src/poll.ts',
  line: 3,
  severity: 'major',
  why: 'the poll has no deadline',
  introduced: true,
};
const PAGE_LINE =
  '- minor in docs/design/recipes/tasting.md:26: the page still says every finding goes to implement';
const CODE_LINE = '- major in src/poll.ts:3: the poll has no deadline';
const ROUTE = { from: 'taste', why: 'findings' } as const;

/** A Taster's end on `findings`, of which those numbered `ofDocs` name a docs file. */
const tasted = (
  attempt: number,
  findings: readonly OpenFinding[],
  ofDocs: readonly number[],
): Event =>
  eventBuilders['step.finished']({
    ...roundRef('taste', attempt),
    outcome: {
      kind: 'failed',
      retryable: false,
      reason: 'blocked (findings): a poll has no deadline',
    },
    findings: {
      kept: [...findings],
      more: 0,
      ...(ofDocs.length === 0 ? {} : { ofDocs: [...ofDocs] }),
    },
  });

const batchOf = (events: readonly Event[]) => {
  const batch = fold(events).batches.get('b1');
  assert.ok(batch !== undefined);
  return batch;
};

/** The batch whose lone Taster ended with `findings` and sent the code round back. */
const mixed = (findings: readonly OpenFinding[], ofDocs: readonly number[]) =>
  batchOf([
    ...findingsStopEvents().slice(0, 2),
    scheduledAttempt('taste', 1),
    startedAttempt('taste', 1, TIP),
    tasted(1, findings, ofDocs),
    scheduledAttempt('implement', 2, ROUTE),
  ]);

describe("the Cellarman's route input of a round that mixes docs findings with others", () => {
  it("the cellarman's route input leaves out the findings for the docs step", () => {
    const route = routeOf(mixed([onPage, onCode], [0]), roundRef('implement', 2), () => undefined);
    const lines = (route?.text ?? '').split('\n');
    const at = lines.indexOf(PAGE_LINE);
    assert.ok(at > 0, route?.text);
    assert.match(lines[at - 1] ?? '', /for the docs step:$/);
    assert.ok(!lines.includes(CODE_LINE), route?.text);
  });

  it('gives the Cellarman no finding about docs to answer', () => {
    assert.deepStrictEqual(
      findingsRouteOf(mixed([onPage, onCode], [0]), roundRef('implement', 2), () => undefined),
      { from: 'taste', findings: [{ file: 'src/poll.ts', line: 3 }] },
    );
  });

  it('names no finding for the docs step when none is about docs: regression test', () => {
    const route = routeOf(mixed([onCode], []), roundRef('implement', 2), () => undefined);
    assert.equal(route?.text, 'Step taste ended: blocked (findings): a poll has no deadline');
  });
});

describe('the next docs attempt after a round that mixed docs findings with others', () => {
  const at = '2026-10-15T12:00:00.000Z';
  const sessionId = '0f8fad5b-d9cb-469f-a165-70867728950e';
  const loaded = loadRecipes({
    recipes: [
      {
        path: 'recipes/stout.jsonc',
        text: recipeText(
          'stout',
          [
            brewerStep('implement', 'brewmaster'),
            brewerStep('docs', 'docswriter'),
            brewerStep('taste', 'brewmaster', {
              onBlocked: { findings: { goto: 'implement', maxRounds: 3 } },
            }),
          ],
          { testFirst: false },
        ),
      },
    ],
    brewers: [
      {
        path: 'brewers/brewmaster.md',
        text: brewerText('brewmaster', {
          output: { doc: 'brew.md', schema: 'outDoc' },
          tools: { allow: ['Read', 'Write'] },
          maxTurns: 30,
          inputs: [{ name: 'order', from: 'order' }],
        }),
      },
      {
        path: 'brewers/docswriter.md',
        text: brewerText('docswriter', {
          output: { doc: 'brew.md', schema: 'outDoc' },
          tools: { allow: ['Read', 'Write'] },
          maxTurns: 30,
          guards: ['requiresOutDoc', 'docsOnly'],
          inputs: [{ name: 'order', from: 'order' }],
        }),
      },
    ],
  });
  assert.ok(loaded.valid, loaded.valid ? '' : loaded.problems.join('\n'));

  const refOf = (stepId: string, attempt: number) => ({ batchId: '12-1', stepId, attempt });
  /** Attempt `attempt` of `stepId` scheduled, under `route` when it has one, and started. */
  const runs = (stepId: string, attempt: number, route?: ScheduleRoute): Event[] => {
    const path = join('/work', `${stepId}-${attempt}`);
    return [
      eventBuilders['step.scheduled']({
        ...refOf(stepId, attempt),
        deadlineAt: at,
        ...(route === undefined ? {} : { route }),
      }),
      eventBuilders['step.started']({
        ...refOf(stepId, attempt),
        at,
        session: { id: sessionId, agent: 'claude_sub', worktree: path },
        worktree: {
          repo: 'acme/api',
          path,
          branch: `foedrum/12-1/${stepId}/${attempt}`,
          commit: TIP,
        },
      }),
    ];
  };
  const finished = (stepId: string, attempt: number): Event =>
    eventBuilders['step.finished']({
      ...refOf(stepId, attempt),
      at,
      outcome: { kind: 'succeeded', output: null },
    });
  const tastedOf = (findings: readonly OpenFinding[], ofDocs: readonly number[]): Event =>
    eventBuilders['step.finished']({
      ...refOf('taste', 1),
      at,
      outcome: {
        kind: 'failed',
        retryable: false,
        reason: 'blocked (findings): a poll has no deadline',
      },
      findings: {
        kept: [...findings],
        more: 0,
        ...(ofDocs.length === 0 ? {} : { ofDocs: [...ofDocs] }),
      },
    });

  /** taste#1 asked for changes, the code round implement#2 answered them and docs#1 runs. */
  const docsRuns = (findings: readonly OpenFinding[], ofDocs: readonly number[]): Event[] => [
    eventBuilders['batch.ordered']({ batchId: '12-1', order: { issue: 12 }, routeBy: at }),
    recipeChosenBy.label({ batchId: '12-1', recipe: 'stout', reason: 'label' }),
    ...runs('implement', 1),
    finished('implement', 1),
    ...runs('taste', 1),
    tastedOf(findings, ofDocs),
    ...runs('implement', 2, { from: 'taste', why: 'findings' }),
    finished('implement', 2),
    ...runs('docs', 1),
  ];

  /** The text of the input named `route` of the docs attempt's prompt; none when it has none. */
  const routeIn = async (events: Event[]): Promise<string | undefined> => {
    const plans = createAttemptPlans({
      state: () => fold(events),
      brewers: loaded.valid ? loaded.brewers : assert.fail('no brewers'),
      models: claudeModels({ standard: 'claude-sonnet-5-5' }),
      repoTools: () => [],
      clone: (repo) => join('/clones', repo),
      sandbox: false,
      workRoot: join('/root'),
      env: { base: { PATH: '/usr/bin' }, forced: { npm_config_ignore_scripts: 'true' } },
      platform: 'linux',
      orderText: async () => 'Add a --json flag.',
      orderComments: async () => [],
      files: { read: () => ({ kind: 'text', text: '# Guide' }), makeFolder: () => undefined },
      random: (size) => Buffer.alloc(size, 7),
    });
    const { prompt } = await plans.plan({
      ref: refOf('docs', 1),
      limits: { outDoc: { file: 'brew.md', schema: OutDocFrontmatter } },
    });
    return /<untrusted-input-[0-9a-f]+ [^>]*name="route">\n([\s\S]*?)\n<\/untrusted-input-/.exec(
      prompt,
    )?.[1];
  };

  it('a mixed round hands its docs findings to the next docs attempt', async () => {
    const route = (await routeIn(docsRuns([onPage, onCode], [0]))) ?? '';
    assert.ok(route.split('\n').includes(PAGE_LINE), route);
    assert.ok(!route.split('\n').includes(CODE_LINE), route);
  });

  it('gives a docs attempt no route input when the round before it had no docs finding: regression test', async () => {
    assert.equal(await routeIn(docsRuns([onCode], [])), undefined);
  });
});
