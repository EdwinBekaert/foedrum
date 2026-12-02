// The login `foedrum serve` reads from gh reaches the pull request description's `ignored by` line
// (ADR 0497), through runServe: a Taster's findings send the batch back once and then stop it, a
// person ignores the open finding as a terminal user whose computer name is not a login, and the
// pull request opens past it. serve's shell of serve.test.ts, a fake GitHub and a runner that ends
// each attempt itself; no process starts (ADR 0021).

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { runServe } from '../../src/cli/serve.ts';
import { serveSetup } from '../../src/cli/serve-config.ts';
import { createCommandLog } from '../../src/engine/command-log.ts';
import { testGuidance } from '../helpers/brewery-files.ts';
import { behave, fakeBrewerRunner } from '../helpers/fake-brewer-runner.ts';
import { brewer, config, local, serveInputs } from '../helpers/serve-brewery.ts';
import { serveFixture, t0 } from '../helpers/serve-fixture.ts';

const taster = `---
{
  "name": "taster",
  "description": "Reviews the change.",
  "version": 1,
  "inputs": [{ "name": "order", "from": "order" }],
  "output": { "doc": "taste.md", "schema": "tasting" },
  "produces": "report",
  "tools": { "allow": ["Read"] },
  "access": "read",
  "tree": "task",
  "deadline": "10m",
  "maxAttempts": 1
}
---
Review the change made for the order in {order}.
`;
const recipe = JSON.stringify({
  name: 'ale',
  type: 'brew',
  description:
    'Brews an order, tastes it once more after a round back, and opens its pull request.',
  guidance: testGuidance,
  steps: [
    { id: 'brew', brewer: 'cellarman', model: 'light', effort: 'small' },
    {
      id: 'taste',
      brewer: 'taster',
      lens: 'diff/correctness',
      model: 'light',
      effort: 'small',
      onFindings: { goto: 'brew', maxRounds: 1 },
    },
    { action: 'openPullRequest' },
  ],
  testFirst: false,
});
const findings = [
  {
    file: 'src/a.ts',
    line: 3,
    severity: 'major',
    why: 'The helper has a long name',
    introduced: true,
  },
];

describe('runServe', () => {
  const f = serveFixture();

  it("writes the login serve reads from gh in the pull request description's ignored line, not the terminal user name (ADR 0497)", async () => {
    const result = serveSetup(
      serveInputs({
        files: {
          ...serveInputs().files,
          config: config({}, {}),
          local: local({ workRoot: f.dir.path }),
          brewery: {
            recipes: [{ path: 'recipes/ale.jsonc', text: recipe }],
            brewers: [
              { path: 'brewers/cellarman.md', text: brewer },
              { path: 'brewers/taster.md', text: taster },
            ],
            lenses: [{ path: 'lenses/diff/correctness.md', text: '# Lens: correctness\n' }],
          },
        },
      }),
    );
    assert.ok(result.kind === 'ready', JSON.stringify(result));
    const log = createCommandLog({ store: f.store, recipes: result.setup.recipes });
    log.issue({ kind: 'order', batchId: '13-1', order: { issue: 13 } }, t0);
    log.issue(
      { kind: 'route', batchId: '13-1', recipe: 'ale', reason: 'label', source: 'label' },
      t0,
    );
    // Every taste asks for changes: the first sends the batch back, the second stops it.
    const runner = fakeBrewerRunner(({ ref }) =>
      ref.stepId === 'taste'
        ? behave.succeedWith({ verdict: 'changes', findings }, 'Asks for changes')
        : behave.succeed('Brewed'),
    );
    let answered = false;
    const code = await runServe(
      result.setup,
      f.shell({
        runner: () => runner,
        wait: async () => {
          f.calls.push('wait');
          const batch = log.state().batches.get('13-1');
          if (batch?.lane.kind === 'stuck' && !answered) {
            answered = true;
            const decision = log.issue(
              {
                kind: 'answer',
                batchId: '13-1',
                answers: [],
                findings: { fix: [], ignore: [1] },
                by: 'jdoe-mbp',
                via: 'terminal',
              },
              t0,
            );
            assert.equal(decision.kind, 'accepted', JSON.stringify(decision));
          }
          if (batch?.lane.kind === 'on_tap' || f.calls.length > 60) f.controller.abort();
        },
      }),
    );
    assert.equal(code, 0, f.lines.join('\n'));
    assert.equal(log.state().batches.get('13-1')?.lane.kind, 'on_tap', f.lines.join('\n'));
    const [pull] = f.api.pulls;
    assert.ok(pull !== undefined, 'a pull request is opened');
    assert.match(
      pull.body,
      /\n {2}ignored by ann: major in src\/a\.ts:3: The helper has a long name\n/,
    );
    assert.doesNotMatch(pull.body, /jdoe-mbp/);
  });
});
