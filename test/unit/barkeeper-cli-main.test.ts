// The Barkeeper through cliFromCheckout: FOEDRUM_SURFACE sets the surface, a right is handed over
// and taken back, and a rewind reads its line with git. Real Brewery files and no process: gh
// answers from captured output and git from a fake.

import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { cliFromCheckout } from '../../src/cli/cli-main.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import type { ExecProcess } from '../../src/platform/processes.ts';
import { removeTree } from '../../src/platform/remove.ts';
import type { Event } from '../../src/schemas/events.ts';
import { append } from '../helpers/barkeeper.ts';
import { brewerText, recipeText } from '../helpers/brewery-files.ts';
import { cannedGhLogin, MADE_UP_GH, noDenylist } from '../helpers/canned-gh.ts';
import { eventBuilders, recipeChosenBy } from '../helpers/events.ts';
import { brewerStep } from '../helpers/recipe-steps.ts';
import { config } from '../helpers/serve-brewery.ts';
import { makeTempDir, type TempDir } from '../helpers/temp-dir.ts';

const at = '2026-10-15T12:00:00.000Z';
const from = '1'.repeat(40);
const middle = '2'.repeat(40);
const tip = '3'.repeat(40);
const madeUpPath = (name: string): string => (name === 'gh' ? MADE_UP_GH : `/made-up/bin/${name}`);

const question = 'Which recipe brews #12?';

/** Batch 12-1 asks which recipe brews issue 12, as attempt `attempt` of the Innkeeper's step. */
const asking = (attempt: number): Event[] => {
  const ref = { batchId: '12-1', stepId: 'innkeeper', attempt };
  return [
    recipeChosenBy.label({ batchId: '12-1', recipe: 'mash-in', reason: 'label' }),
    eventBuilders['step.scheduled']({ ...ref, deadlineAt: at }),
    eventBuilders['step.started']({ ...ref, at }),
    eventBuilders['batch.stuck']({
      batchId: '12-1',
      reason: {
        kind: 'needs_input',
        stepId: 'innkeeper',
        questions: [
          {
            q: question,
            options: ['pale', 'dark'],
            recommended: 'pale',
            whyBlocking: 'no label names a recipe',
          },
        ],
      },
      options: ['answer', 'cancel'],
      at,
    }),
  ];
};

const ordered = eventBuilders['batch.ordered']({
  batchId: '12-1',
  order: { issue: 12 },
  routeBy: at,
});

/** Batch 12-1 of recipe pale, Stuck after its step ran in acme/web from `from` to `tip`. */
const ran = (): Event[] => {
  const ref = { batchId: '12-1', stepId: 'roaster', attempt: 1 };
  return [
    ordered,
    recipeChosenBy.label({ batchId: '12-1', recipe: 'pale', reason: 'label' }),
    eventBuilders['step.scheduled']({ ...ref, deadlineAt: at }),
    eventBuilders['step.started']({
      ...ref,
      at,
      worktree: { repo: 'acme/web', path: '/w/roaster', branch: 'foedrum/12-1', commit: from },
    }),
    eventBuilders['step.finished']({ ...ref, at, tip }),
    eventBuilders['batch.stuck']({
      batchId: '12-1',
      reason: { kind: 'attempts_exhausted', stepId: 'roaster', attempts: 2, lastReason: 'red' },
      options: ['retry', 'rewind', 'cancel'],
      at,
    }),
  ];
};

describe('the Barkeeper through cliFromCheckout', () => {
  let brewery: TempDir;
  let store: string;
  let clone: string;
  let gitCalls: { args: readonly string[]; cwd: string | undefined }[];

  beforeEach(() => {
    brewery = makeTempDir('cli-barkeeper');
    store = join(brewery.path, '.foedrum', 'index.db');
    clone = join(brewery.path, 'clones', 'web');
    gitCalls = [];
    for (const folder of ['.foedrum', 'brewers', 'recipes']) {
      mkdirSync(join(brewery.path, folder));
    }
    mkdirSync(clone, { recursive: true });
    writeFileSync(join(brewery.path, 'foedrum.jsonc'), config());
    writeFileSync(
      join(brewery.path, '.foedrum', 'local.jsonc'),
      JSON.stringify({ workRoot: join(brewery.path, 'work'), clones: { 'acme/web': clone } }),
    );
    writeFileSync(
      join(brewery.path, 'brewers', 'innkeeper.md'),
      brewerText('innkeeper', { output: { doc: 'mash-in.md', schema: 'recipeChoice' } }),
    );
    writeFileSync(join(brewery.path, 'brewers', 'roaster.md'), brewerText('roaster'));
    writeFileSync(
      join(brewery.path, 'recipes', 'mash-in.jsonc'),
      recipeText('mash-in', [brewerStep(undefined, 'innkeeper', { chooses: 'recipe' })]),
    );
    writeFileSync(
      join(brewery.path, 'recipes', 'pale.jsonc'),
      recipeText('pale', [brewerStep(undefined, 'roaster')]),
    );
  });
  afterEach(() => removeTree(brewery.path));

  const write = (events: readonly Event[]): void => {
    const writer = openSqliteEventStore(store);
    try {
      append(writer, events);
    } finally {
      writer.close();
    }
  };
  const stored = (): Event[] => {
    const reader = openSqliteEventStore(store, { readOnly: true });
    try {
      return reader.eventsAfter(0).map(({ event }) => event);
    } finally {
      reader.close();
    }
  };

  /**
   * Git in the clone: each commit resolves to itself, and `from..tip` holds `middle` and `tip`. A
   * recipe's choice reads the base, which the remote has at `tip`, and finds no file of the
   * repository's own there.
   */
  const git: ExecProcess = async (file, args, options) => {
    const answer = (stdout: string) => ({ exitCode: 0, stdout, stderr: '', output: stdout });
    if (file === 'git' && args.includes('--git-common-dir')) {
      return answer(`${join(clone, '.git')}\nsha1\n`);
    }
    if (file === 'git' && args.includes('refs/heads/main')) return answer(`${tip}\n`);
    if (file === 'git' && ['init', 'config', 'fetch', 'ls-tree'].some((c) => args.includes(c))) {
      return answer('');
    }
    if (file === 'git' && args.includes('rev-parse')) {
      return answer(`${(args.at(-1) ?? '').replace(/\^\{commit\}$/, '')}\n`);
    }
    if (file === 'git' && args.includes('rev-list')) {
      gitCalls.push({ args, cwd: options?.cwd });
      const parents = args.includes('--parents');
      return answer(parents ? `${tip} ${middle}\n${middle} ${from}\n` : `${tip}\n${middle}\n`);
    }
    const output = `${file} ${args.join(' ')} has no answer`;
    return { exitCode: 128, stdout: '', stderr: output, output };
  };

  /** `foedrum <argv>` as `user`, in an environment whose FOEDRUM_SURFACE is `surface`. */
  const foedrum = (user: string, surface: string | undefined, argv: string[]) =>
    cliFromCheckout(argv, brewery.path, {
      exec: cannedGhLogin(git),
      resolve: madeUpPath,
      denylist: noDenylist,
      user: () => user,
      env: surface === undefined ? {} : { FOEDRUM_SURFACE: surface },
    });
  const engineer = (...argv: string[]) => foedrum('bea', undefined, argv);
  const barkeeper = (...argv: string[]) => foedrum('ada', 'barkeeper', argv);

  it('takes its surface from FOEDRUM_SURFACE=barkeeper', async () => {
    write(ran());
    const count = stored().length;
    const result = await barkeeper('retry', '12', '--reason', 'the check is flaky');
    assert.equal(result.exitCode, 1, result.stderr);
    assert.deepEqual(
      stored()
        .slice(count)
        .map((event) => [event.type, 'via' in event && String(event.via)]),
      [['command.refused', 'barkeeper']],
    );
  });

  it('refuses any other non-empty FOEDRUM_SURFACE, never reading it as the terminal', async () => {
    write(ran());
    const count = stored().length;
    for (const surface of ['terminal', 'Barkeeper', 'barkeeper ', 'dashboard', ' ']) {
      const result = await foedrum('ada', surface, ['retry', '12']);
      assert.notEqual(result.exitCode, 0, JSON.stringify(surface));
      assert.match(result.stderr, /^[^\n]*FOEDRUM_SURFACE[^\n]*\n$/);
      assert.equal(stored().length, count);
    }
  });

  it('reads an empty FOEDRUM_SURFACE as the terminal: regression test', async () => {
    write(ran());
    const count = stored().length;
    const result = await foedrum('bea', '', ['retry', '12']);
    assert.equal(result.exitCode, 0, result.stderr);
    const vias = stored()
      .slice(count)
      .flatMap((event) => ('via' in event ? [event.via] : []));
    assert.deepEqual([...new Set(vias)], ['terminal']);
  });

  it("reads the first-parent line with git in the repository's clone for a rewind", async () => {
    write(ran());
    const granted = await engineer('grant', 'rewind');
    assert.equal(granted.exitCode, 0, granted.stderr);
    const args = ['rewind', '12', 'roaster', `acme/web=${middle}`, '--reason', 'the step is off'];
    const result = await barkeeper(...args);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.ok(gitCalls.length > 0, 'git read no line');
    assert.deepEqual([...new Set(gitCalls.map(({ cwd }) => cwd))], [clone]);
    // The fake answers any range alike, so the ends of the line are read from what git was asked.
    assert.ok(gitCalls.every(({ args }) => args.includes(`${from}..${tip}`)));
    // The base foedrum.jsonc names, whose commits do not count.
    assert.ok(gitCalls.some(({ args }) => args.includes('^refs/remotes/origin/main')));
    assert.ok(stored().some(({ type }) => type === 'batch.rewound'));
  });

  it('reads the labels of a batch not yet routed with gh before it takes a cancel', async () => {
    write([ordered]);
    const granted = await engineer('grant', 'cancel');
    assert.equal(granted.exitCode, 0, granted.stderr);
    const asked: string[] = [];
    // gh logs in, and reads nothing else: the labels cannot be read.
    const unreachable = 'gh: could not connect';
    const loggedIn = cannedGhLogin(git);
    const exec: ExecProcess = async (file, args, options) => {
      if (file !== MADE_UP_GH || args[0] === 'auth' || args[0] === '--version') {
        return loggedIn(file, args, options);
      }
      asked.push(args.join(' '));
      return { exitCode: 1, stdout: '', stderr: unreachable, output: unreachable };
    };
    const result = await cliFromCheckout(
      ['cancel', '12', '--reason', 'the order is stale'],
      brewery.path,
      {
        exec,
        resolve: madeUpPath,
        denylist: noDenylist,
        user: () => 'ada',
        env: { FOEDRUM_SURFACE: 'barkeeper' },
      },
    );
    assert.notEqual(result.exitCode, 0, result.stdout);
    assert.match(result.stderr, /label/i);
    assert.ok(
      asked.some((call) => /issues\/12\b/.test(call)),
      `gh was asked: ${asked.join('; ')}`,
    );
    assert.ok(!stored().some(({ type }) => type === 'batch.cancelled'));
  });

  /** A recipe question refused, handed over, answered, taken back and refused again. */
  const sequence = async (): Promise<void> => {
    write([ordered, ...asking(1)]);
    const answer = () => barkeeper('answer', '12', 'pale', '--reason', 'the order is small');

    const first = await answer();
    assert.equal(first.exitCode, 1, first.stderr);
    assert.match(first.stderr, /^foedrum answer: [^\n]+\n$/);

    const granted = await engineer('grant', 'recipe');
    assert.equal(granted.exitCode, 0, granted.stderr);

    const answered = await answer();
    assert.equal(answered.exitCode, 0, answered.stderr);

    const revoked = await engineer('revoke', 'recipe');
    assert.equal(revoked.exitCode, 0, revoked.stderr);

    write(asking(2));
    const again = await answer();
    assert.equal(again.exitCode, 1, again.stderr);
    assert.match(again.stderr, /^foedrum answer: [^\n]+\n$/);
  };

  it('refuses a recipe question, answers it once handed over and refuses it once taken back', async () => {
    await sequence();
    const chosen = stored().flatMap((event) =>
      event.type === 'batch.recipe_chosen' && event.source === 'human'
        ? [[event.recipe, event.by, String(event.via)]]
        : [],
    );
    assert.deepEqual(chosen, [['pale', 'ada', 'barkeeper']]);
  });

  it('shows the refusal, the grant, the answer, the revoke and the second refusal in replay, each with who and when', async () => {
    await sequence();
    const replay = await engineer('replay', '12');
    assert.equal(replay.exitCode, 0, replay.stderr);
    const lines = replay.stdout.split('\n');
    const answers = /\b(input\.received|batch\.recipe_chosen|batch\.resumed)\b/;
    const shown = lines.flatMap((line) => {
      if (/\bcommand\.refused\b/.test(line)) return [['refused', line]];
      if (/\bright\.granted\b/.test(line)) return [['granted', line]];
      if (/\bright\.revoked\b/.test(line)) return [['revoked', line]];
      return answers.test(line) && line.includes('barkeeper') ? [['answered', line]] : [];
    });
    const order = shown.map(([what]) => what).filter((what, i, all) => what !== all[i - 1]);
    assert.deepEqual(
      order,
      ['refused', 'granted', 'answered', 'revoked', 'refused'],
      replay.stdout,
    );
    const when = /\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}/;
    for (const [what, line = ''] of shown) {
      const who = what === 'granted' || what === 'revoked' ? /\bbea\b/ : /\bada\b/;
      assert.match(line, who);
      if (what !== 'answered') assert.match(line, when);
    }
    assert.ok(
      shown.some(([what, line = '']) => what === 'answered' && when.test(line)),
      `no line of the answer says when:\n${replay.stdout}`,
    );
  });
});
