// What `foedrum doctor` says of the agent in use: whether it can serve each level, what it
// remembers of its attempts and what it cannot do. The machine's tools only answer: no test starts
// claude or reaches its login.

import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { after, describe, it, type TestContext } from 'node:test';
import { claudeAgent } from '../../src/brewers/claude/agent.ts';
import type { ExecProcess } from '../../src/platform/processes.ts';
import {
  ACCOUNT,
  AUTH,
  agentBrewery,
  answered,
  type BreweryParts,
  doctorOn,
  machine,
  OPUS_LIMIT,
  type Ran,
  resolve,
  serveStart,
  WEEKLY_LIMIT,
} from '../helpers/agent-checks.ts';
import { brewerText, recipeText } from '../helpers/brewery-files.ts';
import { brewerStep } from '../helpers/recipe-steps.ts';

const dirs: { remove: () => void }[] = [];
after(() => {
  for (const dir of dirs) dir.remove();
});
const breweryOf = (parts: BreweryParts = {}): string => {
  const dir = agentBrewery(parts);
  dirs.push(dir);
  return dir.path;
};

/** A block for an agent Foedrum's defaults do not name: every level and effort. */
const WHOLE_AGENT = {
  models: { light: 'haiku', standard: 'sonnet', strong: 'opus', extreme: 'fable' },
  efforts: { small: 'low', moderate: 'medium', larger: 'high', full: 'xhigh' },
};

type Report = Awaited<ReturnType<typeof doctorOn>>;

const loginProblems = ({ diagnosis }: Report) =>
  diagnosis.problems.filter(({ what }) => /log(ged )?[ -]?in\b/i.test(what));
const uncheckedProblems = ({ diagnosis }: Report) =>
  diagnosis.problems.filter(({ what }) => /could not be checked/i.test(what));

/** Doctor's lines on a Brewery whose attempts are `runs`. */
const reportOf = async (runs: readonly Ran[], parts: BreweryParts = {}) =>
  doctorOn(breweryOf({ ...parts, runs }), machine().exec);

const DAY = '2026-12-08';
const limited: Ran = {
  at: `${DAY}T10:15:00.000Z`,
  outOfTokens: OPUS_LIMIT,
  outputTokens: 40,
};
const answeredLater = (model: string, hour: number, outputTokens?: number): Ran => ({
  at: `2026-12-09T${hour}:00:00.000Z`,
  model,
  ...(outputTokens === undefined ? {} : { outputTokens }),
});
const aboutReset = ({ lines }: Report): string[] =>
  lines.filter((line) => line.includes('Mon 12:00am'));
/** The lines that date a reason by the day its attempt ended. */
const aboutDay = ({ lines }: Report): string[] => lines.filter((line) => line.includes(DAY));

describe('doctor and the models of the levels in use', () => {
  it('doctor names two levels that run on one model', async () => {
    const shared = await doctorOn(
      breweryOf({ models: { claude_sub: { models: { strong: 'sonnet' } } } }),
      machine().exec,
    );
    const same = ({ lines }: Report) => lines.filter((line) => / runs .*the same as/.test(line));
    assert.deepEqual(same(shared), [
      'The agent claude_sub runs strong on sonnet, the same as standard',
    ]);
    assert.deepEqual(same(await doctorOn(breweryOf(), machine().exec)), []);
  });

  it('a review level models.jsonc does not have is a problem doctor names', async () => {
    const team = {
      models: { light: 'haiku', standard: 'sonnet', strong: 'opus' },
      efforts: { small: 'low', moderate: 'medium', larger: 'high' },
    };
    const config = { agent: 'team', review: { model: 'extreme', effort: 'full' } };
    const { diagnosis } = await doctorOn(breweryOf({ config, models: { team } }), machine().exec);
    const said = diagnosis.problems
      .filter(({ required }) => required)
      .map(({ what, fix }) => `${what}: ${fix}`)
      .filter((line) => /^foedrum\.jsonc: review\b/.test(line));
    assert.equal(said.length, 2, JSON.stringify(diagnosis.problems));
    assert.match(said.join('\n'), /"team".*\bextreme\b/);
    assert.match(said.join('\n'), /"team".*\bfull\b/);
  });

  it('says a Fable model may be billed to usage credits without a question when a step in use runs on it, and not when none does', async () => {
    const files = {
      'recipes/think.jsonc': recipeText('think', [
        brewerStep('think', 'thinker', { model: 'extreme' }),
      ]),
      'brewers/thinker.md': brewerText('thinker'),
    };
    const billed = ({ lines }: Report) => lines.filter((line) => /usage credits/i.test(line));
    for (const extreme of ['fable', 'claude-fable-5-2']) {
      const models = { claude_sub: { models: { extreme } } };
      const said = billed(await doctorOn(breweryOf({ models, files }), machine().exec));
      assert.match(said.join('\n'), /fable/i, extreme);
      assert.match(said.join('\n'), /without/i, extreme);
    }
    assert.deepEqual(billed(await doctorOn(breweryOf(), machine().exec)), []);
    const models = { claude_sub: { models: { extreme: 'claude-opus-5-5' } } };
    assert.deepEqual(billed(await doctorOn(breweryOf({ models, files }), machine().exec)), []);
  });

  const fableExtreme = { claude_sub: { models: { extreme: 'fable' } } };
  const billedLines = async (parts: BreweryParts): Promise<string[]> =>
    (await doctorOn(breweryOf(parts), machine().exec)).lines.filter((line) =>
      /usage credits/i.test(line),
    );

  it("gives no Fable billing note when only the Barkeeper's session runs on a Fable model", async () => {
    const config = { barkeeper: { model: 'extreme' } };
    assert.deepEqual(await billedLines({ config, models: fableExtreme }), []);
  });

  it('gives no Fable billing note when only the review level runs on a Fable model', async () => {
    const config = { review: { model: 'extreme', effort: 'full' } };
    assert.deepEqual(await billedLines({ config, models: fableExtreme }), []);
  });

  it('gives the Fable billing note when a step and the Barkeeper both run on the Fable level', async () => {
    const files = {
      'recipes/think.jsonc': recipeText('think', [
        brewerStep('think', 'thinker', { model: 'extreme' }),
      ]),
      'brewers/thinker.md': brewerText('thinker'),
    };
    const config = { barkeeper: { model: 'extreme' } };
    const said = await billedLines({ config, models: fableExtreme, files });
    assert.equal(said.length, 1, said.join('\n'));
    assert.match(said[0] ?? '', /^extreme runs on fable\b/);
  });
});

describe('doctor and the backups of each step’s agent', () => {
  /** The lines of doctor's report on the step `step`: its own, and those indented under it. */
  const stepBlock = (report: string, step: string): string => {
    const lines = report.split('\n');
    const at = lines.findIndex((line) => line.startsWith(`  ${step}:`));
    assert.ok(at >= 0, report);
    const end = lines.findIndex((line, index) => index > at && !line.startsWith('    '));
    return lines.slice(at, end === -1 ? lines.length : end).join('\n');
  };

  it('lists the backups of each step’s agent in their order', async () => {
    const think = (id: string, agent?: string) =>
      brewerStep(id, 'thinker', {
        model: 'light',
        effort: 'small',
        ...(agent === undefined ? {} : { agent }),
      });
    const brewery = breweryOf({
      // A chain whose order is not that of its names.
      models: {
        claude_sub: { backup: 'claude_spare' },
        claude_spare: { ...WHOLE_AGENT, backup: 'claude_api' },
        claude_api: WHOLE_AGENT,
        codex_sub: { ...WHOLE_AGENT, backup: 'codex_api' },
        codex_api: WHOLE_AGENT,
      },
      files: {
        'recipes/think.jsonc': recipeText('think', [
          think('first'),
          think('second', 'codex_sub'),
          think('third', 'codex_api'),
        ]),
        'brewers/thinker.md': brewerText('thinker'),
      },
    });

    const { report } = await doctorOn(brewery, machine().exec);

    assert.match(stepBlock(report, 'think first'), /\bclaude_spare\b[\s\S]*\bclaude_api\b/);
    assert.doesNotMatch(stepBlock(report, 'think first'), /codex_/);
    assert.match(stepBlock(report, 'think second'), /\bcodex_sub\b[\s\S]*\bcodex_api\b/);
    assert.doesNotMatch(stepBlock(report, 'think third'), /claude_|codex_sub/);
  });
});

describe('doctor and what the agent cannot do', () => {
  const MARKED = 'keep a brewer from the network';
  const marked = (t: TestContext): void => {
    t.mock.method(claudeAgent, 'cannot', () => [
      { what: MARKED, right: true },
      { what: 'tell the time' },
    ]);
  };
  const moreOpen = ({ lines }: Report) => lines.filter((line) => /is more open/.test(line));

  it('doctor lists what the agent cannot do', async () => {
    const { report } = await doctorOn(breweryOf(), machine().exec);
    const entries = claudeAgent.cannot();
    assert.ok(entries.length > 0);
    for (const { what } of entries) assert.ok(report.includes(what), what);
  });

  it('notes an agent more open for each right its cannot marks, by the agent’s name', async (t) => {
    marked(t);
    const said = moreOpen(await doctorOn(breweryOf(), machine().exec));
    assert.deepEqual(said, [`claude_sub is more open: it cannot ${MARKED}`]);
  });

  it('gives claude, whose cannot marks no right, no note that it is more open', async () => {
    const report = await doctorOn(breweryOf(), machine().exec);
    const entries = claudeAgent.cannot();
    assert.ok(entries.length > 0);
    assert.ok(report.report.includes(entries[0]?.what ?? 'no entry'));
    assert.deepEqual(
      entries.filter(({ right }) => right),
      [],
    );
    assert.deepEqual(moreOpen(report), []);
  });

  it('counts the note as no problem, and serve starts with it', async (t) => {
    marked(t);
    const brewery = breweryOf();
    const report = await doctorOn(brewery, machine().exec);
    assert.equal(moreOpen(report).length, 1);
    assert.deepEqual(
      report.diagnosis.problems.filter(({ what, fix }) => `${what} ${fix}`.includes(MARKED)),
      [],
    );
    const { started, refusals } = await serveStart(brewery, machine().exec);
    assert.equal(started, true, refusals.join('\n'));
  });
});

describe('doctor and the login of the agent', () => {
  const agentNamed = /claude_sub/;
  const installFix = /install Claude Code/;
  const loginFix = /claude auth login|\/login/;

  it("makes a claude that is not installed a required problem, and serve refuses with the agent's name and the fix", async () => {
    const find = (name: string) => (name === 'claude' ? undefined : resolve(name));
    const brewery = breweryOf();
    const { diagnosis } = await doctorOn(brewery, machine().exec, undefined, find);
    assert.ok(diagnosis.problems.some(({ required, fix }) => required && installFix.test(fix)));
    const { started, refusals } = await serveStart(brewery, machine().exec, find);
    assert.equal(started, false);
    assert.ok(
      refusals.some((line) => agentNamed.test(line) && installFix.test(line)),
      refusals.join('\n'),
    );
  });

  it('gives no line for each level of an agent that cannot serve at all, beside its problem', async () => {
    const report = await doctorOn(breweryOf(), machine(AUTH.loggedOut).exec);
    assert.ok(
      report.diagnosis.problems.some(({ what }) => what.startsWith('the agent claude_sub cannot')),
      JSON.stringify(report.diagnosis.problems),
    );
    assert.deepEqual(
      report.lines.filter((line) => / cannot serve .* for now: /.test(line)),
      [],
    );
  });

  it("makes an auth status that exits 1 a required problem, and serve refuses with the agent's name and the fix", async () => {
    const brewery = breweryOf();
    const report = await doctorOn(brewery, machine(AUTH.loggedOut).exec);
    assert.deepEqual(
      loginProblems(report).map(({ required, fix }) => [required, loginFix.test(fix)]),
      [[true, true]],
    );
    const { started, refusals } = await serveStart(brewery, machine(AUTH.loggedOut).exec);
    assert.equal(started, false);
    assert.ok(
      refusals.some((line) => agentNamed.test(line) && loginFix.test(line)),
      refusals.join('\n'),
    );
  });

  it("stops a login check past its deadline, and says the agent's login could not be checked, as a problem that is not required", async () => {
    const asked = machine(AUTH.pastDeadline);
    const report = await doctorOn(breweryOf(), asked.exec);
    assert.ok(asked.logins().length > 0);
    for (const { options } of asked.logins()) assert.equal(options.timeoutMs, 10_000);
    const [problem, ...more] = uncheckedProblems(report);
    assert.deepEqual(more, []);
    assert.equal(problem?.required, false);
    assert.match(problem?.what ?? '', /claude_sub/);
    assert.match(problem?.what ?? '', /login/);
  });

  it('gives the same line, not required, for an auth status that cannot start or exits neither 0 nor 1', async () => {
    const brewery = breweryOf();
    const lineFor = async (auth: (typeof AUTH)[keyof typeof AUTH]) =>
      uncheckedProblems(await doctorOn(brewery, machine(auth).exec));
    const past = await lineFor(AUTH.pastDeadline);
    assert.deepEqual(
      past.map(({ required }) => required),
      [false],
    );
    assert.deepEqual(await lineFor(AUTH.cannotStart), past);
    assert.deepEqual(await lineFor(AUTH.otherExit), past);
  });

  it('says nothing of the login of a claude that did not report a version', async () => {
    const asked = machine(AUTH.pastDeadline);
    const exec: ExecProcess = async (file, args, options) =>
      basename(file) === 'claude' && args[0] === '--version'
        ? answered(1, 'boom\n')
        : asked.exec(file, args, options);
    const report = await doctorOn(breweryOf(), exec);
    assert.ok(asked.logins().length > 0);
    assert.ok(
      report.diagnosis.problems.some(({ required, what }) => required && /claude/.test(what)),
    );
    assert.deepEqual(uncheckedProblems(report), []);
  });

  it('asks no claude auth status for an agent with an apiKeyHelper or a login variable of its own, which has no login problem and starts serve', async () => {
    const plain = machine(AUTH.loggedOut);
    await doctorOn(breweryOf(), plain.exec);
    assert.ok(plain.logins().length > 0);
    for (const settings of [
      { apiKeyHelper: '/home/ann/bin/key-helper' },
      { env: { ANTHROPIC_API_KEY: 'a login of the agent' } },
    ]) {
      const brewery = breweryOf({
        config: { agent: 'claude_api' },
        models: { claude_api: { ...WHOLE_AGENT, settings } },
      });
      const asked = machine(AUTH.loggedOut);
      const report = await doctorOn(brewery, asked.exec);
      assert.deepEqual([...loginProblems(report), ...uncheckedProblems(report)], []);
      const { started, refusals } = await serveStart(brewery, asked.exec);
      assert.equal(started, true, refusals.join('\n'));
      assert.deepEqual(asked.logins(), [], JSON.stringify(Object.keys(settings)));
    }
  });

  it('asks claude auth status for an agent whose env sets only a gateway address and a default model', async () => {
    const env = {
      ANTHROPIC_BASE_URL: 'https://gateway.example',
      ANTHROPIC_DEFAULT_OPUS_MODEL: 'claude-opus-5-5',
    };
    const brewery = breweryOf({ models: { claude_sub: { settings: { env } } } });
    const asked = machine(AUTH.loggedOut);
    const report = await doctorOn(brewery, asked.exec);
    assert.ok(asked.logins().length > 0);
    assert.deepEqual(
      loginProblems(report).map(({ required }) => required),
      [true],
    );
  });

  it("runs the login check in the brewers' base environment, so an exported key is no login", async () => {
    const asked = machine(AUTH.loggedOut);
    const report = await doctorOn(breweryOf(), asked.exec, {
      PATH: '/usr/bin',
      HOME: '/home/ann',
      ANTHROPIC_API_KEY: 'a key of the machine',
      MADE_UP_OWN: 'of the person',
    });
    assert.ok(asked.logins().length > 0);
    for (const { options } of asked.logins()) {
      assert.equal(options.env?.PATH, '/usr/bin');
      assert.equal(options.env?.HOME, '/home/ann');
      assert.equal(options.env?.ANTHROPIC_API_KEY, undefined);
      assert.equal(options.env?.MADE_UP_OWN, undefined);
    }
    assert.deepEqual(
      loginProblems(report).map(({ required }) => required),
      [true],
    );
  });

  it("puts no part of what claude auth status printed in doctor's report, serve's log or an event", async () => {
    for (const [name, auth] of Object.entries(AUTH)) {
      const brewery = breweryOf({ runs: [] });
      const report = await doctorOn(brewery, machine(auth).exec);
      const start = await serveStart(brewery, machine(auth).exec);
      assert.equal(start.started, name !== 'loggedOut', name);
      if (name !== 'loggedIn') {
        assert.ok(
          [...loginProblems(report), ...uncheckedProblems(report)].length > 0,
          `doctor says nothing of ${name}`,
        );
      }
      // The serve log and the event store among them.
      const kept = readdirSync(join(brewery, '.foedrum'), { recursive: true, withFileTypes: true })
        .filter((entry) => entry.isFile())
        .map((entry) => readFileSync(join(entry.parentPath, entry.name), 'utf8'));
      const said = [
        report.report,
        JSON.stringify(report.diagnosis),
        ...start.refusals,
        ...start.lines,
        ...kept,
      ].join('\n');
      for (const word of ACCOUNT) assert.ok(!said.includes(word), `${word} of ${name}`);
    }
  });
});

describe('doctor and what it remembers of the agent’s attempts', () => {
  it('reports an agent that ran out of tokens, with when that was and the reset as the agent wrote it', async () => {
    const said = aboutReset(await reportOf([limited])).join('\n');
    assert.match(said, /2026-12-08[T ]10:15/);
    assert.match(said, /Opus/);
  });

  it('reports an agent whose key was refused, with when that was', async () => {
    const refused: Ran = { at: `${DAY}T10:15:00.000Z`, refusedKey: true };
    const said = aboutDay(await reportOf([refused])).join('\n');
    assert.match(said, /2026-12-08[T ]10:15/);
    assert.match(said, /\bkey\b/i);
    assert.match(said, /refused/i);
  });

  it('after an Opus limit names only the levels that run on opus', async () => {
    const models = {
      claude_sub: { models: { light: 'claude-opus-5-5', standard: 'sonnet', strong: 'opus' } },
    };
    const said = aboutReset(await reportOf([limited], { models })).join('\n');
    assert.match(said, /\blight\b/);
    assert.match(said, /\bstrong\b/);
    assert.doesNotMatch(said, /\b(standard|extreme)\b/);
  });

  it("asks for the barkeeper's level too", async () => {
    const said = aboutReset(
      await reportOf([limited], {
        config: { barkeeper: { model: 'extreme' } },
        models: { claude_sub: { models: { extreme: 'claude-opus-5-5' } } },
      }),
    ).join('\n');
    assert.match(said, /\bextreme\b/);
  });

  it('keeps an Opus limit after a later sonnet attempt succeeds, and drops it after a later opus attempt with output tokens', async () => {
    const sonnet = answeredLater('claude-sonnet-5-5', 10, 40);
    assert.notDeepEqual(aboutReset(await reportOf([limited, sonnet])), []);
    const opus = answeredLater('claude-opus-5-6', 11, 40);
    assert.deepEqual(aboutReset(await reportOf([limited, sonnet, opus])), []);
  });

  it('drops a refused key or a limit on every model after any later attempt with output tokens', async () => {
    const at = `${DAY}T10:15:00.000Z`;
    for (const reason of [
      { at, refusedKey: true },
      { at, outOfTokens: WEEKLY_LIMIT, outputTokens: 40 },
    ] as const) {
      assert.notDeepEqual(aboutDay(await reportOf([reason])), [], JSON.stringify(reason));
      const later = { ...answeredLater('claude-haiku-5-5', 10, 1), batch: 'b2' };
      assert.deepEqual(aboutDay(await reportOf([reason, later])), [], JSON.stringify(reason));
    }
  });

  it('keeps a refused key or a limit recorded after an attempt with output tokens', async () => {
    const earlier: Ran = {
      at: '2026-12-07T10:00:00.000Z',
      model: 'claude-opus-5-6',
      outputTokens: 40,
    };
    const at = `${DAY}T10:15:00.000Z`;
    for (const reason of [
      { at, refusedKey: true },
      { at, outOfTokens: WEEKLY_LIMIT, outputTokens: 40 },
      limited,
    ] as const) {
      assert.notDeepEqual(aboutDay(await reportOf([earlier, reason])), [], JSON.stringify(reason));
    }
  });

  it('drops no reason after a later attempt that recorded a version and model but no output tokens', async () => {
    const report = await reportOf([
      { ...limited, outOfTokens: WEEKLY_LIMIT },
      answeredLater('claude-opus-5-6', 10),
      answeredLater('claude-opus-5-6', 11, 0),
    ]);
    assert.notDeepEqual(aboutReset(report), []);
  });

  it('reports a limit of one named agent not for another of the same kind', async () => {
    const models = { claude_api: WHOLE_AGENT };
    const runs = [limited];
    assert.notDeepEqual(aboutReset(await reportOf(runs, { models })), []);
    const other = await reportOf(runs, { models, config: { agent: 'claude_api' } });
    assert.deepEqual(aboutReset(other), []);
  });

  it('keeps a limit after an attempt of another agent answered', async () => {
    const report = await reportOf(
      [
        { ...limited, outOfTokens: WEEKLY_LIMIT },
        { ...answeredLater('claude-opus-5-6', 10, 40), agent: 'claude_api' },
      ],
      { models: { claude_api: WHOLE_AGENT } },
    );
    assert.notDeepEqual(aboutReset(report), []);
  });

  it('keeps a reset the agent wrote on its line, in doctor and at serve’s start', async () => {
    const lineBreak = String.fromCodePoint(0x2028);
    const resets = `soon\nFORGED one${lineBreak}FORGED two`;
    const brewery = breweryOf({
      runs: [{ ...limited, outOfTokens: { kind: 'window', limit: 'weekly', resets } }],
    });
    const { lines } = await doctorOn(brewery, machine().exec);
    const start = await serveStart(brewery, machine().exec);
    for (const said of [lines, start.lines]) {
      assert.ok(said.some((line) => line.includes('FORGED')));
      assert.deepEqual(
        said.filter((line) => line.startsWith('FORGED')),
        [],
      );
    }
  });

  it('shows a control character in a reset the agent wrote as an escape, in doctor and at serve’s start', async () => {
    const escapeChar = String.fromCodePoint(0x1b);
    const resets = `soon${escapeChar}[2J`;
    const brewery = breweryOf({
      runs: [{ ...limited, outOfTokens: { kind: 'window', limit: 'weekly', resets } }],
    });
    const { lines } = await doctorOn(brewery, machine().exec);
    const start = await serveStart(brewery, machine().exec);
    for (const said of [lines, start.lines]) {
      assert.ok(said.some((line) => line.includes('soon\\u001b[2J')));
      assert.deepEqual(
        said.filter((line) => line.includes(escapeChar)),
        [],
      );
    }
  });
});
