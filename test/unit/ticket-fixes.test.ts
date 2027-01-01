// What `foedrum ticket` and `milestone close` leave behind for serve, how long a print of them is
// and when they ask. Through the CLI, on a fake GitHub behind gh: no process starts.

import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, it } from 'node:test';
import type { CliResult } from '../../src/cli/run.ts';
import { commandLines } from '../../src/cli/serve-lines.ts';
import { fold } from '../../src/engine/fold.ts';
import type { Event } from '../../src/schemas/events.ts';
import { grantsOf, REASON } from '../helpers/barkeeper.ts';
import type { BarkeeperSession } from '../helpers/barkeeper-session.ts';
import { repositoryConfig } from '../helpers/brewery-config.ts';
import {
  brewing,
  inTags,
  issueOf,
  recorded,
  removeBreweries,
  seed,
  talkBrewery,
  ticket,
} from '../helpers/discussion.ts';
import { eventBuilders } from '../helpers/events.ts';
import type { FakeApiIssue } from '../helpers/fake-github-api.ts';

afterEach(removeBreweries);

const NEXT = { number: 2, title: 'Next quarter' };
const DONE = { number: 3, title: 'Done quarter' };

const made = (brewery: FakeApiIssue[], web: FakeApiIssue[] = []): BarkeeperSession =>
  talkBrewery(
    {
      issues: brewery,
      targets: { 'acme/web': web },
      milestones: { 'acme/brewery': [{ ...NEXT }, { ...DONE }], 'acme/web': [{ ...NEXT }] },
    },
    {
      repositories: {
        'acme/web': repositoryConfig({ alias: 'web', intake: { labels: ['foedrum'] } }),
      },
    },
  );

const environment = (session: BarkeeperSession) => ({
  PATH: '/made-up/bin',
  HOME: session.home,
});

const ok = (result: CliResult): CliResult => {
  assert.equal(result.exitCode, 0, result.stderr);
  return result;
};

const person = async (session: BarkeeperSession, ...argv: string[]) =>
  ok(await session.command(argv, environment(session)));

const barkeeper = (session: BarkeeperSession, ...argv: string[]) =>
  session.command(argv, { ...environment(session), FOEDRUM_SURFACE: 'barkeeper' });

const say = (session: BarkeeperSession, ...argv: string[]) =>
  barkeeper(session, ...argv, '--reason', REASON);

/** The lines serve prints for what was recorded since `from` events. */
const linesSince = (session: BarkeeperSession, from: number): string[] => {
  const events: Event[] = recorded(session);
  return commandLines(fold(events), events.slice(from));
};

describe("serve's lines for the ticket commands a person typed", () => {
  const typed = [
    { argv: ['ticket', 'size', '12', '300'], line: /^#12 sized( by \S.*)?$/ },
    {
      argv: ['ticket', 'milestone', '12', NEXT.title],
      line: /^#12 put in the milestone Next quarter( by \S.*)?$/,
    },
    { argv: ['ticket', 'rewrite', '12', 'New text.'], line: /^#12 rewritten( by \S.*)?$/ },
    {
      argv: ['milestone', 'close', DONE.title],
      line: /^milestone Done quarter closed( by \S.*)?$/,
    },
  ];

  for (const { argv, line } of typed) {
    it(`says one line for ${argv.slice(0, 2).join(' ')}`, async () => {
      const session = made([ticket(12)]);
      await person(session, 'ticket', 'read', '12');
      const from = recorded(session).length;

      await person(session, ...argv);

      const lines = linesSince(session, from);
      assert.equal(lines.length, 1, lines.join('\n'));
      assert.match(lines[0] ?? '', line);
    });
  }

  it('says nothing for a not now, which it has no line for', async () => {
    const session = made([ticket(12)]);
    const from = recorded(session).length;

    await person(session, 'not-now', '12');

    assert.equal(recorded(session).length, from + 1);
    assert.deepEqual(linesSince(session, from), []);
  });
});

/** Every part of a print, the first one and those it says there are. */
const everyPart = async (session: BarkeeperSession, ...argv: string[]): Promise<string[]> => {
  const first = ok(await barkeeper(session, ...argv)).stdout;
  const parts = Number(/\bpart 1 of (\d+)\b/.exec(first)?.[1] ?? 1);
  const printed = [first];
  for (let part = 2; part <= parts; part += 1) {
    printed.push(ok(await barkeeper(session, ...argv, '--part', String(part))).stdout);
  }
  return printed;
};

const assertFits = (printed: readonly string[]): void => {
  for (const part of printed) assert.ok(part.length < 30_000, `${part.length} characters`);
};

describe('how long a print is', () => {
  it('a part of a ticket is measured as printed, its control characters escaped', async () => {
    const body = Array.from({ length: 3_000 }, () => '\t\t\t\tcode').join('\n');
    const session = made([ticket(12, { body })]);

    const printed = await everyPart(session, 'ticket', 'read', '12');

    assertFits(printed);
    assert.equal(
      printed
        .map(inTags)
        .join('\n')
        .match(/(\\u0009){4}code/g)?.length,
      3_000,
    );
  });

  it('a long line of characters of two units is cut to the same length, none of them split', async () => {
    const session = made([ticket(12, { body: `a${'😀'.repeat(30_000)}` })]);

    const printed = await everyPart(session, 'ticket', 'read', '12');

    assertFits(printed);
    for (const part of printed) assert.doesNotMatch(part, /\p{Surrogate}/u);
    assert.equal(printed.map(inTags).join('').match(/😀/gu)?.length, 30_000);
  });

  it('a long list of a milestone comes in parts that say how many there are', async () => {
    const numbers = Array.from({ length: 200 }, (_, n) => 100 + n);
    const title = 'A long title '.repeat(15);
    const session = made(numbers.map((number) => ticket(number, { title, milestone: NEXT })));

    const printed = await everyPart(session, 'ticket', 'list', '--milestone', NEXT.title);

    assert.ok(printed.length > 1, `${printed.length} parts`);
    assertFits(printed);
    const all = printed.join('\n');
    assert.deepEqual(
      numbers.filter((number) => !new RegExp(`^#${number}, waits for`, 'm').test(all)),
      [],
    );
    const past = await barkeeper(
      session,
      ...['ticket', 'list', '--milestone', NEXT.title, '--part', String(printed.length + 1)],
    );
    assert.equal(past.exitCode, 1, past.stdout);
    assert.match(past.stderr, /has no part/);
  });
});

describe('a ticket the next poll would not order', () => {
  const recipe = { labels: ['recipe:pale'] };
  const cases = [
    {
      how: "a closed Brewery issue with a recipe's label",
      target: '12',
      brewery: [ticket(12, { ...recipe, state: 'closed' })],
      web: [],
      events: [],
    },
    {
      how: 'a Brewery issue whose batch has ended',
      target: '12',
      brewery: [ticket(12, recipe)],
      web: [],
      events: [
        ...brewing('12-1', { issue: 12 }),
        eventBuilders['batch.cancelled']({ batchId: '12-1' }),
      ],
    },
    {
      how: 'a closed issue the intake filter names',
      target: 'web#7',
      brewery: [],
      web: [ticket(7, { labels: ['foedrum'], state: 'closed' })],
      events: [],
    },
    {
      how: 'an issue the intake filter names and a batch has brewed',
      target: 'web#7',
      brewery: [],
      web: [ticket(7, { labels: ['foedrum'] })],
      events: [
        ...brewing('web-7', { issue: 7, repo: 'acme/web' }),
        eventBuilders['batch.cancelled']({ batchId: 'web-7' }),
      ],
    },
  ];

  for (const { how, target, brewery, web, events } of cases) {
    it(`is sized with the right: ${how}`, async () => {
      const session = made(brewery, web);
      seed(session, [...grantsOf(['size']), ...events]);

      ok(await say(session, 'ticket', 'size', target, '9'));
    });
  }
});

describe('what a failed read leaves', () => {
  it('a milestone refused for unread labels says the command may fail until GitHub answers', async () => {
    const session = talkBrewery(
      {
        issues: [ticket(12)],
        milestones: { 'acme/brewery': [{ ...NEXT }] },
        instead: (method, url) =>
          method === 'GET' && url.pathname.endsWith('/issues/12')
            ? { status: 502, body: { message: 'the server broke' } }
            : undefined,
      },
      {},
    );
    seed(session, grantsOf(['milestone']));

    const result = await say(session, 'ticket', 'milestone', '12', NEXT.title);

    assert.equal(result.exitCode, 1, result.stdout);
    assert.match(result.stderr, /may fail until GitHub answers/);
  });

  for (const [how, damaged] of [
    ['cut short', '{"mark":'],
    ['of another shape', '{}'],
  ] as const) {
    it(`a record of what was read that is ${how} counts as none`, async () => {
      const session = made([ticket(12)]);
      const folder = join(session.brewery, '.foedrum', 'ticket-reads', 'acme', 'brewery');
      mkdirSync(folder, { recursive: true });
      writeFileSync(join(folder, '12.json'), damaged);

      const early = await say(session, 'ticket', 'rewrite', '12', 'New text.');
      assert.equal(early.exitCode, 1, early.stdout);
      assert.match(early.stderr, /ticket read/);

      ok(await barkeeper(session, 'ticket', 'read', '12'));
      ok(await say(session, 'ticket', 'rewrite', '12', 'New text.'));
      assert.equal(issueOf(session, 'acme/brewery', 12).body, 'New text.');
    });
  }
});
