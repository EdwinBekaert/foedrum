// The notify command's less common cases: what no longer waits, a zone that cannot be read, what
// waits in a folded state, and the refusals. No process starts.

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { cliFromCheckout } from '../../src/cli/cli-main.ts';
import { gatherDoctorFacts } from '../../src/cli/doctor-facts.ts';
import { sendExample, waitingIn } from '../../src/cli/notify.ts';
import { runCli } from '../../src/cli/run.ts';
import { fold } from '../../src/engine/fold.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import { noDenylist } from '../helpers/canned-gh.ts';
import { storeCliContext } from '../helpers/cli-context.ts';
import { eventBuilders } from '../helpers/events.ts';
import { fakeRecipes } from '../helpers/fake-recipes.ts';
import { learnedBatch } from '../helpers/learned-batch.ts';
import { notifying, recordingRunner, waiting } from '../helpers/notify.ts';
import { endedAs } from '../helpers/pull-request-ledger.ts';
import { makeTempDir } from '../helpers/temp-dir.ts';

describe('the notify messages: what is held back', () => {
  it('drops what no longer waits, and tells it when it waits again', () => {
    const t = notifying();
    t.notifier.add(waiting(1));
    t.notifier.add(waiting(2));
    const told = t.passAfter(61, ({ key }) => key === 'key-2');
    assert.deepStrictEqual(
      told.map(({ key }) => key),
      ['key-2'],
    );
    assert.doesNotMatch(t.sent[0] ?? '', /web#1\b/);
    t.notifier.add(waiting(1));
    t.passAfter(61);
    assert.match(t.sent[1] ?? '', /web#1 waits for you/);
  });

  it('turns quiet hours off, saying so, in a time zone it cannot read', () => {
    const t = notifying({ zone: 'Etc/Unknown', quietHours: { from: '00:00', to: '23:59' } });
    t.notifier.add(waiting(1));
    t.passAfter(61);
    assert.equal(t.sent.length, 1);
    assert.match(t.lines.join('\n'), /quiet hours are off.*Etc\/Unknown/);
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

  it('tells of each open pull request a learning batch opened, and of none that ended', () => {
    const api = 'https://github.com/acme/api/pull/8';
    const own = 'https://github.com/acme/brewery/pull/4';
    const state = fold([
      ...learnedBatch('7-1', 7, [pull(1), api, own]),
      endedAs('7-1', api, 'merged', '2026-10-16T12:00:00.000Z'),
    ]);
    assert.deepStrictEqual(
      waitingIn(state, where).map(({ kind, name, url }) => ({ kind, name, url })),
      [
        { kind: 'merge', name: 'brewery#7', url: pull(1) },
        { kind: 'merge', name: 'brewery#7', url: own },
      ],
    );
  });

  it('tells of both open pull requests of one batch, one in each of two repositories', () => {
    const pulls = [pull(1), 'https://github.com/acme/api/pull/1'];
    const waits = waitingIn(
      fold([
        eventBuilders['batch.ordered'](),
        eventBuilders['batch.on_tap']({ pullRequests: pulls }),
      ]),
      where,
    );
    assert.equal(new Set(waits.map(({ key }) => key)).size, 2);
    const t = notifying();
    for (const each of waits) t.notifier.add(each);
    t.passAfter(61);
    assert.equal(t.sent.length, 1);
    for (const url of pulls) assert.ok(t.sent[0]?.includes(url), t.sent[0]);
  });

  it('keys a pull request anew once its batch brewed again', () => {
    const onTap = eventBuilders['batch.on_tap']({ pullRequests: [pull(1)] });
    const first = [
      eventBuilders['batch.ordered'](),
      eventBuilders['batch.recipe_chosen'](),
      eventBuilders['step.scheduled'](),
      eventBuilders['step.scheduled']({ stepId: 'open-pull-request' }),
      onTap,
    ];
    // The first of two steps once more, so only the attempts of an earlier step tell the two stays
    // on tap apart.
    const again = [...first, eventBuilders['step.scheduled']({ attempt: 2 }), onTap];
    const keyOf = (events: Parameters<typeof fold>[0]) =>
      waitingIn(fold(events), where)[0]?.key ?? assert.fail('nothing waits');
    assert.notEqual(keyOf(again), keyOf(first));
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

  it('refuses a missing setting through the checkout wiring, with no local.jsonc there', async () => {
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

  it('refuses a local.jsonc that does not pass, and runs nothing', async () => {
    const { sent, exec } = recordingRunner();
    const where = { cwd: '/work/brewery', platform: 'linux', exec } as const;
    const result = await sendExample('{ "notify": 5 }', where);
    assert.equal(result.exitCode, 1);
    assert.match(result.stderr, /local\.jsonc: /);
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
