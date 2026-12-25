// The release of a claimed batch that the answer `close` put on tap (order #1731): the
// comment on the report says what the check found in plain words per verdict, then the evidence as
// the person read it, then how to reopen; it mentions nobody, closes nothing by keyword and stays
// within its limits. The report and the Brewery issue are closed once each through the ledger, the
// claim ref last, also when serve stopped between effects, a person deleted the Brewery issue,
// reopened the report or ordered it again. Recorded events in a store, a driver and a fake GitHub,
// no network.

import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { claimEffects } from '../../src/engine/claim-effects.ts';
import { openDriver } from '../../src/engine/driver.ts';
import { effectKey } from '../../src/engine/effect-key.ts';
import type { EventStore } from '../../src/engine/event-store.ts';
import { type Batch, fold } from '../../src/engine/fold.ts';
import {
  type Claimant,
  type ClaimedBatch,
  claimEffectsDue,
} from '../../src/engine/issue-claims.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import { renderStatus } from '../../src/engine/status-comment.ts';
import type { Event } from '../../src/schemas/events.ts';
import type { InfectionVerdict } from '../../src/schemas/step-outcome.ts';
import { defaultLimits } from '../helpers/brewing.ts';
import { eventBuilders } from '../helpers/events.ts';
import { type FakeGitHub, fakeGitHub } from '../helpers/fake-github.ts';
import { fakeLock } from '../helpers/fake-lock.ts';
import { fakeRecipes } from '../helpers/fake-recipes.ts';

const repo = 'acme/web';
const alice: Claimant = { brewery: 'alice/brewery', login: 'alice' };
const now = new Date('2026-12-14T09:00:00.000Z');
const routeBy = '2026-12-14T10:00:00.000Z';
const reopenLine = 'If this is wrong, reopen the issue and say why.';
const evidence = ['order 212 built the fix and merged', 'decide.ts line 1919 refuses the input'];

/** The words the comment says per verdict: each is the start of a sentence of its own. */
const plainWords: Record<InfectionVerdict, RegExp> = {
  not_a_bug: /This does not look like a bug/,
  duplicate: /This looks like a duplicate/,
  fixed_on_main: /This looks fixed on main/,
  fixed_in_pull_request: /This looks fixed in a pull request/,
  not_reproducible: /This could not be reproduced/,
};
const verdicts = Object.keys(plainWords) as InfectionVerdict[];

describe('the comment of the release of a report closed by its verdict (order #1731)', () => {
  const due = (closed: NonNullable<ClaimedBatch['closed']>): ReturnType<typeof claimEffectsDue> =>
    claimEffectsDue(
      {
        batchId: 'web-7',
        repo,
        issue: 7,
        lane: { kind: 'on_tap', pullRequests: [] },
        order: { issue: 40 },
        intakeLabel: 'foedrum:brew',
        closed,
      },
      alice,
      () => 'open',
    );
  const bodyOf = (closed: NonNullable<ClaimedBatch['closed']>): string =>
    due(closed)
      .flatMap(({ effect }) =>
        effect.kind === 'comment' && effect.repo === repo && effect.issue === 7
          ? [effect.body]
          : [],
      )
      .join('\n');
  /** The lines of the evidence, as the comment lists them. */
  const listed = (body: string): string[] =>
    body.split('\n').filter((line) => line.startsWith('- '));

  for (const verdict of verdicts) {
    it(`says what the check found for ${verdict} in plain words, and the words of no other verdict`, () => {
      const body = bodyOf({ verdict, evidence });
      assert.match(body, plainWords[verdict]);
      for (const other of verdicts.filter((each) => each !== verdict)) {
        assert.doesNotMatch(body, plainWords[other], `${other} words in the comment of ${verdict}`);
      }
    });
  }

  it('says it first, then the evidence lines as the person read them, then how to reopen, last', () => {
    const body = bodyOf({ verdict: 'duplicate', evidence });
    const said = body.search(plainWords.duplicate);
    const [first, second] = evidence.map((line) => body.indexOf(line));
    assert.ok(said >= 0 && first !== undefined && second !== undefined, body);
    assert.ok(said < first && first < second, body);
    assert.ok(second < body.indexOf(reopenLine), body);
    assert.ok(body.endsWith(reopenLine), body);
    assert.deepEqual(
      listed(body),
      evidence.map((line) => `- ${line}`),
    );
  });

  describe('keeps what GitHub acts on out of a line of evidence', () => {
    const closing = [
      ['a closing keyword before an issue number', 'closes #5 as well', 'as well'],
      [
        'a closing keyword before an issue of another repository',
        'Fixes acme/api#7 in the log',
        'in the log',
      ],
      [
        'a closing keyword before the link of an issue',
        'resolved https://github.com/acme/api/issues/9 earlier',
        'earlier',
      ],
      ['a closing keyword before a GH number', 'fixes GH-4 again', 'again'],
    ] as const;
    for (const [what, line, rest] of closing) {
      it(`drops ${what}, and shows the rest of the line`, () => {
        const [shown] = listed(bodyOf({ verdict: 'fixed_on_main', evidence: [line] }));
        assert.ok(shown?.includes(rest), String(shown));
        assert.doesNotMatch(
          shown ?? '',
          /\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?)\W*(?:\\?#|GH-|[\w.-]+\/[\w.-]+\\?#|https?:)/i,
        );
      });
    }
  });

  it('stays under the limit of a comment with ten long lines of evidence that escaping grows fivefold', () => {
    // `&` shows as `&amp;`: 7,000 of them are 35,000 characters, so ten such lines pass the limit
    // unless each is cut to the line limit.
    const long = '&'.repeat(7_000);
    const body = bodyOf({ verdict: 'not_a_bug', evidence: Array.from({ length: 10 }, () => long) });
    assert.ok(body.length < 65_536, String(body.length));
    assert.ok(body.endsWith(reopenLine), 'the way to reopen is not cut off');
  });

  it('stays under the limit of a comment with more lines of evidence than a verdict gives', () => {
    // An event recorded with more lines than the check's schema allows: its schema holds no cap.
    const many = Array.from({ length: 100 }, (_, n) => `line ${n}: ${'&'.repeat(300)}`);
    const body = bodyOf({ verdict: 'not_a_bug', evidence: many });
    assert.ok(body.length < 65_536, String(body.length));
    assert.ok(body.includes('line 0:'), 'the first line is shown');
    assert.ok(body.endsWith(reopenLine), 'the way to reopen is not cut off');
  });

  it('shows the first ten lines of evidence an event holds and no eleventh', () => {
    const eleven = Array.from({ length: 11 }, (_, n) => `finding number ${n}`);
    const body = bodyOf({ verdict: 'not_a_bug', evidence: eleven });
    assert.deepStrictEqual(
      listed(body),
      eleven.slice(0, 10).map((line) => `- ${line}`),
    );
    assert.ok(!body.includes('finding number 10'), body);
  });

  it('leaves a blank line before the way to reopen, so it is no part of the last evidence line', () => {
    const lines = bodyOf({ verdict: 'duplicate', evidence }).split('\n');
    assert.deepStrictEqual(lines.slice(-3), [`- ${evidence[1]}`, '', reopenLine]);
  });

  it('leaves a blank line between the plain words and the evidence heading, so the heading is no part of the sentence', () => {
    const body = bodyOf({ verdict: 'duplicate', evidence });
    assert.ok(body.includes(`This looks like a duplicate.\n\nEvidence:\n- ${evidence[0]}`), body);
  });

  it('keeps a line of evidence on its own line, whatever line break the model wrote in it', () => {
    // A line feed, a carriage return, and the Unicode line and paragraph separators each end a
    // line for some reader: none may start a list item, a heading or a paragraph of its own.
    const breaks = [10, 13, 0x2028, 0x2029].map((code) => String.fromCharCode(code));
    const forged = ['first', '- forged item', '# heading', 'last'].join(breaks.join(''));
    const body = bodyOf({ verdict: 'not_a_bug', evidence: [forged, 'second line'] });
    const [, shown] = body.split('Evidence:\n');
    const block = (shown ?? '').split('\n\n')[0] ?? '';
    assert.deepStrictEqual(block.split('\n').length, 2, body);
    assert.ok(block.startsWith('- first - forged item \\# heading last'), block);
    assert.ok(block.endsWith('\n- second line'), block);
    for (const each of breaks.slice(1)) assert.ok(!body.includes(each), JSON.stringify(each));
    assert.ok(body.endsWith(`\n\n${reopenLine}`), body);
  });

  it('writes no link to the Brewery issue in the comment, which readers of the report may not see', () => {
    const body = bodyOf({ verdict: 'duplicate', evidence });
    assert.match(body, plainWords.duplicate);
    assert.doesNotMatch(body, /#40\b/);
    assert.doesNotMatch(body, /alice\/brewery#/);
    assert.doesNotMatch(body, /https?:\/\//);
    assert.doesNotMatch(body, /\]\(/);
  });

  // What stays as it is: the evidence is cleaned and cut to its limit already.

  it('shows a line of evidence cut at its limit, whole characters only: regression test', () => {
    const [shown] = listed(bodyOf({ verdict: 'not_a_bug', evidence: ['&'.repeat(300)] }));
    const text = (shown ?? '').slice(2);
    assert.ok(text.length <= 1_000, String(text.length));
    assert.ok(text.endsWith('&amp;…'), text.slice(-12));
  });

  it('shortens a full commit hash in a line of evidence, which no scan may take for a key: regression test', () => {
    const full = 'a1b2c3d4e5'.repeat(4);
    const body = bodyOf({ verdict: 'fixed_on_main', evidence: [`fixed in ${full}`] });
    assert.ok(body.includes(`fixed in ${full.slice(0, 12)}`), body);
    assert.ok(!body.includes(full), body);
  });

  it('leaves out a text that looks like a secret and mentions nobody: regression test', () => {
    const leaked = ['ghp', 'a1B2'.repeat(9)].join('_');
    const body = bodyOf({
      verdict: 'not_a_bug',
      evidence: [`the log holds ${leaked}`, 'ask @octocat or &commat;ann'],
    });
    assert.ok(!body.includes(leaked), body);
    assert.ok(body.includes('left out: a text that looks like a secret'), body);
    assert.ok(body.includes('&#64;octocat'), body);
    assert.ok(body.includes('&amp;commat;ann'), body);
    assert.doesNotMatch(body, /(^|[^A-Za-z0-9&])@[A-Za-z]/m);
  });
});

describe('the status comment of a batch closed by its verdict (order #1731, ADR 0497)', () => {
  const closedBatch: Batch = {
    id: 'web-7',
    issue: 7,
    repo,
    recipe: { name: 'report', reason: 'label', source: 'label' },
    lane: { kind: 'on_tap', pullRequests: [] },
    steps: new Map(),
    rewinds: [],
    closed: { verdict: 'not_a_bug', evidence, by: 'jdoe-mbp', via: 'terminal' },
  };

  it('says the batch closed the report, as which verdict, and who answered by their GitHub login', () => {
    const text = renderStatus(closedBatch, [], { login: 'octocat' });
    const done = text.split('\n').find((line) => line.includes('**Done**'));
    assert.match(done ?? '', /closed the report/);
    assert.match(done ?? '', /not[_\\]*a[_\\]*bug/);
    assert.match(done ?? '', /answered by octocat \(terminal\)/);
    assert.doesNotMatch(text, /jdoe-mbp/);
  });
});

describe('the release of a closed report through the driver (order #1731)', () => {
  let store: EventStore;
  let github: FakeGitHub;
  let notices: unknown[];
  const closers: (() => void)[] = [];

  beforeEach(() => {
    store = openSqliteEventStore(':memory:');
    github = fakeGitHub();
    github.setRef(
      repo,
      7,
      JSON.stringify({ brewery: alice.brewery, issue: 7, claimedAt: routeBy }),
    );
    notices = [];
  });
  afterEach(() => {
    for (const close of closers.splice(0)) close();
    store.close();
  });

  const closedOrder = (verdict: InfectionVerdict, lines: string[]): Event[] => [
    eventBuilders['batch.ordered']({ batchId: 'web-7', order: { issue: 7, repo }, routeBy }),
    eventBuilders['effect.applied']({
      key: effectKey.encode({ batchId: 'web-7', effect: 'order.issue' }),
      result: 40,
    }),
    eventBuilders['batch.resumed']({
      batchId: 'web-7',
      action: 'answer',
      closed: { verdict, evidence: lines },
    }),
    eventBuilders['batch.on_tap']({ batchId: 'web-7', pullRequests: [] }),
  ];
  const record = (...events: Event[]): void => {
    store.withTransaction((tx) => {
      for (const event of events) tx.append(event);
    });
  };
  const driver = async () => {
    const opened = await openDriver({
      store,
      runner: { start: () => assert.fail('no attempt starts'), progress: () => undefined },
      recipes: fakeRecipes({}),
      clock: () => now,
      lock: () => fakeLock('cellar'),
      takes: () => true,
      stateBranch: { flush: async () => ({ kind: 'unchanged' }) },
      limits: () => defaultLimits,
      effects: claimEffects({
        claimant: alice,
        marks: github.marks(alice.login),
        claims: github.host,
        intakeLabel: () => 'foedrum:brew',
      }),
      report: (notice) => notices.push(notice),
    });
    closers.push(() => opened.close());
    return opened;
  };
  const target = () => github.issue(repo, 7);
  const brewery = () => github.issue(alice.brewery, 40);
  const ledger = (effect: string) => store.findEffect({ batchId: 'web-7', effect });
  const stateNow = () => fold(store.eventsAfter(0).map(({ event }) => event));

  it('posts one comment on the report with the words, the evidence and the way to reopen', async () => {
    record(...closedOrder('duplicate', evidence));
    await (await driver()).tick();
    assert.equal(target().comments.length, 1);
    const body = target().comments[0]?.body ?? '';
    assert.match(body, plainWords.duplicate);
    for (const line of evidence) assert.ok(body.includes(`- ${line}`), body);
    assert.ok(body.includes(reopenLine), body);
    assert.deepStrictEqual(notices, []);
  });

  it('closes the report and the Brewery issue once each, and releases the claim ref last: regression test', async () => {
    record(...closedOrder('not_a_bug', evidence));
    const first = await driver();
    await first.tick();
    assert.equal(target().state, 'closed');
    assert.equal(brewery().state, 'closed');
    assert.deepStrictEqual(ledger('release.target'), { result: null });
    assert.deepStrictEqual(ledger('release.order'), { result: null });
    assert.equal(github.refs.has(`${repo}#7`), false);
    const calls = new Map(github.calls);
    await first.tick();
    await (await driver()).tick();
    assert.deepStrictEqual(github.calls, calls, 'a later pass asks the code host nothing more');
    assert.equal(target().comments.length, 1);
  });

  it('comments on the report before it closes anything, in the ledger order: regression test', async () => {
    record(...closedOrder('not_a_bug', evidence));
    const seen: string[] = [];
    const marks = github.marks(alice.login);
    const effects = claimEffects({
      claimant: alice,
      marks: {
        ...marks,
        comment: async (at, issue, body, signal) => {
          seen.push(`comment ${at}#${issue}`);
          return marks.comment(at, issue, body, signal);
        },
        setIssueState: async (at, issue, state, signal) => {
          seen.push(`${state} ${at}#${issue}`);
          await marks.setIssueState(at, issue, state, signal);
        },
      },
      claims: github.host,
      intakeLabel: () => 'foedrum:brew',
    });
    const keys = effects.due(stateNow(), 'web-7');
    assert.deepStrictEqual(
      keys.map(({ effect }) => effect),
      ['release.label', 'release.comment', 'release.order', 'release.target', 'release.ref'],
    );
    for (const key of keys) await effects.target.apply(effectKey.encode(key));
    assert.deepStrictEqual(seen, [
      `comment ${repo}#7`,
      `closed ${alice.brewery}#40`,
      `closed ${repo}#7`,
    ]);
    assert.equal(github.refs.has(`${repo}#7`), false);
  });

  it('closes the report once, and comments once, when serve stopped between the comment and the close: regression test', async () => {
    record(...closedOrder('not_a_bug', evidence));
    const effects = claimEffects({
      claimant: alice,
      marks: github.marks(alice.login),
      claims: github.host,
      intakeLabel: () => 'foedrum:brew',
    });
    const [label, comment] = effects.due(stateNow(), 'web-7');
    assert.ok(label !== undefined && comment !== undefined);
    // Serve applied these two and was stopped; the ledger has no record of the comment.
    await effects.target.apply(effectKey.encode(label));
    await effects.target.apply(effectKey.encode(comment));
    assert.equal(target().comments.length, 1);
    assert.equal(target().state ?? 'open', 'open');
    await (await driver()).tick();
    assert.equal(target().comments.length, 1, 'the comment is found by its mark, not posted again');
    assert.equal(target().state, 'closed');
    assert.equal(brewery().state, 'closed');
    assert.equal(github.refs.has(`${repo}#7`), false);
  });

  it('releases the claim all the same when a person deleted the Brewery issue (410): regression test', async () => {
    record(...closedOrder('not_a_bug', evidence));
    brewery().state = 'gone';
    await (await driver()).tick();
    assert.deepStrictEqual(ledger('release.order'), { result: 'gone' });
    assert.equal(target().state, 'closed');
    assert.deepStrictEqual(ledger('release.target'), { result: null });
    assert.equal(github.refs.has(`${repo}#7`), false);
    assert.deepStrictEqual(notices, []);
  });

  it('releases the claim all the same when a person deleted the report (410): regression test', async () => {
    record(...closedOrder('not_a_bug', evidence));
    target().state = 'gone';
    await (await driver()).tick();
    assert.deepStrictEqual(ledger('release.target'), { result: 'gone' });
    assert.equal(brewery().state, 'closed');
    assert.equal(github.refs.has(`${repo}#7`), false);
    assert.deepStrictEqual(notices, []);
  });

  it('does not close the report again when a person reopened it after the close: regression test', async () => {
    record(...closedOrder('not_a_bug', evidence));
    await (await driver()).tick();
    assert.equal(target().state, 'closed');
    target().state = 'open';
    await (await driver()).tick();
    assert.equal(target().state, 'open');
    assert.equal(target().comments.length, 1);
  });

  it('records the close without closing again when a person closed the report already: regression test', async () => {
    record(...closedOrder('not_a_bug', evidence));
    target().state = 'closed';
    await (await driver()).tick();
    assert.deepStrictEqual(ledger('release.target'), { result: null });
    // Only the Brewery issue was closed by the release.
    assert.equal(github.calls.get('setIssueState'), 1);
    assert.equal(brewery().state, 'closed');
  });

  it('closes nothing and holds the claim open for an order ordered again after a person reopened the report: regression test', async () => {
    record(...closedOrder('not_a_bug', evidence));
    await (await driver()).tick();
    target().state = 'open';
    record(
      eventBuilders['batch.ordered']({ batchId: 'web-7-2', order: { issue: 7, repo }, routeBy }),
    );
    await (await driver()).tick();
    // The report stays open for the new batch; the Brewery issue it kept is open again.
    assert.equal(target().state, 'open');
    assert.equal(brewery().state, 'open');
    assert.deepStrictEqual(ledger('release.target'), { result: null });
    assert.equal(
      store.findEffect({ batchId: 'web-7-2', effect: 'release.target' }),
      undefined,
      'the new batch has not released anything',
    );
    assert.deepStrictEqual(notices, []);
  });
});
