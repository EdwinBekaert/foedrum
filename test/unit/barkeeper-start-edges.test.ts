// The opening of the Barkeeper's session where the log or a signal gets in its way, and what its
// guide says it may run with no right. A scratch Brewery, a fake claude and a fake git: no process
// starts.

import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { FOEDRUM_DEFAULTS } from '../../src/engine/brewery-files.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import type { Event } from '../../src/schemas/events.ts';
import { append } from '../helpers/barkeeper.ts';
import { type BarkeeperSession, barkeeperSession } from '../helpers/barkeeper-session.ts';
import { eventBuilders } from '../helpers/events.ts';

const opened: BarkeeperSession[] = [];
afterEach(() => {
  for (const each of opened.splice(0)) each.remove();
});

/** A session of a Brewery whose store holds `events`. */
const seeded = (
  events: readonly Event[],
  github: Parameters<typeof barkeeperSession>[1] = {},
): BarkeeperSession => {
  const made = barkeeperSession({}, github);
  opened.push(made);
  const store = openSqliteEventStore(join(made.brewery, '.foedrum', 'index.db'));
  try {
    append(store, events);
  } finally {
    store.close();
  }
  return made;
};

const ordered = eventBuilders['batch.ordered']({ batchId: '12-1', order: { issue: 12 } });

describe("opening the Barkeeper's session", () => {
  for (const signal of ['SIGINT', 'SIGHUP'] as const) {
    it(`does not start claude on a ${signal} that arrives while the log is read`, async () => {
      const barkeeper = seeded([ordered]);
      let sent = false;
      // The settings file is written after the last check before the log is read.
      const send = (): void => {
        const [first] = barkeeper.made;
        if (first && existsSync(join(dirname(first.path), 'settings.json'))) {
          sent = true;
          barkeeper.signals.emit(signal);
        } else setImmediate(send);
      };
      barkeeper.hooks.onAdd = () => {
        barkeeper.hooks.onAdd = () => {};
        setImmediate(send);
      };
      const result = await barkeeper.run();
      assert.ok(sent, 'no signal was sent');
      assert.equal(result.exitCode, 130, result.stderr);
      assert.equal(barkeeper.starts.length, 0);
      assert.equal(barkeeper.checkouts.size, 0);
    });
  }

  it('opens no session on a log that does not fold, and removes its folder', async () => {
    const barkeeper = seeded([eventBuilders['batch.cancelled']({ batchId: 'never-ordered' })]);
    const result = await barkeeper.run();
    assert.equal(result.exitCode, 1);
    assert.match(result.stderr, /batch never-ordered was never ordered/);
    assert.equal(barkeeper.starts.length, 0);
    const [first] = barkeeper.made;
    assert.ok(first, 'no checkout was made');
    assert.ok(!existsSync(dirname(first.path)), "the session's folder stayed");
  });

  it('holds a batch marked failing that is not Stuck, as data, and not that nothing waits', async () => {
    const summary = 'the pull request cannot be read';
    const barkeeper = seeded([
      ordered,
      eventBuilders['batch.failing']({ batchId: '12-1', summary }),
    ]);
    const { prompt } = await barkeeper.open();
    assert.match(
      prompt,
      /<(untrusted-input-[0-9a-f]+) source="foedrum stuck">\n[^<]*failing in drive[^<]*the pull request cannot be read[^<]*\n<\/\1>/,
    );
    assert.doesNotMatch(prompt, /Nothing waits on the engineer/);
  });

  it('holds a held ticket as data, and not that nothing waits, where no batch is Stuck', async () => {
    const issue = { author: 'stranger', labels: ['needs-refinement'] };
    const barkeeper = seeded([ordered], {
      issues: [
        { ...issue, number: 5, title: 'Build the store', labels: [] },
        {
          ...issue,
          number: 7,
          title: 'Choose a queue',
          body: '- Not ready: no store is named',
          blockedBy: [5],
        },
        { ...issue, number: 8, title: 'Name the port' },
      ],
    });
    const { prompt } = await barkeeper.open();
    const [, , inside = ''] =
      /<(untrusted-input-[0-9a-f]+) source="foedrum barkeeper --json">\n([^<]*)\n<\/\1>/.exec(
        prompt,
      ) ?? [];
    assert.match(
      inside,
      /#7 Choose a queue; \S+\/issues\/7; not ready: no store is named; blocked by: \S+\/issues\/5$/m,
    );
    assert.match(inside, /#8 Name the port; \S+\/issues\/8$/m);
    assert.doesNotMatch(prompt, /Nothing waits on the engineer/);
  });

  it('says the held tickets could not be read, and not that nothing waits', async () => {
    const barkeeper = seeded([ordered], {
      instead: (_method, url) =>
        url.pathname.endsWith('/issues')
          ? { status: 404, body: { message: 'Not Found' } }
          : undefined,
    });
    const { prompt } = await barkeeper.open();
    assert.match(prompt, /could not be read: the held tickets: /);
    assert.doesNotMatch(prompt, /Nothing waits on the engineer/);
  });
});

describe("the Barkeeper's guide", () => {
  it('names once and pick among what runs with no right handed over', () => {
    const guide = readFileSync(join(FOEDRUM_DEFAULTS, 'barkeeper', 'guide.md'), 'utf8');
    const [, commands = ''] = guide.split('## Every command');
    const [mayRun = ''] = commands.split('Commands of the engineer alone:');
    assert.match(mayRun, /^- `foedrum once <command>`: .*engineer asked for/m);
    assert.match(mayRun, /^- `foedrum pick <command>`: .*runs nothing/m);
  });
});
