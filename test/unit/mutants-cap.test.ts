// The follow-up issue and the pull request's note for the survivors a blocking Brett step left when
// its send-backs ran out (#2068), on the effects themselves: the command log is the real one on a
// store in memory, the code host is in memory, and no process starts.

import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { type CommandLog, createCommandLog } from '../../src/engine/command-log.ts';
import type { Ending } from '../../src/engine/decide.ts';
import {
  type Driver,
  type DriverEffects,
  type DriverNotice,
  openDriver,
} from '../../src/engine/driver.ts';
import { effectKey } from '../../src/engine/effect-key.ts';
import type { EventStore } from '../../src/engine/event-store.ts';
import { type MutantsCapHost, mutantsCapEffects } from '../../src/engine/mutants-cap.ts';
import { pullRequestKey } from '../../src/engine/pull-request.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import type { MutantRecord } from '../../src/schemas/events.ts';
import { defaultLimits } from '../helpers/brewing.ts';
import { eventBuilders } from '../helpers/events.ts';
import { fakeLock } from '../helpers/fake-lock.ts';
import { fakeRecipe, fakeRecipes } from '../helpers/fake-recipes.ts';
import { done } from '../helpers/follow-on-endings.ts';
import { mutantRecord } from '../helpers/readings.ts';

const target = 'acme/web';
const web = 'https://github.com/acme/web/pull/31';
const now = new Date('2026-12-20T09:00:00.000Z');
/** When a batch is ordered: before every later command and every pass, which are at `now`. */
const orderedAt = new Date('2026-12-20T07:00:00.000Z');
const recipes = fakeRecipes({
  // Brett's survivors go back to `implement` once, then `taste` follows.
  capped: fakeRecipe({
    steps: ['implement', 'brett', 'taste'],
    blockingBrett: ['brett'],
    routes: { brett: { findings: 'implement' } },
    maxRounds: 1,
    pullRequests: [web],
  }),
  // The same, and `taste` sends its findings back to `implement` once as well.
  tasted: fakeRecipe({
    steps: ['implement', 'brett', 'taste'],
    blockingBrett: ['brett'],
    routes: { brett: { findings: 'implement' }, taste: { findings: 'implement' } },
    maxRounds: 1,
    pullRequests: [web],
  }),
  // And a second Taster, `final`, which sends its findings back to `implement` once too.
  twice: fakeRecipe({
    steps: ['implement', 'brett', 'taste', 'final'],
    blockingBrett: ['brett'],
    routes: {
      brett: { findings: 'implement' },
      taste: { findings: 'implement' },
      final: { findings: 'implement' },
    },
    maxRounds: 1,
    pullRequests: [web],
  }),
});

/** A taste that asks for a change: blocked by one finding in a file no brewer is barred from. */
const asksForChange: Ending = {
  kind: 'blocked',
  blockerKind: 'findings',
  summary: 'one change is asked for',
  findings: [
    {
      file: 'src/name.ts',
      line: 1,
      severity: 'major',
      why: 'rename the helper',
      introduced: true,
      confidence: 1,
    },
  ],
};

const clamp = mutantRecord({
  file: 'src/clamp.ts',
  line: 7,
  original: 'if (n > 10) return 10;',
  replacement: 'if (n >= 10) return 10;',
  description: 'clamp at ten',
});
const swapped = mutantRecord({
  file: 'src/add.ts',
  line: 2,
  original: 'return a + b;',
  replacement: 'return b + a;',
  description: 'swap the sum',
});

/** Brett's end when `survivors` lived: blocked by findings, one for each. */
const lived = (survivors: readonly MutantRecord[], file?: string): Ending => ({
  kind: 'blocked',
  blockerKind: 'findings',
  summary: `the tests let ${survivors.length} mutants survive`,
  findings: survivors.map((survivor) => ({
    file: file ?? survivor.file,
    line: survivor.line,
    severity: 'major',
    why: `the tests let a mutant survive: ${survivor.description}`,
    introduced: true,
    confidence: 1,
  })),
});

interface Opened {
  repo: string;
  number: number;
  title: string;
  body: string;
  labels: readonly string[];
}

/** The target's issues and the pull request's comments in memory; an answer that `lost` names is lost. */
const hostInMemory = (lost: { issue?: boolean; comment?: boolean } = {}) => {
  const issues: Opened[] = [];
  const comments: { repo: string; number: number; body: string }[] = [];
  const calls: string[] = [];
  let lostIssue = lost.issue === true;
  let lostComment = lost.comment === true;
  const host: MutantsCapHost = {
    findIssue: async (repo, marker) =>
      issues.find((issue) => issue.repo === repo && issue.body.includes(marker))?.number,
    openIssue: async (repo, title, body, labels) => {
      calls.push(`issue on ${repo}`);
      const number = 40 + issues.length;
      issues.push({ repo, number, title, body, labels });
      if (lostIssue) {
        lostIssue = false;
        throw new Error('killed before the answer came');
      }
      return number;
    },
    createLabel: async (repo, label) => {
      calls.push(`label ${label} on ${repo}`);
    },
    find: async (repo, number, marker) => {
      const at = comments.findIndex(
        (each) => each.repo === repo && each.number === number && each.body.endsWith(marker),
      );
      return at < 0 ? undefined : { id: 900 + at, body: comments[at]?.body ?? '' };
    },
    create: async (repo, number, body) => {
      comments.push({ repo, number, body });
      if (lostComment) {
        lostComment = false;
        throw new Error('killed before the answer came');
      }
      return 899 + comments.length;
    },
  };
  return { host, issues, comments, calls };
};

describe('mutantsCapEffects (#2068)', () => {
  let store: EventStore;
  let log: CommandLog;
  let notices: DriverNotice[];
  const drivers: Driver[] = [];

  beforeEach(() => {
    store = openSqliteEventStore(':memory:');
    log = createCommandLog({ store, recipes });
    notices = [];
  });
  afterEach(() => {
    for (const driver of drivers.splice(0)) driver.close();
    store.close();
  });

  const accept = (command: Parameters<CommandLog['issue']>[0]): void => {
    const decision = log.issue(
      command,
      'kind' in command && command.kind === 'order' ? orderedAt : now,
    );
    assert.equal(decision.kind, 'accepted', JSON.stringify(decision));
  };
  /** The scheduled attempt of `stepId`, started in a worktree of the target (or none) and ended. */
  const run = (
    stepId: string,
    ending: Ending,
    { mutants, worktree = true }: { mutants?: readonly MutantRecord[]; worktree?: boolean } = {},
  ): void => {
    const attempts = log.state().batches.get('12-1')?.steps.get(stepId)?.attempts;
    const attempt = Math.max(...(attempts?.keys() ?? []));
    assert.equal(attempts?.get(attempt)?.phase, 'scheduled', `${stepId} is scheduled`);
    const ref = { batchId: '12-1', stepId, attempt };
    const where = {
      repo: target,
      path: `/w/${stepId}`,
      branch: stepId,
      commit: 'c'.repeat(40),
    };
    accept({
      kind: 'record',
      event: eventBuilders['step.started']({
        at: '2026-12-20T08:00:00.000Z',
        ...ref,
        ...(worktree ? { worktree: where } : {}),
      }),
    });
    accept({ kind: 'finish', ...ref, ending, ...(mutants === undefined ? {} : { mutants }) });
  };
  const ordered = (recipe: 'capped' | 'tasted' | 'twice' = 'capped'): void => {
    accept({ kind: 'order', batchId: '12-1', order: { issue: 12 } });
    accept({ kind: 'route', batchId: '12-1', recipe, reason: 'label', source: 'label' });
  };
  /** Brett's survivors went back to `implement` once, and its second round has `last` left. */
  const atCap = (last: readonly MutantRecord[], ending: Ending = lived(last)): void => {
    ordered();
    run('implement', done());
    run('brett', lived([clamp]), { mutants: [clamp] });
    run('implement', done());
    run('brett', ending, { mutants: last });
  };
  const drive = async (host: MutantsCapHost): Promise<Driver> => {
    const driver = await openDriver({
      store,
      runner: { start: () => assert.fail('no attempt starts'), progress: () => undefined },
      recipes,
      clock: () => now,
      lock: () => fakeLock('cellar'),
      takes: () => true,
      stateBranch: { flush: async () => ({ kind: 'unchanged' }) },
      limits: () => defaultLimits,
      effects: mutantsCapEffects({ host, recipes }),
      report: (notice) => notices.push(notice),
    });
    drivers.push(driver);
    return driver;
  };
  /**
   * One effects pass over the state as it stands, as the driver makes it: each effect `due` gives
   * that the ledger does not hold yet is applied and recorded. A tick of a driver would also start
   * the attempts the batch has scheduled, which a test in the middle of a send-back runs itself.
   */
  const pass = async (effects: DriverEffects): Promise<void> => {
    for (const key of effects.due(log.state(), '12-1')) {
      const encoded = effectKey.encode(key);
      if (log.state().effects.has(encoded)) continue;
      const result = await effects.target.apply(encoded);
      accept({ kind: 'record', event: eventBuilders['effect.applied']({ key: encoded, result }) });
    }
  };
  /** The effects the driver gave up on; the batch's next attempt is no brewer to run here. */
  const failedEffects = () => notices.filter(({ kind }) => kind === 'effect_failed');
  const opened = (url: string): void =>
    accept({
      kind: 'record',
      event: eventBuilders['effect.applied']({
        key: effectKey.encode(pullRequestKey('12-1')),
        result: url,
      }),
    });

  it('files one issue on the repository the step tested, its labels made first, with each survivor', async () => {
    atCap([swapped, clamp]);
    const { host, issues, calls } = hostInMemory();
    await (await drive(host)).tick();
    assert.deepStrictEqual(calls, [
      `label enhancement on ${target}`,
      `label foedrum:brew on ${target}`,
      `issue on ${target}`,
    ]);
    assert.equal(issues.length, 1);
    const [issue] = issues;
    assert.deepStrictEqual(issue?.labels, ['enhancement', 'foedrum:brew']);
    assert.equal(issue?.repo, target);
    assert.match(issue?.title ?? '', /^Kill 2 mutants that survived batch 12-1$/);
    const body = issue?.body ?? '';
    assert.match(body, /^## Today$[\s\S]*^## What to build$/m);
    assert.match(body, /sent the survivors of `brett` back as often as its recipe allows \(1\)/);
    // Each survivor on a line of a fence: its place, the edit as a diff, and the bug it plants.
    assert.match(
      body,
      /^```text\nsrc\/add\.ts:2: - return a \+ b; \/ \+ return b \+ a;: swap the sum\nsrc\/clamp\.ts:7: - if \(n > 10\) return 10; \/ \+ if \(n >= 10\) return 10;: clamp at ten\n```$/m,
    );
    assert.deepStrictEqual(failedEffects(), []);
  });

  it('gives the search for its issue the time the batch was ordered', async () => {
    atCap([clamp]);
    const searched: (string | undefined)[] = [];
    const driver = await drive({
      ...hostInMemory().host,
      findIssue: async (_repo, _marker, _signal, orderedAt) => {
        searched.push(orderedAt);
        return undefined;
      },
    });
    await driver.tick();
    assert.deepStrictEqual(searched, [orderedAt.toISOString()]);
  });

  it('files one mutant as a singular title', async () => {
    atCap([clamp]);
    const { host, issues } = hostInMemory();
    await (await drive(host)).tick();
    assert.equal(issues[0]?.title, 'Kill 1 mutant that survived batch 12-1');
  });

  it('notes the issue on the pull request once it is open, not before', async () => {
    atCap([clamp]);
    const { host, issues, comments } = hostInMemory();
    const driver = await drive(host);
    await driver.tick();
    assert.equal(issues.length, 1, 'the issue is filed at once');
    assert.equal(comments.length, 0, 'no pull request is open to note it on');
    opened(web);
    await driver.tick();
    assert.equal(comments.length, 1);
    const [note] = comments;
    assert.equal(note?.repo, target);
    assert.equal(note?.number, 31);
    assert.match(note?.body ?? '', /^The send-backs of `brett` are used up, so Foedrum went on/);
    assert.match(note?.body ?? '', /filed its 1 remaining survivors as acme\/web#40\./);
    await driver.tick();
    assert.equal(comments.length, 1, 'a later pass posts it no more');
    assert.equal(issues.length, 1);
  });

  it('finds the issue its lost answer opened by its key, and opens none again', async () => {
    atCap([clamp]);
    const { host, issues } = hostInMemory({ issue: true });
    const driver = await drive(host);
    await driver.tick();
    assert.equal(failedEffects().length, 1, 'the lost answer is reported');
    await driver.tick();
    assert.equal(issues.length, 1);
    assert.equal(failedEffects().length, 1, 'the second pass finds the issue and fails no more');
  });

  it('finds the note its lost answer posted by its key, and posts none again', async () => {
    atCap([clamp]);
    opened(web);
    const { host, comments } = hostInMemory({ comment: true });
    const driver = await drive(host);
    await driver.tick();
    await driver.tick();
    await driver.tick();
    assert.equal(comments.length, 1);
  });

  it('lists at most fifty survivors and counts the rest', async () => {
    const many = Array.from({ length: 51 }, (_, at) =>
      mutantRecord({ file: 'src/many.ts', line: at + 1, description: `bug ${at + 1}` }),
    );
    atCap(many);
    const { host, issues } = hostInMemory();
    await (await drive(host)).tick();
    const body = issues[0]?.body ?? '';
    assert.match(body, /bug 50\n/);
    assert.doesNotMatch(body, /bug 51/);
    assert.match(body, /\nand 1 more\n/);
    assert.match(issues[0]?.title ?? '', /^Kill 51 mutants/);
  });

  it('leaves what looks like a secret out of the issue', async () => {
    const key = ['ghp', 'A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8'].join('_');
    atCap([mutantRecord({ file: 'src/key.ts', line: 3, description: `leaks ${key}` })]);
    const { host, issues } = hostInMemory();
    await (await drive(host)).tick();
    const body = issues[0]?.body ?? '';
    assert.doesNotMatch(body, /A1b2C3d4E5f6G7h8/);
    assert.match(body, /\[left out: a text of step brett that looks like a secret\]/);
  });

  it('files none and stays Stuck when every finding is under .claude/', async () => {
    atCap([clamp], lived([clamp], '.claude/rules/clamp.md'));
    assert.equal(log.state().batches.get('12-1')?.lane.kind, 'stuck');
    const { host, issues } = hostInMemory();
    await (await drive(host)).tick();
    assert.deepStrictEqual(issues, []);
  });

  it('files none and stays Stuck at the cap when the blocked step left no survivor', async () => {
    atCap([], lived([clamp]));
    assert.equal(log.state().batches.get('12-1')?.lane.kind, 'stuck');
    const { host, issues } = hostInMemory();
    await (await drive(host)).tick();
    assert.deepStrictEqual(issues, []);
  });

  it('files none for a step whose findings have no route, though it left survivors', async () => {
    ordered();
    run('implement', lived([clamp]), { mutants: [clamp] });
    assert.equal(log.state().batches.get('12-1')?.lane.kind, 'stuck');
    const { host, issues } = hostInMemory();
    await (await drive(host)).tick();
    assert.deepStrictEqual(issues, []);
  });

  it('files none for survivors of an attempt that recorded no worktree', async () => {
    ordered();
    run('implement', done());
    run('brett', lived([clamp]), { mutants: [clamp] });
    run('implement', done());
    run('brett', lived([clamp]), { mutants: [clamp], worktree: false });
    assert.equal(log.state().batches.get('12-1')?.steps.get('taste')?.attempts.size, 1);
    const { host, issues } = hostInMemory();
    await (await drive(host)).tick();
    assert.deepStrictEqual(issues, []);
  });

  /** Brett's first round left a survivor, so `implement`'s second attempt is scheduled and Brett's is not. */
  const sentBack = (recipe: 'capped' | 'tasted' | 'twice' = 'capped'): void => {
    ordered(recipe);
    run('implement', done());
    run('brett', lived([clamp]), { mutants: [clamp] });
    const batch = log.state().batches.get('12-1');
    assert.equal(batch?.steps.get('implement')?.attempts.get(2)?.phase, 'scheduled');
    assert.equal(batch?.steps.get('brett')?.attempts.size, 1);
  };

  it('files none while the one send-back is still running', async () => {
    sentBack();
    const { host, issues, calls } = hostInMemory();
    const effects = mutantsCapEffects({ host, recipes });
    await pass(effects);
    assert.deepStrictEqual(issues, [], 'the send-back is scheduled and may kill the survivor');
    run('implement', done());
    assert.equal(
      log.state().batches.get('12-1')?.steps.get('brett')?.attempts.get(2)?.phase,
      'scheduled',
    );
    await pass(effects);
    assert.deepStrictEqual(issues, [], 'the send-back ran, and Brett has not judged it yet');
    // Brett's second round kills the survivor: still none, for no survivor remains.
    run('brett', done(), { mutants: [] });
    assert.equal(log.state().batches.get('12-1')?.steps.get('taste')?.attempts.size, 1);
    await pass(effects);
    assert.deepStrictEqual(issues, []);
    assert.deepStrictEqual(calls, []);
  });

  it('files one issue, for the survivors of the second round only, when a pass ran in the middle of the send-back', async () => {
    sentBack();
    const { host, issues } = hostInMemory();
    const effects = mutantsCapEffects({ host, recipes });
    await pass(effects);
    run('implement', done());
    run('brett', lived([swapped]), { mutants: [swapped] });
    await pass(effects);
    assert.equal(issues.length, 1);
    assert.match(issues[0]?.body ?? '', /src\/add\.ts:2/);
    assert.doesNotMatch(issues[0]?.body ?? '', /src\/clamp\.ts/);
  });

  it('names every issue it filed on the pull request, when a taste sent the batch back after the cap', async () => {
    sentBack('tasted');
    run('implement', done());
    run('brett', lived([clamp]), { mutants: [clamp] });
    const { host, issues, comments } = hostInMemory();
    const effects = mutantsCapEffects({ host, recipes });
    await pass(effects);
    // Taste asks for a change, `implement` runs again, and Brett's new pass leaves a survivor.
    run('taste', asksForChange);
    run('implement', done());
    run('brett', lived([swapped]), { mutants: [swapped] });
    await pass(effects);
    run('taste', done());
    opened(web);
    await pass(effects);
    await pass(effects);
    assert.ok(issues.length >= 1, 'the survivors are filed');
    assert.equal(comments.length, issues.length, 'one note for each issue');
    for (const { number } of issues) {
      assert.ok(
        comments.some(({ body }) => body.includes(`${target}#${number}.`)),
        `the pull request does not name ${target}#${number}`,
      );
    }
  });

  it('files only the newest attempt of a step, not an earlier one it never filed for, when a taste sent the batch back before any pass', async () => {
    sentBack('tasted');
    run('implement', done());
    // Brett's second round is at the cap with `clamp` left, and no pass files it before taste runs.
    run('brett', lived([clamp]), { mutants: [clamp] });
    run('taste', asksForChange);
    run('implement', done());
    run('brett', lived([swapped]), { mutants: [swapped] });
    const brett = log.state().batches.get('12-1')?.steps.get('brett');
    assert.deepStrictEqual([...(brett?.attempts.keys() ?? [])], [1, 2, 3]);
    assert.equal(log.state().batches.get('12-1')?.steps.get('taste')?.attempts.size, 2);
    const { host, issues } = hostInMemory();
    await pass(mutantsCapEffects({ host, recipes }));
    assert.equal(issues.length, 1, 'one issue, for the newest attempt');
    assert.match(issues[0]?.body ?? '', /src\/add\.ts:2/);
    assert.doesNotMatch(issues[0]?.body ?? '', /src\/clamp\.ts/);
  });

  /** A Taster's round after the cap: `by` asks for a change, and Brett's next run leaves `left`. */
  const afterTaster = (by: 'taste' | 'final', left: readonly MutantRecord[]): void => {
    run(by, asksForChange);
    run('implement', done());
    run('brett', lived(left), { mutants: left });
  };

  it('files only survivors no earlier follow-up of the batch lists, and no issue when none is new', async () => {
    sentBack('twice');
    run('implement', done());
    run('brett', lived([clamp]), { mutants: [clamp] });
    opened(web);
    const { host, issues, comments } = hostInMemory();
    // Each pass with its own effects, as after a restart: what was filed is read from the events.
    await pass(mutantsCapEffects({ host, recipes }));
    await pass(mutantsCapEffects({ host, recipes }));
    assert.equal(issues.length, 1);
    // The Taster's round moved the clamp two lines down, so its kept survivor reads another line.
    // New are another mutant of that line, the same edit in another file, the same replacement of
    // another line of code, and one elsewhere.
    const keptClamp: MutantRecord = { ...clamp, line: 9, keptFrom: 2 };
    const otherClamp = mutantRecord({
      ...clamp,
      line: 9,
      replacement: 'if (n > 10) return 11;',
      description: 'clamp past ten',
    });
    const otherFile = mutantRecord({ ...clamp, file: 'src/limit.ts' });
    const otherCode = mutantRecord({ ...clamp, line: 12, original: 'if (n > 20) return 10;' });
    afterTaster('taste', [keptClamp, otherClamp, otherFile, otherCode, swapped]);
    await pass(mutantsCapEffects({ host, recipes }));
    await pass(mutantsCapEffects({ host, recipes }));
    assert.equal(issues.length, 2);
    assert.equal(issues[1]?.title, 'Kill 4 mutants that survived batch 12-1');
    const body = issues[1]?.body ?? '';
    assert.match(body, /clamp past ten/);
    assert.match(body, /swap the sum/);
    assert.match(body, /^src\/limit\.ts:7: - if \(n > 10\) return 10; /m);
    assert.match(body, /^src\/clamp\.ts:12: - if \(n > 20\) return 10; /m);
    assert.doesNotMatch(
      body,
      /src\/clamp\.ts:\d+: - if \(n > 10\) return 10; \/ \+ if \(n >= 10\) return 10;/,
    );
    assert.equal(comments.length, 2);
    assert.match(comments[1]?.body ?? '', /filed its 4 [^.]*as acme\/web#41\./);
    // A second Taster's round keeps the same survivors: none is new, so nothing more is filed.
    run('taste', done());
    afterTaster('final', [
      { ...keptClamp, keptFrom: 2 },
      { ...otherClamp, keptFrom: 3 },
      { ...otherFile, keptFrom: 3 },
      { ...otherCode, keptFrom: 3 },
      { ...swapped, keptFrom: 3 },
    ]);
    await pass(mutantsCapEffects({ host, recipes }));
    await pass(mutantsCapEffects({ host, recipes }));
    assert.equal(issues.length, 2, 'no issue when no survivor is new');
    assert.equal(comments.length, 2, 'and no note');
  });

  it('files the survivor an earlier follow-up only counted past its fifty', async () => {
    const many = Array.from({ length: 51 }, (_, at) =>
      mutantRecord({
        file: 'src/many.ts',
        line: at + 1,
        original: `const v${at + 1} = 1;`,
        replacement: `const v${at + 1} = 2;`,
        description: `bug ${at + 1}`,
      }),
    );
    sentBack('tasted');
    run('implement', done());
    run('brett', lived(many), { mutants: many });
    const { host, issues } = hostInMemory();
    await pass(mutantsCapEffects({ host, recipes }));
    afterTaster(
      'taste',
      many.map((each) => ({ ...each, keptFrom: 2 })),
    );
    await pass(mutantsCapEffects({ host, recipes }));
    assert.equal(issues.length, 2);
    assert.equal(issues[1]?.title, 'Kill 1 mutant that survived batch 12-1');
    assert.match(issues[1]?.body ?? '', /bug 51/);
    assert.doesNotMatch(issues[1]?.body ?? '', /bug 50/);
  });

  it('files a kept survivor that no earlier follow-up listed (regression test)', async () => {
    sentBack('tasted');
    run('implement', done());
    // At the cap with `clamp` left, and no pass files it before the Taster's round.
    run('brett', lived([clamp]), { mutants: [clamp] });
    afterTaster('taste', [{ ...clamp, keptFrom: 2 }, swapped]);
    const { host, issues } = hostInMemory();
    await pass(mutantsCapEffects({ host, recipes }));
    assert.equal(issues.length, 1);
    assert.match(issues[0]?.body ?? '', /clamp at ten/);
    assert.match(issues[0]?.body ?? '', /swap the sum/);
  });

  it('files none for a step a person skipped past while it was Stuck at the cap', async () => {
    atCap([clamp], lived([clamp], '.claude/rules/clamp.md'));
    assert.equal(log.state().batches.get('12-1')?.lane.kind, 'stuck');
    accept({ kind: 'skip', batchId: '12-1', by: 'ann', via: 'terminal' });
    const batch = log.state().batches.get('12-1');
    assert.notEqual(batch?.lane.kind, 'stuck', 'the skip moved the batch on');
    const { host, issues } = hostInMemory();
    await (await drive(host)).tick();
    assert.deepStrictEqual(issues, []);
  });

  it('files none for a step whose findings a person answered ignore while it was Stuck at the cap', async () => {
    atCap([clamp], lived([clamp], '.claude/rules/clamp.md'));
    assert.equal(log.state().batches.get('12-1')?.lane.kind, 'stuck');
    accept({
      kind: 'answer',
      batchId: '12-1',
      answers: [],
      findings: { fix: [], ignore: [1] },
      by: 'ann',
      via: 'terminal',
    });
    const batch = log.state().batches.get('12-1');
    assert.notEqual(batch?.lane.kind, 'stuck', 'the answer moved the batch on');
    assert.equal(batch?.skips?.get('brett'), undefined, 'a skip did not move it');
    const { host, issues } = hostInMemory();
    await pass(mutantsCapEffects({ host, recipes }));
    assert.deepStrictEqual(issues, []);
  });

  it('is due for no batch that is unknown or not yet routed', () => {
    const effects = mutantsCapEffects({ host: hostInMemory().host, recipes });
    assert.deepStrictEqual(effects.due(log.state(), 'nope'), []);
    accept({ kind: 'order', batchId: '12-1', order: { issue: 12 } });
    assert.deepStrictEqual(effects.due(log.state(), '12-1'), []);
  });

  it('files none for a batch whose path holds no attempt, as its send-back never started', () => {
    atCap([clamp]);
    const state = log.state();
    const batch = state.batches.get('12-1');
    assert.ok(batch);
    const { path, ...unstarted } = batch;
    assert.ok(path?.length, 'the folded batch has a path');
    const effects = mutantsCapEffects({ host: hostInMemory().host, recipes });
    assert.equal(effects.due(state, '12-1').length, 1, 'the batch with its path files');
    const without = { ...state, batches: new Map(state.batches).set('12-1', unstarted) };
    assert.deepStrictEqual(effects.due(without, '12-1'), []);
  });

  it('files none while the send-back has started and not ended', async () => {
    sentBack();
    accept({
      kind: 'record',
      event: eventBuilders['step.started']({
        at: '2026-12-20T08:00:00.000Z',
        batchId: '12-1',
        stepId: 'implement',
        attempt: 2,
        worktree: {
          repo: target,
          path: '/w/implement',
          branch: 'implement',
          commit: 'd'.repeat(40),
        },
      }),
    });
    const { host, issues } = hostInMemory();
    await pass(mutantsCapEffects({ host, recipes }));
    assert.deepStrictEqual(issues, []);
  });

  it('files none for a batch a person cancelled at the cap', async () => {
    atCap([clamp]);
    accept({ kind: 'cancel', batchId: '12-1', by: 'ann', via: 'terminal' });
    assert.equal(log.state().batches.get('12-1')?.lane.kind, 'cancelled');
    const { host, issues } = hostInMemory();
    await pass(mutantsCapEffects({ host, recipes }));
    assert.deepStrictEqual(issues, []);
  });

  it('notes an issue it filed before the batch was cancelled', async () => {
    atCap([clamp]);
    const { host, issues, comments } = hostInMemory();
    const effects = mutantsCapEffects({ host, recipes });
    await pass(effects);
    accept({ kind: 'cancel', batchId: '12-1', by: 'ann', via: 'terminal' });
    opened(web);
    await pass(effects);
    assert.equal(issues.length, 1);
    assert.equal(comments.length, 1);
  });

  it('refuses a key it gave none for', async () => {
    const { target: where } = mutantsCapEffects({ host: hostInMemory().host, recipes });
    const key = effectKey.encode({ batchId: '12-1', stepId: 'brett', attempt: 2, effect: 'x' });
    await assert.rejects(where.find(key), /No mutants cap effect/);
    await assert.rejects(where.apply(key), /No mutants cap effect/);
  });
});

describe('the one mutants send-back in the design pages and the decision record (#2127)', () => {
  const root = join(import.meta.dirname, '..', '..');
  const read = (...path: string[]) => readFileSync(join(root, 'docs', ...path), 'utf8');

  it('has a new ADR 2127 that amends 2068, 0461, 0441 and 1897', () => {
    const name = readdirSync(join(root, 'docs', 'adr')).find((file) => file.startsWith('2127-'));
    assert.ok(name !== undefined, 'no docs/adr/2127-*.md');
    const text = read('adr', name);
    assert.match(text, /^# 2127\. /m);
    const status = text.split('\n').find((line) => line.startsWith('Date: ')) ?? '';
    assert.match(status, /· Status: .*Amends /);
    for (const amended of ['2068', '0461', '0441', '1897']) {
      assert.match(status, new RegExp(`\\[${amended}\\]\\(${amended}-[^)]+\\.md\\)`), amended);
    }
  });

  it("says the mutants send-back counts over the batch's life in the recipes and tasting pages, each linking ADR 2127", () => {
    // One sentence that names Brett's blocking step and the batch's life: the recipes page speaks
    // of the batch's life for a pull request's rounds already, which this does not match.
    const who = '(?:[Bb]rett|[Bb]locking|mutants)';
    const rule = new RegExp(`${who}[^.\\n]*batch's life|batch's life[^.\\n]*${who}`);
    for (const page of ['recipes.md', 'tasting.md']) {
      const text = read('design', 'recipes', page);
      assert.match(text, rule, page);
      assert.match(text, /\]\(\.\.\/\.\.\/adr\/2127-[^)]+\.md\)/, page);
    }
  });
});
