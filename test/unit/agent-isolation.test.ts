// The level a brewer's sandbox runs at is the agent's object's to say, and check steps and setups
// keep Foedrum's own. Also what doctor says of claude as before, and what init takes from its
// object. No process starts.

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { describe, it, type TestContext } from 'node:test';
import type { AgentProgram } from '../../src/brewers/agent.ts';
import { AGENTS } from '../../src/brewers/agents.ts';
import { claudeAgent } from '../../src/brewers/claude/agent.ts';
import { type DoctorFacts, diagnose, formatDiagnosis } from '../../src/cli/doctor.ts';
import { runServe } from '../../src/cli/serve.ts';
import { serveSetup } from '../../src/cli/serve-config.ts';
import { serveSetupIn } from '../../src/cli/serve-main.ts';
import { FOEDRUM_DEFAULTS, readBreweryFiles } from '../../src/engine/brewery-files.ts';
import { createCommandLog } from '../../src/engine/command-log.ts';
import type { EventStore } from '../../src/engine/event-store.ts';
import { PULL_REQUEST_RECIPE } from '../../src/engine/pull-request-claims.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import type { ExecProcess } from '../../src/platform/processes.ts';
import { agentBrewery, machine, resolve } from '../helpers/agent-checks.ts';
import { linux, macos, windows } from '../helpers/doctor-facts.ts';
import { fakeGitHubApi, headOf } from '../helpers/fake-github-api.ts';
import { claimOrigin } from '../helpers/pull-request-claim.ts';
import { config, local, serveInputs } from '../helpers/serve-brewery.ts';
import { serveFixture, t0 } from '../helpers/serve-fixture.ts';
import { sessionAgent } from '../helpers/session-agent.ts';

/**
 * Puts a second agent, whose object has no sandbox, in the place of claude's kind for the test `t`:
 * the Brewery's models.jsonc then names it, and claude's object is asked nothing.
 */
const agentWithoutSandbox = (t: TestContext): AgentProgram => {
  const known = AGENTS as AgentProgram[];
  const at = known.indexOf(claudeAgent);
  const before = known[at] as AgentProgram;
  const second: AgentProgram = {
    ...sessionAgent().agent,
    name: 'claude',
    canServe: () => ({ serves: true }),
  };
  known[at] = second;
  t.after(() => {
    known[at] = before;
  });
  return second;
};

/** A Linux machine with everything, and a Brewery whose agent is the default one. */
const facts = (more: Record<string, unknown> = {}): DoctorFacts => {
  const { files } = serveInputs();
  return { ...linux(), config: config(more), models: files.models, brewery: files.brewery };
};

const served = (more: Record<string, unknown> = {}) => {
  const given = serveInputs();
  const result = serveSetup({
    ...given,
    files: { ...given.files, config: config(more) },
    diagnosis: diagnose(facts(more)),
  });
  assert.equal(result.kind, 'ready', result.kind === 'refused' ? result.problems.join('\n') : '');
  return result.kind === 'ready' ? result.setup : assert.fail();
};

describe("the isolation level of an agent's brewers", () => {
  it('reads permissions only in doctor for an agent with no sandbox, where claude reads sandboxed', (t) => {
    assert.equal(diagnose(facts()).isolation.level, 'sandboxed');
    agentWithoutSandbox(t);
    const diagnosis = diagnose(facts());
    assert.equal(diagnosis.isolation.level, 'permissions only');
    assert.match(formatDiagnosis(diagnosis), /^Isolation: permissions only \(/m);
  });

  it("warns in doctor that a brewer of an agent with no sandbox can still read gh's login", (t) => {
    agentWithoutSandbox(t);
    assert.deepEqual(diagnose(facts()).advice, [
      "A brewer runs as you here, so it can still read gh's login from the OS keyring or its hosts file.",
    ]);
  });

  it("runs serve's attempts of an agent with no sandbox at permissions only, where claude's are sandboxed", async (t) => {
    assert.equal(served().sandbox, true);
    const second = agentWithoutSandbox(t);
    const dir = agentBrewery();
    t.after(() => dir.remove());
    const sandboxOfServe = async (): Promise<boolean> => {
      const result = await serveSetupIn(dir.path, { exec: machine().exec, resolve });
      if (result.kind !== 'ready') assert.fail(result.problems.join('\n'));
      return result.setup.sandbox;
    };
    assert.equal(await sandboxOfServe(), false);
    // serve takes the platform it runs on, and on native Windows claude has no sandbox either: an
    // agent that has one there too shows on every machine whose level serve takes.
    second.isolation = () => ({
      isolation: { level: 'sandboxed', why: 'its own sandbox' },
      advice: [],
      problems: [],
    });
    assert.equal(await sandboxOfServe(), true);
  });

  const f = serveFixture();

  /**
   * Serves the batch of a claimed pull request on a machine of `diagnosed`, whose checks need the
   * sandbox `minimum`, until `over` says so, the batch is stuck or serve waited too often.
   */
  const serveClaimed = async (
    over: (ran: readonly string[]) => boolean,
    { minimum, diagnosed = {} }: { minimum?: 'sandboxed'; diagnosed?: Partial<DoctorFacts> } = {},
  ) => {
    const isolation = minimum === undefined ? {} : { isolation: { minimum } };
    const given = serveInputs();
    const { defaults } = readBreweryFiles(join(FOEDRUM_DEFAULTS, 'no-such-brewery'));
    const result = serveSetup({
      ...given,
      files: {
        ...given.files,
        config: config(
          { ...isolation },
          {
            alias: 'web',
            intake: { labels: ['foedrum'] },
            setup: { command: 'npm ci', timeout: '5m' },
          },
        ),
        local: local({ workRoot: f.dir.path }),
        brewery: { ...given.files.brewery, ...(defaults === undefined ? {} : { defaults }) },
      },
      diagnosis: diagnose({ ...facts(isolation), ...diagnosed }),
    });
    if (result.kind !== 'ready') assert.fail(result.problems.join('\n'));
    assert.equal(result.setup.unsandboxedChecks, false);
    f.setup = result.setup;

    const empty = openSqliteEventStore(':memory:');
    const store: EventStore = { ...empty, close: () => {} };
    f.store = store;
    const github = fakeGitHubApi({
      login: 'mallory',
      issues: { 'acme/brewery': [], 'acme/web': [] },
    });
    await github.fetch('https://api.github.com/repos/acme/web/pulls', {
      method: 'POST',
      body: JSON.stringify({ title: 'Bump', head: 'bump', base: 'main', body: 'Bumps' }),
    });
    const number = github.pulls.at(-1)?.number ?? assert.fail('no pull request was opened');
    github.issues['acme/web']?.push({
      number,
      labels: [],
      author: 'mallory',
      title: 'Bump',
      body: 'Bumps',
    });
    const batchId = `web-${number}`;
    const log = createCommandLog({ store, recipes: f.setup.recipes });
    log.issue(
      {
        kind: 'order_again',
        batchId,
        order: { issue: number, repo: 'acme/web' },
        by: 'ann',
        via: 'terminal',
        claimedPullRequest: claimOrigin(headOf(number)),
      },
      t0,
    );
    const routed = log.issue(
      {
        kind: 'route',
        batchId,
        recipe: PULL_REQUEST_RECIPE,
        reason: 'label',
        source: 'label',
      },
      t0,
    );
    assert.equal(routed.kind, 'accepted', JSON.stringify(routed));

    const ran: string[] = [];
    const runs =
      (where: string): ExecProcess =>
      async (file) => {
        ran.push(`${where} ${file}`);
        return { exitCode: 0, stdout: 'ok 1\n', stderr: '', output: 'ok 1\n' };
      };
    const batch = () =>
      createCommandLog({ store, recipes: f.setup.recipes }).state().batches.get(batchId);
    const lane = () => batch()?.lane.kind;
    let now = t0.getTime();
    await runServe(
      f.setup,
      f.shell({
        fetch: github.fetch,
        exec: runs('checks'),
        setup: runs('setup'),
        clock: () => new Date(now),
        // A Taster's plan reads its change: the head branched from a commit of its own, and git
        // has nothing else to say of it.
        git: async (_cwd, args) => ({
          code: 0,
          stdout:
            args[0] === 'merge-base' && args[1] !== '--is-ancestor' ? `${'b'.repeat(40)}\n` : '',
          stderr: '',
        }),
        wait: async () => {
          f.calls.push('wait');
          now += 5000;
          await new Promise((done) => setTimeout(done, 1));
          if (over(ran) || lane() === 'stuck' || f.calls.length > 200) f.controller.abort();
        },
      }),
    );
    return { ran, lane: lane(), events: store.eventsAfter(0).map(({ event }) => event) };
  };

  // A claimed pull request's head is a stranger's code, so it runs only where a sandbox holds it.
  // The check runner reads the real platform, and on native Windows nothing sandboxes the head.
  const onWindows =
    process.platform === 'win32' && 'the head runs only where an OS sandbox holds it';

  it("keeps Foedrum's own sandbox for check steps and setups, whatever the agent's object says", {
    skip: onWindows,
  }, async (t) => {
    agentWithoutSandbox(t);
    const { ran } = await serveClaimed((each) => each.includes('checks npm test'), {
      minimum: 'sandboxed',
    });
    assert.ok(ran.includes('setup npm ci'), f.lines.join('\n'));
    assert.ok(ran.includes('checks npm test'), f.lines.join('\n'));
  });

  it('starts no brewer on the head of a claimed pull request for an agent with no sandbox, and is stuck on the environment', {
    skip: onWindows,
  }, async (t) => {
    agentWithoutSandbox(t);
    const { ran, lane, events } = await serveClaimed(() => f.plans.length > 0);
    // The checks ran, in Foedrum's own sandbox: it is the brewer that is held back.
    assert.ok(ran.includes('checks npm test'), f.lines.join('\n'));
    assert.equal(f.plans.length, 0, 'a brewer was planned on the head');
    assert.equal(lane, 'stuck', f.lines.join('\n'));
    const blocked = events.flatMap((event) =>
      event.type === 'batch.stuck' && event.reason.kind === 'blocked'
        ? [[event.reason.stepId, event.reason.blockerKind]]
        : [],
    );
    assert.deepEqual(blocked, [['taste', 'environment']]);
  });

  it('starts the brewer of a batch that claims no pull request at the permissions-only level', async () => {
    // The fixture has routed the order 12-1, a batch of no claimed pull request.
    f.setup = { ...f.setup, sandbox: false };
    await runServe(f.setup, f.shell());
    assert.ok(f.plans.length > 0, f.lines.join('\n'));
  });

  it('starts the Taster of a claimed pull request for an agent at the sandboxed level', {
    skip: onWindows,
  }, async (t) => {
    const second = agentWithoutSandbox(t);
    second.isolation = () => ({
      isolation: { level: 'sandboxed', why: 'its own sandbox' },
      advice: [],
      problems: [],
    });
    await serveClaimed(() => f.plans.length > 0);
    assert.ok(f.plans.length > 0, f.lines.join('\n'));
  });

  it('runs no check of a claimed pull request on a machine below the sandboxed level, though the agent has a sandbox of its own', {
    skip: onWindows,
  }, async (t) => {
    const second = agentWithoutSandbox(t);
    second.isolation = () => ({
      isolation: { level: 'sandboxed', why: 'its own sandbox' },
      advice: [],
      problems: [],
    });
    const { ran, lane } = await serveClaimed((each) => each.includes('checks npm test'), {
      diagnosed: { tools: linux({ socat: undefined }).tools },
    });
    assert.equal(f.setup.sandbox, true);
    assert.equal(f.setup.checksSandbox, false);
    assert.deepEqual(ran, []);
    assert.equal(lane, 'stuck', f.lines.join('\n'));
  });
});

const SANDBOX_DOCS =
  "Claude Code's sandbox limits what a brewer's commands read: see its sandboxing docs, https://code.claude.com/docs/en/sandboxing.";
const WRITTEN_DOWN =
  'A login a brewer did read is stopped at the push and left out of the pull request and the status comment when it looks like one.';
const SANDBOXED = `${SANDBOX_DOCS} ${WRITTEN_DOWN} Check steps run in an OS sandbox of their own, with no network and the home folder hidden, so they can't read gh's login.`;
const WSL2_ADVICE =
  'For untrusted repositories, run Foedrum inside WSL2, where shell commands are sandboxed.';

describe('what doctor says of claude, as before', () => {
  it('gives the same isolation level, reason and advice on macOS, Linux, WSL and Windows', () => {
    const wsl = (kernelRelease: string): DoctorFacts => ({ ...linux(), kernelRelease });
    const said = (given: DoctorFacts) => {
      const { isolation, advice } = diagnose(given);
      return { ...isolation, advice };
    };
    assert.deepEqual(said(macos), {
      level: 'sandboxed',
      why: 'macOS Seatbelt',
      advice: [SANDBOXED],
    });
    assert.deepEqual(said(linux()), {
      level: 'sandboxed',
      why: 'bubblewrap and socat',
      advice: [SANDBOXED],
    });
    assert.deepEqual(said(wsl('5.15.153.1-microsoft-standard-WSL2')), {
      level: 'sandboxed',
      why: 'WSL2, bubblewrap and socat',
      advice: [SANDBOXED],
    });
    assert.deepEqual(said(wsl('4.4.0-19041-Microsoft')), {
      level: 'permissions only',
      why: 'WSL 1 has no sandbox',
      advice: [
        WSL2_ADVICE,
        `A brewer runs as you here, so it can still read gh's login from the OS keyring or its hosts file. In WSL2, on the sandboxed level, ${SANDBOX_DOCS} ${WRITTEN_DOWN} Check steps run only in bubblewrap's sandbox, with no network and the home folder hidden; where it cannot start, they do not run.`,
      ],
    });
    assert.deepEqual(said(windows), {
      level: 'permissions only',
      why: 'native Windows has no sandbox for shell commands',
      advice: [
        WSL2_ADVICE,
        `A brewer or a check step runs as you here, so it can still read gh's login from the OS keyring or its hosts file. In WSL2, on the sandboxed level, ${SANDBOX_DOCS} ${WRITTEN_DOWN} On native Windows, check steps run outside any sandbox, so they can still read gh's login.`,
      ],
    });
  });

  it("says where claude's model traffic goes in the same line", () => {
    const env = { ANTHROPIC_BASE_URL: 'https://gateway.example.com/v1' };
    const models = JSON.stringify({
      claude_sub: {
        kind: 'claude',
        models: { light: 'claude-haiku-5-5' },
        efforts: { small: 'low' },
        settings: { env },
      },
    });
    const shown = formatDiagnosis(diagnose({ ...facts(), models }));
    assert.ok(
      shown.includes(
        '\nModel traffic: https://gateway.example.com (ANTHROPIC_BASE_URL in the settings of the agent claude_sub); its brewers send their prompts and the code they read there\n',
      ),
      shown,
    );
  });
});

describe("what claude's object installs in a Brewery", () => {
  it('takes nothing over from an enabledPlugins there that is not an object', () => {
    assert.deepEqual(claudeAgent.install?.settings({ enabledPlugins: ['other'] }), {
      enabledPlugins: { 'foedrum@foedrum': true },
    });
  });
});
