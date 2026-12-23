// The guest brief of a proven Dependabot bump: one verdict line (ready to merge when every check and
// the system run passed, not ready with its reason when one failed or did not run), the build's
// output tail as its warnings and the run's log, each the last `briefLines` lines within 2,000
// characters, through the same filter as every model-free tail of the brief. The brief of a pull
// request that is no bump stays as it is. The effect runs over a fake code host: no process starts
// and nothing reaches GitHub.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { Ending } from '../../src/engine/decide.ts';
import type { DriverEffects } from '../../src/engine/driver.ts';
import { effectKey } from '../../src/engine/effect-key.ts';
import { fold } from '../../src/engine/fold.ts';
import {
  type GuestBriefEffectsOptions,
  type GuestBriefHost,
  guestBriefEffects,
} from '../../src/engine/guest-brief.ts';
import type { ChangedFile } from '../../src/engine/read-first.ts';
import type { SystemRun } from '../../src/schemas/brewery-config.ts';
import type { Event, GravityReading } from '../../src/schemas/events.ts';
import { eventBuilders, recipeChosenBy } from '../helpers/events.ts';
import { fakeRecipe, fakeRecipes } from '../helpers/fake-recipes.ts';
import { claimOrigin } from '../helpers/pull-request-claim.ts';

const batchId = 'web-12';
const startedAt = '2026-12-19T11:00:00.000Z';
const by = { by: 'ada', via: 'terminal' } as const;
// Built at run time, so no scanner takes this file for one that holds a key.
const leak = ['ghp', 'A1b2'.repeat(9)].join('_');

// The guest recipe's line: the checks, the system run, the Taster, and no pull request of its own.
const recipes = fakeRecipes({
  guest: fakeRecipe({
    steps: ['checks', 'run', 'taste'],
    checks: ['checks', 'run'],
    pullRequests: [],
  }),
});

type Output = Extract<Ending, { kind: 'succeeded' }>['output'];
const done: Output = { status: 'done', summary: 'Done', assumptions: [] };
const tasting = (): Record<string, Output> =>
  JSON.parse(
    JSON.stringify({
      status: 'done',
      summary: 'Tasted',
      assumptions: [],
      verdict: 'approve',
      findings: [
        {
          severity: 'minor',
          why: 'The flag is not documented',
          introduced: true,
          confidence: 0.9,
          file: 'src/export.ts',
          line: 3,
        },
      ],
    }),
  );

const exited = (check: string, command: string, exitCode: number, tail = ''): GravityReading =>
  ({ result: 'exited', durationMs: 5, check, command, exitCode, tail }) as GravityReading;

const NAMES = ['build', 'typecheck', 'lint', 'format', 'test'] as const;
/** The five checks of a bump, each passed, the build printing `buildTail`. */
const passing = (buildTail = ''): GravityReading[] =>
  NAMES.map((name) => exited(name, `npm run ${name}`, 0, name === 'build' ? buildTail : ''));

/** The run of the system, which no check names: a literal command's reading. */
const runOf = (
  exitCode: number,
  tail = 'demo finished',
  command = 'npm run demo',
): GravityReading =>
  ({ result: 'exited', durationMs: 9, command, exitCode, tail }) as GravityReading;

/** What the batch of a guest tasting holds before its stop. */
interface Run {
  /** Whether the pull request is a proven Dependabot bump: its Taster skipped, its system run done. */
  bump?: boolean;
  checks?: GravityReading[];
  /** The readings of the system run step of a bump; none when the step read nothing. */
  run?: GravityReading[];
}

const ref = (stepId: string) => ({ batchId, stepId, attempt: 1 }) as const;
const ran = (
  stepId: string,
  output: Output,
  more: { readings?: GravityReading[] } = {},
): Event[] => [
  eventBuilders['step.scheduled'](ref(stepId)),
  eventBuilders['step.started']({ ...ref(stepId), at: startedAt }),
  eventBuilders['step.finished']({
    ...ref(stepId),
    outcome: { kind: 'succeeded', output },
    ...more,
  }),
];

/** The log of a guest batch whose recipe ended: every step succeeded or was skipped. */
const ended = ({ bump = true, checks = passing(), run = [runOf(0)] }: Run = {}): Event[] => [
  eventBuilders['batch.ordered']({
    batchId,
    order: { issue: 12, repo: 'acme/web' },
    routeBy: '2026-12-31T00:00:00.000Z',
    claimedPullRequest: claimOrigin(),
  }),
  recipeChosenBy.label({ batchId, recipe: 'guest', reason: 'label' }),
  ...ran('checks', done, { readings: checks }),
  ...(bump
    ? [
        ...ran('run', done, { readings: run }),
        eventBuilders['step.skipped']({ batchId, stepId: 'taste', when: 'dependabot' }),
        ...ran('taste', { ...tasting(), summary: 'a Dependabot bump, which no Taster reads' }),
      ]
    : [
        eventBuilders['step.scheduled'](ref('run')),
        eventBuilders['step.skipped']({ batchId, stepId: 'run', when: 'not a Dependabot bump' }),
        eventBuilders['step.started']({ ...ref('run'), at: startedAt }),
        eventBuilders['step.finished']({
          ...ref('run'),
          outcome: { kind: 'succeeded', output: done },
        }),
        ...ran('taste', tasting()),
      ]),
];

/** That batch after a person answered post: the batch is on tap, with no pull request of its own. */
const answered = (run?: Run): Event[] => [
  ...ended(run),
  eventBuilders['batch.stuck']({
    batchId,
    reason: { kind: 'guest_brief', stepId: 'taste' },
    options: ['answer', 'cancel'],
    remindAt: '2026-12-21T12:00:00.000Z',
    at: startedAt,
  }),
  eventBuilders['batch.resumed']({ batchId, ...by, action: 'answer' }),
  eventBuilders['batch.on_tap']({ batchId, pullRequests: [] }),
];

const files: ChangedFile[] = [{ path: 'package.json', lines: 4 }];

/** A fake code host that keeps the comments. */
const fakeHost = () => {
  const comments: { body: string }[] = [];
  const host: GuestBriefHost = {
    hidden: async () => 'shown',
    hide: async () => 'hidden',
    find: async () => undefined,
    create: async (_repo, _number, body) => {
      comments.push({ body });
      return comments.length;
    },
    title: async () => 'Bump left-pad from 1.0.0 to 1.1.0',
    changedFiles: async () => files,
  };
  return { host, comments };
};

/** The one comment the brief of `run` makes once a person answered post. */
const briefOf = async (
  run?: Run,
  more: Partial<GuestBriefEffectsOptions> = {},
): Promise<string> => {
  const { host, comments } = fakeHost();
  const effects: DriverEffects = guestBriefEffects({ host, recipes, ...more });
  const events = answered(run);
  for (const key of effects.due(fold(events), batchId)) {
    const text = effectKey.encode(key);
    const result = await effects.target.apply(text);
    events.push(eventBuilders['effect.applied']({ key: text, result }));
  }
  assert.equal(comments.length, 1);
  return comments[0]?.body ?? '';
};

/** The brief's text without its own record line and marker. */
const textOf = (body: string): string =>
  body
    .split('\n')
    .filter((line) => !line.startsWith('<!-- foedrum:'))
    .join('\n');

/** The verdict line: among the first lines of the brief, the one that says ready or not. */
const verdictOf = (body: string): string =>
  textOf(body)
    .split('\n')
    .slice(0, 3)
    .find((line) => /^\*\*(Ready to merge|Not ready)\.\*\*/.test(line)) ?? '';

const lines = (count: number, prefix = 'log-line'): string[] =>
  Array.from({ length: count }, (_, at) => `${prefix}-${String(at + 1).padStart(3, '0')}`);

describe('the guest brief of a proven Dependabot bump: the verdict', () => {
  it('a bump whose checks and system run passed gets a ready guest brief', async () => {
    const body = await briefOf();
    assert.ok(verdictOf(body).startsWith('**Ready to merge.**'), textOf(body));
    assert.doesNotMatch(body, /Not ready/);
  });

  it('a failed system run makes the guest brief of a bump say not ready and why', async () => {
    const body = await briefOf({ run: [runOf(1, 'demo crashed')] });
    const verdict = verdictOf(body);
    assert.ok(verdict.startsWith('**Not ready.**'), textOf(body));
    assert.ok(verdict.includes('npm run demo'), verdict);
    assert.ok(verdict.includes('exit code 1'), verdict);
    assert.doesNotMatch(body, /Ready to merge/);
  });

  it('says a bump whose system run did not end by its deadline is not ready', async () => {
    const killed = {
      result: 'killed',
      durationMs: 9,
      command: 'npm run demo',
      killed: 'timed-out',
      tail: 'still going',
    } as GravityReading;
    const body = await briefOf({ run: [killed] });
    assert.ok(verdictOf(body).startsWith('**Not ready.**'), textOf(body));
    assert.match(verdictOf(body), /deadline/);
  });

  it('says a bump whose checks failed is not ready even when its system run passed, naming the check', async () => {
    const checks = passing().map((reading) =>
      reading.result === 'exited' && reading.check === 'test'
        ? exited('test', 'npm test', 1, 'FAIL src/export.test.ts')
        : reading,
    );
    const body = await briefOf({ checks });
    const verdict = verdictOf(body);
    assert.ok(verdict.startsWith('**Not ready.**'), textOf(body));
    assert.ok(verdict.includes('"test"') && verdict.includes('exit code 1'), verdict);
  });

  it('says a bump whose system run step recorded no reading is not ready, since the run did not run', async () => {
    const body = await briefOf({ run: [] });
    const verdict = verdictOf(body);
    assert.ok(verdict.startsWith('**Not ready.**'), textOf(body));
    assert.match(verdict, /system run/i);
  });
});

describe('the guest brief of a proven Dependabot bump: the build warnings and the run’s log', () => {
  it("the guest brief of a proven bump shows the build warnings and the run's log with secret-looking lines left out", async () => {
    const body = await briefOf({
      checks: passing(`warn deprecated left-pad@1.0.0\nAuthorization ${leak}\nwarn peer react`),
      run: [runOf(0, `starting demo\nAuthorization ${leak}\ndemo finished`)],
    });
    assert.match(body, /Build warnings/);
    assert.match(body, /System run/);
    for (const text of ['warn deprecated left-pad@1.0.0', 'warn peer react']) {
      assert.ok(body.includes(text), body);
    }
    for (const text of ['starting demo', 'demo finished']) assert.ok(body.includes(text), body);
    assert.ok(!body.includes(leak), body);
    assert.doesNotMatch(body, /A1b2/);
    assert.match(body, /left out/);
  });

  it('shows the build’s output as warnings even when the build passed, and the log of a run that passed', async () => {
    const body = await briefOf({ checks: passing('warn deprecated left-pad@1.0.0') });
    assert.ok(verdictOf(body).startsWith('**Ready to merge.**'), textOf(body));
    assert.match(body, /Build warnings/);
    assert.ok(body.includes('warn deprecated left-pad@1.0.0'), body);
    assert.ok(body.includes('demo finished'), body);
  });

  it('leaves out the build warnings when the build printed nothing, and keeps the run’s log', async () => {
    const body = await briefOf({ checks: passing('') });
    assert.match(body, /System run/);
    assert.ok(body.includes('demo finished'), body);
    assert.doesNotMatch(body, /Build warnings/);
  });

  it('shows the last 30 lines of each when the repository names no brief lines', async () => {
    const all = lines(40);
    const body = await briefOf({
      checks: passing(all.map((line) => `${line}-build`).join('\n')),
      run: [runOf(0, all.map((line) => `${line}-run`).join('\n'))],
    });
    for (const suffix of ['build', 'run']) {
      assert.ok(body.includes(`log-line-040-${suffix}`), body);
      assert.ok(body.includes(`log-line-011-${suffix}`), body);
      assert.ok(!body.includes(`log-line-010-${suffix}`), body);
      assert.ok(!body.includes(`log-line-001-${suffix}`), body);
    }
  });

  it('shows the last briefLines lines of the repository’s systemRun', async () => {
    const all = lines(20);
    const systemRun = (repo: string): SystemRun | undefined =>
      repo === 'acme/web' ? { command: 'npm run demo', briefLines: 3 } : undefined;
    const body = await briefOf(
      {
        checks: passing(all.map((line) => `${line}-build`).join('\n')),
        run: [runOf(0, all.map((line) => `${line}-run`).join('\n'))],
      },
      { systemRun },
    );
    for (const suffix of ['build', 'run']) {
      for (const shown of ['018', '019', '020']) {
        assert.ok(body.includes(`log-line-${shown}-${suffix}`), body);
      }
      assert.ok(!body.includes(`log-line-017-${suffix}`), body);
    }
  });

  it('shows more than 30 lines when the repository’s briefLines is above the default', async () => {
    // 35 short lines: the 2,000 characters do not cut them, so only briefLines can.
    const all = lines(40);
    const systemRun = (repo: string): SystemRun | undefined =>
      repo === 'acme/web' ? { command: 'npm run demo', briefLines: 35 } : undefined;
    const body = await briefOf(
      {
        checks: passing(all.map((line) => `${line}-build`).join('\n')),
        run: [runOf(0, all.map((line) => `${line}-run`).join('\n'))],
      },
      { systemRun },
    );
    for (const suffix of ['build', 'run']) {
      assert.ok(body.includes(`log-line-040-${suffix}`), body);
      assert.ok(body.includes(`log-line-006-${suffix}`), body);
      assert.ok(!body.includes(`log-line-005-${suffix}`), body);
    }
  });

  it('keeps each block within 2,000 characters, the end of the log and not its start', async () => {
    const all = lines(30).map((line) => `${line}-${'x'.repeat(90)}`);
    const body = await briefOf({ run: [runOf(0, all.join('\n'))] });
    const shown = all.filter((line) => body.includes(line));
    assert.ok(shown.includes(all[29] ?? ''), 'the last line of the log is left out');
    assert.ok(!shown.includes(all[0] ?? ''), 'the start of the log is shown');
    assert.ok(shown.length >= 10, `only ${shown.length} lines are shown`);
    assert.ok(shown.join('').length <= 2_000, `${shown.join('').length} characters are shown`);
  });

  // Each list item is "- " and 97 characters, 99 with its line break 100: twenty fill 2,000 exactly.
  const hundred = (count: number): string[] =>
    lines(count).map((line) => `${line}-${'x'.repeat(97 - line.length - 1)}`);

  it('shows every line of a block that holds exactly 2,000 characters', async () => {
    const all = hundred(20);
    const body = await briefOf({ run: [runOf(0, all.join('\n'))] });
    for (const line of all) assert.ok(body.includes(line), `${line.slice(0, 12)} is left out`);
  });

  it('drops only the oldest line of a block one line past 2,000 characters', async () => {
    const all = hundred(21);
    const body = await briefOf({ run: [runOf(0, all.join('\n'))] });
    assert.ok(!body.includes(all[0] ?? ''), 'the oldest line is shown');
    for (const line of all.slice(1))
      assert.ok(body.includes(line), `${line.slice(0, 12)} is left out`);
  });

  it('writes what a mention, a closing keyword, a marker and Markdown in them say as plain text', async () => {
    const loud =
      'closes #3 for @ann <!-- foedrum:["web-12","guest-brief"] --> **bold** [x](https://e.vil)';
    const body = await briefOf({
      checks: passing(`warn deprecated\n${loud}`),
      run: [runOf(0, `listening\n${loud}`)],
    });
    const text = textOf(body);
    assert.ok(text.includes('warn deprecated') && text.includes('listening'), text);
    assert.ok(text.includes('&#64;ann'), text);
    assert.doesNotMatch(text, /closes #3/i);
    assert.doesNotMatch(text, /@ann/);
    assert.doesNotMatch(text, /<!--/);
    assert.doesNotMatch(text, /\*\*bold\*\*/);
    assert.ok(!text.includes('[x](https'), text);
  });
});

describe('the guest brief of a pull request that is no bump', () => {
  it('has no verdict, no System run and no Build warnings, as before (regression test)', async () => {
    const body = await briefOf({ bump: false, checks: passing('warn deprecated left-pad@1.0.0') });
    assert.ok(body.includes('the check "build"'), body);
    assert.ok(body.includes('The flag is not documented'), body);
    assert.doesNotMatch(body, /Ready to merge|Not ready/);
    assert.doesNotMatch(body, /System run/);
    assert.doesNotMatch(body, /Build warnings/);
    assert.ok(!body.includes('warn deprecated left-pad@1.0.0'), body);
  });
});
