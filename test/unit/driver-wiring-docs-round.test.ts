// The driver wiring marks which findings of a Taster's end are about docs, from the docs part of the
// batch's test map, so a round of them alone goes to the recipe's docs step. The driver is made
// through the factory on serve's fixture, with a Brewery-kept map and a fake brewer; no process
// starts.

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { type Opened, wireDriver } from '../../src/cli/driver-wiring.ts';
import { serveSetup } from '../../src/cli/serve-config.ts';
import type { AttemptEnd } from '../../src/engine/brewer-runner.ts';
import type { DriverNotice } from '../../src/engine/driver.ts';
import type { Event } from '../../src/schemas/events.ts';
import { stateWorktreePath } from '../../src/workspace/attempt-worktrees.ts';
import { repositoryChecks, repositoryConfig } from '../helpers/brewery-config.ts';
import { brewerText, recipeText, writerFile } from '../helpers/brewery-files.ts';
import { docsMapOf } from '../helpers/docs-map.ts';
import { findingAt } from '../helpers/docs-round.ts';
import { eventBuilders, recipeChosenBy } from '../helpers/events.ts';
import { fakeWorktrees } from '../helpers/fake-worktrees.ts';
import { attemptStartedAt, tipOf } from '../helpers/gauge-attempts.ts';
import { brewerStep } from '../helpers/recipe-steps.ts';
import { config, local, serveInputs } from '../helpers/serve-brewery.ts';
import { serveFixture } from '../helpers/serve-fixture.ts';

describe('wireDriver: a Taster’s findings about docs', () => {
  const f = serveFixture();
  // A batch of its own: the one the fixture routed is left where it is.
  const batchId = '13-1';
  const deadlineAt = '2999-01-01T00:00:00.000Z';

  /** A brewer step on the level and effort serve's models file has. */
  const step = (id: string, brewer: string, fields: Record<string, unknown> = {}) =>
    brewerStep(id, brewer, { model: 'light', effort: 'small', ...fields });

  /** The setup of a Brewery whose recipe brews, documents and tastes, with a docs part in its map. */
  const docsSetup = () => {
    const root = f.dir.path;
    const read = docsMapOf({
      pages: [{ paths: ['docs/design/**/*.md'], describes: ['src/**'] }],
    });
    assert.ok(read.kind === 'map');
    const result = serveSetup(
      serveInputs({
        files: {
          ...serveInputs().files,
          config: config({
            repositories: {
              'acme/api': repositoryConfig({
                checks: repositoryChecks({ test: 'npm test' }),
                tools: ['Bash(npm test*)'],
                testMap: 'brewery',
              }),
            },
          }),
          local: local({ workRoot: root, clones: { 'acme/api': join(root, 'clone') } }),
          testMaps: [{ path: 'test-maps/acme/api.jsonc', text: JSON.stringify(read.map) }],
          brewery: {
            recipes: [
              {
                path: 'recipes/stout.jsonc',
                text: recipeText(
                  'stout',
                  [
                    step('implement', 'writer'),
                    step('docs', 'docswriter'),
                    step('taste', 'taster', {
                      onBlocked: { findings: { goto: 'implement', maxRounds: 3 } },
                    }),
                    { action: 'openPullRequest' },
                  ],
                  { testFirst: false },
                ),
              },
            ],
            brewers: [
              writerFile('writer'),
              writerFile('docswriter', { guards: ['docsOnly'] }),
              { path: 'brewers/taster.md', text: brewerText('taster') },
            ],
          },
        },
      }),
    );
    assert.ok(result.kind === 'ready', JSON.stringify(result));
    return { ...result.setup, workRoot: root, stateWorktree: stateWorktreePath(root) };
  };

  it('the wired driver sends a taste round about docs alone to the docs step', async () => {
    const setup = docsSetup();
    const events: Event[] = [
      eventBuilders['batch.ordered']({ batchId, order: { issue: 13 }, routeBy: deadlineAt }),
      recipeChosenBy.label({ batchId, recipe: 'stout', reason: 'the label named it' }),
      ...[
        ...attemptStartedAt('implement', 1, 'a'.repeat(40)),
        ...attemptStartedAt('docs', 1, tipOf(1)),
      ].map((event): Event => ('batchId' in event ? { ...event, batchId } : event)),
      eventBuilders['step.scheduled']({ batchId, stepId: 'taste', attempt: 1, deadlineAt }),
    ];
    f.store.withTransaction((tx) => {
      for (const event of events) tx.append(event);
    });
    const blocked: AttemptEnd = {
      ending: {
        kind: 'blocked',
        blockerKind: 'findings',
        summary: 'The Taster asks for changes',
        findings: [findingAt('docs/design/recipes/tasting.md', 26)],
      },
    };
    const notices: DriverNotice[] = [];
    const opened: Opened = { lock: f.lock };
    const { driver } = await wireDriver(
      setup,
      f.shell({
        worktrees: async () =>
          fakeWorktrees({ root: join(f.dir.path, 'attempts'), commit: tipOf(1) }),
        // Only the Taster ends; every other attempt is still running when the test is done.
        runner: () => ({
          start: ({ ref }) => ({
            ended:
              ref.batchId === batchId && ref.stepId === 'taste'
                ? Promise.resolve(blocked)
                : new Promise<AttemptEnd>(() => {}),
            stop: () => {},
          }),
          progress: () => undefined,
        }),
      }),
      opened,
      { takes: () => true, say: () => {}, report: (notice) => notices.push(notice) },
    );
    const tasted = () =>
      driver.state().batches.get(batchId)?.steps.get('taste')?.attempts.get(1)?.phase ===
      'finished';
    try {
      for (let tick = 0; tick < 10 && !tasted(); tick++) {
        await driver.tick();
        await driver.applyEffects();
      }
    } finally {
      driver.close();
    }
    assert.ok(tasted(), JSON.stringify(notices));
    const routed = f.store
      .eventsAfter(0)
      .flatMap(({ event }) =>
        event.type === 'step.scheduled' && event.batchId === batchId && event.route !== undefined
          ? [`${event.stepId}#${event.attempt}`]
          : [],
      );
    assert.deepEqual(routed, ['docs#2']);
  });
});
