// `foedrum ticket` and `foedrum milestone close` of the Barkeeper's main session: what each prints
// and writes, when it asks the engineer and what it refuses. Through the CLI as the session runs it,
// on a fake GitHub behind gh: no process starts.

import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import { barkeeperHook } from '../../src/brewers/barkeeper-hook.ts';
import type { CliResult } from '../../src/cli/run.ts';
import { ALL_KINDS, grantsOf, REASON } from '../helpers/barkeeper.ts';
import type { BarkeeperSession } from '../helpers/barkeeper-session.ts';
import { repositoryConfig } from '../helpers/brewery-config.ts';
import {
  brewing,
  inTags,
  issueOf,
  outsideTags,
  recorded,
  removeBreweries,
  ruled,
  seed,
  talkBrewery,
  ticket,
} from '../helpers/discussion.ts';
import { eventBuilders, recipeChosenBy } from '../helpers/events.ts';
import type { FakeApiIssue } from '../helpers/fake-github-api.ts';

afterEach(removeBreweries);

const at = '2026-10-15T12:00:00.000Z';
const MARKER = '<!-- foedrum:["9-1","plan.api.issue"] -->';
const KEYLIKE = ['ghp', 'A1'.repeat(20)].join('_');
const SIZED = 'The queue drops mail.\n\nSize: about 250 changed lines with tests.';

const THIS = { number: 1, title: 'This quarter' };
const NEXT = { number: 2, title: 'Next quarter' };
const DONE = { number: 3, title: 'Done quarter' };

interface Setup {
  /** Issues of the Brewery, acme/brewery. */
  brewery?: FakeApiIssue[];
  /** Issues of acme/web, whose intake takes the label foedrum in the milestone Next quarter. */
  web?: FakeApiIssue[];
  instead?: NonNullable<Parameters<typeof talkBrewery>[0]>['instead'];
  /** The Brewery's open-order limit. */
  openOrders?: number;
}

const made = ({ brewery = [], web = [], instead, openOrders }: Setup = {}): BarkeeperSession =>
  talkBrewery(
    {
      issues: brewery,
      targets: { 'acme/web': web },
      milestones: {
        'acme/brewery': [THIS, NEXT, DONE].map((each) => ({ ...each })),
        'acme/web': [THIS, NEXT].map((each) => ({ ...each })),
      },
      ...(instead === undefined ? {} : { instead }),
    },
    {
      ...(openOrders === undefined ? {} : { openOrders }),
      repositories: {
        'acme/web': repositoryConfig({
          alias: 'web',
          intake: { labels: ['foedrum'], milestone: NEXT.title },
        }),
        'acme/api': repositoryConfig({ alias: 'api' }),
      },
    },
  );

const ok = (result: CliResult): CliResult => {
  assert.equal(result.exitCode, 0, result.stderr);
  return result;
};

/** A refusal of a command that was read and decided, which says `saying`. */
const refused = (result: CliResult, saying: RegExp): void => {
  assert.equal(result.exitCode, 1, `${result.stdout}${result.stderr}`);
  assert.match(result.stderr, saying);
};

const environment = (session: BarkeeperSession) => ({
  PATH: '/made-up/bin',
  HOME: session.home,
});

/** Runs `foedrum <argv>` as the Barkeeper does. */
const run = (session: BarkeeperSession, ...argv: string[]) =>
  session.command(argv, { ...environment(session), FOEDRUM_SURFACE: 'barkeeper' });

/** A command that changes something, with the Barkeeper's reason. */
const say = (session: BarkeeperSession, ...argv: string[]) =>
  run(session, ...argv, '--reason', REASON);

/** What GitHub was asked to change. */
const writes = (session: BarkeeperSession): string[] =>
  session.github.requests.filter((request) =>
    /^(PATCH|POST|PUT|DELETE) (?!\/graphql)/.test(request),
  );

const inBrewery = (session: BarkeeperSession, number: number) =>
  issueOf(session, 'acme/brewery', number);
const inWeb = (session: BarkeeperSession, number: number) => issueOf(session, 'acme/web', number);

const bodyOf = (session: BarkeeperSession, number = 12): string =>
  inBrewery(session, number).body ?? '';

/** The rules that ask the engineer in the Barkeeper's session. */
const askRules = async (session: BarkeeperSession): Promise<string[]> =>
  (await session.open()).settings.permissions?.ask ?? [];

const hookRefuses = async (command: string): Promise<boolean> => {
  const { exitCode } = await barkeeperHook({
    input: async () => JSON.stringify({ tool_input: { command } }),
    wait: () => new Promise<void>(() => {}),
  });
  return exitCode === 2;
};

/** Numbered lines, each found in one place only, which together fill `count` lines of a text. */
const marks = (from: number, count: number): string[] =>
  Array.from({ length: count }, (_, n) => `mark-${from + n}-end ${'x'.repeat(80)}`);

/** A ticket #12 far longer than one print: its text and two comments of 600 lines each. */
const longTicket = (): BarkeeperSession => {
  const session = made({ brewery: [ticket(12, { body: marks(1000, 600).join('\n') })] });
  session.github.comments.set('acme/brewery#12', [
    { id: 1, author: 'carol', body: marks(2000, 600).join('\n') },
    { id: 2, author: 'dave', body: marks(3000, 600).join('\n') },
  ]);
  return session;
};

const PART = /\bpart (\d+) of (\d+)\b/i;

/** Prints the first part of #12, and how many parts it says there are. */
const firstPart = async (session: BarkeeperSession) => {
  const { stdout } = ok(await run(session, 'ticket', 'read', '12'));
  const [, part, parts] = PART.exec(stdout) ?? [];
  assert.equal(part, '1', stdout.slice(0, 500));
  return { text: stdout, parts: Number(parts) };
};

const readPart = async (session: BarkeeperSession, part: number): Promise<string> =>
  ok(await run(session, 'ticket', 'read', '12', '--part', String(part))).stdout;

describe('foedrum ticket read and list', () => {
  it('a ticket is printed with its text and comments in nonce tags, with no right', async () => {
    const session = made({
      brewery: [
        ticket(12, {
          title: 'Mail is lost',
          body: 'The queue drops mail.',
          labels: ['bug'],
          milestone: NEXT,
        }),
      ],
    });
    session.github.comments.set('acme/brewery#12', [
      { id: 1, author: 'carol', body: 'It happens on Mondays.' },
      { id: 2, author: 'dave', body: 'Only with large mail.' },
    ]);

    const { stdout } = ok(await run(session, 'ticket', 'read', '12'));

    const data = inTags(stdout);
    const own = outsideTags(stdout);
    for (const text of [
      'Mail is lost',
      'The queue drops mail.',
      'It happens on Mondays.',
      'Only with large mail.',
    ]) {
      assert.ok(data.includes(text), `not in a tag: ${text}\n${stdout}`);
      assert.ok(!own.includes(text), `outside the tags: ${text}\n${stdout}`);
    }
    assert.match(stdout, /carol[^\n]*:?\s*\n?It happens on Mondays\./);
    assert.match(stdout, /dave[^\n]*:?\s*\n?Only with large mail\./);
    assert.match(stdout, /\bbug\b/);
    assert.match(stdout, /Next quarter/);
    assert.deepEqual(writes(session), []);
  });

  it('a ticket too long for one print comes in parts that say how many there are', async () => {
    const session = longTicket();

    const { text, parts } = await firstPart(session);
    assert.ok(parts > 1, `${parts} parts`);
    const printed = [text];
    for (let part = 2; part <= parts; part += 1) {
      const next = await readPart(session, part);
      assert.match(next, new RegExp(`\\bpart ${part} of ${parts}\\b`, 'i'));
      printed.push(next);
    }

    assert.ok(!text.includes('mark-3599-end'), 'the first part holds the whole ticket');
    const all = printed.join('\n');
    const lost = [1000, 2000, 3000]
      .flatMap((from) => marks(from, 600))
      .filter((line) => !all.includes(line));
    assert.deepEqual(lost, []);
    assert.deepEqual(
      printed.filter((part) => outsideTags(part).includes('mark-')),
      [],
    );
    const past = await run(session, 'ticket', 'read', '12', '--part', String(parts + 1));
    refused(past, /part/i);
  });

  it("an issue outside the Brewery's repositories is refused by every ticket command", async () => {
    const session = made({ web: [ticket(7, { body: SIZED })] });
    seed(session, grantsOf(ALL_KINDS));
    ok(await run(session, 'ticket', 'read', 'web#7'));
    const asked = session.github.requests.length;
    const events = recorded(session).length;

    for (const argv of [
      ['ticket', 'read', 'other#7'],
      ['ticket', 'rewrite', 'other#7', 'New text.'],
      ['ticket', 'size', 'other#7', '10'],
      ['ticket', 'milestone', 'other#7', NEXT.title],
    ]) {
      const result = argv[1] === 'read' ? await run(session, ...argv) : await say(session, ...argv);
      refused(result, /\bother\b/);
      refused(await say(session, 'once', ...argv), /\bother\b/);
    }

    assert.equal(session.github.requests.length, asked);
    assert.equal(recorded(session).length, events);
  });

  it('the open issues of a milestone are listed with what each waits for', async () => {
    const session = made({
      brewery: [
        ticket(8),
        ticket(9, { state: 'closed' }),
        ticket(12, { title: 'Mail is lost', milestone: NEXT, blockedBy: [8, 9] }),
        ticket(13, { milestone: NEXT, state: 'closed' }),
        ticket(14, { milestone: THIS }),
        ticket(15, { milestone: NEXT }),
      ],
      web: [ticket(31, { title: 'Web prints twice', milestone: NEXT })],
    });

    const { stdout } = ok(await run(session, 'ticket', 'list', '--milestone', NEXT.title));

    const lineOf = (number: number) =>
      stdout.split('\n').find((line) => new RegExp(`#${number}\\b`).test(line)) ?? '';
    assert.match(lineOf(12), /#8\b/);
    assert.match(lineOf(15), /#15\b/);
    assert.doesNotMatch(lineOf(15), /#8\b/);
    assert.doesNotMatch(stdout, /#(9|13|14)\b/);
    assert.match(lineOf(31), /\bweb#31\b/);
    const own = outsideTags(stdout);
    for (const title of ['Mail is lost', 'Web prints twice']) {
      assert.ok(!own.includes(title), `outside the tags: ${title}\n${stdout}`);
    }
    assert.deepEqual(writes(session), []);
  });

  it('a list of a milestone holds every open issue past one page of GitHub', async () => {
    const numbers = Array.from({ length: 120 }, (_, n) => 100 + n);
    const session = made({
      brewery: numbers.map((number) => ticket(number, { milestone: NEXT })),
    });

    const { stdout } = ok(await run(session, 'ticket', 'list', '--milestone', NEXT.title));

    assert.deepEqual(
      numbers.filter((number) => !new RegExp(`#${number}\\b`).test(stdout)),
      [],
    );
  });
});

describe('foedrum ticket rewrite', () => {
  it('a rewrite asks the engineer whatever was handed over, and the prompt holds the whole text', async () => {
    const session = made({ brewery: [ticket(12, { body: 'Old text.' })] });
    seed(session, grantsOf(ALL_KINDS));
    const typed = "'## Why\\n\\n- [ ] one'";
    const ask = await askRules(session);

    for (const command of [
      `foedrum ticket rewrite 12 ${typed}`,
      `foedrum ticket rewrite 12 ${typed} --title 'A title'`,
      `foedrum ticket rewrite 12 ${typed} --reason 'why'`,
      `foedrum once ticket rewrite 12 ${typed}`,
    ]) {
      assert.ok(ruled(ask, command), `no ask rule for ${command}`);
      assert.ok(!(await hookRefuses(command)), `the hook refuses ${command}`);
    }
    assert.ok(!ruled(ask, 'foedrum ticket read 12'), 'a read asks');
    // Another spelling of the same command gets past no rule.
    for (const command of [
      `foedrum ticket  rewrite 12 ${typed}`,
      `foedrum ticket 'rewrite' 12 ${typed}`,
      `foedrum ticket "rewrite" 12 ${typed}`,
      `foedrum ticket --reason 'why' rewrite 12 ${typed}`,
      `foedrum ticket --title 'A title' rewrite 12 ${typed}`,
    ]) {
      assert.ok(ruled(ask, command) || (await hookRefuses(command)), `unasked: ${command}`);
    }

    ok(await run(session, 'ticket', 'read', '12'));
    ok(await say(session, 'ticket', 'rewrite', '12', '## Why\\n\\n- [ ] one'));
    assert.equal(bodyOf(session), '## Why\n\n- [ ] one');
  });

  it('a rewrite is refused when a part of the ticket was not read or changed since', async () => {
    const session = longTicket();
    const old = bodyOf(session);
    const rewrite = () => say(session, 'ticket', 'rewrite', '12', 'New text.');

    refused(await rewrite(), /ticket read/);
    const { parts } = await firstPart(session);
    refused(await rewrite(), /ticket read/);
    assert.ok(parts > 2, `no middle part in ${parts} parts`);
    await readPart(session, parts);
    refused(await rewrite(), /ticket read/);
    assert.equal(bodyOf(session), old);

    for (let part = 2; part < parts; part += 1) await readPart(session, part);
    inBrewery(session, 12).body = `${old}\nSomeone else added this.`;
    refused(await rewrite(), /ticket read/);

    await firstPart(session);
    for (let part = 2; part <= parts; part += 1) await readPart(session, part);
    ok(await rewrite());
    assert.equal(bodyOf(session), 'New text.');
  });

  it('a rewrite is refused when the ticket changed between the reads of its parts', async () => {
    const session = longTicket();
    const { parts } = await firstPart(session);
    const changed = `Someone else added this.\n${bodyOf(session)}`;
    inBrewery(session, 12).body = changed;
    for (let part = 2; part <= parts; part += 1) await readPart(session, part);

    refused(await say(session, 'ticket', 'rewrite', '12', 'New text.'), /ticket read/);
    assert.equal(bodyOf(session), changed);
  });

  it('a rewrite is refused when the title of the ticket changed since it was read', async () => {
    const session = made({ brewery: [ticket(12, { body: 'Old text.' })] });
    ok(await run(session, 'ticket', 'read', '12'));
    inBrewery(session, 12).title = 'Someone else renamed this';

    const result = await say(session, 'ticket', 'rewrite', '12', 'New text.', '--title', 'Mine');

    refused(result, /ticket read/);
    assert.equal(inBrewery(session, 12).title, 'Someone else renamed this');
    assert.equal(bodyOf(session), 'Old text.');
  });

  it('a rewrite is refused while an order of the ticket runs', async () => {
    const session = made({
      brewery: [ticket(12, { body: 'Old text.' }), ticket(8, { body: 'Old text.' })],
    });
    seed(session, brewing('12-1', { issue: 12 }));
    for (const number of ['12', '8']) ok(await run(session, 'ticket', 'read', number));

    refused(await say(session, 'ticket', 'rewrite', '12', 'New text.'), /\bruns\b/);
    refused(await say(session, 'once', 'ticket', 'rewrite', '12', 'New text.'), /\bruns\b/);
    assert.equal(bodyOf(session), 'Old text.');

    ok(await say(session, 'ticket', 'rewrite', '8', 'New text.'));
    assert.equal(bodyOf(session, 8), 'New text.');
  });

  it("a rewrite of a ticket keeps Foedrum's marker lines and a Brewery issue's first line", async () => {
    const session = made({
      brewery: [ticket(12, { body: `acme/web\nOld text.\n\n${MARKER}` })],
    });
    ok(await run(session, 'ticket', 'read', '12'));
    ok(await say(session, 'ticket', 'rewrite', '12', 'acme/api\\nNew text.', '--title', 'Queue'));

    const lines = bodyOf(session).split('\n');
    assert.equal(lines[0], 'acme/web');
    assert.ok(lines.includes('New text.'), bodyOf(session));
    assert.ok(lines.includes(MARKER), bodyOf(session));
    assert.ok(!lines.includes('Old text.'), bodyOf(session));
    assert.equal(inBrewery(session, 12).title, 'Queue');
  });

  it("a rewrite of a ticket counts as the engineer's text", async () => {
    const session = made({ brewery: [ticket(12, { body: 'Old text.' })] });
    seed(session, grantsOf(['nipper']));
    ok(await run(session, 'ticket', 'read', '12'));
    ok(await say(session, 'ticket', 'rewrite', '12', 'New text.', '--title', 'Queue'));

    ok(await say(session, 'recipe', '#12', 'nip', 'a small fix'));
  });

  it('a rewrite of a ticket makes a new mention harmless and takes no text from a file', async () => {
    const session = made({ brewery: [ticket(12, { body: 'Ask @octocat.' })] });
    ok(await run(session, 'ticket', 'read', '12'));
    const fromFile = await say(session, 'ticket', 'rewrite', '12', '--file', 'notes.md');
    assert.notEqual(fromFile.exitCode, 0, fromFile.stdout);
    assert.deepEqual(writes(session), []);

    ok(await say(session, 'ticket', 'rewrite', '12', 'Ask @octocat. Then @stranger.'));

    assert.ok(bodyOf(session).startsWith('Ask @octocat.'), bodyOf(session));
    const shown = bodyOf(session).replace(/`[^`]*`/g, '');
    assert.match(bodyOf(session), /stranger/);
    assert.doesNotMatch(shown, /@stranger/);
  });

  it('a text that looks like it holds a secret is refused', async () => {
    const session = made({ brewery: [ticket(12, { body: 'Old text.' })] });
    ok(await run(session, 'ticket', 'read', '12'));
    ok(await say(session, 'ticket', 'rewrite', '12', 'New text.'));
    const count = writes(session).length;

    for (const argv of [
      [`the key is ${KEYLIKE}`],
      ['Newer text.', '--title', `the key is ${KEYLIKE}`],
    ]) {
      const result = await say(session, 'ticket', 'rewrite', '12', ...argv);
      refused(result, /secret/i);
      assert.ok(!result.stderr.includes(KEYLIKE), result.stderr);
    }

    assert.equal(writes(session).length, count);
    assert.equal(bodyOf(session), 'New text.');
  });
});

describe('foedrum ticket size', () => {
  const sized = (body: string) => {
    const session = made({ brewery: [ticket(12, { body, labels: ['bug'] })] });
    seed(session, grantsOf(['size']));
    return session;
  };

  it('a size replaces the Size line and nothing else', async () => {
    const before = [
      'The queue drops mail.',
      '',
      'The Size: field is explained below.',
      '',
      'Size: about 250 changed lines with tests.',
      '',
      'Keep the order.',
    ];
    const session = sized(before.join('\n'));

    ok(await say(session, 'ticket', 'size', '12', '900'));

    const after = bodyOf(session).split('\n');
    assert.match(after[4] ?? '', /^Size: .*\b900\b.*\blines\b/);
    assert.doesNotMatch(after[4] ?? '', /\b250\b/);
    assert.deepEqual(after.toSpliced(4, 1), before.toSpliced(4, 1));
    assert.deepEqual(inBrewery(session, 12).labels, ['bug']);
    assert.equal(inBrewery(session, 12).title, 'Ticket 12 of the mail queue');
  });

  it('a size keeps the line ends of a ticket written with CRLF', async () => {
    const session = sized('One.\r\nSize: 250 changed lines.\r\nTwo.');

    ok(await say(session, 'ticket', 'size', '12', '900'));

    assert.match(bodyOf(session), /^One\.\r\nSize: [^\r\n]*\b900\b[^\r\n]*\r\nTwo\.$/);
  });

  it('a ticket without a Size line gets one at the end', async () => {
    const before = 'The queue drops mail.\n\nKeep the order.';
    const session = sized(before);

    ok(await say(session, 'ticket', 'size', '12', '900'));

    const body = bodyOf(session);
    assert.ok(body.startsWith(before), body);
    assert.match(body.slice(before.length), /^\n+Size: [^\n]*\b900\b[^\n]*\blines\b[^\n]*\n?$/);
  });

  it('a size that is no whole number of lines is refused', async () => {
    const session = sized(SIZED);
    ok(await say(session, 'ticket', 'size', '12', '900'));
    const body = bodyOf(session);

    for (const lines of ['12.5', 'many', '-3', '900 lines']) {
      const result = await say(session, 'ticket', 'size', '12', lines);
      assert.notEqual(result.exitCode, 0, `${lines}: ${result.stdout}`);
    }

    assert.equal(bodyOf(session), body);
  });

  it('a size is refused while an order of the ticket runs', async () => {
    const session = made({
      web: [ticket(7, { body: SIZED }), ticket(8, { body: SIZED })],
    });
    seed(session, [...grantsOf(['size']), ...brewing('web-7', { issue: 7, repo: 'acme/web' })]);

    refused(await say(session, 'ticket', 'size', 'web#7', '900'), /\bruns\b/);
    refused(await say(session, 'once', 'ticket', 'size', 'web#7', '900'), /\bruns\b/);
    assert.equal(inWeb(session, 7).body, SIZED);

    ok(await say(session, 'ticket', 'size', 'web#8', '900'));
  });
});

/** What the events a command added say, without their keys and times. */
const said = (session: BarkeeperSession, from: number): string =>
  JSON.stringify(
    recorded(session)
      .slice(from)
      .map((event) => ({ ...event, key: undefined, at: undefined })),
  );

describe('the rights of size and milestone', () => {
  it('a size and a milestone each need a right of their own and record the old and the new', async () => {
    const session = made({ brewery: [ticket(12, { body: SIZED, milestone: THIS })] });
    const size = () => say(session, 'ticket', 'size', '12', '963');
    const milestone = () => say(session, 'ticket', 'milestone', '12', NEXT.title);
    const terminal = async (...argv: string[]) =>
      ok(await session.command(argv, environment(session)));

    refused(await size(), /foedrum grant size\b/);
    refused(await milestone(), /foedrum grant milestone\b/);
    assert.deepEqual(writes(session), []);

    await terminal('grant', 'size');
    refused(await milestone(), /foedrum grant milestone\b/);
    const beforeSize = recorded(session).length;
    ok(await size());
    assert.match(said(session, beforeSize), /\b250\b/);
    assert.match(said(session, beforeSize), /\b963\b/);

    await terminal('revoke', 'size');
    await terminal('grant', 'milestone');
    refused(await say(session, 'ticket', 'size', '12', '700'), /foedrum grant size\b/);
    const beforeMilestone = recorded(session).length;
    ok(await milestone());
    assert.equal(inBrewery(session, 12).milestone?.title, NEXT.title);
    assert.match(said(session, beforeMilestone), /This quarter/);
    assert.match(said(session, beforeMilestone), /Next quarter/);

    // A right that was handed over is worth no prompt.
    const ask = await askRules(session);
    for (const command of [
      'foedrum ticket size 12 963',
      "foedrum ticket size 12 963 --reason 'why'",
      "foedrum ticket milestone 12 'Next quarter'",
      "foedrum ticket milestone 12 'Next quarter' --reason 'why'",
    ]) {
      assert.ok(!ruled(ask, command), `asks: ${command}`);
    }
  });

  /** A ticket that is ordered, and what a size and a milestone of it then do. */
  const ordered = [
    {
      how: 'its batch is stopped',
      target: 'web#7',
      setup: { web: [ticket(7, { body: SIZED })] },
      events: [
        ...brewing('web-7', { issue: 7, repo: 'acme/web' }),
        eventBuilders['batch.stuck']({
          batchId: 'web-7',
          reason: { kind: 'attempts_exhausted', stepId: 'brew', attempts: 2, lastReason: 'red' },
          options: ['retry', 'cancel'],
          at,
        }),
      ],
    },
    {
      how: 'it waits for another sub-order',
      target: '92',
      setup: {
        brewery: [
          ticket(90),
          ticket(91, { labels: ['foedrum:sub-order'] }),
          ticket(92, { body: SIZED, labels: ['foedrum:sub-order'] }),
        ],
      },
      events: [
        eventBuilders['batch.ordered']({ batchId: '90-1', order: { issue: 90 }, routeBy: at }),
        eventBuilders['order.decomposed']({
          batchId: '90-1',
          subOrders: [
            { issue: 91, repo: 'acme/web' },
            { issue: 92, repo: 'acme/web' },
          ],
          dependencies: [{ subOrder: 92, blockedBy: 91, kind: 'code' }],
        }),
      ],
    },
    {
      how: "a recipe's label orders it at the next poll",
      target: '12',
      setup: { brewery: [ticket(12, { body: SIZED, labels: ['recipe:pale'] })] },
      events: [],
    },
    {
      how: 'the intake takes it at the next poll',
      target: 'web#7',
      setup: { web: [ticket(7, { body: SIZED, labels: ['foedrum'], milestone: NEXT })] },
      events: [],
    },
  ];

  for (const { how, target, setup, events } of ordered) {
    it(`a size or a milestone of an ordered ticket asks the engineer also with the right: ${how}`, async () => {
      const session = made(setup);
      seed(session, [...grantsOf(['size', 'milestone']), ...events]);

      for (const argv of [
        ['ticket', 'size', target, '900'],
        ['ticket', 'milestone', target, THIS.title],
      ]) {
        const count = writes(session).length;
        refused(await say(session, ...argv), /foedrum once\b/);
        assert.equal(writes(session).length, count);
        ok(await say(session, 'once', ...argv));
        assert.ok(writes(session).length > count, `${argv.join(' ')} wrote nothing`);
      }
    });
  }

  it('a size and a milestone of a ticket that waits for a slot ask the engineer also with the right', async () => {
    const session = made({ brewery: [ticket(12, { body: SIZED })], openOrders: 1 });
    // #13 holds the one slot; #12 continued after a pause, with nothing of it started.
    seed(session, [
      ...grantsOf(['size', 'milestone']),
      eventBuilders['batch.ordered']({ batchId: '13-1', order: { issue: 13 }, routeBy: at }),
      eventBuilders['batch.ordered']({ batchId: '12-1', order: { issue: 12 }, routeBy: at }),
      recipeChosenBy.label({ batchId: '12-1', recipe: 'pale', reason: 'label' }),
      eventBuilders['order.paused']({ order: { issue: 12 } }),
      eventBuilders['order.continued']({ order: { issue: 12 } }),
    ]);
    const status = ok(await session.command(['status'], environment(session)));
    assert.match(status.stdout, /#12\b.*\bwaits for a slot\b/);

    refused(await say(session, 'ticket', 'size', '12', '900'), /foedrum once\b/);
    refused(await say(session, 'ticket', 'milestone', '12', THIS.title), /foedrum once\b/);
    assert.equal(bodyOf(session), SIZED);
    assert.equal(inBrewery(session, 12).milestone, undefined);

    ok(await say(session, 'once', 'ticket', 'size', '12', '900'));
    ok(await say(session, 'once', 'ticket', 'milestone', '12', THIS.title));
    assert.match(bodyOf(session), /^Size: .*\b900\b/m);
    assert.equal(inBrewery(session, 12).milestone?.title, THIS.title);
  });

  it('a milestone that would order the ticket asks the engineer and says so', async () => {
    // Who added the label counts for nothing here, though the intake would not take it from them.
    const session = made({
      web: [ticket(7, { labels: ['foedrum'], author: 'mallory' }), ticket(8)],
    });
    seed(session, grantsOf(['milestone']));
    ok(await say(session, 'ticket', 'milestone', 'web#8', NEXT.title));
    ok(await say(session, 'ticket', 'milestone', 'web#7', THIS.title));

    const result = await say(session, 'ticket', 'milestone', 'web#7', NEXT.title);

    refused(result, /would order/i);
    assert.match(result.stderr, /foedrum once\b/);
    assert.equal(inWeb(session, 7).milestone?.title, THIS.title);
    ok(await say(session, 'once', 'ticket', 'milestone', 'web#7', NEXT.title));
    assert.equal(inWeb(session, 7).milestone?.title, NEXT.title);
  });

  it('a milestone asks the engineer when the labels cannot be read', async () => {
    const session = made({
      web: [ticket(7), ticket(8)],
      instead: (method, url) =>
        method === 'GET' && /\/repos\/acme\/web\/issues\/7(\/labels|\/events)?$/i.test(url.pathname)
          ? { status: 502, body: { message: 'the server broke' } }
          : undefined,
    });
    seed(session, grantsOf(['milestone']));
    ok(await say(session, 'ticket', 'milestone', 'web#8', THIS.title));
    const count = writes(session).length;

    refused(await say(session, 'ticket', 'milestone', 'web#7', THIS.title), /foedrum once\b/);

    assert.equal(writes(session).length, count);
  });

  it('a milestone of a ticket nobody ordered is set with the right', async () => {
    const session = made({ brewery: [ticket(12, { body: 'Old text.', labels: ['bug'] })] });
    seed(session, grantsOf(['milestone']));

    ok(await say(session, 'ticket', 'milestone', '12', NEXT.title));

    assert.equal(inBrewery(session, 12).milestone?.title, NEXT.title);
    assert.equal(bodyOf(session), 'Old text.');
    assert.deepEqual(inBrewery(session, 12).labels, ['bug']);
  });

  it('a milestone the repository does not have is refused', async () => {
    const session = made({ web: [ticket(7)] });
    seed(session, grantsOf(['milestone']));
    ok(await say(session, 'ticket', 'milestone', 'web#7', THIS.title));
    const count = writes(session).length;

    // The Brewery has this milestone; acme/web does not.
    refused(await say(session, 'ticket', 'milestone', 'web#7', DONE.title), /Done quarter/);

    assert.equal(writes(session).length, count);
    assert.equal(inWeb(session, 7).milestone?.title, THIS.title);
  });
});

describe('foedrum milestone close', () => {
  it('a milestone is closed only after a yes and with no open issue', async () => {
    const session = made({
      brewery: [ticket(20, { milestone: DONE, state: 'closed' }), ticket(21, { milestone: NEXT })],
      web: [ticket(31, { milestone: THIS })],
    });
    seed(session, grantsOf(ALL_KINDS));
    const stateOf = async (title: string, repo = 'acme/brewery') => {
      const answer = await session.github.fetch(
        `https://api.github.com/repos/${repo}/milestones?state=all`,
      );
      const listed = (await answer.json()) as { title: string; state: string }[];
      return listed.find((each) => each.title === title)?.state;
    };
    /** As the Barkeeper gets it through: as typed where it may, else as the engineer's. */
    const close = async (title: string) => {
      const argv = ['milestone', 'close', title];
      const direct = await say(session, ...argv);
      return direct.exitCode === 0
        ? { result: direct, asked: false }
        : { result: await say(session, 'once', ...argv), asked: true };
    };

    refused((await close(NEXT.title)).result, /\bopen\b/i);
    assert.equal(await stateOf(NEXT.title), 'open');
    assert.deepEqual(writes(session), []);
    // The Brewery has no issue in This quarter; acme/web has an open one.
    refused((await close(THIS.title)).result, /\bopen\b/i);
    assert.equal(await stateOf(THIS.title), 'open');
    assert.equal(await stateOf(THIS.title, 'acme/web'), 'open');
    assert.deepEqual(writes(session), []);
    inWeb(session, 31).state = 'closed';
    ok((await close(THIS.title)).result);
    assert.equal(await stateOf(THIS.title), 'closed');
    assert.equal(await stateOf(THIS.title, 'acme/web'), 'closed');

    const events = recorded(session).length;
    const done = await close(DONE.title);
    ok(done.result);
    assert.equal(await stateOf(DONE.title), 'closed');
    assert.match(said(session, events), /Done quarter/);

    const ask = await askRules(session);
    const typed = `foedrum ${done.asked ? 'once ' : ''}milestone close 'Done quarter'`;
    assert.ok(ruled(ask, typed), `no ask rule for ${typed}`);
    if (done.asked) return;
    for (const command of [
      "foedrum milestone  close 'Done quarter'",
      "foedrum milestone 'close' 'Done quarter'",
      "foedrum milestone --reason 'why' close 'Done quarter'",
    ]) {
      assert.ok(ruled(ask, command) || (await hookRefuses(command)), `unasked: ${command}`);
    }
  });
});
