// The opening of the Barkeeper's session where the log or a signal gets in its way, and what its
// guide says it may run with no right. A scratch Brewery, a fake claude and a fake git: no process
// starts.

import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, it } from 'node:test';
import { FOEDRUM_DEFAULTS } from '../../src/engine/brewery-files.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import type { Event } from '../../src/schemas/events.ts';
import { append } from '../helpers/barkeeper.ts';
import { type BarkeeperSession, barkeeperSession } from '../helpers/barkeeper-session.ts';
import { barkeeperNotedEvent, eventBuilders } from '../helpers/events.ts';
import type { FakeApiIssue } from '../helpers/fake-github-api.ts';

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

  /** The journal mode `pragma` answers on the store of `barkeeper`, on a connection of its own. */
  const journalMode = ({ brewery }: BarkeeperSession, pragma = 'journal_mode'): unknown => {
    const db = new DatabaseSync(join(brewery, '.foedrum', 'index.db'), { timeout: 0 });
    try {
      return db.prepare(`PRAGMA ${pragma}`).get()?.['journal_mode'];
    } finally {
      db.close();
    }
  };

  it('opens the log for reading only: a store in another journal mode stays in it', async () => {
    const barkeeper = seeded([barkeeperNotedEvent({ text: 'a point the log holds' })]);
    // An open for writing turns it back to WAL.
    assert.equal(journalMode(barkeeper, 'journal_mode = DELETE'), 'delete');
    const { prompt } = await barkeeper.open();
    assert.match(prompt, /a point the log holds/);
    assert.equal(journalMode(barkeeper), 'delete');
  });

  it('has closed the log it read before claude runs', async () => {
    const barkeeper = seeded([ordered]);
    let mode: unknown;
    await barkeeper.open({
      // SQLite changes the journal mode only while no other connection is open.
      during: () => {
        try {
          mode = journalMode(barkeeper, 'journal_mode = DELETE');
        } catch (error) {
          mode = String(error);
        }
      },
    });
    assert.equal(mode, 'delete');
  });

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

describe("the read of GitHub as the Barkeeper's session opens", () => {
  const held = { author: 'stranger', labels: ['needs-refinement'] };

  it('prints a line before its first request', async () => {
    let before: string[] | undefined;
    const barkeeper: BarkeeperSession = seeded([ordered], {
      instead: () => {
        before ??= [...barkeeper.said];
        return undefined;
      },
    });
    await barkeeper.open();
    assert.ok(before !== undefined, 'nothing was read from GitHub');
    assert.match(before.join('\n'), /^foedrum barkeeper: \S/m);
  });

  /**
   * A session over `issues` whose read of GitHub hangs at the first request whose path ends in
   * `path`, where the deadline it asked for then passes.
   */
  const late = async (path: string, issues: FakeApiIssue[]) => {
    const limit = new AbortController();
    const asked: number[] = [];
    const barkeeper = seeded([ordered], {
      issues,
      instead: (_method, url) => {
        // With no deadline asked for, the fake answers, so the test never hangs.
        if (asked.length === 0 || !url.pathname.endsWith(path)) return undefined;
        setImmediate(() => limit.abort(new Error('the read took too long')));
        return 'hang';
      },
    });
    const { prompt } = await barkeeper.open({
      deadline: (ms) => {
        asked.push(ms);
        return limit.signal;
      },
    });
    return { asked, prompt };
  };

  it('opens the session and says the held tickets could not be read once its deadline of 60 seconds passes', async () => {
    const { asked, prompt } = await late('/issues', []);
    assert.deepEqual(asked, [60_000]);
    assert.match(prompt, /could not be read: the held tickets: /);
  });

  it("has one deadline for the whole read, which a ticket's blockers count against", async () => {
    const { asked, prompt } = await late('/issues/7/dependencies/blocked_by', [
      { ...held, number: 5, title: 'Build the store', labels: [] },
      { ...held, number: 7, title: 'Choose a queue', blockedBy: [5] },
    ]);
    assert.deepEqual(asked, [60_000]);
    assert.match(prompt, /#7 Choose a queue; /);
    assert.match(prompt, /could not be read: the blockers of acme\/brewery#7: /i);
  });

  it('ends with 130 on an interrupt during the read, and opens nothing: regression test', async () => {
    const barkeeper: BarkeeperSession = seeded([ordered], {
      instead: () => {
        setImmediate(() => barkeeper.signals.emit('SIGINT'));
        return 'hang';
      },
    });
    const result = await barkeeper.run();
    assert.equal(result.exitCode, 130, result.stderr);
    assert.equal(barkeeper.starts.length, 0);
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
