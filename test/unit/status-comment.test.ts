// The status comment of a batch of a Brewery issue: its text rendered from plain folded
// batches, and its revisions applied through the ledger by a driver, with a fake of the comments
// host. Nothing reaches GitHub.

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { settleReadings } from '../../src/checks/gravity.ts';
import { effectMarker } from '../../src/engine/claim-effects.ts';
import { type CommandLog, createCommandLog } from '../../src/engine/command-log.ts';
import { code } from '../../src/engine/comment-text.ts';
import type { Ending } from '../../src/engine/decide.ts';
import { type Driver, type DriverNotice, openDriver } from '../../src/engine/driver.ts';
import { effectKey } from '../../src/engine/effect-key.ts';
import type { EventStore } from '../../src/engine/event-store.ts';
import {
  type Attempt,
  type Batch,
  emptyState,
  fold,
  type Lane,
  type State,
  type Step,
} from '../../src/engine/fold.ts';
import type { SubOrderRow } from '../../src/engine/order-end.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import {
  labelled,
  planNextLine,
  planNextStep,
  renderStatus,
  type StatusComments,
  statusEffects,
} from '../../src/engine/status-comment.ts';
import { expiredLeaseReason, lostReason } from '../../src/engine/supervisor.ts';
import type { Event, GravityReading, MutantRecord, StuckReason } from '../../src/schemas/events.ts';
import { defaultLimits } from '../helpers/brewing.ts';
import { eventBuilders } from '../helpers/events.ts';
import { fakeLock } from '../helpers/fake-lock.ts';
import { fakeRecipe, fakeRecipes } from '../helpers/fake-recipes.ts';
import { notCovered } from '../helpers/not-covered.ts';
import {
  checksPending,
  firstHead,
  heldDraft,
  openedOnTap,
  readyOnTap,
} from '../helpers/open-pull-request.ts';

const at = '2026-10-18T09:00:00.000Z';
// Built at run time, so no scanner takes this file for one that holds a token.
const token = ['ghp', 'A1b2'.repeat(9)].join('_');
/** `text` as a regular expression that matches it literally. */
const escaped = (text: string): string => text.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&');
/** The line left in place of a text of `stepId` that looks like a secret, as shown and as a pattern. */
const leftOut = (stepId: string) =>
  `\\[left out: a text of step ${stepId} that looks like a secret\\]`;
const noToken = (text: string) => assert.doesNotMatch(text, /ghp|A1b2/);
const pr = 'https://github.com/alice/web/pull/12';

const done = (attempt: number, assumptions: string[] = []): Attempt => ({
  phase: 'finished',
  finishedAt: '2026-10-15T12:00:00.000Z',
  startedAt: '2026-10-15T12:00:00.000Z',
  attempt,
  deadlineAt: at,
  outcome: { kind: 'succeeded', output: { status: 'done', summary: 'Done', assumptions } },
});
const failed = (attempt: number, reason: string): Attempt => ({
  phase: 'finished',
  finishedAt: '2026-10-15T12:00:00.000Z',
  startedAt: '2026-10-15T12:00:00.000Z',
  attempt,
  deadlineAt: at,
  outcome: { kind: 'failed', retryable: true, reason },
});
const running = (attempt: number): Attempt => ({
  phase: 'started',
  startedAt: '2026-10-15T12:00:00.000Z',
  attempt,
  deadlineAt: at,
});
const step = (id: string, ...attempts: Attempt[]): [string, Step] => [
  id,
  { id, attempts: new Map(attempts.map((each) => [each.attempt, each])), inputs: [] },
];
const batch = (fields: Partial<Batch> = {}): Batch => ({
  id: '7-1',
  issue: 7,
  recipe: { name: 'nip', reason: 'label', source: 'label' },
  lane: { kind: 'brewing' },
  steps: new Map(),
  rewinds: [],
  ...fields,
}); /** An Ordered batch, which no recipe brews yet. */
const ordered = (): Batch => {
  const { recipe: _, ...rest } = batch({ lane: { kind: 'ordered', routeBy: at } });
  return rest;
};
const stuck = (reason: StuckReason, remindAt = at): Lane => ({
  kind: 'stuck',
  reason,
  options: ['retry', 'cancel'],
  remindAt,
});
const steps = ['plan', 'brew', 'taste'];
/** What a Stuck batch's Next line offers of `retry` and `cancel`, each with its whole command. */
const retryOrCancel = (called: string, lead = 'Next: get it moving with'): string =>
  `${lead} \`foedrum retry ${called}\` (give the step another attempt), \`foedrum cancel ${called}\` (end the batch)`;
/** The line of `text` that names the step `id`. */
const lineOf = (text: string, id: string): string =>
  text.split('\n').find((line) => line.includes(`\`${id}\``)) ?? '';

describe('renderStatus', () => {
  it('says a paused batch is Paused, with who, from where, why and when what runs is stopped (ADR 0202)', () => {
    const pause = {
      by: 'ada',
      via: 'terminal',
      why: 'end of the day',
      stopAt: { at: '2026-10-18T15:30:00.000Z', zone: 'Europe/Brussels' },
    } as const;
    const lines = renderStatus(batch(), steps, { paused: pause }).split('\n');
    const lane = lines.indexOf('🍺 **Running**');
    assert.ok(lane > 0);
    assert.equal(
      lines[lane + 1],
      '⏸️ **Paused** by a person (terminal): end of the day. Nothing new starts; what runs ends at its next convenient point, and what still runs at 15:30 UTC (17:30 Europe/Brussels, 18 October) is stopped.',
    );
    const plain = renderStatus(batch(), steps, { paused: { by: 'ada', via: 'plugin' } });
    assert.match(
      plain,
      /⏸️ \*\*Paused\*\* by a person \(plugin\)\. Nothing new starts; what runs ends at its next convenient point\.\n/,
    );
    assert.doesNotMatch(renderStatus(batch(), steps), /Paused/);
  });

  it("escapes a pause's reason as any text an issue wrote (ADR 0202)", () => {
    const text = renderStatus(batch(), steps, {
      paused: { by: 'ada', via: 'terminal', why: '@team <b>stop</b>\nnow' },
    });
    assert.match(text, /: &#64;team &lt;b&gt;stop&lt;\/b&gt; now\. Nothing new starts/);
  });

  it('names the batch, and says an Ordered batch has no recipe chosen yet', () => {
    const text = renderStatus(ordered(), undefined);
    assert.match(text, /`7-1`/);
    assert.match(text, /Queued\*\*: waiting for a recipe/);
    assert.match(text, /no recipe is chosen yet/i);
  });

  it("lists the recipe's steps in order, marking the done, the current and the unreached", () => {
    const text = renderStatus(
      batch({
        steps: new Map([step('plan', done(1)), step('brew', failed(1, 'crash'), running(2))]),
      }),
      steps,
    );
    assert.match(text, /\*\*nip\*\*/);
    assert.match(lineOf(text, 'plan'), /✅/);
    assert.match(lineOf(text, 'brew'), /▶️.*attempt 2/);
    assert.match(lineOf(text, 'taste'), /⬜/);
    const order = steps.map((id) => text.indexOf(`\`${id}\``));
    assert.deepEqual(
      order,
      [...order].sort((a, b) => a - b),
    );
  });

  // A retry after the turn budget ran out goes on in the same session.
  it('says a running attempt resumed after the turn budget, and only then', () => {
    const overran: Attempt = {
      phase: 'finished',
      finishedAt: '2026-10-15T12:00:00.000Z',
      startedAt: '2026-10-15T12:00:00.000Z',
      attempt: 1,
      deadlineAt: at,
      outcome: {
        kind: 'failed',
        retryable: true,
        reason: 'budget exceeded: 81 turns, maxTurns is 80',
        overran: 'turns',
      },
    };
    const id = '0f8fad5b-d9cb-469f-a165-708677289500';
    const resumed: Attempt = {
      phase: 'started',
      startedAt: '2026-10-15T12:00:00.000Z',
      attempt: 2,
      deadlineAt: at,
      session: { id, agent: 'claude_sub', resumes: id, worktree: 'work/7-1/brew/1' },
    };
    const text = renderStatus(batch({ steps: new Map([step('brew', overran, resumed)]) }), steps);
    assert.equal(
      lineOf(text, 'brew'),
      '- ▶️ `brew`: brewing, attempt 2, resumed after the turn budget',
    );
    const crashed = renderStatus(
      batch({ steps: new Map([step('brew', failed(1, 'crash'), resumed)]) }),
      steps,
    );
    assert.equal(lineOf(crashed, 'brew'), '- ▶️ `brew`: brewing, attempt 2');
  });

  it("says since when an interactive step's session is open, as the wait it is (ADR 0222)", () => {
    const open: Attempt = {
      phase: 'started',
      startedAt: '2026-10-15T12:00:00.000Z',
      attempt: 2,
      deadlineAt: at,
      interactiveSince: '2026-10-18T09:30:00.000Z',
    };
    const text = renderStatus(
      batch({ steps: new Map([step('brew', failed(1, 'closed'), open)]) }),
      steps,
    );
    assert.equal(
      lineOf(text, 'brew'),
      '- ▶️ `brew`: session open since 2026-10-18 09:30 UTC, attempt 2',
    );
  });

  it('marks a skipped step and a failed one', () => {
    const text = renderStatus(
      batch({
        lane: stuck({
          kind: 'attempts_exhausted',
          stepId: 'brew',
          attempts: 2,
          lastReason: 'crash',
        }),
        steps: new Map([step('brew', failed(1, 'crash'), failed(2, 'crash'))]),
        skipped: new Set(['plan']),
      }),
      steps,
    );
    assert.match(lineOf(text, 'plan'), /skipped/);
    assert.match(lineOf(text, 'brew'), /🔔/);
  });

  it('says one time in the singular when the step ran only once (ADR 0325, #1173)', () => {
    const text = renderStatus(
      batch({
        lane: stuck({
          kind: 'attempts_exhausted',
          stepId: 'brew',
          attempts: 1,
          lastReason: 'crash',
        }),
        steps: new Map([step('brew', failed(1, 'crash'))]),
      }),
      steps,
    );
    assert.ok(
      text.includes('`brew` ran 1 time in all and has no attempt left; the last: crash'),
      text,
    );
  });

  it('says why a batch whose lost attempts used its retries is Stuck in plain words, without the owner of the lease or a UTC time (#277)', () => {
    const lost = lostReason(expiredLeaseReason('cellar', new Date('2026-10-31T14:05:04.640Z')));
    const text = renderStatus(
      batch({
        lane: stuck({ kind: 'attempts_exhausted', stepId: 'brew', attempts: 2, lastReason: lost }),
        steps: new Map([step('brew', failed(1, lost), failed(2, lost))]),
      }),
      steps,
    );
    assert.ok(
      text.includes(
        '`brew` ran 2 times in all and has no attempt left; the last: the attempt was lost: the Cellar running it stopped, so its lease ran out',
      ),
      text,
    );
    assert.ok(!text.includes('lease of') && !text.includes('14:05:04'), text);
  });

  it("says on a step's line that its attempt was lost because the Cellar running it stopped, without the owner of the lease or a UTC time (#277)", () => {
    const lost = lostReason(expiredLeaseReason('cellar', new Date('2026-10-31T14:05:04.640Z')));
    const text = renderStatus(batch({ steps: new Map([step('plan', failed(1, lost))]) }), steps);
    assert.match(
      lineOf(text, 'plan'),
      /attempt 1 failed: the attempt was lost: the Cellar running it stopped, so its lease ran out/,
    );
    assert.ok(!text.includes('lease of') && !text.includes('14:05:04'), text);
  });

  it('shows the attempts in the order they ran on one line before the steps (#406)', () => {
    const text = renderStatus(
      batch({
        lane: stuck({ kind: 'blocked', stepId: 'gauge', blockerKind: 'environment', summary: 'x' }),
        steps: new Map([
          step('gauge', done(1), failed(2, 'blocked')),
          step('red', failed(1, 'passes')),
        ]),
        path: [
          { stepId: 'gauge', attempt: 1 },
          { stepId: 'red', attempt: 1 },
          { stepId: 'gauge', attempt: 2 },
        ],
      }),
      ['gauge', 'red', 'implement'],
    );
    const lines = text.split('\n');
    const path = lines.indexOf(
      'Steps run, in order (#n is the nth try of a step): `gauge #1` ✅ → `red #1` ❌ passes → `gauge #2` 🔔',
    );
    assert.ok(path >= 0, text);
    const firstStep = lines.findIndex((line) => line.startsWith('- ') && line.includes('`gauge`'));
    assert.ok(path < firstStep, 'the path comes before the steps');
    assert.doesNotMatch(renderStatus(batch(), steps), /Path:/);
  });

  it('marks a running, a stopped and an asking attempt on the path (#406)', () => {
    const asked: Attempt = {
      phase: 'finished',
      finishedAt: '2026-10-15T12:00:00.000Z',
      startedAt: '2026-10-15T12:00:00.000Z',
      attempt: 1,
      deadlineAt: at,
      outcome: {
        kind: 'needs_input',
        questions: [{ q: 'Which?', options: ['a', 'b'], recommended: 'a', whyBlocking: 'x' }],
      },
    };
    const stopped: Attempt = {
      phase: 'started',
      startedAt: '2026-10-15T12:00:00.000Z',
      attempt: 1,
      deadlineAt: at,
      abandoned: true,
    };
    const text = renderStatus(
      batch({
        steps: new Map([step('plan', asked), step('brew', stopped), step('taste', running(1))]),
        path: [
          { stepId: 'plan', attempt: 1 },
          { stepId: 'brew', attempt: 1 },
          { stepId: 'taste', attempt: 1 },
        ],
      }),
      steps,
    );
    assert.ok(
      text
        .split('\n')
        .includes(
          'Steps run, in order (#n is the nth try of a step): `plan #1` ❓ → `brew #1` ⏹️ → `taste #1` ▶️',
        ),
      text,
    );
  });

  it('ends the path where the batch is Stuck, though that attempt never started (#406)', () => {
    const scheduled: Attempt = { phase: 'scheduled', attempt: 2, deadlineAt: at };
    const text = renderStatus(
      batch({
        lane: stuck({ kind: 'waiting_for_session', stepId: 'gauge' }),
        steps: new Map([step('gauge', done(1), scheduled)]),
        path: [{ stepId: 'gauge', attempt: 1 }],
      }),
      ['gauge'],
    );
    assert.ok(
      text
        .split('\n')
        .includes(
          'Steps run, in order (#n is the nth try of a step): `gauge #1` ✅ → `gauge #2` 🔔',
        ),
      text,
    );
  });

  const which = { q: 'Which?', options: ['a', 'b'], recommended: 'a', whyBlocking: 'x' };
  const asking = (attempt: number): Attempt => ({
    phase: 'finished',
    finishedAt: '2026-10-15T12:00:00.000Z',
    startedAt: '2026-10-15T12:00:00.000Z',
    attempt,
    deadlineAt: at,
    outcome: { kind: 'needs_input', questions: [which] },
  });
  const answer = (attempt: number, text: string, by = 'ann'): Step['inputs'][number] => ({
    by,
    via: 'terminal',
    answers: [{ q: 'Which?', answer: text }],
    attempt,
  });
  const pathOf = (text: string): string =>
    text
      .split('\n')
      .find((line) => line.startsWith('Steps run, in order (#n is the nth try of a step): ')) ?? '';

  it('shows the answer to a question on the path, with who gave it and from where (#656)', () => {
    const [, innkeep] = step('innkeep', asking(1));
    const text = renderStatus(
      batch({
        steps: new Map([
          ['innkeep', { ...innkeep, inputs: [answer(1, 'mash')] }],
          step('plan', failed(1, 'the out doc plan.md is invalid: no plan'), running(2)),
        ]),
        path: [
          { stepId: 'innkeep', attempt: 1 },
          { stepId: 'plan', attempt: 1 },
          { stepId: 'plan', attempt: 2 },
        ],
      }),
      ['innkeep', 'plan'],
    );
    assert.equal(
      pathOf(text),
      'Steps run, in order (#n is the nth try of a step): `innkeep #1` ❓ → mash (by a person via terminal) → `plan #1` ❌ the out doc plan.md is invalid → `plan #2` ▶️',
    );
  });

  it("shows only an attempt's latest answer, escaped and cut to 40 characters (#656)", () => {
    const long = `*${'x'.repeat(60)}`;
    const [, plan] = step('plan', asking(1), asking(2), running(3));
    const text = renderStatus(
      batch({
        steps: new Map([
          ['plan', { ...plan, inputs: [answer(1, 'first'), answer(1, 'second'), answer(2, long)] }],
        ]),
        path: [
          { stepId: 'plan', attempt: 1 },
          { stepId: 'plan', attempt: 2 },
          { stepId: 'plan', attempt: 3 },
        ],
      }),
      ['plan'],
    );
    assert.equal(
      pathOf(text),
      `Steps run, in order (#n is the nth try of a step): \`plan #1\` ❓ → second (by a person via terminal) → \`plan #2\` ❓ → \\*${'x'.repeat(37)}… (by a person via terminal) → \`plan #3\` ▶️`,
    );
  });

  it('says on its line that the question a step asked was answered, by a person when no login is known, and what (#656)', () => {
    const [, innkeep] = step('innkeep', asking(1));
    const text = renderStatus(
      batch({ steps: new Map([['innkeep', { ...innkeep, inputs: [answer(1, 'mash')] }]]) }),
      ['innkeep'],
    );
    assert.equal(
      lineOf(text, 'innkeep'),
      '- ❓ `innkeep`: attempt 1 asked for input, answered by a person (terminal): mash',
    );
  });

  describe('who answered is the login gh uses, never the terminal user name (ADR 0497)', () => {
    const answered = (by: string): Batch => {
      const [, innkeep] = step('innkeep', asking(1));
      return batch({
        steps: new Map([['innkeep', { ...innkeep, inputs: [answer(1, 'mash', by)] }]]),
        path: [{ stepId: 'innkeep', attempt: 1 }],
      });
    };

    it("names the login on the step's line, not the user name the answer recorded", () => {
      const text = renderStatus(answered('jdoe-mbp'), ['innkeep'], { login: 'octocat' });
      assert.equal(
        lineOf(text, 'innkeep'),
        '- ❓ `innkeep`: attempt 1 asked for input, answered by octocat (terminal): mash',
      );
      assert.doesNotMatch(text, /jdoe-mbp/);
    });

    it('names the login on the path line, not the user name the answer recorded', () => {
      const text = renderStatus(answered('jdoe-mbp'), ['innkeep'], { login: 'octocat' });
      assert.equal(
        pathOf(text),
        'Steps run, in order (#n is the nth try of a step): `innkeep #1` ❓ → mash (by octocat via terminal)',
      );
      assert.doesNotMatch(text, /jdoe-mbp/);
    });

    it('says a person on both lines when no login is known, never the user name', () => {
      const text = renderStatus(answered('jdoe-mbp'), ['innkeep']);
      assert.match(text, /answered by a person \(terminal\): mash/);
      assert.match(text, /→ mash \(by a person via terminal\)/);
      assert.doesNotMatch(text, /jdoe-mbp/);
    });
  });

  describe('who paused, stopped or cancelled is the login gh uses, never the terminal user name (ADR 0509)', () => {
    const recorded = 'jdoe-mbp';

    it('names the login on the Paused line, not the user name the pause recorded', () => {
      const pause = { by: recorded, via: 'terminal', why: 'end of the day' } as const;
      const text = renderStatus(batch(), steps, { login: 'octocat', paused: pause });
      assert.ok(
        text
          .split('\n')
          .includes(
            '⏸️ **Paused** by octocat (terminal): end of the day. Nothing new starts; what runs ends at its next convenient point.',
          ),
        text,
      );
      assert.doesNotMatch(text, /jdoe-mbp/);
    });

    const stopped: StuckReason = {
      kind: 'stopped',
      stepId: 'brew',
      by: recorded,
      via: 'terminal',
      why: 'lunch',
    };
    const stoppedText = (): string =>
      renderStatus(batch({ lane: stuck(stopped) }), steps, { login: 'octocat' });

    it('names the login on the lane line of a stop, not the user name the stop recorded', () => {
      const text = stoppedText();
      const line = text.split('\n').find((each) => each.includes('**Waiting for you**'));
      assert.equal(
        line,
        '🔔 **Waiting for you**: stopped by octocat (retry or cancel): at `brew`, from the terminal: lunch',
      );
      assert.doesNotMatch(text, /jdoe-mbp/);
    });

    it('names the login on the What happened line of a stop, not the user name the stop recorded', () => {
      const text = stoppedText();
      const line = text.split('\n').find((each) => each.startsWith('**What happened**'));
      assert.equal(
        line,
        '**What happened**: stopped at `brew` by octocat from the terminal: lunch',
      );
      assert.doesNotMatch(text, /jdoe-mbp/);
    });

    it('names the login on the Done line of a cancelled batch, not the user name the cancel recorded', () => {
      const cancelled = batch({ lane: { kind: 'cancelled', by: recorded, via: 'terminal' } });
      const text = renderStatus(cancelled, steps, { login: 'octocat' });
      assert.ok(text.split('\n').includes('🚫 **Done**: cancelled by octocat (terminal)'), text);
      assert.doesNotMatch(text, /jdoe-mbp/);
    });

    const marked = '@octo_cat';

    it('escapes the login on the lane line of a stop as any text, not as a mention or emphasis', () => {
      const text = renderStatus(batch({ lane: stuck(stopped) }), steps, { login: marked });
      const line = text.split('\n').find((each) => each.includes('**Waiting for you**'));
      assert.equal(
        line,
        '🔔 **Waiting for you**: stopped by &#64;octo\\_cat (retry or cancel): at `brew`, from the terminal: lunch',
      );
    });

    it('escapes the login on the Done line of a cancelled batch as any text, not as a mention or emphasis', () => {
      const cancelled = batch({ lane: { kind: 'cancelled', by: recorded, via: 'terminal' } });
      const text = renderStatus(cancelled, steps, { login: marked });
      assert.ok(
        text.split('\n').includes('🚫 **Done**: cancelled by &#64;octo\\_cat (terminal)'),
        text,
      );
    });

    it('says a person on the stop and the cancel when no login is known, never the user name', () => {
      const stop = renderStatus(batch({ lane: stuck(stopped) }), steps);
      assert.match(stop, /\*\*What happened\*\*: stopped at `brew` by a person from the terminal/);
      const cancelled = batch({ lane: { kind: 'cancelled', by: recorded, via: 'terminal' } });
      assert.match(renderStatus(cancelled, steps), /Done\*\*: cancelled by a person \(terminal\)/);
      assert.doesNotMatch(`${stop}${renderStatus(cancelled, steps)}`, /jdoe-mbp/);
    });

    it('names the reviewer by the login GitHub gave, whatever login gh uses: regression test', () => {
      const reviewed: StuckReason = {
        kind: 'pull_request_failed',
        stepId: 'open-pull-request',
        pullRequest: 'https://github.com/acme/api/pull/12',
        head: 'c'.repeat(40),
        rounds: 2,
        failed: [],
        more: 0,
        cause: { kind: 'review', reviews: [{ id: 41, by: 'sam-reviewer' }], more: 0 },
      };
      const text = renderStatus(batch({ lane: stuck(reviewed) }), steps, { login: 'octocat' });
      assert.match(text, /changes asked for on `c{8}` after 2 rounds: review 41 by sam-reviewer/);
    });
  });

  it("says why each failed attempt on the path failed: a lost lease, a failing check, a review's findings (#656)", () => {
    const text = renderStatus(
      batch({
        steps: new Map([
          step('gauge', failed(1, 'the attempt was lost: its lease expired at 09:00'), done(2)),
          step('green', failed(1, 'the check "tests" (npm test) failed with exit code 1'), done(2)),
          step('correctness', failed(1, 'blocked (findings): two findings in src/a.ts'), done(2)),
        ]),
        path: [
          { stepId: 'gauge', attempt: 1 },
          { stepId: 'gauge', attempt: 2 },
          { stepId: 'green', attempt: 1 },
          { stepId: 'green', attempt: 2 },
          { stepId: 'correctness', attempt: 1 },
          { stepId: 'correctness', attempt: 2 },
        ],
      }),
      ['gauge', 'green', 'correctness'],
    );
    assert.equal(
      pathOf(text),
      'Steps run, in order (#n is the nth try of a step): `gauge #1` ❌ the attempt was lost → `gauge #2` ✅ → `green #1` ❌ the check "tests" failed with exit code 1 → `green #2` ✅ → `correctness #1` ❌ blocked (findings) → `correctness #2` ✅',
    );
  });

  it('says a lost attempt with the reason the supervisor records was lost, and nothing of its lease (regression test)', () => {
    const reason = lostReason(expiredLeaseReason('cellar', new Date('2026-10-31T14:05:04.640Z')));
    const text = renderStatus(
      batch({
        steps: new Map([step('gauge', failed(1, reason), done(2))]),
        path: [
          { stepId: 'gauge', attempt: 1 },
          { stepId: 'gauge', attempt: 2 },
        ],
      }),
      ['gauge'],
    );
    assert.equal(
      pathOf(text),
      'Steps run, in order (#n is the nth try of a step): `gauge #1` ❌ the attempt was lost → `gauge #2` ✅',
    );
  });

  describe('a batch sent back, a line per round (#662)', () => {
    const routed = (attempt: number, from: string, why: 'failed' | 'findings'): Attempt => ({
      ...done(attempt),
      route: { from, why },
    });
    /** The path's lines: from its first up to the step list. */
    const pathLines = (text: string): string[] => {
      const lines = text.split('\n');
      const start = lines.findIndex((line) =>
        line.startsWith('Steps run, in order (#n is the nth try of a step): '),
      );
      const end = lines.findIndex((line, i) => i > start && line.startsWith('- '));
      return lines.slice(start, end);
    };

    it('starts a line where a failed check or a findings route sends the batch back', () => {
      const text = renderStatus(
        batch({
          steps: new Map([
            step(
              'implement',
              done(1),
              routed(2, 'green', 'failed'),
              routed(3, 'taste', 'findings'),
            ),
            step('green', failed(1, 'the check "t" failed with exit code 1'), done(2), done(3)),
            step('taste', failed(1, 'blocked (findings): one finding'), done(2)),
          ]),
          path: [
            { stepId: 'implement', attempt: 1 },
            { stepId: 'green', attempt: 1 },
            { stepId: 'implement', attempt: 2 },
            { stepId: 'green', attempt: 2 },
            { stepId: 'taste', attempt: 1 },
            { stepId: 'implement', attempt: 3 },
            { stepId: 'green', attempt: 3 },
            { stepId: 'taste', attempt: 2 },
          ],
        }),
        ['implement', 'green', 'taste'],
      );
      assert.deepEqual(pathLines(text), [
        'Steps run, in order (#n is the nth try of a step): `implement #1` ✅ → `green #1` ❌ the check "t" failed with exit code 1',
        '→ `implement #2` ✅ → `green #2` ✅ → `taste #1` ❌ blocked (findings)',
        '→ `implement #3` ✅ → `green #3` ✅ → `taste #2` ✅',
      ]);
    });

    it('keeps the attempts one route scheduled together on one line', () => {
      const route = { from: 'taste', why: 'findings' } as const;
      const text = renderStatus(
        batch({
          steps: new Map([
            step('fix', done(1), { ...done(2), route }),
            step('docs', done(1), { ...done(2), route }),
            step('taste', failed(1, 'blocked (findings): one finding')),
          ]),
          path: [
            { stepId: 'fix', attempt: 1 },
            { stepId: 'docs', attempt: 1 },
            { stepId: 'taste', attempt: 1 },
            { stepId: 'fix', attempt: 2 },
            { stepId: 'docs', attempt: 2 },
          ],
        }),
        ['fix', 'docs', 'taste'],
      );
      assert.deepEqual(pathLines(text), [
        'Steps run, in order (#n is the nth try of a step): `fix #1` ✅ → `docs #1` ✅ → `taste #1` ❌ blocked (findings)',
        '→ `fix #2` ✅ → `docs #2` ✅',
      ]);
    });

    it('starts a line at a routed attempt right after one another route scheduled (regression test)', () => {
      const text = renderStatus(
        batch({
          steps: new Map([
            step('fix', done(1), routed(2, 'taste', 'findings'), routed(3, 'ci', 'failed')),
          ]),
          path: [
            { stepId: 'fix', attempt: 1 },
            { stepId: 'fix', attempt: 2 },
            { stepId: 'fix', attempt: 3 },
          ],
        }),
        ['fix'],
      );
      assert.deepEqual(pathLines(text), [
        'Steps run, in order (#n is the nth try of a step): `fix #1` ✅',
        '→ `fix #2` ✅',
        '→ `fix #3` ✅',
      ]);
    });

    it('keeps one line for a batch that was retried and never sent back (regression test)', () => {
      const text = renderStatus(
        batch({
          steps: new Map([
            step('green', failed(1, 'the check "t" failed with exit code 1'), {
              ...done(2),
              retry: true,
            }),
          ]),
          path: [
            { stepId: 'green', attempt: 1 },
            { stepId: 'green', attempt: 2 },
          ],
        }),
        ['green'],
      );
      assert.deepEqual(pathLines(text), [
        'Steps run, in order (#n is the nth try of a step): `green #1` ❌ the check "t" failed with exit code 1 → `green #2` ✅',
      ]);
    });
  });

  it('cuts a long reason on the path at a word, within 48 characters (#656)', () => {
    const reason = 'the brewer wrote no out doc before its turns ran out, twice in a row';
    const text = renderStatus(
      batch({
        steps: new Map([step('plan', failed(1, reason), running(2))]),
        path: [
          { stepId: 'plan', attempt: 1 },
          { stepId: 'plan', attempt: 2 },
        ],
      }),
      ['plan'],
    );
    assert.equal(
      pathOf(text),
      'Steps run, in order (#n is the nth try of a step): `plan #1` ❌ the brewer wrote no out doc before its turns… → `plan #2` ▶️',
    );
  });

  it('cuts a long reason with no space within 48 characters: regression test (#656)', () => {
    const word = `src/${'path-'.repeat(12)}end.ts`;
    const text = renderStatus(
      batch({
        steps: new Map([step('plan', failed(1, word), running(2))]),
        path: [
          { stepId: 'plan', attempt: 1 },
          { stepId: 'plan', attempt: 2 },
        ],
      }),
      ['plan'],
    );
    assert.equal(
      pathOf(text),
      `Steps run, in order (#n is the nth try of a step): \`plan #1\` ❌ ${word.slice(0, 47)}… → \`plan #2\` ▶️`,
    );
  });

  it('drops a parenthesised part of a long reason whole, though another is nested in it (#656)', () => {
    const reason = 'the check "test" (sh -c "npm test (unit)") failed with exit code 1';
    const text = renderStatus(
      batch({
        steps: new Map([step('green', failed(1, reason), running(2))]),
        path: [
          { stepId: 'green', attempt: 1 },
          { stepId: 'green', attempt: 2 },
        ],
      }),
      ['green'],
    );
    assert.equal(
      pathOf(text),
      'Steps run, in order (#n is the nth try of a step): `green #1` ❌ the check "test" failed with exit code 1 → `green #2` ▶️',
    );
  });

  /**
   * The path of a check step whose first attempt failed with `reading`, its reason settled from it
   * as a check step's is unless `reason` is given.
   */
  const checkedPath = (reading: GravityReading, reason?: string): string => {
    const settled = settleReadings([reading]);
    const failed =
      settled.kind === 'failed' ? settled : assert.fail('the reading settles to a failure');
    const outcome = reason === undefined ? failed : { ...failed, reason };
    return pathOf(
      renderStatus(
        batch({
          steps: new Map([
            step(
              'green',
              {
                phase: 'finished',
                finishedAt: '2026-10-15T12:00:00.000Z',
                startedAt: '2026-10-15T12:00:00.000Z',
                attempt: 1,
                deadlineAt: at,
                outcome,
                readings: [reading],
              },
              running(2),
            ),
          ]),
          path: [
            { stepId: 'green', attempt: 1 },
            { stepId: 'green', attempt: 2 },
          ],
        }),
        ['green'],
      ),
    );
  };

  it("a failed check step's Path clause gives its failing count", () => {
    const reading: GravityReading = {
      result: 'exited',
      durationMs: 0,
      check: 'test',
      command: 'npm test',
      exitCode: 1,
      tail: '',
      failing: { tests: ['adds', 'prints usage', 'reads a file'], more: 2 },
    };
    assert.equal(
      checkedPath(reading),
      'Steps run, in order (#n is the nth try of a step): `green #1` ❌ the check "test" failed, 5 tests failing → `green #2` ▶️',
    );
  });

  it("a literal command's failing count on the path is cut at a word within 48 characters: regression test", () => {
    const reading: GravityReading = {
      result: 'exited',
      durationMs: 0,
      // A ': ' in the command, where a reason's first clause would end.
      command: 'node --test --test-name-pattern="a: b" test/unit/a-long-file.test.ts',
      exitCode: 1,
      tail: '',
      failing: { tests: ['adds', 'prints usage'], more: 0 },
    };
    assert.equal(
      checkedPath(reading),
      'Steps run, in order (#n is the nth try of a step): `green #1` ❌ the check "node --test --test-name-pattern="a:… → `green #2` ▶️',
    );
  });

  it("a failed attempt whose reason is not its readings' keeps its own clause on the path: regression test", () => {
    const reading: GravityReading = {
      result: 'exited',
      durationMs: 0,
      check: 'test',
      command: 'npm test',
      exitCode: 1,
      tail: '',
      failing: { tests: ['adds'], more: 0 },
    };
    const reason = 'the test map the survey proposed disagrees with a run of acme/api: x';
    assert.equal(
      checkedPath(reading, reason),
      'Steps run, in order (#n is the nth try of a step): `green #1` ❌ the test map the survey proposed disagrees… → `green #2` ▶️',
    );
  });

  const failedPath = (reason: string): string =>
    pathOf(
      renderStatus(
        batch({
          steps: new Map([step('green', failed(1, reason), running(2))]),
          path: [
            { stepId: 'green', attempt: 1 },
            { stepId: 'green', attempt: 2 },
          ],
        }),
        ['green'],
      ),
    );

  it('keeps a long reason whole, cut at a word, when a parenthesis in it is never closed (#656)', () => {
    assert.equal(
      failedPath('the check "x" (echo "(") failed with exit code 1 and more'),
      'Steps run, in order (#n is the nth try of a step): `green #1` ❌ the check "x" (echo "(") failed with exit code… → `green #2` ▶️',
    );
  });

  it('keeps a reason of exactly 48 characters whole: regression test (#656)', () => {
    const reason = `${'word '.repeat(9)}abc`;
    assert.equal(reason.length, 48);
    assert.equal(
      failedPath(reason),
      `Steps run, in order (#n is the nth try of a step): \`green #1\` ❌ ${reason} → \`green #2\` ▶️`,
    );
  });

  it('keeps the parenthesised part of a reason of exactly 48 characters: regression test (#656)', () => {
    const reason = `${'word '.repeat(7)}(npm test) ab`;
    assert.equal(reason.length, 48);
    assert.equal(
      failedPath(reason),
      `Steps run, in order (#n is the nth try of a step): \`green #1\` ❌ ${reason} → \`green #2\` ▶️`,
    );
  });

  it('keeps a reason whole once its parenthesised part goes and 48 characters are left: regression test (#656)', () => {
    const kept = `${'word '.repeat(8)}word abc`;
    assert.equal(kept.length, 48);
    const reason = `${'word '.repeat(8)}word (npm test) abc`;
    assert.equal(
      failedPath(reason),
      `Steps run, in order (#n is the nth try of a step): \`green #1\` ❌ ${kept} → \`green #2\` ▶️`,
    );
  });

  it('keeps a stray closing parenthesis of a long reason: regression test (#656)', () => {
    assert.equal(
      failedPath('the check "x" (a) b) failed with exit code 1 and more'),
      'Steps run, in order (#n is the nth try of a step): `green #1` ❌ the check "x" b) failed with exit code 1 and… → `green #2` ▶️',
    );
  });

  it("leaves out a failed attempt's reason on the path when it looks like a secret (#656)", () => {
    const text = renderStatus(
      batch({
        steps: new Map([step('gauge', failed(1, token), done(2))]),
        path: [
          { stepId: 'gauge', attempt: 1 },
          { stepId: 'gauge', attempt: 2 },
        ],
      }),
      ['gauge'],
    );
    noToken(text);
    assert.match(
      pathOf(text),
      new RegExp(
        `^${escaped('Steps run, in order (#n is the nth try of a step): ')}\`gauge #1\` ❌ ${escaped(leftOut('gauge'))} → `,
      ),
    );
  });

  it('keeps the bare mark of an open question: regression test (#656)', () => {
    const steps = new Map([step('plan', asking(1))]);
    const path = [{ stepId: 'plan', attempt: 1 }];
    assert.equal(
      pathOf(renderStatus(batch({ steps, path }), ['plan'])),
      'Steps run, in order (#n is the nth try of a step): `plan #1` ❓',
    );
  });

  it('keeps the bell where the batch is Stuck on an open question: regression test (#656)', () => {
    const steps = new Map([step('plan', asking(1))]);
    const path = [{ stepId: 'plan', attempt: 1 }];
    const reason: StuckReason = { kind: 'needs_input', stepId: 'plan', questions: [which] };
    assert.equal(
      pathOf(renderStatus(batch({ lane: stuck(reason), steps, path }), ['plan'])),
      'Steps run, in order (#n is the nth try of a step): `plan #1` 🔔',
    );
  });

  it('marks a succeeded attempt as before: regression test (#656)', () => {
    const text = renderStatus(
      batch({ steps: new Map([step('plan', done(1))]), path: [{ stepId: 'plan', attempt: 1 }] }),
      ['plan'],
    );
    assert.equal(pathOf(text), 'Steps run, in order (#n is the nth try of a step): `plan #1` ✅');
    assert.equal(lineOf(text, 'plan'), '- ✅ `plan`: done');
  });

  it('lists the steps the batch has when its recipe is unknown', () => {
    const text = renderStatus(batch({ steps: new Map([step('mash', done(1))]) }), undefined);
    assert.match(lineOf(text, 'mash'), /✅/);
  });

  it('says why a Stuck batch is stuck, at which step, and what gets it moving', () => {
    const text = renderStatus(
      batch({
        lane: stuck({
          kind: 'blocked',
          stepId: 'brew',
          blockerKind: 'environment',
          summary: 'npm is missing',
        }),
        steps: new Map([step('plan', done(1)), step('brew', failed(1, 'npm is missing'))]),
      }),
      steps,
    );
    assert.match(text, /Waiting for you/);
    assert.match(text, /environment/);
    assert.match(text, /npm is missing/);
    assert.match(lineOf(text, 'brew'), /🔔/);
    assert.match(text, /`foedrum retry 7`.*`foedrum cancel 7`/);
  });

  // An older event, or one of a step with no findings route, has no roundsOut.
  it('shows a findings blocker without rounds as it always did, with no open findings or step-back', () => {
    const reason: StuckReason = {
      kind: 'blocked',
      stepId: 'taste',
      blockerKind: 'findings',
      summary: 'the Taster asks for changes: no deadline',
    };
    const lines = renderStatus(batch({ lane: stuck(reason) }), steps).split('\n');
    const at_ = lines.findIndex((line) => line.startsWith('🔔'));
    assert.deepStrictEqual(lines.slice(at_, at_ + 3), [
      '🔔 **Waiting for you**: look at a failure: `taste` is blocked (findings): the Taster asks for changes: no deadline',
      `${retryOrCancel('7')}.`,
      '',
    ]);
  });

  it('lists the open findings of a findings route that ran out of rounds, and recommends stepping back (ADR 0192)', () => {
    const reason: StuckReason = {
      kind: 'blocked',
      stepId: 'taste',
      blockerKind: 'findings',
      summary: 'the Taster asks for changes: no deadline',
      roundsOut: {
        rounds: 2,
        open: [
          {
            file: 'src/a_b.ts',
            line: 3,
            severity: 'major',
            why: 'no\n# deadline',
            introduced: true,
          },
          { severity: 'minor', why: 'x'.repeat(300), introduced: false },
          { severity: 'blocker', why: `Token ${token}`, introduced: true },
        ],
        more: 4,
      },
    };
    const lines = renderStatus(batch({ lane: stuck(reason) }), steps).split('\n');
    const at_ = lines.findIndex((line) => line.startsWith('🔔'));
    assert.deepStrictEqual(lines.slice(at_, at_ + 9), [
      '🔔 **Waiting for you**: look at a failure: `taste` is blocked (findings): the Taster asks for changes: no deadline',
      'Still open after 2 rounds:',
      '- `taste`: major in src/a\\_b.ts:3: no \\# deadline',
      `- \`taste\`: minor, there before the change: ${'x'.repeat(199)}…`,
      `- \`taste\`: blocker: ${leftOut('taste')}`,
      '- `taste`: and 4 more',
      'Another round is unlikely to help: plan the order again, or split it.',
      `${retryOrCancel('7')}.`,
      '',
    ]);
    noToken(lines.join('\n'));
  });

  it('says one round, and that the last round recorded no finding (ADR 0192)', () => {
    const reason: StuckReason = {
      kind: 'blocked',
      stepId: 'taste',
      blockerKind: 'findings',
      summary: 'the Taster asks for changes: no deadline',
      roundsOut: { rounds: 1, open: [], more: 0 },
    };
    const lines = renderStatus(batch({ lane: stuck(reason) }), steps).split('\n');
    const at_ = lines.findIndex((line) => line.startsWith('🔔'));
    assert.deepStrictEqual(lines.slice(at_ + 1, at_ + 4), [
      'Still open after 1 round: no finding was recorded.',
      'Another round is unlikely to help: plan the order again, or split it.',
      `${retryOrCancel('7')}.`,
    ]);
  });

  it('numbers the open findings of a findings stop that offers answer, and gives the line to type (ADR 0469)', () => {
    const reason: StuckReason = {
      kind: 'blocked',
      stepId: 'taste',
      blockerKind: 'findings',
      summary: 'the Taster asks for changes: no deadline',
      roundsOut: {
        rounds: 2,
        open: [
          {
            file: 'src/a.ts',
            line: 3,
            severity: 'major',
            why: 'no deadline',
            introduced: true,
          },
          { severity: 'minor', why: 'a long name', introduced: false },
        ],
        more: 0,
      },
    };
    const lane: Lane = {
      kind: 'stuck',
      reason,
      options: ['answer', 'retry', 'skip', 'recipe', 'rewind', 'cancel'],
      remindAt: at,
    };
    const text = renderStatus(batch({ lane }), steps);
    const lines = text.split('\n');
    assert.ok(
      lines.some((line) => /^1\. .*major in src\/a\.ts:3: no deadline/.test(line)),
      text,
    );
    assert.ok(
      lines.some((line) => /^2\. .*minor, there before the change: a long name/.test(line)),
      text,
    );
    assert.ok(text.includes('foedrum answer 7 fix') && text.includes('ignore'), text);
  });

  // The reset is claude's text, shown as plain text like any summary.
  it('says which usage limit a batch is Stuck on and when it resets, as plain text', () => {
    const summary = 'claude hit its weekly limit, which resets 3:45pm: retry the step after that';
    const text = renderStatus(
      batch({
        lane: stuck({ kind: 'blocked', stepId: 'brew', blockerKind: 'environment', summary }),
        steps: new Map([step('plan', done(1)), step('brew', failed(1, summary))]),
      }),
      steps,
    );
    assert.ok(text.includes(`\`brew\` is blocked (environment): ${summary}`));
  });

  it('lists the questions of a batch Stuck for input', () => {
    const question = {
      q: 'Which port?',
      options: ['80', '8080'],
      recommended: '8080',
      whyBlocking: 'Both are in use',
    };
    const text = renderStatus(
      batch({ lane: stuck({ kind: 'needs_input', stepId: 'plan', questions: [question] }) }),
      steps,
    );
    assert.match(text, /Which port\?/);
    assert.match(text, /8080/);
  });

  it('leaves the reminder out, so a repeated reminder changes nothing', () => {
    const reason: StuckReason = { kind: 'waiting_for_session', stepId: 'brew' };
    assert.equal(
      renderStatus(batch({ lane: stuck(reason, at) }), steps),
      renderStatus(batch({ lane: stuck(reason, '2026-10-20T09:00:00.000Z') }), steps),
    );
  });

  it('says what a Conditioning batch waits for', () => {
    const text = renderStatus(
      batch({
        lane: { kind: 'conditioning', on: { kind: 'merge', pullRequest: pr }, remindAt: at },
      }),
      steps,
    );
    assert.match(text, /Queued\*\*: waiting for the merge/);
    assert.ok(text.includes(pr));
  });

  it('lists the pull requests of a batch on tap', () => {
    const text = renderStatus(batch({ lane: { kind: 'on_tap', pullRequests: [pr] } }), steps);
    assert.match(text, /Waiting for you\*\*: merge a pull request/);
    assert.ok(text.includes(pr));
  });

  it('says what chose the recipe: its label, the router and why, or who', () => {
    const chosen = (recipe: NonNullable<Batch['recipe']>) => renderStatus(batch({ recipe }), steps);
    assert.match(
      chosen({ name: 'nip', reason: 'label', source: 'label' }),
      /chosen by the issue's `recipe:nip` label/,
    );
    assert.match(
      chosen({ name: 'nip', reason: 'a one-line fix', source: 'router' }),
      /chosen by the router: a one-line fix/,
    );
    assert.match(
      chosen({ name: 'nip', reason: 'override', source: 'human', by: 'bob', via: 'terminal' }),
      /chosen by bob \(terminal\)/,
    );
  });

  it("gives a person's reason for the recipe, as plain text on one line (ADR 0355)", () => {
    const recipe = {
      name: 'nip',
      reason: 'a small fix,\nsee @carol <b>now</b>',
      source: 'human',
      by: 'bob',
      via: 'terminal',
    } as const;
    assert.match(
      renderStatus(batch({ recipe }), steps),
      /^Recipe \*\*nip\*\*, chosen by bob \(terminal\): a small fix, see &#64;carol &lt;b&gt;now&lt;\/b&gt;$/m,
    );
  });

  it('says what a Conditioning batch waits for: a release or a sibling batch', () => {
    const waiting = (on: Extract<Lane, { kind: 'conditioning' }>['on']) =>
      renderStatus(batch({ lane: { kind: 'conditioning', on, remindAt: at } }), steps);
    const release = waiting({
      kind: 'release',
      repo: 'acme/core',
      package: 'core',
      minVersion: '2.4.0',
    });
    assert.match(release, /core 2\.4\.0 or later in acme\/core/);
    assert.match(waiting({ kind: 'sibling', batchId: '8-1' }), /the batch `8-1`/);
  });

  it('marks a step whose latest attempt asked for input, was stopped, or was abandoned', () => {
    const asked: Attempt = {
      phase: 'finished',
      finishedAt: '2026-10-15T12:00:00.000Z',
      startedAt: '2026-10-15T12:00:00.000Z',
      attempt: 1,
      deadlineAt: at,
      outcome: {
        kind: 'needs_input',
        questions: [{ q: 'Which?', options: ['a', 'b'], recommended: 'a', whyBlocking: 'x' }],
      },
    };
    const stopped: Attempt = {
      phase: 'finished',
      finishedAt: '2026-10-15T12:00:00.000Z',
      startedAt: '2026-10-15T12:00:00.000Z',
      attempt: 1,
      deadlineAt: at,
      outcome: { kind: 'cancelled' },
    };
    const abandoned: Attempt = {
      phase: 'started',
      startedAt: '2026-10-15T12:00:00.000Z',
      attempt: 2,
      deadlineAt: at,
      abandoned: true,
    };
    const text = renderStatus(
      batch({
        steps: new Map([step('plan', asked), step('brew', stopped), step('taste', abandoned)]),
      }),
      steps,
    );
    assert.match(lineOf(text, 'plan'), /❓.*asked for input/);
    assert.match(lineOf(text, 'brew'), /⏹️.*attempt 1 stopped/);
    assert.match(lineOf(text, 'taste'), /⏹️.*attempt 2 stopped/);
  });

  it('writes a pull request URL as an autolink of its normalized form, so it mentions no one', () => {
    const odd = 'https://x.example/a @victim **[click](https://evil.example)**';
    const normalized = 'https://x.example/a%20@victim%20**[click](https://evil.example)**';
    const onTap = renderStatus(batch({ lane: { kind: 'on_tap', pullRequests: [odd] } }), steps);
    assert.ok(onTap.includes(`- <${normalized}>`), onTap);
    assert.doesNotMatch(onTap, / @victim/);
    const waiting = renderStatus(
      batch({
        lane: { kind: 'conditioning', on: { kind: 'merge', pullRequest: odd }, remindAt: at },
      }),
      steps,
    );
    assert.ok(waiting.includes(`the merge of <${normalized}>`), waiting);
  });

  it("stays within GitHub's limit for a comment however many questions a brewer asked", () => {
    const long = '@'.repeat(300);
    const question = {
      q: long,
      options: Array(30).fill(long),
      recommended: long,
      whyBlocking: 'x',
    };
    const text = renderStatus(
      batch({
        lane: stuck({ kind: 'needs_input', stepId: 'plan', questions: Array(40).fill(question) }),
      }),
      steps,
    );
    assert.ok(text.length <= 60_000, `${text.length} characters`);
    assert.match(text, /and 30 more questions/);
    assert.match(text, /and 20 more options/);
  });

  it('counts no more questions or options when it shows them all', () => {
    const question = { q: 'Which?', options: ['a', 'b'], recommended: 'a', whyBlocking: 'x' };
    const asked = renderStatus(
      batch({ lane: stuck({ kind: 'needs_input', stepId: 'plan', questions: [question] }) }),
      steps,
    );
    const blocked = renderStatus(
      batch({
        lane: stuck({ kind: 'blocked', stepId: 'plan', blockerKind: 'findings', summary: 'x' }),
      }),
      steps,
    );
    for (const text of [asked, blocked]) assert.doesNotMatch(text, /more (questions|options)/);
  });

  it('escapes every Markdown character a brewer wrote, exactly', () => {
    const text = renderStatus(
      batch({ steps: new Map([step('plan', done(1, ['[a](b) `c` #d |e ~f !g _h']))]) }),
      steps,
    );
    const line = text.split('\n').find((each) => each.startsWith('- `plan`: '));
    assert.equal(line, '- `plan`: \\[a\\](b) \\`c\\` \\#d \\|e \\~f \\!g \\_h');
  });

  it("shows a step's assumptions from its latest attempt that succeeded, though a later one failed", () => {
    const text = renderStatus(
      batch({ steps: new Map([step('plan', done(1, ['Port 8080 is free']), failed(2, 'crash'))]) }),
      steps,
    );
    assert.match(text, /- `plan`: Port 8080 is free/);
  });

  it('cuts a text past 60,000 characters at a line, with a note', () => {
    const many = Array.from({ length: 400 }, (_, i) => `s${i}`);
    const text = renderStatus(
      batch({ steps: new Map(many.map((id) => step(id, failed(1, '@'.repeat(300))))) }),
      many,
    );
    assert.ok(text.length <= 60_000, `${text.length} characters`);
    assert.match(text, /\n\n… the rest is cut: GitHub keeps comments shorter\.$/);
    assert.match(
      text,
      /^- ❌ `s\d+`: attempt 1 failed: (&#64;)+…\n\n…/m,
      'the last line kept is whole',
    );
  });

  it('says so when a batch on tap has no pull request, and points at the plan only when an attempt succeeded with one (ADR 0234)', () => {
    const subOrder = {
      id: 'one',
      title: 'One',
      repo: 'alice/web',
      size: { lines: 10, mechanism: 'a flag' },
      doneWhen: ['a test passes'],
      touches: [{ path: 'src' }],
      recipe: 'nip',
      why: 'small',
      ready: true,
    };
    const planned: Attempt = {
      phase: 'finished',
      finishedAt: '2026-10-15T12:00:00.000Z',
      startedAt: '2026-10-15T12:00:00.000Z',
      attempt: 1,
      deadlineAt: at,
      outcome: {
        kind: 'succeeded',
        output: { status: 'done', summary: 'Planned', assumptions: [], subOrders: [subOrder] },
      },
    };
    const plain = /^No pull request\.$/m;
    const plan =
      /^No pull request: the plan is in its own comment on this issue, and nothing is built from it yet\.$/m;
    const onTap = { kind: 'on_tap', pullRequests: [] } as const;
    for (const [attempts, line] of [
      [[], plain],
      [[done(1)], plain],
      [[failed(1, 'the out doc plan.md is invalid')], plain],
      [[planned], plan],
    ] as const) {
      const text = renderStatus(
        batch({ lane: onTap, steps: new Map([step('plan', ...attempts)]) }),
        steps,
      );
      assert.match(text, line);
    }
  });

  it('says the reason of every kind of Stuck on its line', () => {
    const cases: [StuckReason, RegExp][] = [
      [
        { kind: 'deadline_passed', stepId: 'brew', deadlineAt: at },
        /`brew` passed its deadline of 2026-10-18 09:00 UTC$/,
      ],
      [
        { kind: 'waiting_for_session', stepId: 'brew' },
        /`brew` waits for its session: run `foedrum brew 7 --take` in a terminal$/,
      ],
      [
        { kind: 'stalled', stepId: 'brew', lastProgressAt: at, turnsWithoutProgress: 30 },
        /`brew` stalled: no line from claude since 2026-10-18 09:00 UTC$/,
      ],
      [
        { kind: 'routing', deadlineAt: at },
        /no recipe was chosen by its routing deadline, 2026-10-18 09:00 UTC$/,
      ],
      [
        { kind: 'stopped', stepId: 'brew', by: 'ada', via: 'terminal', why: '@bob <b>lunch</b>' },
        /stopped by a person \(retry or cancel\): at `brew`, from the terminal: &#64;bob &lt;b&gt;lunch&lt;\/b&gt;$/,
      ],
      [
        { kind: 'stopped', stepId: 'brew', by: 'ada', via: 'plugin' },
        /stopped by a person \(retry or cancel\): at `brew`, from the plugin$/,
      ],
      [
        {
          kind: 'pull_request_failed',
          stepId: 'open-pull-request',
          pullRequest: 'https://github.com/acme/api/pull/12',
          head: 'c'.repeat(40),
          rounds: 2,
          failed: [
            {
              name: 'ci / test',
              conclusion: 'failure',
              url: 'https://github.com/acme/api/actions/runs/1/job/2',
            },
            { name: '@bob <b>deploy</b>', conclusion: 'error' },
          ],
          more: 3,
        },
        /`open-pull-request`: <https:\/\/github\.com\/acme\/api\/pull\/12> failed its checks on `c{40}` after 2 rounds: ci \/ test \(failure\) <https:\/\/github\.com\/acme\/api\/actions\/runs\/1\/job\/2>, &#64;bob &lt;b&gt;deploy&lt;\/b&gt; \(error\), and 3 more$/,
      ],
      [
        {
          kind: 'pull_request_failed',
          stepId: 'open-pull-request',
          pullRequest: 'https://github.com/acme/api/pull/12',
          head: 'c'.repeat(40),
          rounds: 2,
          failed: [],
          more: 0,
          cause: {
            kind: 'merged_check',
            branch: 'main',
            tip: 'e'.repeat(40),
            check: 'the check "<b>test</b>" (npm test)',
          },
        },
        /`open-pull-request`: <https:\/\/github\.com\/acme\/api\/pull\/12> fails its checks on the merged tree with `main` at `eeeeeeee` after 2 rounds: the check "&lt;b&gt;test&lt;\/b&gt;" \(npm test\)$/,
      ],
      // The files are the repository's names, shown as plain text.
      [
        {
          kind: 'pull_request_failed',
          stepId: 'open-pull-request',
          pullRequest: 'https://github.com/acme/api/pull/12',
          head: 'c'.repeat(40),
          rounds: 2,
          failed: [],
          more: 0,
          cause: {
            kind: 'conflict',
            branch: 'main',
            tip: 'e'.repeat(40),
            files: ['src/a.ts', '<b>x</b>.ts'],
          },
        },
        /`open-pull-request`: <https:\/\/github\.com\/acme\/api\/pull\/12> conflicts with `main` at `eeeeeeee` after 2 rounds: src\/a\.ts, &lt;b&gt;x&lt;\/b&gt;\.ts$/,
      ],
    ];
    for (const [reason, said] of cases) {
      const text = renderStatus(batch({ lane: stuck(reason) }), steps);
      const line = text.split('\n').find((each) => each.includes('**Waiting for you**')) ?? '';
      assert.match(line, said, reason.kind);
    }
  });

  it('shows what a brewer wrote escaped as GitHub renders it, cut to 200 characters', () => {
    const shown = (assumption: string): string =>
      renderStatus(batch({ steps: new Map([step('plan', done(1, [assumption]))]) }), steps)
        .split('\n')
        .find((line) => line.startsWith('- `plan`: ')) ?? '';
    assert.equal(
      shown('@alice <b>x</b> **bold** a\\b & c'),
      '- `plan`: &#64;alice &lt;b&gt;x&lt;/b&gt; \\*\\*bold\\*\\* a\\\\b &amp; c',
    );
    assert.equal(shown('x'.repeat(400)), `- \`plan\`: ${'x'.repeat(199)}…`);
    assert.equal(shown('x'.repeat(200)), `- \`plan\`: ${'x'.repeat(200)}`);
  });

  it('says who cancelled a cancelled batch', () => {
    const text = renderStatus(
      batch({ lane: { kind: 'cancelled', by: 'bob', via: 'terminal' } }),
      steps,
    );
    assert.match(text, /Done\*\*: cancelled by a person \(terminal\)/);
    assert.doesNotMatch(text, /bob/);
  });

  it("shows the assumptions of each step's latest out doc that succeeded", () => {
    const text = renderStatus(
      batch({
        steps: new Map([
          step('plan', done(1, ['old guess']), done(2, ['Port 8080 is free'])),
          step('brew', {
            phase: 'finished',
            finishedAt: '2026-10-15T12:00:00.000Z',
            startedAt: '2026-10-15T12:00:00.000Z',
            attempt: 1,
            deadlineAt: at,
            outcome: { kind: 'succeeded', output: 'no out doc' },
          }),
        ]),
      }),
      steps,
    );
    assert.match(text, /Port 8080 is free/);
    assert.doesNotMatch(text, /old guess/);
  });

  it("lists a step's new tests and regression tests under Tests, at most 10 of each (ADR 0170)", () => {
    const gauged = (tests: string[], regressionTests: string[]): Attempt => ({
      phase: 'finished',
      finishedAt: '2026-10-15T12:00:00.000Z',
      startedAt: '2026-10-15T12:00:00.000Z',
      attempt: 1,
      deadlineAt: at,
      outcome: {
        kind: 'succeeded',
        output: { status: 'done', summary: 'Gauged', assumptions: [], tests, regressionTests },
      },
    });
    const many = Array.from({ length: 12 }, (_, i) => `keeps case ${i + 1}`);
    const text = renderStatus(
      batch({ steps: new Map([step('gauge', gauged(['refuses <npm exec>'], many))]) }),
      ['gauge'],
    );
    const lines = text.split('\n');
    const at_ = lines.indexOf('**Tests**');
    assert.ok(at_ >= 0, text);
    assert.deepEqual(lines.slice(at_ + 1, at_ + 3), [
      '- `gauge`: new test: refuses &lt;npm exec&gt;',
      '- `gauge`: regression test: keeps case 1',
    ]);
    assert.equal(lines[at_ + 11], '- `gauge`: regression test: keeps case 10');
    assert.equal(lines[at_ + 12], '- `gauge`: and 2 more regression tests');
    const newOnes = renderStatus(batch({ steps: new Map([step('gauge', gauged(many, []))]) }), [
      'gauge',
    ]).split('\n');
    const tests = newOnes.indexOf('**Tests**');
    assert.equal(newOnes[tests + 10], '- `gauge`: new test: keeps case 10');
    assert.equal(newOnes[tests + 11], '- `gauge`: and 2 more new tests');
    // One past the cap is counted too, never dropped.
    const eleven = renderStatus(
      batch({ steps: new Map([step('gauge', gauged([], many.slice(0, 11)))]) }),
      ['gauge'],
    );
    assert.match(eleven, /- `gauge`: and 1 more regression tests/);
    // A Gauger sent back names its tests again: its latest success's names are shown.
    const again = renderStatus(
      batch({
        steps: new Map([
          step('gauge', gauged([], ['keeps the old case']), {
            ...gauged([], ['keeps the new case']),
            attempt: 2,
          }),
        ]),
      }),
      ['gauge'],
    );
    assert.match(again, /regression test: keeps the new case/);
    assert.doesNotMatch(again, /keeps the old case/);
    assert.doesNotMatch(
      renderStatus(batch({ steps: new Map([step('plan', done(1))]) }), steps),
      /\*\*Tests\*\*/,
    );
  });

  it("lists a Taster's findings under Findings, by step, saying which were there before (ADR 0161)", () => {
    const finding = (n: number, introduced = true) => ({
      file: 'src/wait.ts',
      line: n,
      severity: 'major',
      why: `finding ${n}`,
      introduced,
      confidence: 0.9,
    });
    const tasted = (findings: ReturnType<typeof finding>[]): Attempt => ({
      phase: 'finished',
      finishedAt: '2026-10-15T12:00:00.000Z',
      startedAt: '2026-10-15T12:00:00.000Z',
      attempt: 1,
      deadlineAt: at,
      outcome: {
        kind: 'succeeded',
        output: {
          status: 'done',
          summary: 'Tasted',
          assumptions: [],
          // The verdict follows from the findings.
          verdict: findings.some(({ severity, introduced }) => introduced && severity !== 'minor')
            ? 'changes'
            : 'approve',
          findings,
        },
      },
    });
    const many = Array.from({ length: 12 }, (_, i) => finding(i + 1));
    const text = renderStatus(
      batch({
        steps: new Map([
          step('taste', tasted([{ ...finding(1, false), severity: 'minor' }])),
          step('security', tasted(many)),
        ]),
      }),
      ['taste', 'security'],
    );
    const lines = text.split('\n');
    const at_ = lines.indexOf('**Findings**');
    assert.ok(at_ >= 0, text);
    assert.equal(
      lines[at_ + 1],
      '- `taste`: minor in src/wait.ts:1, there before the change: finding 1',
    );
    assert.equal(lines[at_ + 2], '- `security`: major in src/wait.ts:1: finding 1');
    assert.match(text, /finding 10\b/);
    assert.doesNotMatch(text, /finding 11\b/);
    assert.equal(lines[at_ + 12], '- `security`: and 2 more');
    assert.doesNotMatch(
      renderStatus(batch({ steps: new Map([step('plan', done(1))]) }), steps),
      /Findings/,
    );
  });

  it("says beside a Taster's finding that its line does not exist in the reviewed code (ADR 0421)", () => {
    const tasted: Attempt = {
      phase: 'finished',
      finishedAt: '2026-10-15T12:00:00.000Z',
      startedAt: '2026-10-15T12:00:00.000Z',
      attempt: 1,
      deadlineAt: at,
      outcome: {
        kind: 'succeeded',
        output: {
          status: 'done',
          summary: 'Tasted',
          assumptions: [],
          verdict: 'approve',
          findings: [
            {
              file: 'src/login.ts',
              line: 34,
              severity: 'minor',
              why: 'The retry has no limit',
              introduced: true,
              confidence: 0.9,
              missing: 'line',
            },
          ],
        },
      },
    };
    const lines = renderStatus(batch({ steps: new Map([step('taste', tasted)]) }), ['taste']).split(
      '\n',
    );
    const at_ = lines.indexOf('**Findings**');
    assert.equal(
      lines[at_ + 1],
      '- `taste`: minor in src/login.ts:34 (that line does not exist in the reviewed code): The retry has no limit',
    );
  });

  it("lists a Finer's changes under Simplifications, ten per step, or why it changed nothing (ADR 0166)", () => {
    const fined = (fields: Record<string, unknown>): Attempt => ({
      phase: 'finished',
      finishedAt: '2026-10-15T12:00:00.000Z',
      startedAt: '2026-10-15T12:00:00.000Z',
      attempt: 1,
      deadlineAt: at,
      outcome: {
        kind: 'succeeded',
        output: { status: 'done', summary: 'Fined', assumptions: [], ...fields },
      },
    });
    const changes = Array.from({ length: 12 }, (_, i) => ({
      file: 'src/slug.ts',
      line: i + 1,
      why: `change ${i + 1}`,
    }));
    const text = renderStatus(
      batch({
        steps: new Map([
          step('fine', fined({ changes })),
          step('polish', fined({ changes: [], unchanged: `Already small ${token}` })),
        ]),
      }),
      ['fine', 'polish'],
    );
    const lines = text.split('\n');
    const at_ = lines.indexOf('**Simplifications**');
    assert.ok(at_ >= 0, text);
    assert.equal(lines[at_ + 1], '- `fine`: src/slug.ts:1: change 1');
    assert.match(text, /change 10\b/);
    assert.doesNotMatch(text, /change 11\b/);
    assert.equal(lines[at_ + 11], '- `fine`: and 2 more');
    assert.equal(
      lines[at_ + 12],
      '- `polish`: nothing to simplify: \\[left out: a text of step polish that looks like a secret\\]',
    );
    assert.doesNotMatch(
      renderStatus(batch({ steps: new Map([step('plan', done(1))]) }), steps),
      /Simplifications/,
    );
  });

  it("the status comment lists a Brett step's confirmed survivors", () => {
    const mutated: Attempt = {
      phase: 'finished',
      finishedAt: '2026-10-15T12:00:00.000Z',
      startedAt: '2026-10-15T12:00:00.000Z',
      attempt: 1,
      deadlineAt: at,
      outcome: {
        kind: 'succeeded',
        output: { status: 'done', summary: 'Mutants', assumptions: [], mutants: [] },
      },
      mutants: [
        {
          file: 'src/clamp.ts',
          line: 3,
          description: 'clamp at ten',
          original: 'return n > 10 ? 10 : n;',
          replacement: 'return n >= 10 ? 10 : n;',
          verdict: { kind: 'survived' },
          durationMs: 0,
        },
        {
          file: 'src/clamp.ts',
          line: 3,
          description: 'clamp at zero',
          verdict: { kind: 'killed', by: 'clamps big numbers' },
          durationMs: 0,
        },
        {
          file: 'src/clamp.ts',
          line: 2,
          description: 'drop the check',
          verdict: { kind: 'notJudged', why: 'the baseline did not run' },
          durationMs: 0,
        },
        {
          file: 'src/clamp.ts',
          line: 1,
          description: 'leak the *key*',
          original: `const key = '${token}';`,
          replacement: '',
          verdict: { kind: 'survived' },
          durationMs: 0,
        },
      ],
    };
    const text = renderStatus(batch({ steps: new Map([step('mutants', mutated)]) }), ['mutants']);
    const lines = text.split('\n');
    const at_ = lines.indexOf('**Findings**');
    assert.ok(at_ >= 0, text);
    assert.deepEqual(lines.slice(at_ + 1, at_ + 4), [
      '- `mutants`: survived: src/clamp.ts:3: - return n &gt; 10 ? 10 : n; / + return n &gt;= 10 ? 10 : n;: clamp at ten',
      '- `mutants`: survived: src/clamp.ts:1: - \\[left out: a text of step mutants that looks like a secret\\] / + : leak the \\*key\\*',
      '- `mutants`: 4 mutants: 2 survived, 1 killed, 1 not judged',
    ]);
    noToken(text);
  });

  it("the status comment lists a Brett step's mutants that no test covers, after the survivors (ADR 0489)", () => {
    const record = (line: number, description: string, verdict: MutantRecord['verdict']) => ({
      file: 'src/clamp.ts',
      line,
      description,
      verdict,
      durationMs: 0,
    });
    const mutated: Attempt = {
      phase: 'finished',
      finishedAt: '2026-10-15T12:00:00.000Z',
      startedAt: '2026-10-15T12:00:00.000Z',
      attempt: 1,
      deadlineAt: at,
      outcome: {
        kind: 'succeeded',
        output: { status: 'done', summary: 'Mutants', assumptions: [], mutants: [] },
      },
      mutants: [
        record(2, 'drop the check', notCovered),
        record(3, 'clamp at ten', { kind: 'survived' }),
        record(4, 'clamp at zero', { kind: 'killed', by: 'clamps big numbers' }),
      ],
    };
    const text = renderStatus(batch({ steps: new Map([step('mutants', mutated)]) }), ['mutants']);
    const lines = text.split('\n');
    const at_ = lines.indexOf('**Findings**');
    assert.ok(at_ >= 0, text);
    assert.deepEqual(lines.slice(at_ + 1, at_ + 4), [
      '- `mutants`: survived: src/clamp.ts:3: clamp at ten',
      '- `mutants`: not covered: src/clamp.ts:2: drop the check',
      '- `mutants`: 3 mutants: 1 survived, 1 killed, 1 not covered',
    ]);
  });

  /** A Brett attempt that succeeded with `mutants`. */
  const brewedMutants = (mutants: MutantRecord[]): Attempt => ({
    phase: 'finished',
    finishedAt: '2026-10-15T12:00:00.000Z',
    startedAt: '2026-10-15T12:00:00.000Z',
    attempt: 1,
    deadlineAt: at,
    outcome: {
      kind: 'succeeded',
      output: { status: 'done', summary: 'Mutants', assumptions: [], mutants: [] },
    },
    mutants,
  });
  /** A mutant of `src/a.ts` left unjudged, with the edit it made and why. */
  const unjudged = (line: number, original: string, replacement: string, why: string) => ({
    file: 'src/a.ts',
    line,
    description: `edit ${line}`,
    original,
    replacement,
    verdict: { kind: 'notJudged' as const, why },
    durationMs: 0,
  });
  const deadline = "the step's deadline came before its run ended";
  /** The lines after the mutants step's own line, while a step after it has not run yet. */
  const afterMutantsLine = (text: string): string[] => {
    const lines = text.split('\n');
    const from = lines.indexOf('- ✅ `mutants`: done') + 1;
    const to = lines.indexOf('- ⬜ `taste`: not run yet') + 1;
    assert.ok(from > 0 && to > from, text);
    return lines.slice(from, to);
  };

  it("the status comment names each mutant left unjudged under the Brett step's line, with its edit and why", () => {
    const mutated = brewedMutants([
      unjudged(12, 'if (n >= 1)', 'if (n > 1)', deadline),
      unjudged(4, 'while (i < n)', 'while (i <= n)', 'the baseline did not run: npm ci failed'),
    ]);
    const text = renderStatus(batch({ steps: new Map([step('mutants', mutated)]) }), [
      'mutants',
      'taste',
    ]);
    assert.deepEqual(afterMutantsLine(text), [
      "  - not judged: src/a.ts:12 if (n &gt;= 1) → if (n &gt; 1): the step's deadline came before its run ended",
      '  - not judged: src/a.ts:4 while (i &lt; n) → while (i &lt;= n): the baseline did not run: npm ci failed',
      '- ⬜ `taste`: not run yet',
    ]);
  });

  it('the status comment shows ten unjudged mutants of a Brett step and counts the rest', () => {
    const mutated = brewedMutants(
      Array.from({ length: 12 }, (_, at_) =>
        unjudged(at_ + 1, `limit = ${at_ + 1}`, `limit = ${at_ + 2}`, deadline),
      ),
    );
    const text = renderStatus(batch({ steps: new Map([step('mutants', mutated)]) }), [
      'mutants',
      'taste',
    ]);
    assert.deepEqual(afterMutantsLine(text), [
      ...Array.from(
        { length: 10 },
        (_, at_) =>
          `  - not judged: src/a.ts:${at_ + 1} limit = ${at_ + 1} → limit = ${at_ + 2}: ${deadline}`,
      ),
      '  - and 2 more not judged',
      '- ⬜ `taste`: not run yet',
    ]);
    assert.doesNotMatch(text, /src\/a\.ts:1[12] /);
  });

  it("the status comment tells an unjudged mutant's why as a finding's text is told", () => {
    const mutated = brewedMutants([
      unjudged(12, 'if (n >= 1)', 'if (n > 1)', `its test check printed ${token}`),
    ]);
    const text = renderStatus(batch({ steps: new Map([step('mutants', mutated)]) }), [
      'mutants',
      'taste',
    ]);
    noToken(text);
    assert.deepEqual(afterMutantsLine(text), [
      `  - not judged: src/a.ts:12 if (n &gt;= 1) → if (n &gt; 1): ${leftOut('mutants')}`,
      '- ⬜ `taste`: not run yet',
    ]);
  });

  it("a Brett step with no unjudged mutant adds nothing under the step's line (regression test)", () => {
    const mutated = brewedMutants([
      {
        file: 'src/a.ts',
        line: 12,
        description: 'clamp at zero',
        verdict: { kind: 'killed', by: 'clamps big numbers' },
        durationMs: 0,
      },
    ]);
    const text = renderStatus(batch({ steps: new Map([step('mutants', mutated)]) }), [
      'mutants',
      'taste',
    ]);
    assert.deepEqual(afterMutantsLine(text), ['- ⬜ `taste`: not run yet']);
    assert.doesNotMatch(text, /not judged/);
  });

  it("lists a survivor recorded without its edit, after the Tasters' findings (regression test)", () => {
    const tasted: Attempt = {
      phase: 'finished',
      finishedAt: '2026-10-15T12:00:00.000Z',
      startedAt: '2026-10-15T12:00:00.000Z',
      attempt: 1,
      deadlineAt: at,
      outcome: {
        kind: 'succeeded',
        output: {
          status: 'done',
          summary: 'Tasted',
          assumptions: [],
          verdict: 'approve',
          findings: [
            { severity: 'minor', why: 'a small thing', introduced: true, confidence: 0.9 },
          ],
        },
      },
    };
    // An older store may keep no survivor's edit.
    const mutated: Attempt = {
      phase: 'finished',
      finishedAt: '2026-10-15T12:00:00.000Z',
      startedAt: '2026-10-15T12:00:00.000Z',
      attempt: 1,
      deadlineAt: at,
      outcome: {
        kind: 'succeeded',
        output: { status: 'done', summary: 'Mutants', assumptions: [], mutants: [] },
      },
      mutants: [
        {
          file: 'src/clamp.ts',
          line: 3,
          description: 'clamp at ten',
          verdict: { kind: 'survived' },
          durationMs: 0,
        },
      ],
    };
    const text = renderStatus(
      batch({ steps: new Map([step('mutants', mutated), step('taste', tasted)]) }),
      ['mutants', 'taste'],
    );
    const lines = text.split('\n');
    const at_ = lines.indexOf('**Findings**');
    assert.deepEqual(lines.slice(at_ + 1, at_ + 4), [
      '- `taste`: minor: a small thing',
      '- `mutants`: survived: src/clamp.ts:3: clamp at ten',
      '- `mutants`: 1 mutant: 1 survived',
    ]);
  });

  it('lists no survivor of a Brett step whose latest attempt was blocked by them (regression test)', () => {
    const blocked: Attempt = {
      phase: 'finished',
      finishedAt: '2026-10-15T12:00:00.000Z',
      startedAt: '2026-10-15T12:00:00.000Z',
      attempt: 1,
      deadlineAt: at,
      outcome: {
        kind: 'failed',
        retryable: false,
        reason: 'blocked (findings): the tests let a mutant survive: src/clamp.ts:3: clamp at ten',
      },
      mutants: [
        {
          file: 'src/clamp.ts',
          line: 3,
          description: 'clamp at ten',
          original: 'return n > 10 ? 10 : n;',
          replacement: 'return n >= 10 ? 10 : n;',
          verdict: { kind: 'survived' },
          durationMs: 0,
        },
      ],
    };
    const text = renderStatus(batch({ steps: new Map([step('mutants', blocked)]) }), ['mutants']);
    assert.match(text, /`mutants`: attempt 1 failed: blocked \(findings\)/);
    assert.doesNotMatch(text, /survived:|1 mutant/);
  });

  it("escapes a Finer's change and leaves out one that looks like a secret (review of #462)", () => {
    const output = {
      status: 'done',
      summary: 'Fined',
      assumptions: [],
      changes: [
        { file: 'src/slug_of.ts', line: 3, why: 'Merged *two* copies' },
        { file: 'src/a.ts', why: `Token ${token}` },
      ],
    };
    const fined: Attempt = {
      phase: 'finished',
      finishedAt: '2026-10-15T12:00:00.000Z',
      startedAt: '2026-10-15T12:00:00.000Z',
      attempt: 1,
      deadlineAt: at,
      outcome: { kind: 'succeeded', output },
    };
    const text = renderStatus(batch({ steps: new Map([step('fine', fined)]) }), ['fine']);
    const lines = text.split('\n');
    const at_ = lines.indexOf('**Simplifications**');
    assert.deepEqual(lines.slice(at_ + 1, at_ + 3), [
      '- `fine`: src/slug\\_of.ts:3: Merged \\*two\\* copies',
      '- `fine`: src/a.ts: \\[left out: a text of step fine that looks like a secret\\]',
    ]);
    assert.doesNotMatch(text, /ghp|A1b2/);
  });

  it("shows no Taster's findings from an earlier round when its latest attempt did not succeed (ADR 0161)", () => {
    const approved: Attempt = {
      phase: 'finished',
      finishedAt: '2026-10-15T12:00:00.000Z',
      startedAt: '2026-10-15T12:00:00.000Z',
      attempt: 1,
      deadlineAt: at,
      outcome: {
        kind: 'succeeded',
        output: {
          status: 'done',
          summary: 'Tasted',
          assumptions: [],
          verdict: 'approve',
          findings: [{ severity: 'minor', why: 'an old round', introduced: true, confidence: 0.9 }],
        },
      },
    };
    const blocked = failed(2, 'blocked (findings): the Taster asks for changes: x');
    const text = renderStatus(batch({ steps: new Map([step('taste', approved, blocked)]) }), [
      'taste',
    ]);
    assert.doesNotMatch(text, /Findings|an old round/);
  });

  /** A Taster's attempt that approved, with `riskLeft` when it is given. */
  const risky = (attempt: number, riskLeft?: string[]): Attempt => ({
    phase: 'finished',
    finishedAt: '2026-10-15T12:00:00.000Z',
    startedAt: '2026-10-15T12:00:00.000Z',
    attempt,
    deadlineAt: at,
    outcome: {
      kind: 'succeeded',
      output: {
        status: 'done',
        summary: 'Tasted',
        assumptions: [],
        verdict: 'approve',
        findings: [{ severity: 'minor', why: 'a small thing', introduced: true, confidence: 0.9 }],
        ...(riskLeft === undefined ? {} : { riskLeft }),
      },
    },
  });

  it("lists each Taster's risk left under Risk left, after its findings, five per step, and none when empty (ADR 0214)", () => {
    const many = Array.from({ length: 7 }, (_, i) => `risk ${i + 1}`);
    const text = renderStatus(
      batch({
        steps: new Map([
          step('correctness', risky(1, ['Only a run shows *the* retry'])),
          step('security', risky(1, many)),
          step('necessity', risky(1)),
        ]),
      }),
      ['correctness', 'security', 'necessity'],
    );
    const lines = text.split('\n');
    const at_ = lines.indexOf('**Risk left**');
    // Right after the three steps' findings, so a comment cut to length keeps it before the rest.
    assert.equal(at_, lines.indexOf('**Findings**') + 5, text);
    assert.deepEqual(lines.slice(at_ + 1, at_ + 8), [
      '- `correctness`: Only a run shows \\*the\\* retry',
      '- `security`: risk 1',
      '- `security`: risk 2',
      '- `security`: risk 3',
      '- `security`: risk 4',
      '- `security`: risk 5',
      '- `security`: and 2 more',
    ]);
    assert.doesNotMatch(text, /`necessity`: risk|risk 6/);
    // None when no Taster wrote one, or only an empty one.
    const none = renderStatus(
      batch({ steps: new Map([step('taste', risky(1)), step('security', risky(1, []))]) }),
      ['taste', 'security'],
    );
    assert.match(none, /\*\*Findings\*\*/);
    assert.doesNotMatch(none, /Risk left/);
  });

  it("shows only the latest round's risk left, and none when that round did not succeed (ADR 0214)", () => {
    const later = renderStatus(
      batch({
        steps: new Map([step('taste', risky(1, ['an old risk']), risky(2, ['a new risk']))]),
      }),
      ['taste'],
    );
    assert.match(later, /- `taste`: a new risk/);
    assert.doesNotMatch(later, /an old risk/);
    const blocked = failed(2, 'blocked (findings): the Taster asks for changes: x');
    const text = renderStatus(
      batch({ steps: new Map([step('taste', risky(1, ['an old risk']), blocked)]) }),
      ['taste'],
    );
    assert.doesNotMatch(text, /Risk left|an old risk/);
  });

  it('shows at most 10 assumptions a step and counts the rest', () => {
    const many = Array.from({ length: 12 }, (_, i) => `guess ${i + 1}`);
    const text = renderStatus(batch({ steps: new Map([step('plan', done(1, many))]) }), steps);
    assert.match(text, /guess 10\b/);
    assert.doesNotMatch(text, /guess 11\b/);
    assert.match(text, /2 more/);
  });

  it('writes what a brewer wrote as one escaped line: no mention, no marker, no Markdown', () => {
    const planted = `@alice see ${effectMarker('["7-1","status.9"]')} **bold**\n# heading ${'x'.repeat(400)}`;
    const text = renderStatus(batch({ steps: new Map([step('plan', done(1, [planted]))]) }), steps);
    assert.doesNotMatch(text, /@alice/);
    assert.doesNotMatch(text, /<!--/);
    assert.doesNotMatch(text, /\*\*bold\*\*/);
    assert.doesNotMatch(text, /^# heading/m);
    const line = text.split('\n').find((each) => each.includes('alice')) ?? '';
    assert.ok(line.includes('heading'), 'the text stays on one line');
    assert.ok(!line.includes('x'.repeat(250)), 'and is cut short');
  });
});

describe('renderStatus: out doc text that looks like a secret (#235)', () => {
  it("keeps a Taster's finding on one line and leaves out one that looks like a secret (ADR 0161)", () => {
    const findings = [
      {
        // A file is one line (the schema), so only `why` can try to start a line of its own.
        file: 'src/a_b.ts',
        severity: 'major',
        why: 'x\n# heading\n**Pull requests**',
        introduced: true,
        confidence: 0.9,
      },
      { severity: 'major', why: `Token ${token}`, introduced: true, confidence: 0.9 },
    ];
    const tasted: Attempt = {
      phase: 'finished',
      finishedAt: '2026-10-15T12:00:00.000Z',
      startedAt: '2026-10-15T12:00:00.000Z',
      attempt: 1,
      deadlineAt: at,
      outcome: {
        kind: 'succeeded',
        output: {
          status: 'done',
          summary: 'Tasted',
          assumptions: [],
          verdict: 'changes',
          findings,
        },
      },
    };
    const text = renderStatus(batch({ steps: new Map([step('taste', tasted)]) }), ['taste']);
    const lines = text.split('\n');
    const at_ = lines.indexOf('**Findings**');
    assert.ok(at_ >= 0, text);
    assert.match(
      lines[at_ + 1] ?? '',
      /^- `taste`: major in src\/a\\_b\.ts: x \\# heading \\\*\\\*Pull requests\\\*\\\*$/,
    );
    assert.match(
      lines[at_ + 2] ?? '',
      new RegExp(`^- \`taste\`: major: ${escaped(leftOut('taste'))}$`),
    );
    assert.doesNotMatch(text, /^# heading|^\*\*Pull requests\*\*/m);
    noToken(text);
  });

  it("leaves out a Taster's risk left that looks like a secret, naming the step (ADR 0214)", () => {
    const tasted: Attempt = {
      phase: 'finished',
      finishedAt: '2026-10-15T12:00:00.000Z',
      startedAt: '2026-10-15T12:00:00.000Z',
      attempt: 1,
      deadlineAt: at,
      outcome: {
        kind: 'succeeded',
        output: {
          status: 'done',
          summary: 'Tasted',
          assumptions: [],
          verdict: 'approve',
          findings: [],
          riskLeft: ['Not run on Windows', `Token ${token}`],
        },
      },
    };
    const text = renderStatus(batch({ steps: new Map([step('taste', tasted)]) }), ['taste']);
    const lines = text.split('\n');
    const at_ = lines.indexOf('**Risk left**');
    assert.ok(at_ >= 0, text);
    assert.equal(lines[at_ + 1], '- `taste`: Not run on Windows');
    assert.match(lines[at_ + 2] ?? '', new RegExp(`^- \`taste\`: ${escaped(leftOut('taste'))}$`));
    noToken(text);
  });

  it('leaves out an assumption, naming the step, and keeps the others', () => {
    const text = renderStatus(
      batch({ steps: new Map([step('plan', done(1, [`Token ${token}`, 'Port 8080 is free']))]) }),
      steps,
    );
    assert.match(
      text,
      new RegExp(`- \`plan\`: ${escaped(leftOut('plan'))}\n- \`plan\`: Port 8080 is free`),
    );
    noToken(text);
  });

  it('reads only the start of a text it can show, so a long one cannot stall the driver', () => {
    const long = `Port 8080 is free.${'\nx'.repeat(500_000)}\n${token}`;
    const text = renderStatus(batch({ steps: new Map([step('plan', done(1, [long]))]) }), steps);
    assert.match(text, /- `plan`: Port 8080 is free\. x x x/);
    noToken(text);
  });

  it('reads past the characters it shows, so a token cut there is still left out', () => {
    const cut = `${'Port 8080 is free. '.repeat(10)}${token}`;
    const text = renderStatus(batch({ steps: new Map([step('plan', done(1, [cut]))]) }), steps);
    assert.match(text, new RegExp(`- \`plan\`: ${escaped(leftOut('plan'))}`));
    noToken(text);
  });

  it("leaves out a blocked step's summary, and a failed attempt's reason", () => {
    const text = renderStatus(
      batch({
        lane: stuck({ kind: 'blocked', stepId: 'brew', blockerKind: 'findings', summary: token }),
        steps: new Map([
          step('plan', failed(1, `the brewer failed: ${token}`), done(2)),
          step('brew', failed(1, `blocked (findings): ${token}`)),
        ]),
      }),
      steps,
    );
    assert.match(text, new RegExp(`is blocked \\(findings\\): ${escaped(leftOut('brew'))}`));
    noToken(text);
  });

  it("leaves out a failed step's reason on its line", () => {
    const text = renderStatus(
      batch({ steps: new Map([step('plan', failed(1, `the brewer failed: ${token}`))]) }),
      steps,
    );
    assert.match(lineOf(text, 'plan'), new RegExp(`failed: ${escaped(leftOut('plan'))}`));
    noToken(text);
  });

  it("leaves out the last reason of a step that used its attempts, and a question's texts", () => {
    const exhausted = renderStatus(
      batch({
        lane: stuck({ kind: 'attempts_exhausted', stepId: 'brew', attempts: 2, lastReason: token }),
      }),
      steps,
    );
    assert.match(exhausted, new RegExp(`the last: ${escaped(leftOut('brew'))}`));
    noToken(exhausted);
    const question = {
      q: `Use ${token}?`,
      options: ['yes', token],
      recommended: token,
      whyBlocking: 'x',
    };
    const asked = renderStatus(
      batch({ lane: stuck({ kind: 'needs_input', stepId: 'plan', questions: [question] }) }),
      steps,
    );
    assert.match(
      asked,
      new RegExp(`- ${escaped(leftOut('plan'))} Options: yes, ${escaped(leftOut('plan'))}`),
    );
    noToken(asked);
  });

  it('keeps a commit hash that `isCommit` knows, as the refused push names its commits', () => {
    const sha = 'c'.repeat(40);
    const reason: StuckReason = {
      kind: 'blocked',
      stepId: 'brew',
      blockerKind: 'environment',
      summary: `the push stopped: commit ${sha}, GitHub token in notes.txt`,
    };
    const known = renderStatus(batch({ lane: stuck(reason) }), steps, {
      isCommit: (word) => word === sha,
    });
    assert.match(known, new RegExp(`commit ${sha}, GitHub token in notes.txt`));
    const unknown = renderStatus(batch({ lane: stuck(reason) }), steps);
    assert.doesNotMatch(unknown, new RegExp(sha));
  });
});

/** A fake of the comments host: the comments of every issue, ids from 1, as `login` sees them. */
const fakeComments = (login: string) => {
  const comments: { id: number; repo: string; issue: number; author: string; body: string }[] = [];
  const calls: string[] = [];
  let ids = 0;
  const byId = (repo: string, id: number) =>
    comments.find((comment) => comment.repo === repo && comment.id === id);
  const host: StatusComments = {
    find: async (repo, issue, marker) => {
      calls.push('find');
      const found = comments.find(
        (comment) =>
          comment.repo === repo &&
          comment.issue === issue &&
          comment.author === login &&
          comment.body.endsWith(marker),
      );
      return found === undefined ? undefined : { id: found.id, body: found.body };
    },
    read: async (repo, id) => {
      calls.push('read');
      const found = byId(repo, id);
      return found?.author === login ? found.body : undefined;
    },
    create: async (repo, issue, body) => {
      calls.push('create');
      ids += 1;
      comments.push({ id: ids, repo, issue, author: login, body });
      return ids;
    },
    edit: async (repo, id, body) => {
      calls.push('edit');
      const found = byId(repo, id);
      if (found === undefined) return 'gone';
      found.body = body;
      return 'edited';
    },
  };
  /** Someone else comments, or a run that was killed did; ids go on from the fake's. */
  const add = (author: string, body: string, issue = 7): number => {
    ids += 1;
    comments.push({ id: ids, repo: brewery, issue, author, body });
    return ids;
  };
  return { host, comments, calls, add };
};

const brewery = 'alice/brewery';
const minute = 60_000;
const succeeded: Ending = {
  kind: 'succeeded',
  output: { status: 'done', summary: 'Done', assumptions: ['Port 8080 is free'] },
};
const digest = (text: string): string =>
  createHash('sha256').update(text).digest('hex').slice(0, 16);
const marker = (revision: number): string =>
  effectMarker(effectKey.encode({ batchId: '7-1', effect: `status.${revision}` }));

describe('statusEffects', () => {
  const recipes = fakeRecipes({ nip: fakeRecipe({ steps: ['plan', 'brew'], pullRequests: [pr] }) });
  let store: EventStore;
  let log: CommandLog;
  let comments: ReturnType<typeof fakeComments>;
  let now: Date;
  let notices: DriverNotice[];
  const drivers: Driver[] = [];

  beforeEach(() => {
    store = openSqliteEventStore(':memory:');
    log = createCommandLog({ store, recipes });
    comments = fakeComments('alice');
    now = new Date(at);
    notices = [];
  });
  afterEach(() => {
    for (const driver of drivers.splice(0)) driver.close();
    store.close();
  });

  const open = async (): Promise<Driver> => {
    const driver = await openDriver({
      store,
      runner: { start: () => assert.fail('no attempt starts'), progress: () => undefined },
      recipes,
      clock: () => now,
      lock: () => fakeLock('cellar'),
      takes: () => true,
      stateBranch: { flush: async () => ({ kind: 'unchanged' }) },
      limits: () => defaultLimits,
      effects: statusEffects({ brewery, comments: comments.host, recipes, clock: () => now }),
      report: (notice) => notices.push(notice),
    });
    drivers.push(driver);
    return driver;
  };
  const issue = (command: Parameters<CommandLog['issue']>[0]): void => {
    const decision = log.issue(command, now);
    assert.equal(decision.kind, 'accepted', JSON.stringify(decision));
  };
  const order = (): void => issue({ kind: 'order', batchId: '7-1', order: { issue: 7 } });
  /** Routes 7-1 to nip and starts its first step, as another driver would. */
  const brew = (): void => {
    issue({ kind: 'route', batchId: '7-1', recipe: 'nip', reason: 'label', source: 'label' });
    issue({
      kind: 'record',
      event: eventBuilders['step.started']({
        at: '2026-10-15T12:00:00.000Z',
        batchId: '7-1',
        stepId: 'plan',
        attempt: 1,
      }),
    });
  };
  /** Finishes both steps of 7-1, so it goes on tap. */
  const finish = (): void => {
    issue({ kind: 'finish', batchId: '7-1', stepId: 'plan', attempt: 1, ending: succeeded });
    const brewing = { batchId: '7-1', stepId: 'brew', attempt: 1 };
    issue({
      kind: 'record',
      event: eventBuilders['step.started']({ at: '2026-10-15T12:00:00.000Z', ...brewing }),
    });
    issue({ kind: 'finish', ...brewing, ending: succeeded });
  };
  const later = (ms: number): void => {
    now = new Date(now.getTime() + ms);
  };
  const revision = (n: number) => store.findEffect({ batchId: '7-1', effect: `status.${n}` });
  const only = () => {
    assert.equal(comments.comments.length, 1, 'one status comment');
    return comments.comments[0] ?? assert.fail();
  };

  it("comments on the order's issue in the Brewery's repository at once, ending with its revision's marker", async () => {
    order();
    const driver = await open();
    await driver.tick();
    const comment = only();
    assert.equal(comment.repo, brewery);
    assert.equal(comment.issue, 7);
    assert.match(comment.body, /Queued/);
    assert.ok(comment.body.endsWith(marker(1)), comment.body);
    assert.deepEqual(notices, []);
  });

  it("offers an older batch's question by the number, never its id (ADR 0450)", async () => {
    order();
    brew();
    const which = { q: 'Which?', options: ['a', 'b'], recommended: 'a', whyBlocking: 'x' };
    const asks = { kind: 'needs_input' as const, questions: [which] };
    issue({ kind: 'finish', batchId: '7-1', stepId: 'plan', attempt: 1, ending: asks });
    // A batch on tap counts as ended, so a later batch can be ordered, and a failed pull request
    // can then bring the earlier one back to a question.
    store.withTransaction((tx) =>
      tx.append(
        eventBuilders['batch.ordered']({ batchId: '7-2', order: { issue: 7 }, routeBy: at }),
      ),
    );
    const driver = await open();
    await driver.tick();
    const bodies = comments.comments.map(({ body }) => body);
    assert.ok(
      bodies.some((body) => body.includes('`foedrum answer 7 <answer 1>`')),
      bodies.join('\n---\n'),
    );
  });

  it("names an older batch's options by the number, as a latest batch's, never its id (ADR 0450, #1173)", async () => {
    order();
    brew();
    const ending = { kind: 'failed', retryable: false, reason: 'tests fail' } as const;
    issue({ kind: 'finish', batchId: '7-1', stepId: 'plan', attempt: 1, ending });
    store.withTransaction((tx) =>
      tx.append(
        eventBuilders['batch.ordered']({ batchId: '7-2', order: { issue: 7 }, routeBy: at }),
      ),
    );
    const driver = await open();
    await driver.tick();
    const bodies = comments.comments.map(({ body }) => body);
    assert.ok(
      bodies.some((body) => /Next: get it moving with `foedrum retry 7`/.test(body)),
      bodies.join('\n---\n'),
    );
    assert.ok(
      bodies.every((body) => !/foedrum [a-z]+ 7-1/.test(body)),
      bodies.join('\n---\n'),
    );
  });

  it("names a latest batch's options by their whole command too, which a bare word would not give (ADR 0334, #1173)", () => {
    const lane = stuck({
      kind: 'attempts_exhausted',
      stepId: 'plan',
      attempts: 1,
      lastReason: 'crash',
    });
    const next = renderStatus(batch({ lane }), ['plan'])
      .split('\n')
      .find((line) => line.startsWith('Next:'));
    assert.equal(next, `${retryOrCancel('7')}.`);
  });

  it("names an older batch's options by their whole command and what each does (ADR 0334, #1173)", () => {
    const lane: Lane = {
      kind: 'stuck',
      reason: { kind: 'attempts_exhausted', stepId: 'plan', attempts: 1, lastReason: 'crash' },
      options: ['retry', 'skip', 'recipe', 'rewind', 'cancel'],
      remindAt: at,
    };
    const next = renderStatus(batch({ lane }), ['plan'], { order: 7, called: '7-1' })
      .split('\n')
      .find((line) => line.startsWith('Next:'));
    assert.equal(
      next,
      'Next: get it moving with `foedrum retry 7-1` (give the step another attempt), `foedrum skip 7-1` (go on after the step), `foedrum recipe 7-1 <recipe> "..."` (brew with another recipe, from the first step), `foedrum rewind 7-1 <step> <owner/name>=<commit>` (take the batch back to a step), `foedrum cancel 7-1` (end the batch).',
    );
  });

  it("offers a plan's other option alone, since the comment says the number: regression test (ADR 0334)", () => {
    assert.match(planNextLine('7', ['recipe'], '7-1'), /Its other option: `recipe`\.$/);
  });

  it('records each revision: the comment, and the digest of the text it shows', async () => {
    order();
    const driver = await open();
    await driver.tick();
    const text = only().body.slice(0, -marker(1).length).trimEnd();
    assert.deepEqual(revision(1), { result: { comment: 1, digest: digest(text), open: true } });
  });

  it('edits the same comment as the batch moves, at most once a minute', async () => {
    order();
    const driver = await open();
    await driver.tick();
    brew();
    await driver.tick();
    later(minute - 1);
    await driver.tick();
    assert.match(only().body, /Queued/, 'not edited within the minute');
    assert.equal(revision(2), undefined);
    later(1);
    await driver.tick();
    assert.match(only().body, /Running/);
    assert.match(only().body, /`plan`/);
    assert.ok(only().body.endsWith(marker(2)));
    assert.equal(comments.calls.filter((call) => call === 'create').length, 1);
  });

  it('shows the batch on tap at once, with its pull request, and lets the batch go', async () => {
    order();
    const driver = await open();
    await driver.tick();
    brew();
    finish();
    await driver.tick();
    assert.match(only().body, /Waiting for you\*\*: merge a pull request/);
    assert.ok(only().body.includes(pr));
    assert.match(only().body, /Port 8080 is free/);
    assert.deepEqual(driver.held(), []);
    assert.deepEqual(notices, []);
  });

  it('edits the comment to say Paused when its order is paused, and again when it continues (ADR 0202)', async () => {
    order();
    const driver = await open();
    await driver.tick();
    brew();
    later(minute);
    await driver.tick();
    issue({ kind: 'pause', order: { issue: 7 }, by: 'ada', via: 'terminal', why: 'lunch' });
    later(minute);
    await driver.tick();
    assert.match(only().body, /Paused\*\* by a person \(terminal\): lunch\./);
    issue({ kind: 'continue', order: { issue: 7 }, by: 'ada', via: 'terminal' });
    later(minute);
    await driver.tick();
    assert.doesNotMatch(only().body, /Paused/);
  });

  it('edits the comment of a batch on tap to say Paused when its order is paused, since the pause holds its fix round (#2042)', async () => {
    order();
    const driver = await open();
    await driver.tick();
    brew();
    // Paused while it brews, as a pause is refused for an order whose batches are all on tap.
    issue({ kind: 'pause', order: { issue: 7 }, by: 'ada', via: 'terminal', why: 'lunch' });
    later(minute);
    await driver.tick();
    assert.match(only().body, /Paused\*\* by a person \(terminal\): lunch\./);
    finish();
    later(minute);
    await driver.tick();
    assert.match(only().body, /Waiting for you\*\*: merge a pull request/);
    assert.match(only().body, /Paused\*\* by a person \(terminal\): lunch\./);
  });

  it('edits the comment of a batch that hit a usage limit to say it waits for the engineer, with what to do (ADR 1597)', async () => {
    order();
    const driver = await open();
    await driver.tick();
    brew();
    issue({
      kind: 'finish',
      batchId: '7-1',
      stepId: 'plan',
      attempt: 1,
      ending: {
        kind: 'blocked',
        blockerKind: 'environment',
        summary:
          'claude hit its weekly limit, which resets 3:45pm: no request goes through until then, so switch the agent or wait, then retry the step',
        outOfTokens: { kind: 'window', limit: 'weekly', resets: '3:45pm' },
      },
    });
    later(minute);
    await driver.tick();
    assert.match(
      only().body,
      /`plan` is blocked \(environment\): claude hit its weekly limit, which resets 3:45pm: no request goes through until then, so switch the agent or wait, then retry the step/,
    );
    assert.doesNotMatch(only().body, /Usage window/);
  });

  it('edits nothing while the text stays the same', async () => {
    order();
    const driver = await open();
    await driver.tick();
    const calls = [...comments.calls];
    later(5 * minute);
    await driver.tick();
    await driver.tick();
    assert.deepEqual(comments.calls, calls);
    assert.equal(revision(2), undefined);
  });

  it('makes the comment again at the next edit when it was deleted by hand', async () => {
    order();
    const driver = await open();
    await driver.tick();
    comments.comments.splice(0);
    brew();
    later(minute);
    await driver.tick();
    const comment = only();
    assert.equal(comment.id, 2);
    assert.match(comment.body, /Running/);
    assert.deepEqual(revision(2)?.result, {
      comment: 2,
      digest: digest(comment.body.slice(0, -marker(2).length).trimEnd()),
      open: true,
    });
    finish();
    await driver.tick();
    assert.match(
      only().body,
      /Waiting for you\*\*: merge a pull request/,
      'the next revision edits the new comment',
    );
  });

  it('finds a comment a run before made again for a deleted one, by its marker, and makes no other', async () => {
    order();
    const driver = await open();
    await driver.tick();
    // Revision 1's comment was deleted by hand; a run that was killed made revision 2's again.
    comments.comments.splice(0);
    const id = comments.add('alice', `Earlier\n\n${marker(2)}`);
    brew();
    later(minute);
    await driver.tick();
    assert.equal(comments.calls.filter((call) => call === 'create').length, 1);
    assert.deepEqual(revision(2), {
      result: { comment: id, digest: digest('Earlier'), open: true },
    });
  });

  it('finds a first comment a run before made and was killed before it recorded', async () => {
    order();
    comments.add('alice', `Earlier\n\n${marker(1)}`);
    const driver = await open();
    await driver.tick();
    assert.equal(comments.calls.includes('create'), false);
    assert.deepEqual(revision(1), {
      result: { comment: 1, digest: digest('Earlier'), open: true },
    });
    later(minute);
    await driver.tick();
    assert.match(only().body, /Queued/, 'its stale text is replaced');
  });

  it('finds an edit a run before made, and records the digest of what the comment shows', async () => {
    order();
    const driver = await open();
    await driver.tick();
    brew();
    // A run that was killed had edited the comment to revision 2 and recorded nothing.
    const comment = only();
    comment.body = `Earlier\n\n${marker(2)}`;
    later(minute);
    await driver.tick();
    assert.deepEqual(revision(2), {
      result: { comment: 1, digest: digest('Earlier'), open: true },
    });
    later(minute);
    await driver.tick();
    assert.match(only().body, /Running/);
    assert.ok(only().body.endsWith(marker(3)));
  });

  it('counts only its own comment, not one someone else planted with the marker', async () => {
    order();
    comments.add('mallory', `Planted\n\n${marker(1)}`);
    const driver = await open();
    await driver.tick();
    assert.equal(comments.comments.length, 2);
    assert.equal(comments.comments[1]?.author, 'alice');
    assert.deepEqual(revision(1)?.result, {
      comment: 2,
      digest: digest(comments.comments[1]?.body.slice(0, -marker(1).length).trimEnd() ?? ''),
      open: true,
    });
  });

  it('records nothing when the code host answers a comment id that is no positive integer', async () => {
    order();
    comments.host.create = async () => 0;
    const driver = await open();
    await driver.tick();
    assert.equal(revision(1), undefined);
    assert.equal(notices[0]?.kind, 'effect_failed');
    assert.match(
      notices[0]?.kind === 'effect_failed' ? String(notices[0].error) : '',
      /comment id that is no positive integer: 0/,
    );
  });

  it('shows a cancelled batch at once, within the minute, and lets the batch go', async () => {
    order();
    const driver = await open();
    await driver.tick();
    issue({ kind: 'cancel', batchId: '7-1', by: 'bob', via: 'terminal' });
    await driver.tick();
    assert.match(only().body, /Done\*\*: cancelled/);
    assert.deepEqual(driver.held(), []);
  });

  it('a batch that goes Stuck within a minute of its last edit has its revision due at once', async () => {
    order();
    const driver = await open();
    await driver.tick();
    brew();
    later(minute);
    await driver.tick();
    assert.match(only().body, /Running/);
    later(minute - 1);
    issue({
      kind: 'finish',
      batchId: '7-1',
      stepId: 'plan',
      attempt: 1,
      ending: { kind: 'blocked', blockerKind: 'findings', summary: 'The tests fail' },
    });
    await driver.tick();
    assert.match(
      only().body,
      /🔔 \*\*Waiting for you\*\*: look at a failure: `plan` is blocked \(findings\): The tests fail/,
    );
    assert.match(only().body, /Next:/);
    assert.ok(only().body.endsWith(marker(3)));
  });

  it('a batch the supervisor sticks at its deadline, within a minute of its last edit, shows it in that tick', async () => {
    order();
    const driver = await open();
    await driver.tick();
    brew();
    const attempt = log.state().batches.get('7-1')?.steps.get('plan')?.attempts.get(1);
    const deadline = Date.parse(attempt?.deadlineAt ?? assert.fail('plan has a deadline'));
    now = new Date(deadline - 30_000);
    // A pause edits the comment, and the attempt that has started keeps its deadline.
    issue({ kind: 'pause', order: { issue: 7 }, by: 'ada', via: 'terminal', why: 'lunch' });
    await driver.tick();
    assert.match(only().body, /Paused/);
    now = new Date(deadline);
    await driver.tick();
    assert.match(only().body, /🔔 \*\*Waiting for you\*\*/);
  });

  it('a Brewing batch stays limited to one edit a minute: regression test', async () => {
    order();
    const driver = await open();
    await driver.tick();
    brew();
    later(minute);
    await driver.tick();
    assert.match(lineOf(only().body, 'plan'), /attempt 1/);
    issue({ kind: 'finish', batchId: '7-1', stepId: 'plan', attempt: 1, ending: succeeded });
    issue({
      kind: 'record',
      event: eventBuilders['step.started']({
        at: '2026-10-15T12:00:00.000Z',
        batchId: '7-1',
        stepId: 'brew',
        attempt: 1,
      }),
    });
    later(minute - 1);
    await driver.tick();
    assert.equal(revision(3), undefined, 'not within the minute, though its text changed');
    later(1);
    await driver.tick();
    assert.ok(only().body.endsWith(marker(3)));
    assert.match(lineOf(only().body, 'brew'), /attempt 1/);
  });

  it('a reminder of a Stuck batch edits nothing, and its due revision is applied once: regression test', async () => {
    order();
    const driver = await open();
    await driver.tick();
    brew();
    issue({
      kind: 'finish',
      batchId: '7-1',
      stepId: 'plan',
      attempt: 1,
      ending: { kind: 'blocked', blockerKind: 'findings', summary: 'The tests fail' },
    });
    later(minute);
    await driver.tick();
    assert.match(only().body, /Waiting for you/);
    const calls = [...comments.calls];
    const lane = log.state().batches.get('7-1')?.lane;
    const remindAt = lane?.kind === 'stuck' ? lane.remindAt : assert.fail('it is Stuck');
    now = new Date(remindAt);
    await driver.tick();
    const reminded = log.state().batches.get('7-1')?.lane;
    assert.notEqual(reminded?.kind === 'stuck' ? reminded.remindAt : undefined, remindAt);
    assert.deepEqual(comments.calls, calls);
    assert.equal(revision(3), undefined);
  });

  it("lists the recipe's steps the batch has not reached yet", async () => {
    order();
    const driver = await open();
    await driver.tick();
    brew();
    later(minute);
    await driver.tick();
    assert.match(lineOf(only().body, 'brew'), /⬜/);
  });

  it('counts the minute from a revision it found on the code host too', async () => {
    order();
    const driver = await open();
    await driver.tick();
    brew();
    // A run that was killed had edited the comment to revision 2 and recorded nothing.
    only().body = `Earlier\n\n${marker(2)}`;
    later(minute);
    await driver.tick();
    assert.notEqual(revision(2), undefined);
    later(minute - 1);
    await driver.tick();
    assert.equal(revision(3), undefined, 'not within a minute of the revision it found');
    later(1);
    await driver.tick();
    assert.ok(only().body.endsWith(marker(3)));
  });

  it("comments on a claimed batch's Brewery issue once the batch records it, and nothing before (ADR 0144)", async () => {
    issue({ kind: 'order', batchId: 'web-7', order: { issue: 7, repo: 'alice/web' } });
    const driver = await open();
    await driver.tick();
    assert.deepEqual(comments.calls, [], 'no Brewery issue yet');
    store.withTransaction((tx) => tx.recordEffect({ batchId: 'web-7', effect: 'order.issue' }, 20));
    await driver.tick();
    issue({ kind: 'route', batchId: 'web-7', recipe: 'nip', reason: 'label', source: 'label' });
    issue({
      kind: 'record',
      event: eventBuilders['step.started']({
        at: '2026-10-15T12:00:00.000Z',
        batchId: 'web-7',
        stepId: 'plan',
        attempt: 1,
      }),
    });
    later(minute);
    await driver.tick();
    // One comment, on the Brewery issue #20: never on the Brewery's #7 or the target issue.
    const comment = only();
    assert.deepEqual([comment.repo, comment.issue], [brewery, 20]);
    assert.match(comment.body, /Running/);
    assert.ok(
      comment.body.endsWith(
        effectMarker(effectKey.encode({ batchId: 'web-7', effect: 'status.2' })),
      ),
      comment.body,
    );
    assert.deepEqual(notices, []);
  });

  it("names a claimed batch's handover command by its Brewery issue (ADR 0340)", async () => {
    issue({ kind: 'order', batchId: 'web-7', order: { issue: 7, repo: 'alice/web' } });
    const driver = await open();
    store.withTransaction((tx) => tx.recordEffect({ batchId: 'web-7', effect: 'order.issue' }, 20));
    issue({ kind: 'route', batchId: 'web-7', recipe: 'nip', reason: 'label', source: 'label' });
    issue({
      kind: 'record',
      event: eventBuilders['step.started']({
        at: '2026-10-15T12:00:00.000Z',
        batchId: 'web-7',
        stepId: 'plan',
        attempt: 1,
      }),
    });
    issue({
      kind: 'finish',
      batchId: 'web-7',
      stepId: 'plan',
      attempt: 1,
      ending: { kind: 'failed', retryable: true, reason: 'it failed' },
      handover: ['Only a handover says this'],
    });
    await driver.tick();
    const { body } = only();
    assert.match(
      body,
      /1 note the brewers left \(a proposal, not used by this batch\): read it with `foedrum handover 20`/,
    );
    assert.doesNotMatch(body, /Only a handover says this/);
  });

  describe('a claimed issue ordered again (ADR 0144)', () => {
    const order = { issue: 7, repo: 'alice/web' };
    const routeBy = '2026-10-23T10:00:00.000Z';
    const applied = (batchId: string, effect: string, result: unknown): void =>
      store.withTransaction((tx) => tx.recordEffect({ batchId, effect }, result));
    /** web-7 opened the Brewery issue #20 and was cancelled; web-7-2 orders the issue again. */
    const again = (): void => {
      issue({ kind: 'order', batchId: 'web-7', order });
      applied('web-7', 'order.issue', 20);
      issue({ kind: 'cancel', batchId: 'web-7', by: 'alice', via: 'terminal' });
      store.withTransaction((tx) =>
        tx.append(eventBuilders['batch.ordered']({ batchId: 'web-7-2', order, routeBy })),
      );
    };
    const onIssue = (n: number) => comments.comments.filter((comment) => comment.issue === n);
    const firstOf = (batchId: string) =>
      effectMarker(effectKey.encode({ batchId, effect: 'status.1' }));

    it('gives the new batch a status comment of its own on the Brewery issue it shares', async () => {
      again();
      const driver = await open();
      await driver.tick();
      assert.ok(onIssue(20).some(({ body }) => body.endsWith(firstOf('web-7-2'))));
      assert.deepEqual(onIssue(7), []);
    });

    it('comments nothing for the new batch whose reopen found the Brewery issue gone, until it opens its own', async () => {
      again();
      applied('web-7-2', 'order.reopen', 'gone');
      const driver = await open();
      await driver.tick();
      assert.equal(store.findEffect({ batchId: 'web-7-2', effect: 'status.1' }), undefined);
      applied('web-7-2', 'order.issue', 21);
      await driver.tick();
      assert.ok(onIssue(21).some(({ body }) => body.endsWith(firstOf('web-7-2'))));
      assert.ok(onIssue(20).every(({ body }) => !body.endsWith(firstOf('web-7-2'))));
    });
  });

  it("shows a commit hash the batch's state records, and leaves out a token (#235)", async () => {
    const sha = 'a'.repeat(40);
    order();
    brew();
    const output = { status: 'done', summary: 'Done', assumptions: [`Token ${token}`] };
    issue({
      kind: 'finish',
      batchId: '7-1',
      stepId: 'plan',
      attempt: 1,
      ending: { kind: 'succeeded', output },
    });
    const brewing = { batchId: '7-1', stepId: 'brew', attempt: 1 };
    const worktree = { repo: 'alice/web', path: '/work/brew/1', branch: 'foedrum/brew/1' };
    issue({
      kind: 'record',
      event: eventBuilders['step.started']({
        at: '2026-10-15T12:00:00.000Z',
        ...brewing,
        worktree: { ...worktree, commit: sha },
      }),
    });
    const summary = `the brewer made no commit since ${sha}`;
    issue({
      kind: 'finish',
      ...brewing,
      ending: { kind: 'blocked', blockerKind: 'divergence', summary },
    });
    const driver = await open();
    await driver.tick();
    const { body } = only();
    assert.match(body, new RegExp(summary));
    assert.match(body, /- `plan`: \\\[left out: a text of step plan that looks like a secret\\\]/);
    assert.doesNotMatch(body, /ghp|A1b2/);
  });
});

describe('renderStatus: the sensitive paths the change touches (ADR 0201)', () => {
  const onTap = batch({ lane: { kind: 'on_tap', pullRequests: [pr] } });
  const sensitiveLine = (text: string): string | undefined =>
    text.split('\n').find((line) => line.startsWith('Touches sensitive paths'));

  it('names them in one line after the steps, before the sections that grow with the out docs', () => {
    const withAssumptions = batch({
      lane: { kind: 'on_tap', pullRequests: [pr] },
      steps: new Map([step('plan', done(1, ['Kept the flag']))]),
    });
    const text = renderStatus(withAssumptions, steps, {
      sensitive: { count: 2, files: ['src/auth/login.ts', '.github/workflows/ci.yml'] },
    });
    assert.equal(
      sensitiveLine(text),
      'Touches sensitive paths: src/auth/login.ts, .github/workflows/ci.yml',
    );
    const at = text.indexOf('Touches sensitive paths');
    assert.ok(lineOf(text, 'taste') !== '' && text.indexOf(lineOf(text, 'taste')) < at, text);
    assert.ok(at < text.indexOf('**Assumptions**'), text);
  });

  it('keeps the line when the comment is cut to the length GitHub takes (review of #523)', () => {
    const long = Array.from({ length: 10 }, (_, n) => `${n} ${'*'.repeat(300)}`);
    const many = Array.from({ length: 40 }, (_, n) => step(`s${n}`, done(1, long)));
    const text = renderStatus(
      batch({ lane: { kind: 'on_tap', pullRequests: [pr] }, steps: new Map(many) }),
      undefined,
      { sensitive: { count: 1, files: ['.github/workflows/ci.yml'] } },
    );
    assert.match(text, /the rest is cut/);
    assert.equal(sensitiveLine(text), 'Touches sensitive paths: .github/workflows/ci.yml');
  });

  it('shows nothing when none was recorded', () => {
    assert.equal(sensitiveLine(renderStatus(onTap, steps)), undefined);
    assert.doesNotMatch(renderStatus(onTap, steps), /sensitive/i);
  });

  it('names the first ten and counts the rest, the ones the ledger left out too', () => {
    const files = Array.from({ length: 50 }, (_, n) => `src/auth/f${n}.ts`);
    const line = sensitiveLine(renderStatus(onTap, steps, { sensitive: { count: 60, files } }));
    assert.equal(line, `Touches sensitive paths: ${files.slice(0, 10).join(', ')} and 50 more`);
  });

  it('escapes each file name to one plain line, cut as other texts', () => {
    const long = `src/auth/${'a'.repeat(300)}.ts`;
    const line =
      sensitiveLine(
        renderStatus(onTap, steps, {
          sensitive: { count: 2, files: ['src/auth/<b>@alice_*x*.ts', long] },
        }),
      ) ?? assert.fail('no line');
    assert.ok(line.includes('src/auth/&lt;b&gt;&#64;alice\\_\\*x\\*.ts, '), line);
    assert.doesNotMatch(line, /a{300}/);
    assert.match(line, /a…$/);
  });
  it('names the modules the batch adds with coverage none on the line after it (ADR 0274)', () => {
    const text = renderStatus(onTap, steps, {
      sensitive: {
        count: 1,
        files: ['.foedrum/test-map.jsonc'],
        unmeasured: ['engine', 'tools_*x*'],
      },
    });
    const lines = text.split('\n');
    const at = lines.indexOf('Touches sensitive paths: .foedrum/test-map.jsonc');
    assert.ok(at >= 0, text);
    assert.equal(
      lines[at + 1],
      'Adds test map modules with coverage none: engine, tools\\_\\*x\\*',
    );
    const without = renderStatus(onTap, steps, {
      sensitive: { count: 1, files: ['.foedrum/test-map.jsonc'] },
    });
    assert.doesNotMatch(without, /coverage none/);
  });
});

describe('statusEffects: the sensitive paths the push recorded (ADR 0201)', () => {
  const recipes = fakeRecipes({ nip: fakeRecipe({ steps: ['plan'] }) });
  let store: EventStore;
  let comments: ReturnType<typeof fakeComments>;

  beforeEach(() => {
    store = openSqliteEventStore(':memory:');
    comments = fakeComments('alice');
  });
  afterEach(() => store.close());

  const commented = async (pushed: unknown): Promise<string> => {
    const now = new Date(at);
    const log = createCommandLog({ store, recipes });
    const decision = log.issue({ kind: 'order', batchId: '7-1', order: { issue: 7 } }, now);
    assert.equal(decision.kind, 'accepted');
    store.withTransaction((tx) => tx.recordEffect({ batchId: '7-1', effect: 'push' }, pushed));
    const driver = await openDriver({
      store,
      runner: { start: () => assert.fail('no attempt starts'), progress: () => undefined },
      recipes,
      clock: () => now,
      lock: () => fakeLock('cellar'),
      takes: () => true,
      stateBranch: { flush: async () => ({ kind: 'unchanged' }) },
      limits: () => defaultLimits,
      effects: statusEffects({ brewery, comments: comments.host, recipes, clock: () => now }),
      report: () => undefined,
    });
    try {
      await driver.tick();
    } finally {
      driver.close();
    }
    return comments.comments[0]?.body ?? assert.fail('no status comment');
  };
  const pushed = {
    branch: 'foedrum/acme.brewery/7-1/acme.web',
    commit: 'c'.repeat(40),
    from: 'refs/heads/foedrum/7-1/brew/1',
  };

  it('shows the files the push of the batch recorded', async () => {
    const body = await commented({
      ...pushed,
      sensitive: { count: 1, files: ['.github/workflows/ci.yml'] },
    });
    assert.match(body, /^Touches sensitive paths: \.github\/workflows\/ci\.yml$/m);
  });

  it('shows nothing for a push that recorded none', async () => {
    assert.doesNotMatch(await commented(pushed), /sensitive/i);
  });
});

describe('renderStatus: an open pull request with no merge brief (ADR 0229)', () => {
  const onTap = batch({ lane: { kind: 'on_tap', pullRequests: [pr] } });
  const notReady = `- <${pr}> is not ready to merge yet: no merge brief`;

  it('says the open pull request has no merge brief', () => {
    const text = renderStatus(onTap, steps, { brief: { pullRequest: pr } });
    assert.ok(text.split('\n').includes(notReady));
  });

  it('links the current brief instead (regression test)', () => {
    const brief = {
      comment: 9,
      pullRequest: pr,
      head: 'a'.repeat(40),
      digest: '0123456789abcdef',
    };
    const text = renderStatus(onTap, steps, { brief });
    assert.ok(text.includes(`- <${pr}> is ready to merge on \`aaaaaaaa\`: <${pr}#issuecomment-9>`));
    assert.doesNotMatch(text, /not ready to merge/);
  });
});

describe('renderStatus: a body the latest round left as it is (ADR 0227)', () => {
  const onTap = batch({ lane: { kind: 'on_tap', pullRequests: [pr] } });
  const render = (left?: { pullRequest: string; left: 'edited' | 'unmarked' }) =>
    renderStatus(onTap, steps, { left });

  const lines = (text: string) => text.split('\n');

  it('says so under its pull request, for an edited body and for one with no marker', () => {
    assert.ok(
      lines(render({ pullRequest: pr, left: 'edited' })).includes(
        `- <${pr}> is left as it is: its description was edited since Foedrum wrote it`,
      ),
    );
    assert.ok(
      lines(render({ pullRequest: pr, left: 'unmarked' })).includes(
        `- <${pr}> is left as it is: its description has no Foedrum marker`,
      ),
    );
  });

  it('says nothing when no round left it', () => {
    assert.doesNotMatch(render(), /description/);
  });
});

describe('renderStatus: a line per pull request, with all it says of it (#662)', () => {
  const onTap = batch({ lane: { kind: 'on_tap', pullRequests: [pr] } });
  /** The lines of the Pull requests section. */
  const section = (text: string): string[] =>
    text.slice(text.indexOf('**Pull requests**')).split('\n');

  it('names an open pull request with no merge brief once', () => {
    const text = renderStatus(onTap, steps, { brief: { pullRequest: pr } });
    assert.deepEqual(section(text), [
      '**Pull requests**',
      `- <${pr}> is not ready to merge yet: no merge brief`,
    ]);
  });

  it('joins its merge brief and the body left as it is on its one line', () => {
    const brief = { comment: 9, pullRequest: pr, head: 'a'.repeat(40), digest: '0123456789abcdef' };
    const text = renderStatus(onTap, steps, {
      brief,
      left: { pullRequest: pr, left: 'edited' },
    });
    assert.deepEqual(section(text), [
      '**Pull requests**',
      `- <${pr}> is ready to merge on \`aaaaaaaa\`: <${pr}#issuecomment-9>; is left as it is: its description was edited since Foedrum wrote it`,
    ]);
  });

  it('keeps a line of a pull request the lane does not list on its own, after the others (regression test)', () => {
    const other = 'https://github.com/alice/web/pull/9';
    const text = renderStatus(onTap, steps, { brief: { pullRequest: other } });
    assert.deepEqual(section(text), [
      '**Pull requests**',
      `- <${pr}>`,
      `- <${other}> is not ready to merge yet: no merge brief`,
    ]);
  });

  it('joins its pair conflicts and the checks on its head onto its one line (regression test)', () => {
    const head = 'a'.repeat(40);
    const [b, c] = ['https://github.com/alice/web/pull/13', 'https://github.com/alice/web/pull/14'];
    const checking = batch({
      lane: { kind: 'on_tap', pullRequests: [pr] },
      pullRequestChecks: { [pr]: { kind: 'pending', head, since: at } },
    });
    const pairs = [
      { pullRequest: pr, other: b, conflicts: ['src/app.ts'] },
      { pullRequest: pr, other: c, conflicts: ['lib.ts'] },
    ];
    const text = renderStatus(checking, steps, { open: { url: pr, head }, pairs });
    assert.deepEqual(section(text), [
      '**Pull requests**',
      `- <${pr}> conflicts with the open pull request <${b}> in src/app.ts; conflicts with the open pull request <${c}> in lib.ts; waits for its checks on \`aaaaaaaa\` since 2026-10-18 09:00 UTC`,
    ]);
  });

  it('names a pull request with nothing to say of it alone (regression test)', () => {
    assert.deepEqual(section(renderStatus(onTap, steps)), ['**Pull requests**', `- <${pr}>`]);
  });
});

describe('statusEffects: the body the latest round left, from the ledger (ADR 0227)', () => {
  const pushed = { branch: 'b', commit: 'c'.repeat(40), from: 'r' };
  const key = (effect: string) => JSON.stringify(['7-1', effect]);
  const onTap = batch({ lane: { kind: 'on_tap', pullRequests: [pr] } });
  const shown = async (effects: [string, unknown][], shownBatch = onTap): Promise<string> => {
    const comments = fakeComments('alice');
    const recipes = fakeRecipes({ nip: fakeRecipe({ steps }) });
    const now = () => new Date(at);
    const status = statusEffects({ brewery, comments: comments.host, recipes, clock: now });
    const state: State = {
      ...emptyState,
      batches: new Map([['7-1', shownBatch]]),
      effects: new Map([[key('pull_request'), pr], ...effects]),
    };
    const [due] = status.due(state, '7-1');
    await status.target.apply(effectKey.encode(due ?? assert.fail('no revision due')));
    return comments.comments[0]?.body ?? assert.fail('no status comment');
  };
  // On its one line, after the brief it has not got yet.
  const line = `- <${pr}> is not ready to merge yet: no merge brief; is left as it is: its description was edited since Foedrum wrote it`;

  it("shows the line when the latest round's body was left", async () => {
    const body = await shown([
      [key('push'), pushed],
      [key('push.2'), pushed],
      [key('body.2'), { left: 'edited' }],
    ]);
    assert.ok(body.split('\n').includes(line), body);
  });

  it('shows nothing for a body the latest round wrote, one a later round has not rendered yet, or once the pull request ended', async () => {
    const left: [string, unknown][] = [
      [key('push'), pushed],
      [key('push.2'), pushed],
      [key('body.2'), { left: 'edited' }],
    ];
    const ended = batch({
      lane: { kind: 'on_tap', pullRequests: [pr] },
      pullRequestEnds: { [pr]: 'merged' },
    });
    for (const body of [
      await shown([...left.slice(0, 2), [key('body.2'), { digest: 'a'.repeat(16) }]]),
      await shown([...left, [key('push.3'), pushed]]),
      await shown(left, ended),
    ]) {
      assert.doesNotMatch(body, /description/);
    }
  });
});

// A learning batch (repitch) goes on tap with no pull request to follow, but its write step opened
// one for each repository and the Brewery that took a change: the comment links every one of them.
describe('statusEffects: the pull requests the write step of a learning batch opened (ADR 1190f)', () => {
  const web = 'https://github.com/acme/web/pull/3';
  const api = 'https://github.com/acme/api/pull/8';
  const own = 'https://github.com/acme/brewery/pull/4';
  const key = (repo: string) =>
    effectKey.encode({
      batchId: '7-1',
      stepId: 'write',
      attempt: 1,
      effect: `pull_request:${repo}`,
    });
  type LeftOut = { id: string; why: string }[];
  /** The write step, finished with the pull requests `urls` as its output. */
  const written = (urls: string[], leftOut?: LeftOut): [string, Step] =>
    step('write', {
      phase: 'finished',
      finishedAt: at,
      startedAt: at,
      attempt: 1,
      deadlineAt: at,
      outcome: {
        kind: 'succeeded',
        output: { pullRequests: urls, ...(leftOut === undefined ? {} : { leftOut }) },
      },
    });
  const learned = (urls: string[], leftOut?: LeftOut): Batch =>
    batch({
      recipe: { name: 'repitch', reason: 'label', source: 'label' },
      lane: { kind: 'on_tap', pullRequests: [] },
      steps: new Map([written(urls, leftOut)]),
    });
  const shown = async (
    urls: string[],
    ledger: [string, string][],
    leftOut?: LeftOut,
  ): Promise<string[]> => {
    const comments = fakeComments('alice');
    const recipes = fakeRecipes({
      repitch: fakeRecipe({
        steps: ['approval', 'crop', 'write'],
        actions: { approval: 'gate', write: 'writeLearnings' },
        pullRequests: [],
      }),
    });
    const status = statusEffects({
      brewery,
      comments: comments.host,
      recipes,
      clock: () => new Date(at),
    });
    const state: State = {
      ...emptyState,
      batches: new Map([['7-1', learned(urls, leftOut)]]),
      effects: new Map(ledger),
    };
    const [due] = status.due(state, '7-1');
    await status.target.apply(effectKey.encode(due ?? assert.fail('no revision due')));
    return (comments.comments[0]?.body ?? assert.fail('no status comment')).split('\n');
  };
  /** The lines of the comment that link `url`, the step's own line excepted. */
  const linking = (lines: string[], url: string) =>
    lines.filter((line) => line.startsWith('- ') && line.includes(`<${url}>`));

  it('links each pull request it opened on a line of its own, the Brewery’s among them', async () => {
    const lines = await shown(
      [web, api, own],
      [
        [key('acme/web'), web],
        [key('acme/api'), api],
        [key('brewery'), own],
      ],
    );
    for (const url of [web, api, own]) {
      assert.equal(linking(lines, url).length, 1, `${url}\n${lines.join('\n')}`);
    }
    assert.ok(lines.includes('**Pull requests**'), lines.join('\n'));
  });

  it('does not say there is no pull request once it opened one', async () => {
    const lines = await shown([web], [[key('acme/web'), web]]);
    assert.equal(linking(lines, web).length, 1, lines.join('\n'));
    assert.doesNotMatch(lines.join('\n'), /no pull request/i);
  });

  it('names each accepted proposal the write step left out, with why, on one line and with no mention', async () => {
    const leftOut = [{ id: 'one-way', why: 'rule dup-a cannot\nbe read: @ann' }];
    for (const lines of [
      await shown([web], [[key('acme/web'), web]], leftOut),
      await shown([], [], leftOut),
    ]) {
      const at = lines.indexOf('**Accepted, but left out**');
      assert.ok(at >= 0, lines.join('\n'));
      assert.equal(lines[at + 1], '- `one-way`: rule dup-a cannot be read: ann');
    }
    assert.doesNotMatch((await shown([], [])).join('\n'), /left out/);
  });

  it('says no pull request when the write step opened none (regression test)', async () => {
    const lines = await shown([], []);
    assert.ok(lines.includes('No pull request.'), lines.join('\n'));
    assert.ok(!lines.includes('**Pull requests**'), lines.join('\n'));
  });
});

describe('statusEffects: the checks of a pull request its latest push left alone (ADR 0213, ADR 0219)', () => {
  const head = 'c'.repeat(40);
  const pushed = { branch: 'b', commit: head, from: 'r' };
  const key = (effect: string) => JSON.stringify(['7-1', effect]);
  const checked = batch({
    lane: { kind: 'on_tap', pullRequests: [pr] },
    pullRequestChecks: { [pr]: { kind: 'finished', head, checks: [] } },
    baseChecks: [{ pullRequest: pr, branch: 'main', tip: 'd'.repeat(40), head, conflicts: ['a'] }],
  });
  const shown = async (latest: unknown, shownBatch = checked): Promise<string> => {
    const comments = fakeComments('alice');
    const recipes = fakeRecipes({ nip: fakeRecipe({ steps }) });
    const status = statusEffects({
      brewery,
      comments: comments.host,
      recipes,
      clock: () => new Date(at),
    });
    const state: State = {
      ...emptyState,
      batches: new Map([['7-1', shownBatch]]),
      effects: new Map([
        [key('pull_request'), pr],
        [key('push'), pushed],
        [key('push.2'), latest],
      ]),
    };
    const [due] = status.due(state, '7-1');
    await status.target.apply(effectKey.encode(due ?? assert.fail('no revision due')));
    return comments.comments[0]?.body ?? assert.fail('no status comment');
  };

  it('shows the check line and the base-check line while the latest push pushed (regression test)', async () => {
    const body = await shown(pushed);
    assert.match(body, /has no checks on `cccccccc`/);
    assert.match(body, /conflicts with `main`/);
  });

  it('shows neither once the latest push found the branch moved or gone, was refused or was empty', async () => {
    for (const latest of [
      { ...pushed, moved: 'f'.repeat(40) },
      { ...pushed, gone: true },
      { ...pushed, refused: [{ commit: head, place: 'a.ts:1', kind: 'token' }] },
      { ...pushed, empty: true },
    ]) {
      const body = await shown(latest);
      assert.ok(body.split('\n').includes(`- <${pr}>`), body);
      assert.doesNotMatch(body, /has no checks|conflicts with/, JSON.stringify(latest));
    }
  });

  it('shows neither for another pull request of the lane while openOf reads one', async () => {
    const other = 'https://github.com/alice/web/pull/9';
    const both = batch({
      lane: { kind: 'on_tap', pullRequests: [other, pr] },
      pullRequestChecks: {
        [other]: { kind: 'finished', head, checks: [] },
        [pr]: { kind: 'pending', head, since: at },
      },
      baseChecks: [
        { pullRequest: other, branch: 'main', tip: 'd'.repeat(40), head, conflicts: ['a'] },
        { pullRequest: pr, branch: 'main', tip: 'd'.repeat(40), head, conflicts: ['b'] },
      ],
    });
    const body = await shown(pushed, both);
    const lines = body.split('\n');
    assert.ok(lines.includes(`- <${other}>`), body);
    assert.ok(!lines.some((line) => line.startsWith(`- <${other}> `)), body);
    // On its one line.
    assert.ok(
      lines.some((line) =>
        line.startsWith(
          `- <${pr}> conflicts with \`main\` at \`dddddddd\` in b; waits for its checks on \`cccccccc\` since 2026-10-18 09:00 UTC`,
        ),
      ),
      body,
    );
  });
});

describe("renderStatus and statusEffects: a link to the plan's out doc (#659)", () => {
  const stateBranchUrl = 'https://github.example/alice/brewery/blob/foedrum/state';
  const subOrder = {
    id: 'one',
    title: 'One',
    repo: 'alice/web',
    size: { lines: 10, mechanism: 'a flag' },
    doneWhen: ['a test passes'],
    touches: [{ path: 'src' }],
    recipe: 'nip',
    why: 'small',
    ready: true,
  };
  const planOutput = { status: 'done', summary: 'Planned', subOrders: [subOrder] };
  const planned = (attempt: number, assumptions: string[]): Attempt => ({
    phase: 'finished',
    finishedAt: '2026-10-15T12:00:00.000Z',
    startedAt: '2026-10-15T12:00:00.000Z',
    attempt,
    deadlineAt: at,
    outcome: { kind: 'succeeded', output: { ...planOutput, assumptions } },
  });
  const section = (text: string): string[] => {
    const lines = text.split('\n');
    const from = lines.indexOf('**Assumptions**');
    if (from < 0) return [];
    const to = lines.indexOf('', from);
    return lines.slice(from, to < 0 ? undefined : to);
  };
  const rendered = (batched: Batch, branch?: string): string =>
    renderStatus(batched, steps, { stateBranchUrl: branch });

  it("ends the Assumptions with a link to the out doc of the plan's latest attempt that succeeded", () => {
    const text = rendered(
      batch({
        steps: new Map([
          step('plan', planned(1, ['Old']), planned(2, ['Kept the flag']), failed(3, 'no')),
          step('brew', done(1, ['Port 8080 is free'])),
        ]),
      }),
      stateBranchUrl,
    );
    assert.deepEqual(section(text), [
      '**Assumptions**',
      '- `plan`: Kept the flag',
      `- \`plan\`: full plan: [7-1/plan-2.md](<${stateBranchUrl}/batches/7-1/plan-2.md>)`,
      '- `brew`: Port 8080 is free',
    ]);
  });

  it('shows every report left out of a ticket, first and past the ten assumptions of its step (ADR 2418)', () => {
    const left = (n: number) => `#${n} does not stand: take the label foedrum:grouped off it`;
    const plain = Array.from({ length: 12 }, (_, i) => `Kept flag ${i + 1}`);
    const text = rendered(
      batch({ steps: new Map([step('brew', done(1, [...plain, left(8), left(9)]))]) }),
    );
    assert.deepEqual(section(text), [
      '**Assumptions**',
      ...[8, 9].map(
        (n) => `- \`brew\`: \\#${n} does not stand: take the label foedrum:grouped off it`,
      ),
      ...plain.slice(0, 10).map((line) => `- \`brew\`: ${line}`),
      '- `brew`: and 2 more',
    ]);
  });

  it('links no step whose out doc is no plan: regression test', () => {
    const text = rendered(
      batch({ steps: new Map([step('brew', done(1, ['Port 8080 is free']))]) }),
      stateBranchUrl,
    );
    assert.deepEqual(section(text), ['**Assumptions**', '- `brew`: Port 8080 is free']);
  });

  it('links no plan step that has not succeeded, which has no assumptions to end: regression test', () => {
    const text = rendered(
      batch({ steps: new Map([step('plan', failed(1, 'the out doc plan.md is invalid'))]) }),
      stateBranchUrl,
    );
    assert.doesNotMatch(text, /full plan|foedrum\/state/);
  });

  it('links no plan that succeeded without assumptions, which has no section to end: regression test', () => {
    const text = rendered(
      batch({ steps: new Map([step('plan', planned(1, []))]) }),
      stateBranchUrl,
    );
    assert.deepEqual(section(text), []);
    assert.doesNotMatch(text, /full plan/);
  });

  it('reads as before without a plan: regression test', () => {
    const plain = batch({ steps: new Map([step('plan', done(1, ['Kept the flag']))]) });
    assert.deepEqual(section(rendered(plain, stateBranchUrl)), section(rendered(plain)));
  });

  it('links the out doc on the state branch the driver was given', async () => {
    const recipes = fakeRecipes({ nip: fakeRecipe({ steps: ['plan', 'brew'] }) });
    const store = openSqliteEventStore(':memory:');
    const comments = fakeComments('alice');
    const now = new Date(at);
    try {
      const log = createCommandLog({ store, recipes });
      const issue = (command: Parameters<CommandLog['issue']>[0]): void => {
        const decision = log.issue(command, now);
        assert.equal(decision.kind, 'accepted', JSON.stringify(decision));
      };
      const ref = { batchId: '7-1', stepId: 'plan', attempt: 1 };
      issue({ kind: 'order', batchId: '7-1', order: { issue: 7 } });
      issue({ kind: 'route', batchId: '7-1', recipe: 'nip', reason: 'label', source: 'label' });
      issue({
        kind: 'record',
        event: eventBuilders['step.started']({ at: '2026-10-15T12:00:00.000Z', ...ref }),
      });
      const output = { ...planOutput, assumptions: ['Kept the flag'] };
      issue({ kind: 'finish', ...ref, ending: { kind: 'succeeded', output } });
      const driver = await openDriver({
        store,
        runner: { start: () => assert.fail('no attempt starts'), progress: () => undefined },
        recipes,
        clock: () => now,
        lock: () => fakeLock('cellar'),
        takes: () => true,
        stateBranch: { flush: async () => ({ kind: 'unchanged' }) },
        limits: () => defaultLimits,
        effects: statusEffects({
          brewery,
          comments: comments.host,
          recipes,
          clock: () => now,
          stateBranchUrl,
        }),
        report: () => undefined,
      });
      try {
        await driver.applyEffects();
      } finally {
        driver.close();
      }
      const body = comments.comments[0]?.body ?? assert.fail('no status comment');
      assert.ok(
        section(body).includes(
          `- \`plan\`: full plan: [7-1/plan-1.md](<${stateBranchUrl}/batches/7-1/plan-1.md>)`,
        ),
        body,
      );
    } finally {
      store.close();
    }
  });
});

describe('renderStatus: a plan that waits for its review (#658)', () => {
  const stateBranchUrl = 'https://github.example/alice/brewery/blob/foedrum/state';
  const planComment = 'https://github.example/alice/brewery/issues/7#issuecomment-41';
  const subOrder = {
    id: 'one',
    title: 'One',
    repo: 'alice/web',
    size: { lines: 10, mechanism: 'a flag' },
    doneWhen: ['a test passes'],
    touches: [{ path: 'src' }],
    recipe: 'nip',
    why: 'small',
    ready: true,
  };
  const planned = (attempt: number, assumptions: string[]): Attempt => ({
    phase: 'finished',
    finishedAt: '2026-10-15T12:00:00.000Z',
    startedAt: '2026-10-15T12:00:00.000Z',
    attempt,
    deadlineAt: at,
    outcome: {
      kind: 'succeeded',
      output: { status: 'done', summary: 'Planned', assumptions, subOrders: [subOrder] },
    },
  });
  const review = stuck({ kind: 'plan_review', stepId: 'plan', attempt: 2 });
  const rendered = (batched: Batch): string =>
    renderStatus(batched, ['plan'], { stateBranchUrl, planComment });
  /** The step list's line of `id`, after its mark. */
  const stepOf = (text: string, id: string): string =>
    text
      .split('\n')
      .find((line) => line.startsWith('- ') && line.split(' ')[2]?.startsWith(`\`${id}\``)) ?? '';
  const section = (text: string): string[] => {
    const lines = text.split('\n');
    const from = lines.indexOf('**Assumptions**');
    if (from < 0) return [];
    const to = lines.indexOf('', from);
    return lines.slice(from, to < 0 ? undefined : to);
  };

  it('says the batch is Stuck with its plan ready for review, not on tap, with the next step by hand', () => {
    const text = rendered(
      batch({
        lane: review,
        steps: new Map([step('plan', failed(1, 'no'), planned(2, ['Kept the flag.']))]),
      }),
    );
    const lines = text.split('\n');
    const lane = lines.findIndex((line) => line.startsWith('🔔 **Waiting for you**'));
    assert.deepEqual(lines.slice(lane, lane + 3), [
      `🔔 **Waiting for you**: approve the plan: [plan comment](<${planComment}>)`,
      'Next: read the plan and its assumptions; sign it off with `foedrum approve 7`, correct it in a session with `foedrum lauter 7`, plan it again with `foedrum retry 7`, or end it with `foedrum cancel 7`.',
      '',
    ]);
    assert.doesNotMatch(text, /Running|Done|No pull request/);
  });

  it('says on tap who approved the plan, and from where (#588)', () => {
    const text = rendered(
      batch({
        lane: { kind: 'on_tap', pullRequests: [] },
        steps: new Map([step('plan', planned(2, ['Kept the flag.']))]),
        approval: {
          stepId: 'plan',
          attempt: 2,
          plan: '0123456789abcdef',
          by: 'grace',
          via: 'plugin',
          at,
        },
      }),
    );
    assert.ok(
      text
        .split('\n')
        .includes('🍺 **Running**: the sub-orders brew; plan approved by a person (plugin)'),
      text,
    );
    assert.doesNotMatch(text, /Waiting for you/);
  });

  it('names on tap the login gh uses for who approved the plan, not the user name the approval recorded (ADR 0509)', () => {
    const approved = batch({
      lane: { kind: 'on_tap', pullRequests: [] },
      steps: new Map([step('plan', planned(2, ['Kept the flag.']))]),
      approval: {
        stepId: 'plan',
        attempt: 2,
        plan: '0123456789abcdef',
        by: 'jdoe-mbp',
        via: 'terminal',
        at,
      },
    });
    const text = renderStatus(approved, ['plan'], { login: 'octocat' });
    assert.ok(
      text
        .split('\n')
        .includes('🍺 **Running**: the sub-orders brew; plan approved by octocat (terminal)'),
      text,
    );
    assert.doesNotMatch(text, /jdoe-mbp/);
  });

  it('escapes on tap the login of who approved the plan as any text, not as a mention or emphasis (ADR 0509)', () => {
    const approved = batch({
      lane: { kind: 'on_tap', pullRequests: [] },
      steps: new Map([step('plan', planned(2, ['Kept the flag.']))]),
      approval: {
        stepId: 'plan',
        attempt: 2,
        plan: '0123456789abcdef',
        by: 'jdoe-mbp',
        via: 'terminal',
        at,
      },
    });
    const text = renderStatus(approved, ['plan'], { login: '@octo_cat' });
    assert.ok(
      text
        .split('\n')
        .includes(
          '🍺 **Running**: the sub-orders brew; plan approved by &#64;octo\\_cat (terminal)',
        ),
      text,
    );
  });

  it('names on tap the sub-issues an approved plan opened, once all are (ADR 0285)', () => {
    const approved = batch({
      lane: { kind: 'on_tap', pullRequests: [] },
      steps: new Map([step('plan', planned(2, ['Kept the flag.']))]),
      approval: {
        stepId: 'plan',
        attempt: 2,
        plan: '0123456789abcdef',
        by: 'grace',
        via: 'plugin',
        at,
      },
    });
    const withSubIssues = (subIssues?: readonly number[]): string =>
      renderStatus(approved, ['plan'], { stateBranchUrl, planComment, subIssues });
    assert.ok(
      withSubIssues([8, 9, 10])
        .split('\n')
        .includes(
          '🍺 **Running**: the sub-orders brew (#8, #9, #10); plan approved by a person (plugin)',
        ),
      withSubIssues([8, 9, 10]),
    );
    assert.ok(
      withSubIssues()
        .split('\n')
        .includes('🍺 **Running**: the sub-orders brew; plan approved by a person (plugin)'),
    );
  });

  /** Batch 7-1 on tap, its plan approved and no pull request of its own. */
  const signedOff = (): Batch =>
    batch({
      lane: { kind: 'on_tap', pullRequests: [] },
      steps: new Map([step('plan', planned(2, ['Kept the flag.']))]),
      approval: {
        stepId: 'plan',
        attempt: 2,
        plan: '0123456789abcdef',
        by: 'grace',
        via: 'plugin',
        at,
      },
    });

  it('names on tap the sub-orders of a running plan that waits for an issue', () => {
    const awaited = [{ issue: 3 }];
    const text = renderStatus(signedOff(), ['plan'], { subIssues: [8, 9], awaited });
    assert.ok(
      text
        .split('\n')
        .includes(
          '🍺 **Running**: plan approved by a person (plugin), waits for #3; sub-orders (#8, #9)',
        ),
      text,
    );
  });

  it('says no approver on a waiting-for-you line of a plan that waits for no issue', () => {
    const subOrderPulls = [
      { subOrder: 8, repo: 'alice/web', state: 'none', left: 'needs refinement' } as const,
    ];
    const text = renderStatus(signedOff(), ['plan'], { subOrderPulls });
    assert.ok(
      text.split('\n').includes('🔔 **Waiting for you**: see to what keeps the order open'),
      text,
    );
  });

  it('shows one line per assumption of a plan: its first sentence, cut at a word near 120 characters', () => {
    const long = `${'word '.repeat(40)}end of a long sentence. A second sentence.`;
    const text = rendered(
      batch({
        lane: review,
        steps: new Map([
          step('plan', planned(2, ['Kept the flag. It was simpler than a new one.', long])),
        ]),
      }),
    );
    const [, first, second] = section(text);
    assert.equal(first, '- `plan`: Kept the flag.');
    const cut = second?.slice('- `plan`: '.length) ?? '';
    assert.ok(cut.endsWith('word…'), cut);
    assert.ok(cut.length <= 121 && cut.length >= 100, `${cut.length}: ${cut}`);
  });

  it('names no plan comment before it exists, on the lane and after the assumptions: regression test (#658)', () => {
    const text = renderStatus(
      batch({ lane: review, steps: new Map([step('plan', planned(2, ['Kept the flag.']))]) }),
      ['plan'],
      { stateBranchUrl },
    );
    assert.match(text, /^🔔 \*\*Waiting for you\*\*: approve the plan: `plan` #2$/m);
    assert.equal(
      section(text).at(-1),
      `- \`plan\`: full plan: [7-1/plan-2.md](<${stateBranchUrl}/batches/7-1/plan-2.md>)`,
    );
  });

  it('cuts a first sentence with no blank at 120 characters: regression test (#658)', () => {
    const text = rendered(
      batch({ lane: review, steps: new Map([step('plan', planned(2, ['x'.repeat(400)]))]) }),
    );
    assert.equal(section(text)[1], `- \`plan\`: ${'x'.repeat(120)}…`);
  });

  it('ends a sentence only at a `.`, `!` or `?` before a blank or the end: regression test (#658)', () => {
    const text = rendered(
      batch({
        lane: review,
        steps: new Map([
          step(
            'plan',
            planned(2, [
              'Use v1.2 of the API. Not v2.',
              'Is it safe? Yes.',
              'Stop! Now.',
              'No end',
            ]),
          ),
        ]),
      }),
    );
    assert.deepEqual(section(text).slice(1, 5), [
      '- `plan`: Use v1.2 of the API.',
      '- `plan`: Is it safe?',
      '- `plan`: Stop\\!',
      '- `plan`: No end',
    ]);
  });

  it("ends a plan's assumptions with links to its out doc and to its plan comment", () => {
    const text = rendered(
      batch({ lane: review, steps: new Map([step('plan', planned(2, ['Kept the flag.']))]) }),
    );
    assert.equal(
      section(text).at(-1),
      `- \`plan\`: full plan: [7-1/plan-2.md](<${stateBranchUrl}/batches/7-1/plan-2.md>); [plan comment](<${planComment}>)`,
    );
  });

  it('links no out doc of a step that wrote none, as a check step (#658)', () => {
    // A check step and the red proof end with no output, and keep no out doc.
    const checked: Attempt = {
      phase: 'finished',
      finishedAt: '2026-10-15T12:00:00.000Z',
      startedAt: '2026-10-15T12:00:00.000Z',
      attempt: 1,
      deadlineAt: at,
      outcome: { kind: 'succeeded', output: null },
    };
    const text = rendered(
      batch({
        lane: review,
        steps: new Map([step('plan', planned(2, ['Kept the flag.'])), step('green', checked)]),
      }),
    );
    assert.equal(stepOf(text, 'green'), '- ✅ `green`: done');
    assert.match(stepOf(text, 'plan'), /done, its report: \[/);
  });

  it('links no out doc of an action step, which writes none, as openPullRequest (#658)', () => {
    // The driver ends an action's attempt with what it did, never an out doc.
    const opened: Attempt = {
      phase: 'finished',
      finishedAt: '2026-10-15T12:00:00.000Z',
      startedAt: '2026-10-15T12:00:00.000Z',
      attempt: 1,
      deadlineAt: at,
      outcome: { kind: 'succeeded', output: { pullRequest: pr } },
    };
    const text = rendered(batch({ lane: review, steps: new Map([step('pr', opened)]) }));
    assert.equal(stepOf(text, 'pr'), '- ✅ `pr`: done');
  });

  it("links each step's out doc on its line: the plan's as it reads, another's in its plain view", () => {
    const text = rendered(
      batch({
        lane: review,
        steps: new Map([
          step('plan', planned(2, ['Kept the flag.'])),
          step('brew', failed(1, 'no'), done(2), failed(3, 'no')),
          step('taste', done(1)),
        ]),
      }),
    );
    assert.equal(
      stepOf(text, 'plan'),
      `- ✅ \`plan\`: done, its report: [plan-2.md](<${stateBranchUrl}/batches/7-1/plan-2.md>)`,
    );
    assert.equal(stepOf(text, 'brew'), '- ❌ `brew`: attempt 3 failed: no');
    assert.equal(
      stepOf(text, 'taste'),
      `- ✅ \`taste\`: done, its report: [taste-1.md](<${stateBranchUrl}/batches/7-1/taste-1.md?plain=1>)`,
    );
  });

  it("a status comment links a step's out doc by its place on the state branch", () => {
    const text = rendered(
      batch({
        lane: review,
        steps: new Map([step('plan', planned(1, ['Kept the flag.'])), step('fine', done(3))]),
      }),
    );
    assert.equal(
      stepOf(text, 'fine'),
      `- ✅ \`fine\`: done, its report: [fine-3.md](<${stateBranchUrl}/batches/7-1/fine-3.md?plain=1>)`,
    );
    assert.equal(
      section(text).at(-1),
      `- \`plan\`: full plan: [7-1/plan-1.md](<${stateBranchUrl}/batches/7-1/plan-1.md>); [plan comment](<${planComment}>)`,
    );
  });

  it("the status comment names each step's report in plain words (ADR 0386)", () => {
    const checked: Attempt = {
      phase: 'finished',
      finishedAt: '2026-10-15T12:00:00.000Z',
      startedAt: '2026-10-15T12:00:00.000Z',
      attempt: 1,
      deadlineAt: at,
      outcome: { kind: 'succeeded', output: null },
    };
    const text = rendered(
      batch({ steps: new Map([step('taste', done(2)), step('green', checked)]) }),
    );
    assert.equal(stepOf(text, 'plan'), '- ⬜ `plan`: not run yet');
    assert.equal(
      stepOf(text, 'taste'),
      `- ✅ \`taste\`: done, its report: [taste-2.md](<${stateBranchUrl}/batches/7-1/taste-2.md?plain=1>)`,
    );
    assert.equal(stepOf(text, 'green'), '- ✅ `green`: done');
  });

  it('the status comment says which label chose the recipe and which steps ran, in plain words (ADR 0386)', () => {
    const lines = rendered(
      batch({
        steps: new Map([step('taste', done(2))]),
        path: [{ stepId: 'taste', attempt: 2 }],
      }),
    ).split('\n');
    assert.ok(
      lines.includes("Recipe **nip**, chosen by the issue's `recipe:nip` label"),
      lines.join('\n'),
    );
    assert.ok(
      lines.includes('Steps run, in order (#n is the nth try of a step): `taste #2` ✅'),
      lines.join('\n'),
    );
  });

  describe("the status comment says whether the person agreed with the Innkeeper's suggestion (ADR 0449)", () => {
    const answered = (name: string, suggested: string): Batch =>
      batch({
        recipe: {
          name,
          reason: `the answer at innkeep: ${name}`,
          source: 'human',
          by: 'ann',
          via: 'terminal',
          askedBy: 'innkeep',
          suggested,
        } as NonNullable<Batch['recipe']>,
      });

    it('names the recipe the Innkeeper suggested and the one the person chose, when they differ', () => {
      const text = rendered(answered('deep-brew', 'nip'));
      assert.ok(text.includes('Innkeeper suggested nip; you chose deep-brew'), text);
      assert.ok(!text.includes("the Innkeeper's"), text);
    });

    it("says the person chose the Innkeeper's recipe when they took the suggestion", () => {
      const text = rendered(answered('nip', 'nip'));
      assert.ok(text.includes("you chose the Innkeeper's nip"), text);
      assert.ok(!text.includes('Innkeeper suggested'), text);
    });

    it('says nothing of the Innkeeper for a recipe a person chose with foedrum recipe: regression test', () => {
      const byHand = batch({
        recipe: { name: 'nip', reason: 'one file', source: 'human', by: 'ann', via: 'terminal' },
      });
      const lines = rendered(byHand).split('\n');
      assert.ok(
        lines.includes('Recipe **nip**, chosen by ann (terminal): one file'),
        lines.join('\n'),
      );
      assert.ok(!lines.some((line) => /Innkeeper/.test(line)), lines.join('\n'));
    });

    it("says nothing of the Innkeeper for the router's default, which no question asked: regression test", () => {
      const reason = "the Brewery's default recipe, for an issue with no recipe label";
      const byDefault = batch({ recipe: { name: 'mash-in', reason, source: 'router' } });
      const lines = rendered(byDefault).split('\n');
      assert.ok(
        lines.includes(`Recipe **mash-in**, chosen by the router: ${reason}`),
        lines.join('\n'),
      );
      assert.ok(
        !lines.some((line) => /Innkeeper suggested|you chose/.test(line)),
        lines.join('\n'),
      );
    });
  });

  it("a human gate's Stuck line asks for a go, not a plan's review (ADR 0383)", () => {
    const gate: Attempt = {
      phase: 'finished',
      finishedAt: '2026-10-15T12:00:00.000Z',
      startedAt: '2026-10-15T12:00:00.000Z',
      attempt: 1,
      deadlineAt: at,
      outcome: { kind: 'succeeded', output: { gate: 'human' } },
    };
    const lane = stuck({ kind: 'plan_review', stepId: 'approval', attempt: 1 });
    const lines = rendered(batch({ lane, steps: new Map([step('approval', gate)]) })).split('\n');
    assert.ok(
      lines.includes('🔔 **Waiting for you**: give your go: run `foedrum approve 7`'),
      lines.join('\n'),
    );
  });

  it("the status comment shows a session's open time without milliseconds or a T (ADR 0386)", () => {
    const session: Attempt = {
      phase: 'started',
      startedAt: '2026-10-15T12:00:00.000Z',
      attempt: 1,
      deadlineAt: at,
      interactiveSince: '2026-11-12T13:36:00.098Z',
    };
    const text = rendered(batch({ steps: new Map([step('refine', session)]) }));
    assert.equal(
      stepOf(text, 'refine'),
      '- ▶️ `refine`: session open since 2026-11-12 13:36 UTC, attempt 1',
    );
  });

  it('the plan_review Stuck line links the plan comment by name', () => {
    const text = rendered(
      batch({ lane: review, steps: new Map([step('plan', planned(2, ['Kept the flag.']))]) }),
    );
    assert.ok(
      text
        .split('\n')
        .includes(`🔔 **Waiting for you**: approve the plan: [plan comment](<${planComment}>)`),
      text,
    );
  });

  it('a labelled link keeps a parenthesis or a space in its URL inside the link', () => {
    assert.equal(
      labelled('7-1/plan-2.md', 'https://github.example/a b)/plan-2.md'),
      '[7-1/plan-2.md](<https://github.example/a%20b)/plan-2.md>)',
    );
    assert.equal(
      labelled('plan comment', 'https://github.example/x#a>b c'),
      '[plan comment](<https://github.example/x#a%3Eb%20c>)',
    );
  });

  it('escapes the text of a labelled link: regression test (#778)', () => {
    assert.equal(
      labelled('a]b *c* @d', 'https://github.example/x'),
      '[a\\]b \\*c\\* &#64;d](<https://github.example/x>)',
    );
  });

  it("keeps a pull request's link an autolink beside a labelled out doc: regression test (#778)", () => {
    const text = rendered(
      batch({
        lane: { kind: 'conditioning', on: { kind: 'merge', pullRequest: pr }, remindAt: at },
        steps: new Map([step('taste', done(1))]),
      }),
    );
    assert.ok(text.includes(`the merge of <${pr}>`), text);
  });

  it('escapes what a brewer wrote next to a labelled link: regression test (#778)', () => {
    const text = rendered(
      batch({
        lane: review,
        steps: new Map([step('plan', planned(1, ['Use [x](<y>) *now* @alice.']))]),
      }),
    );
    assert.equal(section(text)[1], '- `plan`: Use \\[x\\](&lt;y&gt;) \\*now\\* &#64;alice.');
  });
});

describe('the Next line of a status comment that waits on the person (#777)', () => {
  const other = 'https://github.com/alice/lib/pull/3';
  const approval = {
    stepId: 'plan',
    attempt: 1,
    plan: '0123456789abcdef',
    by: 'grace',
    via: 'terminal',
    at,
  } as const;
  const render = (
    rendered: Batch,
    subOrderPulls: readonly SubOrderRow[] = [],
    subIssues?: readonly number[],
  ): string => renderStatus(rendered, steps, { subIssues, subOrderPulls });
  /** The last line of the comment's first block, the lane's, which a cut never drops. */
  const nextOf = (text: string): string | undefined => text.split('\n\n')[1]?.split('\n').at(-1);

  it('an on-tap status comment with a pull request ends with Next: review and merge it', () => {
    const lane: Lane = { kind: 'on_tap', pullRequests: [pr, other] };
    // With no brief and none Foedrum follows, each is merged without one.
    const none = ': review and merge it without a merge brief, or mark it ready yourself';
    assert.equal(
      nextOf(render(batch({ lane }))),
      `Next: Foedrum follows <${pr}> no more${none}; Foedrum follows <${other}> no more${none}.`,
    );
    // The one that merged is not named; once both ended, nothing waits on the person.
    const merged = batch({ lane, pullRequestEnds: { [pr]: 'merged' } });
    assert.equal(nextOf(render(merged)), `Next: Foedrum follows <${other}> no more${none}.`);
    const ended = batch({ lane, pullRequestEnds: { [pr]: 'merged', [other]: 'closed' } });
    assert.doesNotMatch(render(ended), /Next:/);
  });

  it("a split order's status comment says Next: nothing to do while its sub-orders brew", () => {
    const split = batch({ lane: { kind: 'on_tap', pullRequests: [] }, approval });
    const rows: SubOrderRow[] = [
      { subOrder: 16, repo: 'alice/web', state: 'none', now: { kind: 'running' } },
      {
        subOrder: 15,
        repo: 'alice/lib',
        pullRequest: other,
        state: 'open',
        now: { kind: 'waiting', for: { kind: 'merge', pullRequests: [other] } },
      },
    ];
    assert.equal(
      nextOf(render(split, rows)),
      'Next: nothing to do; the sub-orders brew (#16, #15), and each pull request comes to you to merge.',
    );
    // Before the rows are read, the sub-issues the plan opened.
    assert.equal(
      nextOf(render(split, [], [8, 9])),
      'Next: nothing to do; the sub-orders brew (#8, #9), and each pull request comes to you to merge.',
    );
    // A sub-order that keeps the order open waits on the person; a done order on nobody.
    const left: SubOrderRow[] = [
      { subOrder: 16, repo: 'alice/web', pullRequest: pr, state: 'closed', left: 'cancelled' },
      { subOrder: 15, repo: 'alice/lib', pullRequest: other, state: 'merged' },
    ];
    assert.equal(nextOf(render(split, left)), 'Next: see to what keeps the order open (#16).');
    const done: SubOrderRow[] = [
      { subOrder: 16, repo: 'alice/web', pullRequest: pr, state: 'merged' },
      { subOrder: 15, repo: 'alice/lib', pullRequest: other, state: 'merged' },
    ];
    assert.doesNotMatch(render(split, done), /Next:/);
  });

  it("a split order's Next line names no dropped sub-order among those that brew (ADR 1570)", () => {
    const split = batch({ lane: { kind: 'on_tap', pullRequests: [] }, approval });
    const rows: SubOrderRow[] = [
      { subOrder: 16, repo: 'alice/web', state: 'dropped' },
      {
        subOrder: 15,
        repo: 'alice/lib',
        pullRequest: other,
        state: 'open',
        now: { kind: 'waiting', for: { kind: 'merge', pullRequests: [other] } },
      },
    ];
    assert.equal(
      nextOf(render(split, rows)),
      'Next: nothing to do; the sub-orders brew (#15), and each pull request comes to you to merge.',
    );
  });

  it("a split order's Next line keeps the order of the sub-orders that brew around a dropped one (ADR 1570)", () => {
    const split = batch({ lane: { kind: 'on_tap', pullRequests: [] }, approval });
    const rows: SubOrderRow[] = [
      { subOrder: 17, repo: 'alice/web', state: 'none', now: { kind: 'running' } },
      { subOrder: 16, repo: 'alice/web', state: 'dropped' },
      { subOrder: 15, repo: 'alice/lib', state: 'none', now: { kind: 'running' } },
    ];
    assert.equal(
      nextOf(render(split, rows)),
      'Next: nothing to do; the sub-orders brew (#17, #15), and each pull request comes to you to merge.',
    );
  });

  it("a question's status comment ends with Next: answer it", () => {
    const question = (q: string) => ({
      q,
      options: ['a', 'b'],
      recommended: 'a',
      whyBlocking: 'x',
    });
    const lane: Lane = {
      kind: 'stuck',
      reason: {
        kind: 'needs_input',
        stepId: 'plan',
        questions: [question('Which port?'), question('Which host?')],
      },
      options: ['answer', 'retry', 'cancel'],
      remindAt: at,
    };
    assert.equal(
      nextOf(render(batch({ lane }))),
      `Next: answer the questions above with \`foedrum answer 7 <answer 1> <answer 2>\`, ${retryOrCancel('7', 'or get it moving with')}.`,
    );
  });

  it('a question whose only option is the answer ends with Next: answer it, and nothing more: regression test', () => {
    const question = { q: 'Which port?', options: ['a', 'b'], recommended: 'a', whyBlocking: 'x' };
    const lane: Lane = {
      kind: 'stuck',
      reason: { kind: 'needs_input', stepId: 'plan', questions: [question] },
      options: ['answer'],
      remindAt: at,
    };
    assert.equal(
      nextOf(render(batch({ lane }))),
      'Next: answer the questions above with `foedrum answer 7 <answer 1>`.',
    );
  });

  it("a batch waiting at a human gate's go is told to approve or cancel, not to read a plan (ADR 0383)", () => {
    const lane: Lane = {
      kind: 'stuck',
      reason: { kind: 'plan_review', stepId: 'approval', attempt: 1 },
      options: ['approve', 'lauter', 'retry', 'recipe', 'cancel'],
      remindAt: at,
    };
    const gate: Attempt = {
      phase: 'finished',
      finishedAt: '2026-10-15T12:00:00.000Z',
      startedAt: '2026-10-15T12:00:00.000Z',
      attempt: 1,
      deadlineAt: at,
      outcome: { kind: 'succeeded', output: { gate: 'human' } },
    };
    assert.equal(
      nextOf(render(batch({ lane, steps: new Map([step('approval', gate)]) }))),
      'Next: go on with `foedrum approve 7`, or end it with `foedrum cancel 7`.',
    );
  });

  it("a plan waiting for its review names on its Next line the options the plan's commands leave out", () => {
    const lane: Lane = {
      kind: 'stuck',
      reason: { kind: 'plan_review', stepId: 'plan', attempt: 1 },
      options: ['approve', 'lauter', 'retry', 'recipe', 'cancel'],
      remindAt: at,
    };
    assert.equal(
      nextOf(render(batch({ lane }))),
      `Next: ${planNextStep('7', code)} Its other option: \`recipe\`.`,
    );
  });

  it('names every option the plan commands leave out, in the plural: regression test', () => {
    const lane: Lane = {
      kind: 'stuck',
      reason: { kind: 'plan_review', stepId: 'plan', attempt: 1 },
      options: ['approve', 'lauter', 'retry', 'recipe', 'skip', 'cancel'],
      remindAt: at,
    };
    assert.equal(
      nextOf(render(batch({ lane }))),
      `Next: ${planNextStep('7', code)} Its other options: \`recipe\`, \`skip\`.`,
    );
  });

  it('a split order with no sub-order read yet says its sub-orders brew, unnumbered: regression test', () => {
    const split = batch({ lane: { kind: 'on_tap', pullRequests: [] }, approval });
    assert.equal(
      nextOf(render(split)),
      'Next: nothing to do; the sub-orders brew, and each pull request comes to you to merge.',
    );
  });

  it("a rack batch on tap after its gate's approval says no plan was approved and has no Next line (ADR 0383)", () => {
    const gate = { ...approval, stepId: 'approval' };
    const steps: Batch['steps'] = new Map([
      [
        'approval',
        {
          id: 'approval',
          inputs: [],
          attempts: new Map([
            [
              1,
              {
                phase: 'finished',
                finishedAt: '2026-10-15T12:00:00.000Z',
                startedAt: '2026-10-15T12:00:00.000Z',
                attempt: 1,
                deadlineAt: at,
                outcome: { kind: 'succeeded', output: { gate: 'human' } },
              },
            ],
          ]),
        },
      ],
    ]);
    const text = render(
      batch({ lane: { kind: 'on_tap', pullRequests: [] }, approval: gate, steps }),
    );
    assert.ok(text.split('\n').includes('🍻 **Done**: no pull request'), text);
    assert.doesNotMatch(text, /plan approved|sub-orders|Next:/);
  });

  it('a batch on tap with no pull request and no approved plan has no Next line: regression test', () => {
    assert.doesNotMatch(render(batch({ lane: { kind: 'on_tap', pullRequests: [] } })), /Next:/);
  });

  it('a status comment cut to length keeps its Next line', () => {
    const many = Array.from({ length: 400 }, (_, i) => `s${i}`);
    const reason: StuckReason = { kind: 'waiting_for_session', stepId: 's0' };
    const text = renderStatus(
      batch({
        lane: stuck(reason),
        steps: new Map(many.map((id) => step(id, failed(1, '@'.repeat(300))))),
      }),
      many,
    );
    assert.match(text, /the rest is cut/);
    assert.equal(nextOf(text), `${retryOrCancel('7')}.`);
  });
});

describe('the Next line of a pull request follows its merge brief (#940)', () => {
  const head = 'a'.repeat(40);
  const other = 'https://github.com/alice/lib/pull/3';
  const third = 'https://github.com/alice/api/pull/4';
  const onTap = (fields: Partial<Batch> = {}): Batch =>
    batch({ lane: { kind: 'on_tap', pullRequests: [pr] }, ...fields });
  const followed = { url: pr, head, branch: 'foedrum/7' };
  const briefOn = (url: string) => ({
    comment: 9,
    pullRequest: url,
    head,
    digest: '0123456789abcdef',
  });
  const render = (
    rendered: Batch,
    brief?: NonNullable<Parameters<typeof renderStatus>[2]>['brief'],
    open?: NonNullable<Parameters<typeof renderStatus>[2]>['open'],
  ): string => renderStatus(rendered, steps, { brief, open });
  /** The last line of the comment's first block, the lane's, which a cut never drops. */
  const nextOf = (text: string): string | undefined => text.split('\n\n')[1]?.split('\n').at(-1);
  const waits = (url: string): string =>
    `wait for <${url}>'s merge brief: it comes once \`foedrum serve\` reads its checks passed on \`aaaaaaaa\``;

  it('says to merge a pull request only once its merge brief is there', () => {
    const pending = onTap({ pullRequestChecks: { [pr]: { kind: 'pending', head, since: at } } });
    const before = nextOf(render(pending, { pullRequest: pr }, followed));
    assert.equal(before, `Next: ${waits(pr)}.`);
    assert.doesNotMatch(before ?? '', /merge </);
    const passed = onTap({ pullRequestChecks: { [pr]: { kind: 'finished', head, checks: [] } } });
    assert.equal(nextOf(render(passed, briefOn(pr), followed)), `Next: review and merge <${pr}>.`);
  });

  it('says to wait for the brief of a pull request Foedrum follows whose checks failed', () => {
    const failing = onTap({
      pullRequestChecks: {
        [pr]: {
          kind: 'finished',
          head,
          checks: [{ name: 'ci', kind: 'check_run', conclusion: 'failure' }],
        },
      },
    });
    assert.equal(nextOf(render(failing, { pullRequest: pr }, followed)), `Next: ${waits(pr)}.`);
  });

  it('says Foedrum follows no more a pull request it does not follow, whatever the reason (review of #944)', () => {
    assert.equal(
      nextOf(render(onTap())),
      `Next: Foedrum follows <${pr}> no more: review and merge it without a merge brief, or mark it ready yourself.`,
    );
  });

  it('does not take a brief of another pull request for its own', () => {
    assert.equal(nextOf(render(onTap(), briefOn(other), followed)), `Next: ${waits(pr)}.`);
  });

  it('reads each of several open pull requests on the one Next line', () => {
    const several = batch({ lane: { kind: 'on_tap', pullRequests: [third, other, pr] } });
    assert.equal(
      nextOf(render(several, briefOn(pr), { ...followed, url: other })),
      `Next: review and merge <${pr}>; Foedrum follows <${third}> no more: review and merge it without a merge brief, or mark it ready yourself; ${waits(other)}.`,
    );
  });
});

describe('the status comment of a pull request that is not ready to merge (#2263)', () => {
  /** The first and last line of the lane's block of the comment posted after `events`. */
  const laneBlock = async (events: readonly Event[]) => {
    const comments = fakeComments('alice');
    const recipes = fakeRecipes({ ale: fakeRecipe({ steps: ['plan'], pullRequests: [] }) });
    const clock = () => new Date(at);
    const effects = statusEffects({ brewery, comments: comments.host, recipes, clock });
    const [key] = effects.due(fold(events), 'b1');
    assert.ok(key);
    await effects.target.apply(effectKey.encode(key));
    const lines = comments.comments[0]?.body.split('\n\n')[1]?.split('\n') ?? [];
    return { head: lines[0] ?? '', next: lines.at(-1) ?? '' };
  };

  it('heads it with the wait for checks while they run, not with a merge', async () => {
    const { head } = await laneBlock([...openedOnTap(), checksPending('b1', firstHead)]);
    assert.doesNotMatch(head, /merge a pull request/);
    assert.match(head, /check/i);
  });

  it('heads one a person made a draft as a draft, not with a merge', async () => {
    const { head } = await laneBlock(heldDraft());
    assert.doesNotMatch(head, /merge a pull request/);
    assert.match(head, /draft/i);
  });

  it('says on the Next line that one a person made a draft is to be marked ready', async () => {
    const { next } = await laneBlock(heldDraft());
    assert.match(next, /^Next: .*(draft|mark it ready)/i);
  });

  it('heads one whose merge brief is current with the merge', async () => {
    const { head } = await laneBlock(readyOnTap());
    assert.match(head, /\*\*Waiting for you\*\*: merge a pull request$/);
  });
});

describe('renderStatus: a parallel group that ran in part after a round back (ADR 0357)', () => {
  const approved = (attempt: number, fields: Partial<Attempt> = {}): Attempt =>
    ({
      phase: 'finished',
      finishedAt: '2026-10-15T12:00:00.000Z',
      startedAt: '2026-10-15T12:00:00.000Z',
      attempt,
      deadlineAt: at,
      outcome: {
        kind: 'succeeded',
        output: { status: 'done', summary: 'Tasted', assumptions: [], verdict: 'approve' },
      },
      ...fields,
    }) as Attempt;
  const blockedByFindings: Attempt = {
    phase: 'finished',
    finishedAt: '2026-10-15T12:00:00.000Z',
    startedAt: '2026-10-15T12:00:00.000Z',
    attempt: 1,
    deadlineAt: at,
    outcome: {
      kind: 'failed',
      retryable: false,
      reason: 'blocked (findings): the Taster asks for changes: a leak',
    },
  };
  const routed = { route: { from: 'security', why: 'findings' } } as const;
  /** Round 1: correctness approved, security sent the batch back; round 2: security alone. */
  const partial = batch({
    steps: new Map([
      step('implement', done(1), { ...done(2), ...routed }),
      step('correctness', approved(1)),
      step('security', blockedByFindings, approved(2)),
    ]),
    path: [
      { stepId: 'implement', attempt: 1 },
      { stepId: 'correctness', attempt: 1 },
      { stepId: 'security', attempt: 1 },
      { stepId: 'implement', attempt: 2 },
      { stepId: 'security', attempt: 2 },
    ],
  });
  const shown = renderStatus(partial, ['implement', 'correctness', 'security']);

  it('shows the round back as a line of the path with only the children that ran: regression test', () => {
    assert.ok(shown.split('\n').includes('→ `implement #2` ✅ → `security #2` ✅'), shown);
  });

  it("says a Taster's step that did not run again is from the round it ran in, and only that step", () => {
    assert.equal(lineOf(shown, 'correctness'), '- ✅ `correctness`, from round 1: done');
    assert.equal(lineOf(shown, 'security'), '- ✅ `security`: done');
  });

  it("counts a kept Taster's rounds by its reviews, from round 2 after it had findings in round 1: regression test", () => {
    const routedBy = (from: string) => ({ route: { from, why: 'findings' } }) as const;
    const blocked = (attempt: number): Attempt => ({ ...blockedByFindings, attempt });
    const third = batch({
      steps: new Map([
        step(
          'implement',
          done(1),
          { ...done(2), ...routedBy('correctness') },
          {
            ...done(3),
            ...routedBy('security'),
          },
        ),
        step('correctness', blocked(1), approved(2)),
        step('security', blocked(1), blocked(2), approved(3)),
      ]),
      path: [
        { stepId: 'implement', attempt: 1 },
        { stepId: 'correctness', attempt: 1 },
        { stepId: 'security', attempt: 1 },
        { stepId: 'implement', attempt: 2 },
        { stepId: 'correctness', attempt: 2 },
        { stepId: 'security', attempt: 2 },
        { stepId: 'implement', attempt: 3 },
        { stepId: 'security', attempt: 3 },
      ],
    });
    const text = renderStatus(third, ['implement', 'correctness', 'security']);
    assert.equal(lineOf(text, 'correctness'), '- ✅ `correctness`, from round 2: done');
  });

  it('says nothing of a round after a route back that is not for findings: regression test', () => {
    const fixing = batch({
      steps: new Map([
        step('implement', done(1), {
          ...running(2),
          route: {
            from: 'open-pull-request',
            why: 'pull_request',
            pullRequest: pr,
            head: 'a'.repeat(40),
          },
        }),
        step('correctness', approved(1)),
      ]),
      path: [
        { stepId: 'implement', attempt: 1 },
        { stepId: 'correctness', attempt: 1 },
        { stepId: 'implement', attempt: 2 },
      ],
    });
    const text = renderStatus(fixing, ['implement', 'correctness']);
    assert.equal(lineOf(text, 'correctness'), '- ✅ `correctness`: done');
  });

  it("counts a kept Taster's rounds from the batch's latest run from the start (ADR 0357)", () => {
    const routedBy = (from: string) => ({ route: { from, why: 'findings' } }) as const;
    const blocked = (attempt: number): Attempt => ({ ...blockedByFindings, attempt });
    // Run 1 tasted twice; a person's recipe choice ran the recipe again from the fifth attempt,
    // where correctness approved in its run's round 1 and security's findings sent it back.
    const again = batch({
      steps: new Map([
        step('implement', done(1), { ...done(2), ...routedBy('correctness') }, done(3), {
          ...done(4),
          ...routedBy('security'),
        }),
        step('correctness', blocked(1), approved(2), approved(3)),
        step('security', approved(1), blocked(2), approved(3)),
      ]),
      path: [
        { stepId: 'implement', attempt: 1 },
        { stepId: 'correctness', attempt: 1 },
        { stepId: 'security', attempt: 1 },
        { stepId: 'implement', attempt: 2 },
        { stepId: 'correctness', attempt: 2 },
        { stepId: 'implement', attempt: 3 },
        { stepId: 'correctness', attempt: 3 },
        { stepId: 'security', attempt: 2 },
        { stepId: 'implement', attempt: 4 },
        { stepId: 'security', attempt: 3 },
      ],
      runFrom: 5,
    });
    const text = renderStatus(again, ['implement', 'correctness', 'security']);
    assert.equal(lineOf(text, 'correctness'), '- ✅ `correctness`, from round 1: done');
  });

  it("says nothing of a round for a Taster's approval the path does not hold: regression test", () => {
    // An older log's path, without the approval, after a round back for findings.
    const unplaced = batch({
      steps: new Map([
        step('implement', done(1), { ...done(2), route: { from: 'security', why: 'findings' } }),
        step('correctness', approved(1)),
      ]),
      path: [
        { stepId: 'implement', attempt: 1 },
        { stepId: 'implement', attempt: 2 },
      ],
    });
    const text = renderStatus(unplaced, ['implement', 'correctness']);
    assert.equal(lineOf(text, 'correctness'), '- ✅ `correctness`: done');
  });

  it("says nothing of a round for a Taster's approval from before the batch's latest run (ADR 0357)", () => {
    // Round 1 sent the batch back for security's findings, then a person's rewind ran it again
    // from implement, before the group tasted again.
    const rewound = batch({
      steps: new Map([
        step(
          'implement',
          done(1),
          { ...done(2), route: { from: 'security', why: 'findings' } },
          running(3),
        ),
        step('correctness', approved(1)),
        step('security', blockedByFindings),
      ]),
      path: [
        { stepId: 'implement', attempt: 1 },
        { stepId: 'correctness', attempt: 1 },
        { stepId: 'security', attempt: 1 },
        { stepId: 'implement', attempt: 2 },
        { stepId: 'implement', attempt: 3 },
      ],
      runFrom: 4,
    });
    const text = renderStatus(rewound, ['implement', 'correctness', 'security']);
    assert.equal(lineOf(text, 'correctness'), '- ✅ `correctness`: done');
  });

  it("counts a kept Taster's review that is its run's first attempt, after a rewind to it: regression test", () => {
    const routedBy = (from: string) => ({ route: { from, why: 'findings' } }) as const;
    const blocked = (attempt: number): Attempt => ({ ...blockedByFindings, attempt });
    // A rewind to correctness began a run at its fourth attempt; security's findings sent it back.
    const rewound = batch({
      steps: new Map([
        step(
          'implement',
          done(1),
          { ...done(2), ...routedBy('correctness') },
          {
            ...done(3),
            ...routedBy('security'),
          },
        ),
        step('correctness', blocked(1), approved(2)),
        step('security', approved(1), blocked(2), approved(3)),
      ]),
      path: [
        { stepId: 'implement', attempt: 1 },
        { stepId: 'correctness', attempt: 1 },
        { stepId: 'security', attempt: 1 },
        { stepId: 'implement', attempt: 2 },
        { stepId: 'correctness', attempt: 2 },
        { stepId: 'security', attempt: 2 },
        { stepId: 'implement', attempt: 3 },
        { stepId: 'security', attempt: 3 },
      ],
      runFrom: 4,
    });
    const text = renderStatus(rewound, ['implement', 'correctness', 'security']);
    assert.equal(lineOf(text, 'correctness'), '- ✅ `correctness`, from round 1: done');
  });
});

describe('renderStatus: what follows a failed check, and a Stuck batch, in plain words (#1173)', () => {
  const recipeSteps = ['implement', 'green'];
  const testFailed = 'the check "test" failed with exit code 1';
  const reading = (check: 'lint' | 'test' | 'typecheck', exitCode: number): GravityReading => ({
    result: 'exited',
    durationMs: 0,
    check,
    command: `npm run ${check}`,
    exitCode,
    tail: '',
  });
  /** A finished check step's attempt, failed for `reason`, with the `readings` its checks gave. */
  const checked = (
    attempt: number,
    reason: string,
    readings?: readonly GravityReading[],
  ): Attempt => ({
    phase: 'finished',
    finishedAt: '2026-10-15T12:00:00.000Z',
    startedAt: '2026-10-15T12:00:00.000Z',
    attempt,
    deadlineAt: at,
    outcome: { kind: 'failed', retryable: true, reason },
    ...(readings === undefined ? {} : { readings }),
  });
  /** The lines of the comment from the line that starts with `start`, `count` of them. */
  const from = (text: string, start: string, count: number): string[] => {
    const lines = text.split('\n');
    const first = lines.findIndex((line) => line.startsWith(start));
    assert.notEqual(first, -1, text);
    return lines.slice(first, first + count);
  };
  /** Green failed, and the engine's route took the batch back to implement, which runs again. */
  const wentBack = (reason: string): Batch =>
    batch({
      steps: new Map([
        step('implement', done(1), {
          phase: 'started',
          startedAt: '2026-10-15T12:00:00.000Z',
          attempt: 2,
          deadlineAt: at,
          route: { from: 'green', why: 'failed' },
        }),
        step('green', checked(1, reason)),
      ]),
      path: [
        { stepId: 'implement', attempt: 1 },
        { stepId: 'green', attempt: 1 },
        { stepId: 'implement', attempt: 2 },
      ],
    });

  it('says under a failed check that the batch goes back to the step its route named', () => {
    const text = renderStatus(wentBack(testFailed), recipeSteps);
    assert.deepEqual(from(text, '- ❌ `green`', 2), [
      `- ❌ \`green\`: attempt 1 failed: ${testFailed}`,
      '  - next: a round back to `implement`',
    ]);
  });

  it("follows the route the engine took, never the words of the check's stored reason", () => {
    const text = renderStatus(wentBack('attempts exhausted: the batch is Stuck here'), recipeSteps);
    assert.deepEqual(from(text, '- ❌ `green`', 2), [
      '- ❌ `green`: attempt 1 failed: attempts exhausted: the batch is Stuck here',
      '  - next: a round back to `implement`',
    ]);
    assert.doesNotMatch(text, /next: the batch is Stuck here/);
  });

  it('says under the step a batch is Stuck on that it is Stuck there, whatever the stored reason says', () => {
    const lastReason = 'a round back to implement is next';
    const text = renderStatus(
      batch({
        lane: stuck({ kind: 'attempts_exhausted', stepId: 'green', attempts: 1, lastReason }),
        steps: new Map([
          step('implement', done(1)),
          step('green', checked(1, lastReason), checked(2, lastReason)),
        ]),
      }),
      recipeSteps,
    );
    assert.deepEqual(from(text, '- 🔔 `green`', 2), [
      '- 🔔 `green`: stuck at attempt 2',
      '  - next: the batch is Stuck here',
    ]);
    assert.doesNotMatch(text, /next: a round back/);
  });

  it('says nothing of what follows a failed check whose route the engine has not taken: regression test', () => {
    const text = renderStatus(
      batch({
        steps: new Map([step('implement', done(1)), step('green', checked(1, testFailed))]),
      }),
      recipeSteps,
    );
    assert.equal(lineOf(text, 'green'), `- ❌ \`green\`: attempt 1 failed: ${testFailed}`);
    assert.doesNotMatch(text, /next:/);
  });

  it("reads the route after the failed attempt itself, not after the step's first failed attempt", () => {
    // green failed twice: the engine took a route after attempt 1 only, and attempt 2 ends the path.
    const text = renderStatus(
      batch({
        steps: new Map([
          step('implement', done(1), { ...done(2), route: { from: 'green', why: 'failed' } }),
          step(
            'green',
            checked(1, 'the check "lint" failed with exit code 1'),
            checked(2, testFailed),
          ),
        ]),
        path: [
          { stepId: 'implement', attempt: 1 },
          { stepId: 'green', attempt: 1 },
          { stepId: 'implement', attempt: 2 },
          { stepId: 'green', attempt: 2 },
        ],
      }),
      recipeSteps,
    );
    assert.equal(
      from(text, '- ❌ `green`', 1)[0],
      `- ❌ \`green\`: attempt 2 failed: ${testFailed}`,
    );
    assert.doesNotMatch(text, /next:/);
  });

  describe('a batch Stuck because a step used its attempts', () => {
    const lastReason = testFailed;
    const stuckOn = (green: Attempt[]): Batch =>
      batch({
        // The round's count is 1, though the step ran twice in all.
        lane: stuck({ kind: 'attempts_exhausted', stepId: 'green', attempts: 1, lastReason }),
        steps: new Map([step('implement', done(1)), step('green', ...green)]),
      });

    it('says how many times the step ran in all, not the attempts of its round', () => {
      const text = renderStatus(
        stuckOn([checked(1, lastReason), checked(2, lastReason)]),
        recipeSteps,
      );
      assert.equal(
        from(text, '🔔', 1)[0],
        `🔔 **Waiting for you**: look at a failure: \`green\` ran 2 times in all and has no attempt left; the last: ${lastReason}`,
      );
      assert.doesNotMatch(text, /used its/);
    });

    it('says which checks of its latest attempt passed, on a line under the reason', () => {
      const text = renderStatus(
        stuckOn([
          // The first attempt's lint failed: only the latest attempt's readings are read.
          checked(1, 'the check "lint" failed with exit code 1', [reading('lint', 1)]),
          checked(2, lastReason, [reading('lint', 0), reading('typecheck', 0), reading('test', 1)]),
        ]),
        recipeSteps,
      );
      assert.deepEqual(from(text, '🔔', 2), [
        `🔔 **Waiting for you**: look at a failure: \`green\` ran 2 times in all and has no attempt left; the last: ${lastReason}`,
        'Passed: the check "lint", the check "typecheck"',
      ]);
    });

    it('does not list a check the repository has none of as passed', () => {
      const text = renderStatus(
        stuckOn([
          checked(1, lastReason, [
            { result: 'skipped', check: 'build' },
            reading('lint', 0),
            reading('test', 1),
          ]),
        ]),
        recipeSteps,
      );
      assert.equal(from(text, '🔔', 2)[1], 'Passed: the check "lint"');
    });

    it('names no passed check of a step whose attempts ran none: regression test', () => {
      const text = renderStatus(stuckOn([checked(1, lastReason)]), recipeSteps);
      assert.doesNotMatch(text, /Passed:/);
    });

    it("does not list the repository's setup as a passed check", () => {
      const setup: GravityReading = {
        result: 'exited',
        durationMs: 0,
        setup: true,
        command: 'npm ci',
        exitCode: 0,
        tail: '',
      };
      const text = renderStatus(
        stuckOn([checked(1, lastReason, [setup, reading('lint', 0), reading('test', 1)])]),
        recipeSteps,
      );
      assert.equal(from(text, '🔔', 2)[1], 'Passed: the check "lint"');
      assert.doesNotMatch(text, /npm ci/);
    });

    it('names no passed check when none of the readings passed: regression test', () => {
      const text = renderStatus(
        stuckOn([checked(1, lastReason, [reading('test', 1)])]),
        recipeSteps,
      );
      assert.doesNotMatch(text, /Passed:/);
    });
  });

  describe('the Next line of a Stuck batch', () => {
    const lane = (options: Extract<Lane, { kind: 'stuck' }>['options']): Lane => ({
      kind: 'stuck',
      reason: { kind: 'attempts_exhausted', stepId: 'brew', attempts: 1, lastReason: 'crash' },
      options,
      remindAt: at,
    });
    const nextLine = (text: string): string | undefined =>
      text.split('\n').find((line) => line.startsWith('Next:'));

    it('gives each option its whole command and what it does, those that take more asking for it', () => {
      const text = renderStatus(
        batch({ lane: lane(['retry', 'skip', 'recipe', 'rewind', 'cancel']) }),
        steps,
      );
      assert.equal(
        nextLine(text),
        'Next: get it moving with `foedrum retry 7` (give the step another attempt), `foedrum skip 7` (go on after the step), `foedrum recipe 7 <recipe> "..."` (brew with another recipe, from the first step), `foedrum rewind 7 <step> <owner/name>=<commit>` (take the batch back to a step), `foedrum cancel 7` (end the batch).',
      );
    });

    it('says what retry and recipe do for a batch no recipe was chosen for', () => {
      const text = renderStatus(
        batch({
          lane: {
            kind: 'stuck',
            reason: { kind: 'routing', deadlineAt: at },
            options: ['retry', 'recipe', 'cancel'],
            remindAt: at,
          },
        }),
        steps,
      );
      assert.equal(
        nextLine(text),
        'Next: get it moving with `foedrum retry 7` (route it again, by a new deadline), `foedrum recipe 7 <recipe> "..."` (brew it with this recipe, from the first step), `foedrum cancel 7` (end the batch).',
      );
    });

    it("keeps a plan's other options as they were: regression test", () => {
      const text = renderStatus(
        batch({
          lane: {
            kind: 'stuck',
            reason: { kind: 'plan_review', stepId: 'plan', attempt: 1 },
            options: ['approve', 'lauter', 'retry', 'recipe', 'cancel'],
            remindAt: at,
          },
        }),
        steps,
      );
      assert.equal(
        nextLine(text),
        `Next: ${planNextStep('7', code)} Its other option: \`recipe\`.`,
      );
    });
  });

  describe('the times of the comment', () => {
    it('writes the stalled and the deadline times as the UTC minute, with no relative part', () => {
      const lane = (reason: StuckReason): Batch => batch({ lane: stuck(reason) });
      const stalled = renderStatus(
        lane({
          kind: 'stalled',
          stepId: 'brew',
          lastProgressAt: '2026-11-19T13:11:21.291Z',
          turnsWithoutProgress: 30,
        }),
        steps,
      );
      assert.match(stalled, /since 2026-11-19 13:11 UTC$/m);
      const late = renderStatus(
        lane({ kind: 'deadline_passed', stepId: 'brew', deadlineAt: '2026-11-19T13:11:59.999Z' }),
        steps,
      );
      assert.match(late, /passed its deadline of 2026-11-19 13:11 UTC$/m);
      assert.doesNotMatch(`${stalled}${late}`, /\bmin\)|\d{2}:\d{2}:\d{2}/);
    });

    it('writes the time a pull request has waited for its checks as the UTC minute', () => {
      const waiting = batch({
        lane: { kind: 'on_tap', pullRequests: [pr] },
        pullRequestChecks: {
          [pr]: { kind: 'pending', head: 'a'.repeat(40), since: '2026-11-19T13:11:21.291Z' },
        },
      });
      const text = renderStatus(waiting, steps, { open: { url: pr, head: 'a'.repeat(40) } });
      assert.match(text, /waits for its checks on `aaaaaaaa` since 2026-11-19 13:11 UTC$/m);
    });
  });

  describe('the handover line', () => {
    it('says what a handover is, and for one note that it is a proposal', () => {
      const handed: Attempt = {
        phase: 'finished',
        finishedAt: '2026-10-15T12:00:00.000Z',
        startedAt: '2026-10-15T12:00:00.000Z',
        attempt: 1,
        deadlineAt: at,
        outcome: {
          kind: 'succeeded',
          output: { status: 'done', summary: 'Done', assumptions: [] },
        },
        handover: ['one'],
      };
      const text = renderStatus(batch({ steps: new Map([step('plan', handed)]) }), steps);
      assert.ok(
        text
          .split('\n')
          .includes(
            '1 note the brewers left (a proposal, not used by this batch): read it with `foedrum handover 7`',
          ),
        text,
      );
    });

    it('says notes in the plural, and that they are proposals', () => {
      const handed: Attempt = {
        phase: 'finished',
        finishedAt: '2026-10-15T12:00:00.000Z',
        startedAt: '2026-10-15T12:00:00.000Z',
        attempt: 1,
        deadlineAt: at,
        outcome: {
          kind: 'succeeded',
          output: { status: 'done', summary: 'Done', assumptions: [] },
        },
        handover: ['one', 'two'],
      };
      const text = renderStatus(batch({ steps: new Map([step('plan', handed)]) }), steps);
      assert.ok(
        text
          .split('\n')
          .includes(
            '2 notes the brewers left (proposals, not used by this batch): read them with `foedrum handover 7`',
          ),
        text,
      );
    });
  });
});

describe('statusEffects: a state it has read (#1356)', () => {
  const key = (effect: string) => JSON.stringify(['7-1', effect]);
  const brewing = batch();
  /** The source over `shown`, with a plan comment that records each batch it is asked for. */
  const source = (now: { at: Date }) => {
    const asked: string[] = [];
    const comments = fakeComments('alice');
    const status = statusEffects({
      brewery,
      comments: comments.host,
      recipes: fakeRecipes({ nip: fakeRecipe({ steps }) }),
      clock: () => now.at,
      planComment: (_state, batchId) => {
        asked.push(batchId);
        return undefined;
      },
    });
    return { status, asked };
  };
  const stateOf = (shown: Batch, effects: [string, unknown][] = []): State => ({
    ...emptyState,
    batches: new Map([['7-1', shown]]),
    effects: new Map(effects),
  });

  it('works out the revision of a state it has read once, and again for a new state', () => {
    const { status, asked } = source({ at: new Date(at) });
    const state = stateOf(brewing);
    const first = status.due(state, '7-1');
    assert.equal(first.length, 1);
    assert.deepEqual(status.due(state, '7-1'), first);
    assert.deepEqual(asked, ['7-1']);
    // The same batch in a new state: worked out again, to the same revision.
    assert.deepEqual(status.due(stateOf(brewing), '7-1'), first);
    assert.deepEqual(asked, ['7-1', '7-1']);
  });

  it('keeps the revision of each batch of a state apart', () => {
    const { status, asked } = source({ at: new Date(at) });
    const state: State = {
      ...emptyState,
      batches: new Map([
        ['8-1', batch({ id: '8-1', issue: 8 })],
        ['7-1', brewing],
      ]),
    };
    const keys = (batchId: string) => status.due(state, batchId).map(({ batchId: of }) => of);
    assert.deepEqual(keys('8-1'), ['8-1']);
    assert.deepEqual(keys('7-1'), ['7-1']);
    assert.deepEqual(keys('8-1'), ['8-1']);
    assert.deepEqual(asked, ['8-1', '7-1']);
  });

  it('asks for no plan comment of a batch whose end was shown', () => {
    const { status, asked } = source({ at: new Date(at) });
    const ended = batch({
      lane: { kind: 'cancelled', by: 'ann', via: 'terminal' },
      endShown: true,
    });
    assert.deepEqual(status.due(stateOf(ended), '7-1'), []);
    assert.deepEqual(asked, []);
  });

  it('holds back a revision of a state it has read within the minute, and gives it once the minute is over', async () => {
    const now = { at: new Date(at) };
    const { status } = source(now);
    const [shown] = status.due(stateOf(brewing), '7-1');
    await status.target.apply(effectKey.encode(shown ?? assert.fail('no revision due')));
    // The first revision is applied, and the batch has moved since.
    const moved = stateOf(ordered(), [
      [key('status.1'), { comment: 1, digest: '0'.repeat(16), open: true }],
    ]);
    now.at = new Date(Date.parse(at) + minute - 1);
    assert.deepEqual(status.due(moved, '7-1'), []);
    now.at = new Date(Date.parse(at) + minute);
    const [next] = status.due(moved, '7-1');
    assert.equal(next?.effect, 'status.2');
  });
});

describe('renderStatus: the order of the step lines, and the report a failed step links (#1391)', () => {
  const stateBranchUrl = 'https://github.example/alice/brewery/blob/foedrum/state';
  const recipeSteps = ['plan', 'brew', 'taste', 'open-pull-request'];
  const question = { q: 'Which?', options: ['a', 'b'], recommended: 'a', whyBlocking: 'x' };
  const asked = (attempt: number): Attempt => ({
    phase: 'finished',
    finishedAt: '2026-10-15T12:00:00.000Z',
    startedAt: '2026-10-15T12:00:00.000Z',
    attempt,
    deadlineAt: at,
    outcome: { kind: 'needs_input', questions: [question] },
  });
  /** The innkeep step, whose question a person answered, and which no recipe lists. */
  const innkeep = (): [string, Step] => {
    const [id, asking] = step('innkeep', asked(1));
    const input: Step['inputs'][number] = {
      by: 'ann',
      via: 'terminal',
      answers: [{ q: 'Which?', answer: 'deep-brew' }],
      attempt: 1,
    };
    return [id, { ...asking, inputs: [input] }];
  };
  const chosenAtInnkeep = {
    name: 'deep-brew',
    reason: 'the answer at innkeep: deep-brew',
    source: 'human',
    by: 'ann',
    via: 'terminal',
    askedBy: 'innkeep',
  } as NonNullable<Batch['recipe']>;
  /** The step ids of the step list, in the order its lines come. */
  const listed = (text: string): string[] =>
    text
      .split('\n')
      .map((line) => /^- [^\s`]+ `([^`]+)`/u.exec(line)?.[1])
      .filter((id): id is string => id !== undefined);
  const linkOf = (file: string, plain = true): string =>
    `[${file}](<${stateBranchUrl}/batches/7-1/${file}${plain ? '?plain=1' : ''}>)`;
  const withOutDoc = (attempt: Attempt): Attempt =>
    attempt.phase === 'finished' ? { ...attempt, outDoc: true } : attempt;
  const brewing = (...attempts: Attempt[]): Batch =>
    batch({ steps: new Map([step('brew', ...attempts)]) });
  const showing = (shown: Batch, url?: string): string =>
    renderStatus(shown, ['brew'], { stateBranchUrl: url });

  describe('the innkeep step, which runs before the recipe is chosen, is listed first', () => {
    it("lists innkeep before the recipe's steps, though the recipe does not list it", () => {
      const text = renderStatus(
        batch({
          recipe: chosenAtInnkeep,
          steps: new Map([innkeep(), step('plan', done(1)), step('brew', running(1))]),
        }),
        recipeSteps,
      );
      assert.deepEqual(listed(text), ['innkeep', 'plan', 'brew', 'taste', 'open-pull-request']);
    });

    it('lists innkeep first when the recipe is unknown and the steps are the batch own', () => {
      const text = renderStatus(
        batch({
          recipe: chosenAtInnkeep,
          steps: new Map([step('plan', done(1)), innkeep(), step('brew', running(1))]),
        }),
      );
      assert.deepEqual(listed(text), ['innkeep', 'plan', 'brew']);
    });

    it("lists innkeep before the recipe's steps and the steps the recipe no longer lists after them", () => {
      const text = renderStatus(
        batch({
          recipe: chosenAtInnkeep,
          steps: new Map([step('legacy', done(1)), innkeep(), step('plan', done(1))]),
        }),
        ['plan', 'taste'],
      );
      assert.deepEqual(listed(text), ['innkeep', 'plan', 'taste', 'legacy']);
    });

    it('lists the steps a recipe chosen by a label has in the recipe order: regression test', () => {
      const text = renderStatus(
        batch({ steps: new Map([step('taste', done(1)), step('plan', done(1))]) }),
        recipeSteps,
      );
      assert.deepEqual(listed(text), recipeSteps);
    });

    it('keeps a step the recipe no longer lists at the end, after the recipe steps: regression test', () => {
      const text = renderStatus(
        batch({ steps: new Map([step('legacy', done(1)), step('plan', done(1))]) }),
        ['plan', 'taste'],
      );
      assert.deepEqual(listed(text), ['plan', 'taste', 'legacy']);
    });
  });

  describe("a failed step's line links its out doc when the attempt wrote one", () => {
    it('links the out doc of the failed attempt, as the line of a step that succeeded does', () => {
      const line = lineOf(showing(brewing(withOutDoc(failed(1, 'no'))), stateBranchUrl), 'brew');
      assert.ok(line.startsWith('- ❌ `brew`: attempt 1 failed: no'), line);
      assert.ok(line.includes(linkOf('brew-1.md')), line);
    });

    it('links the out doc of the latest attempt, not of an earlier one', () => {
      const attempts = [1, 2, 3].map((n) => withOutDoc(failed(n, 'no')));
      const line = lineOf(showing(brewing(...attempts), stateBranchUrl), 'brew');
      assert.ok(line.startsWith('- ❌ `brew`: attempt 3 failed: no'), line);
      assert.ok(line.includes(linkOf('brew-3.md')), line);
      assert.ok(!line.includes('brew-1.md') && !line.includes('brew-2.md'), line);
    });

    it('links no out doc of a failed attempt that wrote none: regression test', () => {
      const line = lineOf(showing(brewing(failed(1, 'no')), stateBranchUrl), 'brew');
      assert.equal(line, '- ❌ `brew`: attempt 1 failed: no');
    });

    it('links no out doc without a state branch to link, though the attempt wrote one: regression test', () => {
      const line = lineOf(showing(brewing(withOutDoc(failed(1, 'no')))), 'brew');
      assert.equal(line, '- ❌ `brew`: attempt 1 failed: no');
    });
  });
});
