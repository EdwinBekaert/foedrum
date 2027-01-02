// What a discussion does at its edges: the forms of a text it makes harmless, which tickets an order
// holds, what it refuses to open or write, and a not now GitHub cannot tell of. claude, git, GitHub
// and the signals are fakes: no process starts.

import assert from 'node:assert/strict';
import { cpSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { barkeeperHook } from '../../src/brewers/barkeeper-hook.ts';
import { logOf } from '../../src/cli/barkeeper-main.ts';
import { cliFromCheckout } from '../../src/cli/cli-main.ts';
import { type CliContext, runCli } from '../../src/cli/run.ts';
import { readTalks, ticketText, writeBinding } from '../../src/cli/talk-commands.ts';
import { effectKey } from '../../src/engine/effect-key.ts';
import { fold } from '../../src/engine/fold.ts';
import { orderEffects } from '../../src/engine/issue-claims.ts';
import { issueKey } from '../../src/engine/issue-ledger.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import { isSubOrder, notNowMark, notNows, runningBatch } from '../../src/engine/talk.ts';
import { notRewrites } from '../../src/engine/talk-rewrites.ts';
import { harmless, rewritten, targetNamed, typedText } from '../../src/engine/talk-text.ts';
import { createGitHubClient } from '../../src/github/client.ts';
import { githubOrderTitle } from '../../src/github/order-activity.ts';
import { createGitHubReads } from '../../src/github/reads.ts';
import { githubTalkDesk, type TalkDesk } from '../../src/github/talk-desk.ts';
import type { BreweryConfig } from '../../src/schemas/brewery-config.ts';
import type { BarkeeperSession } from '../helpers/barkeeper-session.ts';
import { stopRecipes } from '../helpers/barkeeper-stops.ts';
import { breweryConfig } from '../helpers/brewery-config.ts';
import { MADE_UP_GH, noDenylist } from '../helpers/canned-gh.ts';
import { storeCliContext } from '../helpers/cli-context.ts';
import {
  discussing,
  GH_LOGIN,
  issueOf,
  removeBreweries,
  ruled,
  seed,
  talkBrewery,
  ticket,
} from '../helpers/discussion.ts';
import { eventBuilders } from '../helpers/events.ts';
import { fakeFetch } from '../helpers/fake-fetch.ts';
import { ghOver } from '../helpers/fake-gh.ts';
import { cpuTimeMs } from '../helpers/load.ts';
import { makeTempDir } from '../helpers/temp-dir.ts';

afterEach(removeBreweries);

const MARKER = '<!-- foedrum:["9-1","plan.api.issue"] -->';
const BROKE = { status: 502, body: { message: 'the server broke' } };

describe('what a discussion reads of a ticket and its changes', () => {
  it('marks a ticket for a not now the same in whatever order GitHub lists its labels', () => {
    const marked = (labels: string[]) =>
      notNowMark({ title: 'T', body: 'B', labels, comments: [] });

    assert.equal(marked(['discuss first', 'bug']), marked(['bug', 'discuss first']));
  });

  it("takes another login's change at the time of an approved rewrite for no rewrite", () => {
    const at = '2026-10-15T12:00:00.000Z';
    const approved = notRewrites([{ what: 'body', by: GH_LOGIN, at }], 'body');

    assert.equal(approved({ by: 'mallory', at }), true);
    assert.equal(approved({ by: GH_LOGIN, at }), false);
  });

  it('takes a deleted ticket, which GitHub answers with 410, for one it does not have', async () => {
    const { fetch } = fakeFetch([{ status: 410, body: { message: 'This issue was deleted' } }]);
    const desk = githubTalkDesk(createGitHubClient({ exec: ghOver(fetch).exec }));

    assert.equal(await desk.issue('acme/web', 7), undefined);
  });
});

describe('the text of a discussion, form by form', () => {
  it('reads \\n as a line break and \\\\ as a backslash', () => {
    assert.equal(typedText('a\\nb\\\\nc\\t'), 'a\nb\\nc\\t');
  });

  it('makes each form GitHub acts on harmless, and leaves code and other addresses', () => {
    const made = harmless(
      '@ann see a/b#4, GH-5 and www.github.com/a/b/issues/1 at https://example.org/x#12 &copy; `@kept #1`',
    );
    assert.equal(
      made,
      'ann see a/b no. 4, GH 5 and github.com/a/b/issues/1 at https://example.org/x#12 &amp;copy; `@kept #1`',
    );
    assert.ok(!harmless(MARKER).includes('<!-- foedrum:'));
  });

  it('reads a word of 65,000 characters in linear time', () => {
    const word = 'x'.repeat(65_000);
    const t0 = cpuTimeMs();
    const made = harmless(`${word} a/b#4`, word);
    const used = cpuTimeMs() - t0;
    assert.ok(used < 1000, `used ${Math.round(used)} ms of CPU time`);
    assert.equal(made, `${word} a/b no. 4`);
  });

  it('removes what a removal makes again', () => {
    assert.equal(harmless('@@ann'), 'ann');
    // The keyword that stays stands before no reference, so it closes nothing.
    assert.equal(harmless('closes closes #3'), 'closes no. 3');
  });

  it('keeps what the text it replaces already held', () => {
    const had = 'closes #3, by @ann';
    assert.equal(harmless(had, had), had);
  });

  it('makes harmless a mention and a reference the old text held only inside code', () => {
    // GitHub acts on nothing in code, so the ticket never mentioned or linked them.
    const old = 'Run `npm i @types/node`, see `#7`.';
    assert.equal(
      rewritten(`${old} Ask @types/node about #7.`, old, old, undefined),
      `${old} Ask types/node about no. 7.`,
    );
  });

  it('takes an indented line for code only after a blank line and outside a list item', () => {
    const old = 'Run `@types/node`.';
    // Each of these is paragraph text to GitHub, so the name the ticket held in code must lose its @.
    for (const text of [
      'Ask\n    @types/node',
      'Ask\n\t@types/node',
      '- Ask\n\n    @types/node',
      '1. Ask\n\n   more\n\n    @types/node',
      '- Ask\nlazy\n\n    @types/node',
      '[^1]: a note\n\n    @types/node',
      '\\`\n    @types/node \\`',
      // An escaped backtick opens no span, and an escaped backslash escapes none.
      'x \\` @types/node \\` y',
      '\\\\`a` @types/node `b`',
    ]) {
      assert.equal(
        rewritten(text, old, old, undefined),
        text.replace('@types', 'types'),
        JSON.stringify(text),
      );
    }
    for (const text of [
      '    @types/node',
      'Ask:\n\n    @types/node',
      'Ask:\n\n\t@types/node\n    @types/node\n\n    @types/node',
      '- one\n\nAsk:\n\n    @types/node',
      // The two backticks pair with nothing, so neither of them alone does.
      '``x` @types/node `',
    ]) {
      assert.equal(rewritten(text, old, old, undefined), text, JSON.stringify(text));
    }
  });

  it('removes a closing keyword the old text held only inside code', () => {
    const old = 'See #3, and never write `closes #3`.';
    assert.equal(rewritten('closes #3', old, old, undefined), '#3');
  });

  it('removes a closing keyword the old text held only before a longer number', () => {
    const old = 'Closes #12. See #1.';
    assert.equal(rewritten('Closes #1.', old, old, undefined), '#1.');
  });

  it('names a target only by a first line that is one of the repositories', () => {
    assert.equal(targetNamed('\u{FEFF}acme/web\r\nmore', ['Acme/Web']), 'acme/web');
    assert.equal(targetNamed('evil/other', ['acme/web']), undefined);
    assert.equal(targetNamed('Which queue?\nacme/web', ['acme/web']), undefined);
  });

  it('keeps the marker lines and the target line, and adds no target line', () => {
    const old = `acme/web\nOld.\n\n${MARKER}`;
    assert.equal(rewritten('New.', old, old, ['acme/web']), `acme/web\nNew.\n\n${MARKER}`);
    assert.equal(rewritten('New.', 'Old.', 'Old.', ['acme/web']), 'New.');
    assert.equal(rewritten('acme/web\nNew.', 'Old.', 'Old.', undefined), 'acme/web\nNew.');
  });

  it('makes harmless a marker that a removal completes', () => {
    const typed = '<!-- @foedrum:["web-7","claim.comment"] -->';
    assert.equal(harmless(typed), '<!-- foedrum :["web-7","claim.comment"] -->');
    assert.ok(!rewritten(typed, 'Old.', 'Old.', undefined).includes('<!-- foedrum:'));
  });

  it('keeps a character reference only before the word the old text had it before', () => {
    const had = 'a&nbsp;b, by &#64;ann';
    assert.equal(harmless(had, had), had);
    assert.equal(harmless('&#64;stranger and a&nbsp;b', had), '&amp;no. 64;stranger and a&nbsp;b');
  });

  it('adds no target line that a dropped line or a removal makes', () => {
    const repos = ['acme/web', 'acme/api'];
    assert.equal(rewritten('acme/web\nacme/api\nText', 'Old.', 'Old.', repos), 'Text');
    assert.equal(rewritten('@acme/web\nText', 'Old.', 'Old.', repos), 'Text');
    const old = 'acme/api\nOld.';
    assert.equal(rewritten('@acme/web\nText', old, old, repos), 'acme/api\nText');
  });

  it('names the author of a comment of a deleted account', () => {
    const text = ticketText('#12', {
      title: 't',
      body: 'b',
      labels: [],
      state: 'open',
      pullRequest: false,
      comments: [{ id: 1, by: undefined, body: 'gone', updated: '' }],
    });
    assert.match(text, /by a deleted account:\ngone/);
  });

  it("lets the hook pass a single quote written as '\\'' and nothing after it", async () => {
    const answer = (command: string) =>
      barkeeperHook({
        input: async () => JSON.stringify({ tool_name: 'Bash', tool_input: { command } }),
        wait: () => new Promise<never>(() => {}),
      });
    assert.equal((await answer("foedrum talk comment 'it'\\''s done'")).exitCode, 0);
    for (const command of ["foedrum talk comment 'it'\\''s", "foedrum talk comment 'a'\\'';id"]) {
      assert.equal((await answer(command)).exitCode, 2, command);
    }
  });
});

describe('which tickets an order holds', () => {
  const at = '2026-10-15T12:00:00.000Z';
  const ordered = (batchId: string, order: { issue: number; repo?: string }) =>
    eventBuilders['batch.ordered']({ batchId, order, routeBy: at });
  const split = (batchId: string, issue: number, repo: string) =>
    eventBuilders['order.decomposed']({
      batchId,
      subOrders: [{ issue, repo }],
      dependencies: [],
    });
  const brewery = 'acme/brewery';

  it('tells a sub-order by its repository, or by its label where the numbers meet', () => {
    const state = fold([ordered('90-1', { issue: 90 }), split('90-1', 91, 'acme/web')]);
    const is = (ticket: { issue: number; repo?: string }, labels: string[] = []) =>
      isSubOrder(state, ticket, labels, brewery);
    assert.equal(is({ issue: 5 }), false);
    // A target's ticket that shares the number is none, whatever label it has.
    assert.equal(is({ issue: 91, repo: 'acme/web' }, ['foedrum:sub-order']), false);
    assert.equal(is({ issue: 91 }), false);
    assert.equal(is({ issue: 91 }, ['foedrum:sub-order']), true);
    const own = fold([ordered('90-1', { issue: 90 }), split('90-1', 91, brewery)]);
    assert.equal(isSubOrder(own, { issue: 91 }, [], brewery), true);
  });

  it("holds a claimed order's target issue while one of its sub-orders runs", () => {
    const state = fold([
      ordered('web-7', { issue: 7, repo: 'acme/web' }),
      eventBuilders['effect.applied']({
        key: effectKey.encode({ batchId: 'web-7', effect: orderEffects.open }),
        result: 90,
      }),
      split('web-7', 91, 'acme/web'),
      ordered('91-1', { issue: 91 }),
      eventBuilders['batch.cancelled']({ batchId: 'web-7' }),
    ]);
    assert.equal(runningBatch(state, { issue: 7, repo: 'acme/web' })?.id, '91-1');
    assert.equal(runningBatch(state, { issue: 90 })?.id, '91-1');
    assert.equal(runningBatch(state, { issue: 8 }), undefined);
  });

  it('takes no Brewery issue a later breakdown dropped for a sub-order', () => {
    const state = fold([
      ordered('90-1', { issue: 90 }),
      split('90-1', 91, 'acme/web'),
      split('90-1', 92, 'acme/web'),
    ]);
    assert.equal(isSubOrder(state, { issue: 91 }, ['foedrum:sub-order'], brewery), false);
  });

  it("holds a claimed order's Brewery issue while the order runs", () => {
    const claimed = ordered('web-7', { issue: 7, repo: 'acme/web' });
    // With no Brewery issue yet, no number of the Brewery's is the order's.
    assert.equal(runningBatch(fold([claimed]), { issue: 90 }), undefined);
    const opened = eventBuilders['effect.applied']({
      key: effectKey.encode({ batchId: 'web-7', effect: orderEffects.open }),
      result: 90,
    });
    assert.equal(runningBatch(fold([claimed, opened]), { issue: 90 })?.id, 'web-7');
  });

  it('leaves a rewrite approved before the order out of the title of its pull request', async () => {
    const order = { issue: 7, repo: 'acme/web' };
    const renamed = { by: GH_LOGIN, at: '2026-11-10T10:40:00Z' };
    const rewrite = eventBuilders['effect.applied']({
      key: effectKey.encode(issueKey('talk.rewrite', order, 'one')),
      result: { talk: 'rewrite', order, edits: [{ what: 'title', ...renamed }] },
    });
    const titleAfter = async (before: readonly (typeof rewrite)[]) => {
      const batch = fold([...before, ordered('web-7', order)]).batches.get('web-7');
      assert.ok(batch);
      const fake = fakeFetch([
        {
          status: 200,
          body: { number: 7, state: 'open', user: { login: 'ann' }, title: 'New', labels: [] },
        },
        {
          status: 200,
          body: [
            {
              id: 1,
              event: 'renamed',
              actor: { login: GH_LOGIN },
              rename: { from: 'Old', to: 'New' },
              created_at: renamed.at,
            },
          ],
        },
      ]);
      const reads = createGitHubReads(createGitHubClient({ exec: ghOver(fake.fetch).exec }));
      const title = githubOrderTitle(reads, brewery, {
        users: ['ann'],
        filterOf: () => ({ labels: ['foedrum'] }),
      });
      return title(batch);
    };
    assert.equal(await titleAfter([rewrite]), 'New');
    assert.equal(await titleAfter([]), 'Old');
  });
});

/** `foedrum <argv>` on a machine whose claude is where `claude` says. */
const onMachine = (
  made: BarkeeperSession,
  argv: string[],
  { claude = true, during }: { claude?: boolean; during?: (args: readonly string[]) => void } = {},
) =>
  cliFromCheckout(argv, made.brewery, {
    exec: (file, args, options) => {
      during?.(args);
      return made.exec(file, args, options);
    },
    resolve: (name) => {
      if (name === 'gh') return MADE_UP_GH;
      return name === 'claude' && !claude ? undefined : `/made-up/bin/${name}`;
    },
    denylist: noDenylist,
    user: () => 'ann',
    env: { PATH: '/made-up/bin', HOME: made.home },
    barkeeper: {
      platform: 'linux',
      home: made.home,
      tty: true,
      signals: made.signals,
      say: () => {},
      claude: async () => assert.fail('claude was started'),
      launch: async () => assert.fail('a window was opened'),
    },
  });

const refusedToOpen = async (
  made: BarkeeperSession,
  said: RegExp,
  issue = '12',
  machine: Parameters<typeof onMachine>[2] = {},
): Promise<void> => {
  const result = await onMachine(made, ['discuss', issue], machine);
  assert.notEqual(result.exitCode, 0, result.stdout);
  assert.match(result.stderr, said);
  assert.deepEqual([...made.checkouts.keys()], []);
};

describe('where foedrum discuss opens nothing', () => {
  const plain = () => talkBrewery({ issues: [ticket(12), ticket(13, { pullRequest: true })] });

  it('for a ticket that is not there, a pull request or an unknown alias', async () => {
    await refusedToOpen(plain(), /GitHub has no ticket #99/, '99');
    await refusedToOpen(plain(), /GitHub has no ticket #13/, '13');
    await refusedToOpen(plain(), /other/, 'other#1');
  });

  it('where the brewer is turned off or claude is not on the PATH', async () => {
    const off = talkBrewery(
      { issues: [ticket(12)] },
      { turnedOff: { brewers: ['barkeeper-discussion'] } },
    );
    await refusedToOpen(off, /turnedOff names the brewer barkeeper-discussion/);
    await refusedToOpen(plain(), /claude is not on the PATH/, '12', { claude: false });
  });

  it('where the work root lies inside the folder no rule could then keep it out of', async () => {
    const made = plain();
    const local = join(made.brewery, '.foedrum', 'local.jsonc');
    const written = JSON.parse(readFileSync(local, 'utf8')) as Record<string, unknown>;
    writeFileSync(
      local,
      JSON.stringify({ ...written, workRoot: join(made.brewery, '.foedrum', 'work') }),
    );
    await refusedToOpen(made, /work root may not lie inside it/);
  });

  it("where the Brewery's path holds a character a path rule reads as a pattern", async () => {
    // Windows takes no * or ? in a folder's name.
    const marks = process.platform === 'win32' ? ['[', '{'] : ['*', '?', '[', '{'];
    for (const mark of marks) {
      const made = plain();
      const brewery = join(made.root, `brewery${mark}1`);
      cpSync(made.brewery, brewery, { recursive: true });
      await refusedToOpen({ ...made, brewery }, /no rule can keep the session out/);
    }
  });

  it('where foedrum.jsonc names no Brewery', async () => {
    const made = plain();
    const file = join(made.brewery, 'foedrum.jsonc');
    const { brewery: _, ...rest } = JSON.parse(readFileSync(file, 'utf8')) as Record<
      string,
      unknown
    >;
    writeFileSync(file, JSON.stringify(rest));
    await refusedToOpen(made, /name the Brewery/);
  });

  it('once stopped, while it asks claude for its version or adds its checkouts', async () => {
    const early = plain();
    await refusedToOpen(early, /stopped before the session opened/, '12', {
      during: (args) => {
        if (args.includes('--version')) early.signals.emit('SIGINT');
      },
    });
    const late = plain();
    late.hooks.onAdd = () => late.signals.emit('SIGINT');
    await refusedToOpen(late, /stopped/);
  });
});

describe("the Brewery's own checkout of a discussion", () => {
  it('is made from the folder as it is, without a fetch that could fail', async () => {
    const made = talkBrewery({ issues: [ticket(12)] });
    // The fake git counts a fetch in the Brewery's folder as one of web, so a fetch there fails.
    made.failing.fetch.add('web');
    const start = await discussing(made, '#12');
    assert.deepEqual(
      start.checkouts.map(({ repo }) => repo),
      ['acme/brewery'],
    );
  });
});

describe('the not nows a session checks', () => {
  const record = (issue: number, mark: string, talk = 'not-now', once = 'one') =>
    eventBuilders['effect.applied']({
      key: effectKey.encode(issueKey('not-now', { issue }, `${mark}-${talk}-${once}`)),
      result: { talk, order: { issue }, mark },
    });

  it('drops the one found ended, and keeps one recorded since that read', () => {
    const state = fold([
      record(2, 'old'),
      record(1, 'gone'),
      record(2, 'new'),
      record(3, 'back'),
      record(2, 'old', 'not-now-ended'),
      record(1, 'gone', 'not-now-ended'),
      record(3, 'back', 'not-now-ended'),
      record(3, 'back', 'not-now', 'again'),
    ]);
    assert.deepEqual(
      notNows(state).map(({ order, mark }) => [order.issue, mark]),
      [
        [2, 'new'],
        [3, 'back'],
      ],
    );
  });

  it('reads their tickets ten at a time', async () => {
    let reading = 0;
    let most = 0;
    const desk = {
      ticket: async () => {
        reading += 1;
        most = Math.max(most, reading);
        await new Promise((done) => setImmediate(done));
        reading -= 1;
        return undefined;
      },
      talks: async () => [],
    } as unknown as TalkDesk;
    const state = fold(Array.from({ length: 25 }, (_, i) => record(i + 1, 'mark')));
    const config = breweryConfig({ repositories: {} }) as unknown as BreweryConfig;
    const talks = await readTalks(state, desk, config);
    assert.equal(most, 10);
    assert.equal(talks.notNow.length + talks.unchecked.length, 0);
  });

  it('is read no more once a later not-now found it ended, also when the ticket changes back', async () => {
    let reads = 0;
    const made = talkBrewery({
      issues: [ticket(12), ticket(13)],
      instead: (method, url) => {
        if (method === 'GET' && url.pathname.endsWith('/issues/12')) reads += 1;
        return undefined;
      },
    });
    assert.equal((await onMachine(made, ['not-now', '12'])).exitCode, 0);
    issueOf(made, 'acme/brewery', 12).body = 'A new question.';
    assert.equal((await onMachine(made, ['not-now', '13'])).exitCode, 0);
    assert.equal(reads, 2);
    issueOf(made, 'acme/brewery', 12).body = 'The text of ticket 12.';
    await made.open();
    assert.equal(reads, 2);
    assert.equal((await onMachine(made, ['not-now'])).stdout, '#13\n');
  });

  it('is not recorded as ended by the start of a session, which appends nothing', async () => {
    const made = talkBrewery({ issues: [ticket(12)] });
    assert.equal((await onMachine(made, ['not-now', '12'])).exitCode, 0);
    issueOf(made, 'acme/brewery', 12).body = 'A new question.';
    const logged = async () => (await logOf(made.brewery)).events.length;
    const before = await logged();
    await made.open();
    assert.equal(await logged(), before);
  });
});

// Put together here, and broken by a mention's sign, so it is a secret only once that is removed.
const HIDDEN = `ghp_@${'A1'.repeat(15)}`;

describe('what a discussion and not-now say at their edges', () => {
  it('says the line to run where there is no terminal', async () => {
    const made = talkBrewery({ issues: [ticket(12)] });
    const result = await made.run({ argv: ['discuss', '12'], tty: false });
    assert.match(result.stderr, /foedrum discuss 12/);
    assert.equal(made.starts.length, 0);
  });

  it('refuses a text that is a secret only as it would be sent', async () => {
    const made = talkBrewery({ issues: [ticket(12)] });
    await discussing(made, '#12', async (talk) => {
      for (const argv of [
        ['comment', HIDDEN],
        ['rewrite', HIDDEN],
        ['rewrite', 'New.', '--title', HIDDEN],
      ]) {
        assert.match((await talk(...argv)).stderr, /holds a secret/, argv.join(' '));
      }
    });
    assert.equal(made.github.issue('acme/brewery', 12)?.body, 'The text of ticket 12.');
    assert.equal(made.github.comments.get('acme/brewery#12'), undefined);
  });

  it('reads a ticket without a title or text, and one that foedrum.jsonc lost its Brewery of', async () => {
    const { title: _title, body: _body, ...bare } = ticket(12);
    const made = talkBrewery({ issues: [bare] });
    await discussing(made, '#12', async (talk) => {
      assert.equal((await talk('read')).exitCode, 0);
      const file = join(made.brewery, 'foedrum.jsonc');
      const { brewery: _, ...rest } = JSON.parse(readFileSync(file, 'utf8')) as Record<
        string,
        unknown
      >;
      writeFileSync(file, JSON.stringify(rest));
      assert.notEqual((await talk('read')).exitCode, 0);
    });
  });

  it('is refused by name where the program that runs the command opens no session or reaches no GitHub', async () => {
    const store = openSqliteEventStore(':memory:');
    const dir = makeTempDir('discussion-edges');
    try {
      const file = join(dir.path, 'talk.json');
      writeBinding(file, { issue: 12, mark: '', subOrder: false });
      const config = () => breweryConfig({ repositories: {} }) as unknown as BreweryConfig;
      const ran = (argv: string[], overrides: Partial<CliContext> = {}) =>
        runCli(argv, storeCliContext(store, stopRecipes, { config, ...overrides }));
      assert.match((await ran(['discuss', '12'])).stderr, /no session can open here/);
      assert.match((await ran(['not-now'])).stderr, /nothing here reaches GitHub/);
      assert.match((await ran(['talk', 'read'], { talk: file })).stderr, /reaches GitHub/);
    } finally {
      dir.remove();
      store.close();
    }
  });

  it('removes a closing keyword before what only starts like a reference', () => {
    assert.equal(harmless('fix #heading'), '#heading');
  });

  it("finds the running sub-order of an order that claimed no target's issue", () => {
    const state = fold([
      eventBuilders['batch.ordered']({ batchId: '90-1', order: { issue: 90 }, routeBy: '' }),
      eventBuilders['order.decomposed']({
        batchId: '90-1',
        subOrders: [{ issue: 91, repo: 'acme/web' }],
        dependencies: [],
      }),
      eventBuilders['batch.ordered']({ batchId: '91-1', order: { issue: 91 }, routeBy: '' }),
      eventBuilders['batch.cancelled']({ batchId: '90-1' }),
    ]);
    assert.equal(runningBatch(state, { issue: 90 })?.id, '91-1');
  });

  it('done says so where there is no label to take off', async () => {
    const made = talkBrewery({ issues: [ticket(12)] });
    await discussing(made, '#12', async (talk) => {
      assert.equal((await talk('done')).stdout, 'no label to take off #12\n');
    });
  });

  it('a rewrite refuses an empty title and one GitHub would not take', async () => {
    const made = talkBrewery({ issues: [ticket(12)] });
    await discussing(made, '#12', async (talk) => {
      // A typed line break alone is a title of nothing.
      for (const title of ['\\n', 'x'.repeat(257)]) {
        const result = await talk('rewrite', 'New.', '--title', title);
        assert.match(result.stderr, /a title takes 1 to 256 characters/);
      }
    });
    assert.equal(made.github.issue('acme/brewery', 12)?.body, 'The text of ticket 12.');
  });

  it('a command says so when the ticket has gone since the session opened', async () => {
    let gone = false;
    const made = talkBrewery({
      issues: [ticket(12)],
      instead: (method, url) =>
        gone && method === 'GET' && url.pathname.endsWith('/issues/12')
          ? { status: 404, body: { message: 'Not Found' } }
          : undefined,
    });
    await discussing(made, '#12', async (talk) => {
      gone = true;
      assert.match((await talk('read')).stderr, /GitHub has no ticket #12/);
    });
  });

  it('not-now prints that none holds, and those GitHub cannot tell of', async () => {
    let down = false;
    const made = talkBrewery({
      issues: [ticket(12), ticket(13, { pullRequest: true })],
      instead: (method, url) =>
        down && method === 'GET' && url.pathname.includes('/issues') ? BROKE : undefined,
    });
    const notNow = (...argv: string[]) => onMachine(made, ['not-now', ...argv]);
    assert.equal((await notNow()).stdout, 'no not now holds\n');
    assert.match((await notNow('13')).stderr, /GitHub has no ticket #13/);
    assert.equal((await notNow('12')).exitCode, 0);
    down = true;
    assert.match((await notNow()).stdout, /^#12 \(could not be checked on GitHub/);
  });
});
