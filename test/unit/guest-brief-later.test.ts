// The brief of a later guest round: a pull request tasted again at a new head, after an
// earlier tasting of it posted its brief. The new brief gives each earlier finding's outcome, and
// the earlier brief is marked outdated. The effect runs for real over a fake code host that keeps
// the comments and which of them are hidden; no process starts and nothing reaches GitHub.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { effectMarker } from '../../src/engine/claim-effects.ts';
import type { DriverEffects } from '../../src/engine/driver.ts';
import { effectKey } from '../../src/engine/effect-key.ts';
import { fold } from '../../src/engine/fold.ts';
import { type GuestBriefHost, guestBriefEffects } from '../../src/engine/guest-brief.ts';
import { MOST_FINDINGS_LISTED } from '../../src/engine/lens-rounds.ts';
import type { MergeBriefHost } from '../../src/engine/merge-brief-post.ts';
import type { Event } from '../../src/schemas/events.ts';
import { eventBuilders } from '../helpers/events.ts';
import { fakeRecipe, fakeRecipes } from '../helpers/fake-recipes.ts';
import { listed, promptOf } from '../helpers/guest-prompt.ts';
import {
  answeredPost,
  answeredStop,
  type GuestRound,
  guestFinding,
  NEW_HEAD,
  REVIEWED_HEAD,
  stopped,
  THIRD_HEAD,
} from '../helpers/guest-rounds.ts';

// Built at run time, so no scanner takes this file for one that holds a key.
const leak = ['ghp', 'A1b2'.repeat(9)].join('_');
// What GitHub keeps of a comment: 65,536 characters.
const GITHUB_COMMENT_LIMIT = 65_536;

const recipes = fakeRecipes({
  'guest-tasting': fakeRecipe({
    steps: ['checks', 'run', 'taste'],
    checks: ['checks', 'run'],
    pullRequests: [],
  }),
});

/** The host of a guest brief that can also mark a comment outdated, as the merge brief's does. */
type Host = GuestBriefHost & Pick<MergeBriefHost, 'hidden' | 'hide'>;

const fakeHost = () => {
  const comments: { id: number; repo: string; number: number; body: string }[] = [];
  const hidden = new Set<number>();
  const gone = new Set<number>();
  /** Each call that hid a comment, by its id. */
  const hides: number[] = [];
  /** Each comment asked about, whether it is hidden or to hide it, by its id. */
  const asked: number[] = [];
  let made = 100;
  const there = (repo: string, id: number): boolean =>
    !gone.has(id) && comments.some((each) => each.id === id && each.repo === repo);
  const host: Host = {
    find: async (repo, number, end) =>
      comments.find(
        (each) =>
          !gone.has(each.id) &&
          each.repo === repo &&
          each.number === number &&
          each.body.endsWith(end),
      ),
    create: async (repo, number, body) => {
      made++;
      comments.push({ id: made, repo, number, body });
      return made;
    },
    title: async () => 'Add a --json flag',
    changedFiles: async () => [
      { path: 'src/export.ts', lines: 300 },
      { path: 'src/flags.ts', lines: 10 },
    ],
    hidden: async (repo, comment) => {
      asked.push(comment);
      if (!there(repo, comment)) return 'gone';
      return hidden.has(comment) ? 'hidden' : 'shown';
    },
    hide: async (repo, comment) => {
      asked.push(comment);
      hides.push(comment);
      if (!there(repo, comment)) return 'gone';
      hidden.add(comment);
      return 'hidden';
    },
  };
  /** The comments a reader of the pull request still sees, by their ids. */
  const shown = (): number[] =>
    comments.filter(({ id }) => !hidden.has(id) && !gone.has(id)).map(({ id }) => id);
  return { host, comments, hides, asked, gone, shown };
};

const effectsOf = (host: Host): DriverEffects => guestBriefEffects({ host, recipes });

/**
 * What a driver does with the effects of every batch until none is due: each found, else applied,
 * then recorded in the ledger. It fails when the effects never end.
 */
const driveAll = async (effects: DriverEffects, events: Event[]): Promise<void> => {
  for (let pass = 0; pass < 20; pass++) {
    const state = fold(events);
    const due = [...state.batches.keys()].flatMap((batchId) => effects.due(state, batchId));
    if (due.length === 0) return;
    for (const key of due) {
      const text = effectKey.encode(key);
      const found = await effects.target.find(text);
      const result = found === undefined ? await effects.target.apply(text) : found.result;
      events.push(eventBuilders['effect.applied']({ key: text, result }));
    }
  }
  assert.fail('the effects of the guest brief never end');
};

const first = (more: Partial<GuestRound> = {}): GuestRound => ({
  batchId: 'web-12',
  head: REVIEWED_HEAD,
  issue: 12,
  ...more,
});
const second = (more: Partial<GuestRound> = {}): GuestRound => ({
  batchId: 'web-12-2',
  head: NEW_HEAD,
  issue: 12,
  ...more,
});

/**
 * The effects of `batchId` alone, applied and recorded: what happens while every other batch's
 * post keeps failing.
 */
const driveOnly = async (
  effects: DriverEffects,
  events: Event[],
  batchId: string,
): Promise<void> => {
  for (const key of effects.due(fold(events), batchId)) {
    const text = effectKey.encode(key);
    const result = await effects.target.apply(text);
    events.push(eventBuilders['effect.applied']({ key: text, result }));
  }
};

/** The first round's brief posted, then the second round's: the host and the log after both. */
const twoRounds = async (earlier: Partial<GuestRound>, next: Partial<GuestRound>) => {
  const host = fakeHost();
  const effects = effectsOf(host.host);
  const events = answeredPost(first(earlier));
  await driveAll(effects, events);
  events.push(...answeredPost(second(next)));
  await driveAll(effects, events);
  return { host, events };
};

/** The text of the second round's brief. */
const laterBrief = async (
  earlier: Partial<GuestRound>,
  next: Partial<GuestRound>,
): Promise<string> => {
  const { host } = await twoRounds(earlier, next);
  assert.equal(host.comments.length, 2, 'the later round posted no brief of its own');
  return host.comments[1]?.body ?? '';
};

const linesWith = (body: string, text: string): string[] =>
  body.split('\n').filter((line) => line.includes(text));

const UNDOCUMENTED = 'The flag is not documented';
const GREY = 'The error text is grey';
const SLOW = 'The export reads the file twice';
const two = [guestFinding(UNDOCUMENTED), guestFinding(GREY, 'src/flags.ts', 9)];

/** That `body` gives the finding `why` the outcome `word` with `reason`, and no other outcome. */
const assertOutcome = (body: string, why: string, word: string, reason: string): void => {
  const lines = linesWith(body, why);
  assert.ok(
    lines.some((line) => new RegExp(`\\b${word}\\b`).test(line) && line.includes(reason)),
    `no line gives "${why}" as ${word} with "${reason}":\n${body}`,
  );
  for (const other of ['fixed', 'argued', 'open'].filter((each) => each !== word)) {
    assert.ok(
      !lines.some((line) => new RegExp(`\\b${other}\\b`).test(line)),
      `"${why}" is also given as ${other}:\n${body}`,
    );
  }
};

describe('the brief of a later guest round: each earlier finding’s outcome', () => {
  const judged = {
    earlier: [
      { id: 1, state: 'fixed', reason: 'The readme names the flag now' },
      { id: 2, state: 'open', reason: 'The colour is unchanged in src/flags.ts' },
    ],
  } as const;

  it('reports an earlier finding the new head fixed as fixed, with the reason', async () => {
    const body = await laterBrief({ findings: two }, judged);
    assertOutcome(body, UNDOCUMENTED, 'fixed', 'The readme names the flag now');
  });

  it('keeps an earlier finding still there at the new head open, with why', async () => {
    const body = await laterBrief({ findings: two }, judged);
    assertOutcome(body, GREY, 'open', 'The colour is unchanged in src/flags.ts');
  });

  it('reports an earlier finding its author argued well as argued, with the reason', async () => {
    const reason = 'The caller reads it once by design';
    const body = await laterBrief(
      { findings: [guestFinding(SLOW)] },
      { earlier: [{ id: 1, state: 'argued', reason }] },
    );
    assertOutcome(body, SLOW, 'argued', reason);
  });

  it('lists each earlier finding’s outcome under a heading of their own, apart from a new finding', async () => {
    const added = 'The new option has no test';
    const body = await laterBrief(
      { findings: [...two, guestFinding(SLOW, 'src/export.ts', 40)] },
      {
        findings: [guestFinding(added, 'src/export.ts', 80)],
        earlier: [
          { id: 1, state: 'fixed', reason: 'Documented' },
          { id: 2, state: 'open', reason: 'Still grey' },
          { id: 3, state: 'argued', reason: 'Once by design' },
        ],
      },
    );
    const sections = body.split('\n\n');
    const section = sections.find((each) => /^\*\*[^\n]*earlier[^\n]*\*\*/i.test(each)) ?? '';
    for (const why of [UNDOCUMENTED, GREY, SLOW]) {
      assert.equal(linesWith(section, why).length, 1, `${why}:\n${body}`);
    }
    assert.ok(!section.includes(added), section);
    assert.ok(body.includes(added), body);
  });

  it('keeps the file and line of an earlier finding listed in the later brief', async () => {
    const body = await laterBrief(
      { findings: [guestFinding(GREY, 'src/flags.ts', 9)] },
      { earlier: [{ id: 1, state: 'open', reason: 'Still grey' }] },
    );
    const lines = linesWith(body, GREY);
    assert.equal(lines.length, 1, body);
    assert.ok(lines[0]?.includes('src/flags.ts:9'), body);
  });

  it("a first round's brief has no heading for earlier findings", async () => {
    const host = fakeHost();
    await driveAll(effectsOf(host.host), answeredPost(first({ findings: two })));
    const body = host.comments[0]?.body ?? '';
    assert.ok(body.includes('**Findings**') && body.includes(GREY), body);
    assert.doesNotMatch(body, /earlier findings/i);
  });

  it('keeps an earlier finding the later Taster did not judge open', async () => {
    const body = await laterBrief(
      { findings: two },
      { earlier: [{ id: 1, state: 'fixed', reason: 'Documented' }] },
    );
    assert.ok(
      linesWith(body, GREY).some((line) => /\bopen\b/.test(line)),
      body,
    );
    assertOutcome(body, UNDOCUMENTED, 'fixed', 'Documented');
  });

  it('judges no finding by a judgement whose number names no earlier one', async () => {
    const body = await laterBrief(
      { findings: two },
      { earlier: [{ id: 9, state: 'fixed', reason: 'Nothing of this number' }] },
    );
    for (const why of [UNDOCUMENTED, GREY]) {
      const lines = linesWith(body, why);
      assert.ok(
        lines.some((line) => /\bopen\b/.test(line)),
        body,
      );
      assert.ok(!lines.some((line) => /\bfixed\b/.test(line)), body);
    }
  });

  it('keeps every earlier finding open when the later round’s Taster was skipped', async () => {
    const body = await laterBrief({ findings: two }, { skipped: true });
    for (const why of [UNDOCUMENTED, GREY]) {
      assert.ok(
        linesWith(body, why).some((line) => /\bopen\b/.test(line)),
        body,
      );
    }
  });

  it('gives in a third brief each outcome to the finding its Taster’s input numbered', async () => {
    const added = 'The new option has no test';
    const { host, events } = await twoRounds(
      { findings: two },
      {
        findings: [guestFinding(added, 'src/export.ts', 80)],
        earlier: [
          { id: 1, state: 'fixed', reason: 'Documented' },
          { id: 2, state: 'open', reason: 'Still grey' },
        ],
      },
    );
    const third = { batchId: 'web-12-3', head: THIRD_HEAD, issue: 12 };
    const { prompt } = await promptOf(events, third);
    const numberOf = (why: string): number => {
      const number = /^(\d+)\. /.exec(listed(prompt, why))?.[1];
      assert.ok(number, `the third round's input numbers no "${why}"`);
      return Number(number);
    };
    const kept = 'The colour is grey still';
    const tested = 'The option has a test now';
    events.push(
      ...answeredPost({
        ...third,
        earlier: [
          { id: numberOf(added), state: 'fixed', reason: tested },
          { id: numberOf(GREY), state: 'open', reason: kept },
        ],
      }),
    );
    await driveAll(effectsOf(host.host), events);
    assert.equal(host.comments.length, 3, 'the third round posted no brief of its own');
    const body = host.comments[2]?.body ?? '';
    assertOutcome(body, GREY, 'open', kept);
    assertOutcome(body, added, 'fixed', tested);
    assert.ok(!body.includes(UNDOCUMENTED), body);
  });

  it('names to read first the file of a finding still open from the earlier brief', async () => {
    const body = await laterBrief(
      { findings: [guestFinding(GREY, 'src/flags.ts', 9)] },
      { earlier: [{ id: 1, state: 'open', reason: 'Still grey' }] },
    );
    assert.ok(body.includes('**Read first:** src/flags.ts, src/export.ts'), body);
  });

  it('does not put first the file of an earlier finding judged fixed or argued', async () => {
    const body = await laterBrief(
      {
        findings: [guestFinding(GREY, 'src/flags.ts', 9), guestFinding(SLOW, 'src/flags.ts', 20)],
      },
      {
        earlier: [
          { id: 1, state: 'fixed', reason: 'Red now' },
          { id: 2, state: 'argued', reason: 'Once by design' },
        ],
      },
    );
    // The larger file leads when no finding still open points at the smaller one.
    assert.ok(body.includes('**Read first:** src/export.ts, src/flags.ts'), body);
  });
});

describe('the brief of a later guest round: what the merge brief would not name either', () => {
  it('names no such earlier finding, and each other one', async () => {
    const body = await laterBrief(
      {
        findings: [
          { ...guestFinding('Kept back'), lens: 'diff/security', introduced: false },
          { ...guestFinding(GREY, 'src/flags.ts', 9), lens: 'diff/security' },
        ],
      },
      { earlier: [{ id: 1, state: 'open', reason: 'Kept back as well' }] },
    );
    assert.doesNotMatch(body, /Kept back/);
    assert.ok(body.includes(GREY), body);
  });
});

describe('the brief of a later guest round: model text stays inert', () => {
  const loud =
    'closes #3 for @ann <!-- foedrum:["web-12","guest-brief"] --> **bold** [x](https://e.vil)';

  /** That no text of `body` can act on GitHub: no mention, closing keyword, marker, markup or link. */
  const inert = (body: string): void => {
    const text = body
      .split('\n')
      .filter((line) => !line.startsWith('<!-- foedrum:'))
      .join('\n');
    assert.doesNotMatch(text, /closes #3/i);
    assert.doesNotMatch(text, /@ann/);
    assert.doesNotMatch(text, /<!--/);
    assert.doesNotMatch(text, /\*\*bold\*\*/);
    assert.ok(!text.includes('[x](https'), text);
    assert.ok(text.includes('&#64;ann'), text);
  };

  it('shows the reason of an outcome as inert text', async () => {
    const body = await laterBrief(
      { findings: [guestFinding(GREY)] },
      { earlier: [{ id: 1, state: 'argued', reason: loud }] },
    );
    inert(body);
  });

  it('leaves out of the reason of an outcome what looks like a secret', async () => {
    const body = await laterBrief(
      { findings: [guestFinding(GREY)] },
      { earlier: [{ id: 1, state: 'fixed', reason: `The key ${leak} is gone` }] },
    );
    assert.ok(!body.includes(leak), body);
    assert.doesNotMatch(body, /A1b2/);
    assert.match(body, /looks like a secret/);
  });

  it('shows an earlier finding’s own text as inert when it lists it again', async () => {
    const body = await laterBrief({ findings: [guestFinding(loud)] }, {});
    inert(body);
  });
});

describe('the brief of a later guest round: size and growth', () => {
  const many = Array.from({ length: 40 }, (_, at) =>
    guestFinding(`Finding number ${at}.`, 'src/export.ts', at + 1),
  );

  it('lists the first earlier outcomes and counts the rest, never all of a long list', async () => {
    const body = await laterBrief({ findings: many }, {});
    assert.ok(body.includes('Finding number 0.'), body);
    assert.ok(!body.includes('Finding number 39.'), body);
    assert.ok(body.includes(`and ${40 - MOST_FINDINGS_LISTED} more`), body);
  });

  it('lists an earlier finding still open however many before it were fixed', async () => {
    const earlier = many.map((_, at) => ({
      id: at + 1,
      state: at === 39 ? ('open' as const) : ('fixed' as const),
      reason: 'Judged',
    }));
    const body = await laterBrief({ findings: many }, { earlier });
    assert.ok(
      linesWith(body, 'Finding number 39.').some((line) => /\bopen\b/.test(line)),
      body,
    );
  });

  it('lists an earlier finding argued however many before it were fixed', async () => {
    const earlier = many.map((_, at) => ({
      id: at + 1,
      state: at === 39 ? ('argued' as const) : ('fixed' as const),
      reason: 'Judged',
    }));
    const body = await laterBrief({ findings: many }, { earlier });
    assert.ok(
      linesWith(body, 'Finding number 39.').some((line) => /\bargued\b/.test(line)),
      body,
    );
  });

  it('lists an earlier finding still open however many before it were argued', async () => {
    const earlier = many.map((_, at) => ({
      id: at + 1,
      state: at === 39 ? ('open' as const) : ('argued' as const),
      reason: 'Judged',
    }));
    const body = await laterBrief({ findings: many }, { earlier });
    assert.ok(
      linesWith(body, 'Finding number 39.').some((line) => /\bopen\b/.test(line)),
      body,
    );
  });

  it('counts a single earlier finding past the list as one more', async () => {
    const body = await laterBrief({ findings: many.slice(0, MOST_FINDINGS_LISTED + 1) }, {});
    assert.ok(body.includes(`Finding number ${MOST_FINDINGS_LISTED - 1}.`), body);
    assert.ok(!body.includes(`Finding number ${MOST_FINDINGS_LISTED}.`), body);
    assert.match(body, /^- and 1 more$/m);
  });

  it('counts no rest when the earlier findings just fill the list', async () => {
    const body = await laterBrief({ findings: many.slice(0, MOST_FINDINGS_LISTED) }, {});
    assert.ok(body.includes(`Finding number ${MOST_FINDINGS_LISTED - 1}.`), body);
    assert.doesNotMatch(body, /^- and \d+ more$/m);
  });

  it('keeps the comment below the limit of GitHub with many long earlier findings and reasons', async () => {
    const long = 'x'.repeat(4_000);
    const findings = Array.from({ length: 200 }, (_, at) => guestFinding(`EARLIER-${at} ${long}`));
    const earlier = findings
      .slice(0, 50)
      .map((_, at) => ({ id: at + 1, state: 'open' as const, reason: 'y'.repeat(2_000) }));
    const body = await laterBrief({ findings }, { earlier });
    assert.ok(body.length <= GITHUB_COMMENT_LIMIT, `${body.length} characters`);
    assert.ok(body.includes('EARLIER-0 '), 'no earlier finding is listed');
    const marker = effectMarker(effectKey.encode({ batchId: 'web-12-2', effect: 'guest-brief' }));
    assert.ok(body.endsWith(marker), 'the marker a find reads is cut');
  });
});

describe('the effect of a later guest brief: the earlier brief', () => {
  it('posts the brief of the new head and marks the earlier one outdated, once', async () => {
    const { host, events } = await twoRounds({ findings: two }, {});
    await driveAll(effectsOf(host.host), events);
    assert.equal(host.comments.length, 2);
    assert.ok(host.comments[1]?.body.split('\n')[0]?.includes('b2b2b2b2'));
    assert.deepStrictEqual(host.hides, [101]);
    assert.deepStrictEqual(host.shown(), [102]);
  });

  it('marks it no second time after a driver killed before it recorded what it did', async () => {
    const host = fakeHost();
    const events = answeredPost(first());
    await driveAll(effectsOf(host.host), events);
    events.push(...answeredPost(second()));
    const killed = effectsOf(host.host);
    const state = fold(events);
    for (const key of [...state.batches.keys()].flatMap((id) => killed.due(state, id))) {
      await killed.target.apply(effectKey.encode(key));
    }
    await driveAll(effectsOf(host.host), events);
    assert.deepStrictEqual(host.hides, [101]);
    assert.deepStrictEqual(host.shown(), [102]);
  });

  it('marks the earlier brief when driven again after hiding it failed', async () => {
    const host = fakeHost();
    const { hide } = host.host;
    let down = true;
    host.host.hide = async (repo, comment) => {
      if (!down) return hide(repo, comment);
      down = false;
      throw new Error('GitHub is down');
    };
    const events = answeredPost(first());
    await driveAll(effectsOf(host.host), events);
    events.push(...answeredPost(second()));
    await assert.rejects(driveAll(effectsOf(host.host), events), /GitHub is down/);
    await driveAll(effectsOf(host.host), events);
    assert.equal(host.comments.length, 2);
    assert.deepStrictEqual(host.shown(), [102]);
  });

  it('looks for an earlier brief a person deleted, and still ends', async () => {
    const host = fakeHost();
    const effects = effectsOf(host.host);
    const events = answeredPost(first());
    await driveAll(effects, events);
    host.gone.add(101);
    events.push(...answeredPost(second()));
    await driveAll(effects, events);
    assert.deepStrictEqual(host.shown(), [102]);
    assert.ok(host.hides.length <= 1, `hid ${host.hides.join(', ')}`);
    assert.ok(host.asked.includes(101), 'the earlier brief was never looked for');
  });

  it('shows one brief after a third round, the newest', async () => {
    const { host, events } = await twoRounds({ findings: two }, {});
    events.push(...answeredPost({ batchId: 'web-12-3', head: THIRD_HEAD, issue: 12 }));
    await driveAll(effectsOf(host.host), events);
    assert.deepStrictEqual(host.shown(), [103]);
  });

  it('shows only the newer brief when the earlier one was still unposted as the later one went', async () => {
    const host = fakeHost();
    const effects = effectsOf(host.host);
    const events = [...answeredPost(first({ findings: two })), ...answeredPost(second())];
    await driveOnly(effects, events, 'web-12-2');
    assert.ok(host.comments[0]?.body.includes(NEW_HEAD.slice(0, 7)), 'the later brief went');
    // The host takes the earlier one again.
    await driveAll(effects, events);
    assert.deepStrictEqual(host.shown(), [101]);
  });

  it('posts an unposted brief while its later round still waits for post: regression test', async () => {
    const host = fakeHost();
    const events = [...answeredPost(first()), ...stopped(second())];
    await driveAll(effectsOf(host.host), events);
    assert.deepStrictEqual(host.shown(), [101]);
    assert.ok(host.comments[0]?.body.includes(REVIEWED_HEAD.slice(0, 7)), host.comments[0]?.body);
  });

  it('posts an unposted brief after another pull request’s later one went: regression test', async () => {
    const host = fakeHost();
    const effects = effectsOf(host.host);
    const other = { batchId: 'web-9', head: REVIEWED_HEAD, issue: 9 };
    const events = [...answeredPost(other), ...answeredPost(first())];
    await driveOnly(effects, events, 'web-12');
    await driveAll(effects, events);
    assert.deepStrictEqual(host.shown(), [101, 102]);
  });

  it('leaves the earlier brief shown while the later round waits for post: regression test', async () => {
    const host = fakeHost();
    const effects = effectsOf(host.host);
    const events = answeredPost(first());
    await driveAll(effects, events);
    events.push(...stopped(second()));
    await driveAll(effects, events);
    assert.deepStrictEqual(host.shown(), [101]);
  });

  it('leaves the earlier brief shown when the later round is answered stop: regression test', async () => {
    const host = fakeHost();
    const effects = effectsOf(host.host);
    const events = answeredPost(first());
    await driveAll(effects, events);
    events.push(...answeredStop(second()));
    await driveAll(effects, events);
    assert.deepStrictEqual(host.shown(), [101]);
  });

  it('marks no brief of another repository’s pull request of the same number: regression test', async () => {
    const host = fakeHost();
    const effects = effectsOf(host.host);
    const events = answeredPost({
      batchId: 'api-12',
      head: REVIEWED_HEAD,
      issue: 12,
      repo: 'acme/api',
    });
    await driveAll(effects, events);
    events.push(...answeredPost(first({ head: NEW_HEAD })));
    await driveAll(effects, events);
    assert.deepStrictEqual(host.shown(), [101, 102]);
  });

  it('takes nothing from the brief of another pull request in the same repository: regression test', async () => {
    const host = fakeHost();
    const effects = effectsOf(host.host);
    const events = answeredPost({ batchId: 'web-9', head: REVIEWED_HEAD, issue: 9, findings: two });
    await driveAll(effects, events);
    events.push(...answeredPost(first({ head: NEW_HEAD })));
    await driveAll(effects, events);
    assert.deepStrictEqual(host.shown(), [101, 102]);
    assert.ok(!host.comments[1]?.body.includes(UNDOCUMENTED), host.comments[1]?.body);
  });
});
