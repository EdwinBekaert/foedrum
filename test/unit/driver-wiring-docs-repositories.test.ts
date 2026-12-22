// In a Brewery of several repositories a Brewery order has no repository of its own, so no test map
// says what its docs part is: its Taster's end stays as the brewer gave it. A sub-order's is read
// from its repository's map. The driver is made through the factory on serve's fixture, with a
// Brewery-kept map, fake worktrees and a fake brewer; no process starts.

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { type Opened, wireDriver } from '../../src/cli/driver-wiring.ts';
import { serveSetup } from '../../src/cli/serve-config.ts';
import type { AttemptEnd } from '../../src/engine/brewer-runner.ts';
import { createCommandLog } from '../../src/engine/command-log.ts';
import type { DriverNotice } from '../../src/engine/driver.ts';
import { stateWorktreePath } from '../../src/workspace/attempt-worktrees.ts';
import { repositoryChecks, repositoryConfig } from '../helpers/brewery-config.ts';
import { brewerText, recipeText } from '../helpers/brewery-files.ts';
import { decomposedCommand } from '../helpers/decomposed.ts';
import { docsMapOf } from '../helpers/docs-map.ts';
import { fakeWorktrees } from '../helpers/fake-worktrees.ts';
import { approved, finding } from '../helpers/lens-events.ts';
import { brewerStep } from '../helpers/recipe-steps.ts';
import { config, local, serveInputs } from '../helpers/serve-brewery.ts';
import { serveFixture, t0 } from '../helpers/serve-fixture.ts';

const WEB = 'acme/web';
const API = 'acme/api';
const onPage = finding('docs/design/recipes/tasting.md', 26);

describe('wireDriver: a Taster’s findings in a Brewery of two repositories', () => {
  const f = serveFixture();
  const batchId = '13-1';

  /** The setup of a Brewery of two repositories, each with a docs part in its map, that only tastes. */
  const twoRepositories = () => {
    const root = f.dir.path;
    const read = docsMapOf({
      pages: [{ paths: ['docs/design/**/*.md'], describes: ['src/**'] }],
    });
    assert.ok(read.kind === 'map');
    const listed = repositoryConfig({
      checks: repositoryChecks({ test: 'npm test' }),
      tools: ['Bash(npm test*)'],
      testMap: 'brewery',
    });
    const result = serveSetup(
      serveInputs({
        files: {
          ...serveInputs().files,
          config: config({ repositories: { [WEB]: listed, [API]: listed } }),
          local: local({
            workRoot: root,
            clones: { [WEB]: join(root, 'web'), [API]: join(root, 'api') },
          }),
          testMaps: [WEB, API].map((repo) => ({
            path: `test-maps/${repo}.jsonc`,
            text: JSON.stringify(read.map),
          })),
          brewery: {
            recipes: [
              {
                path: 'recipes/stout.jsonc',
                text: recipeText(
                  'stout',
                  [brewerStep('taste', 'taster', { model: 'light', effort: 'small' })],
                  { testFirst: false },
                ),
              },
            ],
            brewers: [{ path: 'brewers/taster.md', text: brewerText('taster') }],
          },
        },
      }),
    );
    assert.ok(result.kind === 'ready', JSON.stringify(result));
    return { ...result.setup, workRoot: root, stateWorktree: stateWorktreePath(root) };
  };

  /**
   * Orders batch 13-1, a sub-order of `repo` or else a Brewery order of no repository, ends its
   * Taster with `end` and returns what was recorded of that end.
   */
  const tasted = async (end: AttemptEnd, repo?: string) => {
    const setup = twoRepositories();
    f.setup = setup;
    const log = createCommandLog({ store: f.store, recipes: setup.recipes });
    const issued = (command: Parameters<typeof log.issue>[0]) =>
      assert.equal(log.issue(command, t0).kind, 'accepted', JSON.stringify(command));
    if (repo !== undefined) {
      issued({ kind: 'order', batchId: '11-1', order: { issue: 11 } });
      issued(decomposedCommand('11-1', [13], repo));
    }
    issued({
      kind: 'order',
      batchId,
      order: { issue: 13 },
      ...(repo === undefined ? {} : { parentBatchId: '11-1' }),
    });
    issued({ kind: 'route', batchId, recipe: 'stout', reason: 'label', source: 'label' });
    const notices: DriverNotice[] = [];
    const opened: Opened = { lock: f.lock };
    const { driver } = await wireDriver(
      setup,
      f.shell({
        clock: () => t0,
        worktrees: async (repository) =>
          fakeWorktrees({ root: join(f.dir.path, repository.repo, 'attempts') }),
        runner: () => ({
          start: ({ ref }) => ({
            ended:
              ref.batchId === batchId ? Promise.resolve(end) : new Promise<AttemptEnd>(() => {}),
            stop: () => {},
          }),
          progress: () => undefined,
        }),
      }),
      opened,
      { takes: () => true, say: () => {}, report: (notice) => notices.push(notice) },
    );
    const finished = () =>
      f.store
        .eventsAfter(0)
        .flatMap(({ event }) =>
          event.type === 'step.finished' && event.batchId === batchId ? [event] : [],
        );
    try {
      for (let tick = 0; tick < 10 && finished().length === 0; tick++) {
        await driver.tick();
        await driver.applyEffects();
      }
    } finally {
      driver.close();
    }
    const [first] = finished();
    assert.ok(first !== undefined, JSON.stringify(notices));
    return first;
  };

  const blocked: AttemptEnd = {
    ending: {
      kind: 'blocked',
      blockerKind: 'findings',
      summary: 'The Taster asks for changes',
      findings: [onPage],
    },
  };

  it('records the approval of a Brewery order with no repository of its own', async () => {
    const { outcome, findings } = await tasted({ ending: approved([onPage]) });
    assert.equal(outcome.kind, 'succeeded', JSON.stringify(outcome));
    assert.equal(findings, undefined);
  });

  it('records the findings a Taster blocked such an order on, naming none as about docs', async () => {
    const { outcome, findings } = await tasted(blocked);
    assert.ok(outcome.kind === 'failed', JSON.stringify(outcome));
    assert.match(outcome.reason, /^blocked \(findings\)/);
    assert.equal(findings?.ofDocs, undefined);
  });

  it('names the docs findings of a sub-order by the map of its repository', async () => {
    const { findings } = await tasted(blocked, API);
    assert.deepEqual(findings?.ofDocs, [0]);
  });
});
