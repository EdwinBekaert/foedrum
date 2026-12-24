// The notify command's less common cases: what no longer waits, a zone that cannot be read, what
// waits in a folded state, and the refusals. No process starts.

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { cliFromCheckout } from '../../src/cli/cli-main.ts';
import { gatherDoctorFacts } from '../../src/cli/doctor-facts.ts';
import { createNotifier, sendExample, waitingIn } from '../../src/cli/notify.ts';
import { runCli } from '../../src/cli/run.ts';
import { fold } from '../../src/engine/fold.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import type { ExecProcess } from '../../src/platform/processes.ts';
import { noDenylist } from '../helpers/canned-gh.ts';
import { storeCliContext } from '../helpers/cli-context.ts';
import { eventBuilders } from '../helpers/events.ts';
import { fakeRecipes } from '../helpers/fake-recipes.ts';
import { makeTempDir } from '../helpers/temp-dir.ts';

const recording = () => {
  const sent: string[] = [];
  const exec: ExecProcess = async (_file, _args, { stdin }) => {
    sent.push(stdin ?? '');
    return { exitCode: 0, stdout: '', stderr: '', output: '' };
  };
  return { sent, exec };
};

const thing = (key: string) => ({
  key,
  kind: 'stop' as const,
  name: `web#${key}`,
  url: `https://github.com/acme/web/issues/${key}`,
});

describe('the notify messages: what is held back', () => {
  let now = Date.parse('2026-10-17T12:00:00.000Z');
  const notifier = (more: { zone?: string; say?: (line: string) => void } = {}) => {
    const { sent, exec } = recording();
    const made = createNotifier({
      command: 'send',
      cwd: '/work/brewery',
      exec,
      clock: () => new Date(now),
      zone: 'UTC',
      say: () => {},
      ...more,
    });
    return { made, sent };
  };

  it('drops what no longer waits, and tells it when it waits again', () => {
    const { made, sent } = notifier();
    made.add(thing('1'));
    made.add(thing('2'));
    now += 61_000;
    const told = made.pass(({ key }) => key === '2');
    assert.deepStrictEqual(
      told.map(({ key }) => key),
      ['2'],
    );
    assert.doesNotMatch(sent[0] ?? '', /web#1\b/);
    made.add(thing('1'));
    now += 61_000;
    made.pass();
    assert.match(sent[1] ?? '', /web#1 waits for you/);
  });

  it('turns quiet hours off, saying so, in a time zone it cannot read', () => {
    const lines: string[] = [];
    const { sent, exec } = recording();
    const made = createNotifier({
      command: 'send',
      cwd: '/work/brewery',
      exec,
      clock: () => new Date(now),
      zone: 'Etc/Unknown',
      quietHours: { from: '00:00', to: '23:59' },
      say: (line) => lines.push(line),
    });
    made.add(thing('1'));
    now += 61_000;
    made.pass();
    assert.equal(sent.length, 1);
    assert.match(lines.join('\n'), /quiet hours are off.*Etc\/Unknown/);
  });
});

describe('what waits in a state', () => {
  const where = { brewery: 'acme/brewery', hostname: 'github.example' };
  const pull = (n: number): string => `https://github.com/acme/web/pull/${n}`;

  it('names a claimed batch with no Brewery issue yet by its target issue', () => {
    const state = fold([
      eventBuilders['batch.ordered']({ batchId: 'web-5', order: { repo: 'acme/web', issue: 5 } }),
      eventBuilders['batch.stuck']({ batchId: 'web-5' }),
    ]);
    const [waits, ...more] = waitingIn(state, where);
    assert.deepStrictEqual(more, []);
    assert.equal(waits?.name, 'web#5');
    assert.equal(waits?.url, 'https://github.example/acme/web/issues/5');
  });

  it('has nothing of a batch that is neither Stuck nor on tap', () => {
    const state = fold([eventBuilders['batch.ordered']()]);
    assert.deepStrictEqual(waitingIn(state, where), []);
  });

  it('leaves out a pull request that ended', () => {
    const state = fold([
      eventBuilders['batch.ordered'](),
      eventBuilders['batch.on_tap']({ pullRequests: [pull(1), pull(2)] }),
      eventBuilders['pull_request.ended']({ pullRequest: pull(1) }),
    ]);
    assert.deepStrictEqual(
      waitingIn(state, where).map(({ url }) => url),
      [pull(2)],
    );
  });

  it('keys a pull request anew once its batch brewed again', () => {
    const ordered = [eventBuilders['batch.ordered'](), eventBuilders['batch.recipe_chosen']()];
    const onTap = eventBuilders['batch.on_tap']({ pullRequests: [pull(1)] });
    const keyOf = (events: Parameters<typeof fold>[0]) =>
      waitingIn(fold(events), where)[0]?.key ?? assert.fail('nothing waits');
    assert.notEqual(
      keyOf([...ordered, eventBuilders['step.scheduled'](), onTap]),
      keyOf([...ordered, onTap]),
    );
  });
});

describe('foedrum notify: its refusals', () => {
  const run = async (argv: string[]) => {
    const store = openSqliteEventStore(':memory:');
    const result = await runCli(argv, storeCliContext(store, fakeRecipes({})));
    store.close();
    return result;
  };

  it('asks for --test without it', async () => {
    const result = await run(['notify']);
    assert.equal(result.exitCode, 1);
    assert.match(result.stderr, /--test/);
  });

  it('is wired with the real runner when given none, which a missing setting never reaches', async () => {
    const brewery = makeTempDir('notify-edges');
    try {
      const result = await cliFromCheckout(['notify', '--test'], brewery.path, {
        denylist: noDenylist,
      });
      assert.equal(result.exitCode, 1);
      assert.match(result.stderr, /name a command as "notify"/);
    } finally {
      brewery.remove();
    }
  });

  it('refuses where nothing can run the command', async () => {
    const result = await run(['notify', '--test']);
    assert.equal(result.exitCode, 1);
    assert.match(result.stderr, /nothing here can run the notify command/);
  });

  const test = async (local: string | undefined) => {
    const { sent, exec } = recording();
    const result = await sendExample(local, { cwd: '/work/brewery', platform: 'linux', exec });
    return { result, sent };
  };

  it('refuses a local.jsonc that does not pass, and runs nothing', async () => {
    const { result, sent } = await test('{ "notify": 5 }');
    assert.equal(result.exitCode, 1);
    assert.match(result.stderr, /local\.jsonc: /);
    assert.deepStrictEqual(sent, []);
  });

  it('asks for the setting where there is no local.jsonc', async () => {
    const { result, sent } = await test(undefined);
    assert.equal(result.exitCode, 1);
    assert.match(result.stderr, /name a command as "notify"/);
    assert.deepStrictEqual(sent, []);
  });

  it('is what doctor cannot tell of, where local.jsonc does not pass', async () => {
    const facts = await gatherDoctorFacts({
      exec: async () => assert.fail('no tool is on PATH'),
      resolve: () => undefined,
      platform: 'linux',
      kernelRelease: '6.8.0',
      node: '24.20.0',
      execPath: '/usr/bin/node',
      cwd: '/work/brewery',
      readFile: (path) =>
        path === join('/work/brewery', '.foedrum', 'local.jsonc') ? '{ "notify": 5 }' : undefined,
    });
    assert.equal(facts.notify, 'unreadable');
  });
});
