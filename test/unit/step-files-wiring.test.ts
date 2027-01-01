// What the wiring gives the record of a step's files and the merge brief that shows it: the setup an
// attempt is pinned to, and the Brewery's code host. serve's fixture through wireDriver; no process
// starts.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { wireDriver } from '../../src/cli/driver-wiring.ts';
import { type ServeSetup, serveSetup } from '../../src/cli/serve-config.ts';
import { type CommandLog, createCommandLog } from '../../src/engine/command-log.ts';
import { effectKey } from '../../src/engine/effect-key.ts';
import { pullRequestKey, pushKey } from '../../src/engine/pull-request.ts';
import { eventBuilders } from '../helpers/events.ts';
import { brewer, local, serveInputs } from '../helpers/serve-brewery.ts';
import { serveFixture, t0 } from '../helpers/serve-fixture.ts';
import { blobId, recordedFile } from '../helpers/step-files.ts';

describe('wireDriver: the record of a step’s files and what shows it', () => {
  const f = serveFixture();

  it('keeps an attempt on the settings its files were recorded from when they are reloaded before its session starts', async () => {
    const inputs = serveInputs();
    const result = serveSetup(
      serveInputs({
        files: {
          ...inputs.files,
          local: local({ workRoot: f.dir.path }),
          brewery: {
            ...inputs.files.brewery,
            brewers: [{ path: 'brewers/cellarman.md', text: `${brewer}Only after the reload.\n` }],
          },
        },
      }),
    );
    assert.ok(result.kind === 'ready', JSON.stringify(result));
    const reloaded: ServeSetup = { ...f.setup, brewers: result.setup.brewers };
    let current = f.setup;
    const { driver } = await wireDriver(
      f.setup,
      f.shell({
        // Asked while the start is recorded: after its files were read, before its session starts.
        committed: async () => {
          current = reloaded;
          return undefined;
        },
      }),
      { lock: f.lock },
      { takes: () => true, say: () => {}, report: () => {}, live: () => current },
    );

    for (let i = 0; i < 30 && f.plans.length === 0; i++) {
      await driver.tick();
      await new Promise((resolve) => setImmediate(resolve));
    }

    assert.equal(current, reloaded);
    const [started] = f.store
      .eventsAfter(0)
      .flatMap(({ event }) => (event.type === 'step.started' ? [event] : []));
    assert.equal(started?.files?.brewer.version, blobId(brewer));
    assert.ok(f.plans[0], f.lines.join('\n'));
    assert.doesNotMatch(JSON.stringify(f.plans[0]), /Only after the reload/);
  });

  it('links a project’s file on the Brewery’s code host in the merge brief it posts', async () => {
    const host = 'https://ghe.example';
    const url = `${host}/acme/web/pull/12`;
    const head = 'a'.repeat(40);
    const commit = 'c'.repeat(40);
    const log = createCommandLog({ store: f.store, recipes: f.setup.recipes });
    const accept = (command: Parameters<CommandLog['issue']>[0]): void => {
      const decision = log.issue(command, t0);
      assert.equal(decision.kind, 'accepted', JSON.stringify(decision));
    };
    const record = (event: Extract<Parameters<CommandLog['issue']>[0], { kind: 'record' }>) =>
      accept(event);
    const finish = (stepId: string): void =>
      accept({
        kind: 'finish',
        batchId: '12-1',
        stepId,
        attempt: 1,
        ending: {
          kind: 'succeeded',
          output: { status: 'done', summary: 'Done', assumptions: [] },
        },
      });
    const lens = recordedFile({
      origin: 'project',
      name: 'diff/own',
      path: '.foedrum/lenses/diff/own.md',
      commit,
      repo: 'acme/web',
    });
    record({
      kind: 'record',
      event: eventBuilders['step.started']({
        batchId: '12-1',
        stepId: 'brew',
        files: { recipe: recordedFile(), brewer: recordedFile(), lenses: [lens] },
      }),
    });
    finish('brew');
    record({
      kind: 'record',
      event: eventBuilders['step.started']({ batchId: '12-1', stepId: 'open-pull-request' }),
    });
    record({
      kind: 'record',
      event: eventBuilders['effect.applied']({
        key: effectKey.encode(pushKey('12-1', 1)),
        result: { branch: 'brew/12-1', commit: head, from: 'start' },
      }),
    });
    record({
      kind: 'record',
      event: eventBuilders['effect.applied']({
        key: effectKey.encode(pullRequestKey('12-1')),
        result: url,
      }),
    });
    finish('open-pull-request');
    record({
      kind: 'record',
      event: eventBuilders['pull_request.checks_finished']({
        batchId: '12-1',
        pullRequest: url,
        head,
        checks: [{ name: 'ci/build', kind: 'check_run', conclusion: 'success' }],
      }),
    });
    f.api.pulls.push({
      repo: 'acme/web',
      number: 12,
      author: 'ann',
      head: 'brew/12-1',
      sha: head,
      base: 'main',
      title: 'Add a --json flag',
      body: '',
      draft: false,
    });
    const { driver } = await wireDriver(
      { ...f.setup, github: { hostname: 'ghe.example' } },
      f.shell({
        // The fake host answers github.com's paths, so the other host's API is mapped onto them.
        fetch: (asked, init) =>
          f.api.fetch(
            String(asked)
              .replace(`${host}/api/v3`, 'https://api.github.com')
              .replace(`${host}/api/graphql`, 'https://api.github.com/graphql'),
            init,
          ),
      }),
      { lock: f.lock },
      { takes: () => true, say: () => {}, report: () => {} },
    );

    await driver.tick();

    const bodies = (f.api.comments.get('acme/web#12') ?? []).map(({ body }) => body);
    const link = `(<${host}/acme/web/blob/${commit}/.foedrum/lenses/diff/own.md>)`;
    assert.ok(
      bodies.some((body) => body.includes(link)),
      bodies.join('\n') || f.lines.join('\n'),
    );
  });
});
