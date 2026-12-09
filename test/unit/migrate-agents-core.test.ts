import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  type AgentDecision,
  type AttemptRef,
  agentOfFacts,
  type LogFile,
  type MigrationPlan,
  planMigration,
  readCommand,
} from '../../scripts/migrate-agents/core.ts';
import { eventBuilders } from '../helpers/events.ts';

// The logs' raw JSON: a line is `{"id":<n>,"event":{…}}`, as the state branch keeps it.
const SESSION = '0f8fad5b-d9cb-469f-a165-709f8fad5b01';
const WORKTREE = '/work/attempts/b1/plan/1';
const AFTER = '2026-12-08T10:00:00.000Z';
const BEFORE = '2026-12-06T10:00:00.000Z';

const line = (id: number, event: unknown): string => JSON.stringify({ id, event });
const log = (...lines: string[]): string => `${lines.join('\n')}\n`;

const startedEvent = (
  more: { batchId?: string; stepId?: string; attempt?: number; at?: string } = {},
) => {
  const { batchId = 'b1', stepId = 'plan', attempt = 1, at = AFTER } = more;
  return eventBuilders['step.started']({
    batchId,
    stepId,
    attempt,
    at,
    session: { id: SESSION, worktree: WORKTREE },
  });
};

const started = (
  id: number,
  more: { batchId?: string; stepId?: string; attempt?: number; at?: string } = {},
): string => line(id, startedEvent(more));

const finished = (
  id: number,
  more: { batchId?: string; stepId?: string; attempt?: number; apiKeySource?: string } = {},
): string => {
  const { batchId = 'b1', stepId = 'plan', attempt = 1, apiKeySource } = more;
  const claude = {
    version: '2.1.301',
    model: 'claude-sonnet-5-5',
    ...(apiKeySource === undefined ? {} : { apiKeySource }),
  };
  return line(
    id,
    eventBuilders['step.finished']({
      batchId,
      stepId,
      attempt,
      at: AFTER,
      claude,
    }),
  );
};

const eventsOf = (file: LogFile | undefined): { id: number; event: Record<string, unknown> }[] =>
  (file?.text ?? '')
    .split('\n')
    .filter((text) => text !== '')
    .map((text) => JSON.parse(text));

const noSettings = (): undefined => undefined;

const planned = (plan: MigrationPlan): Extract<MigrationPlan, { ok: true }> => {
  assert.equal(plan.ok, true, plan.ok ? '' : plan.reason);
  return plan as Extract<MigrationPlan, { ok: true }>;
};

describe('readCommand', () => {
  it('is a dry run without arguments', () => {
    assert.deepEqual(readCommand([]), { ok: true, write: false });
  });

  it('writes with --write', () => {
    assert.deepEqual(readCommand(['--write']), { ok: true, write: true });
  });

  it('refuses an option it does not know, naming it', () => {
    const command = readCommand(['--force']);
    assert.equal(command.ok, false);
    assert.match(command.ok ? '' : command.message, /--force/);
  });

  it('refuses a positional argument, naming it', () => {
    const command = readCommand(['batches']);
    assert.equal(command.ok, false);
    assert.match(command.ok ? '' : command.message, /batches/);
  });
});

describe('agentOfFacts', () => {
  const decide = (facts: Parameters<typeof agentOfFacts>[0]): AgentDecision | undefined =>
    agentOfFacts(facts);

  it('gives claude_api to a login by apiKeyHelper', () => {
    assert.deepEqual(decide({ apiKeySource: 'apiKeyHelper', startedAt: AFTER }), {
      agent: 'claude_api',
      fact: 'apiKeySource apiKeyHelper',
    });
  });

  it('gives claude_sub to no login', () => {
    assert.deepEqual(decide({ apiKeySource: 'none', startedAt: AFTER }), {
      agent: 'claude_sub',
      fact: 'apiKeySource none',
    });
  });

  it('takes the login over the settings file and the start time', () => {
    assert.deepEqual(decide({ apiKeySource: 'none', apiKeyHelperSet: true, startedAt: BEFORE }), {
      agent: 'claude_sub',
      fact: 'apiKeySource none',
    });
  });

  it('gives claude_api to an attempt without a login whose settings file sets apiKeyHelper', () => {
    assert.deepEqual(decide({ apiKeyHelperSet: true, startedAt: AFTER }), {
      agent: 'claude_api',
      fact: 'settings apiKeyHelper set',
    });
  });

  it('gives claude_sub to an attempt without a login whose settings file sets no apiKeyHelper', () => {
    assert.deepEqual(decide({ apiKeyHelperSet: false, startedAt: AFTER }), {
      agent: 'claude_sub',
      fact: 'settings apiKeyHelper not set',
    });
  });

  it('takes a start before the cut-off over a settings file that sets apiKeyHelper', () => {
    assert.deepEqual(decide({ apiKeyHelperSet: true, startedAt: BEFORE }), {
      agent: 'claude_sub',
      fact: 'step.started before 2026-12-07T00:00Z',
    });
  });

  it('takes a start before the cut-off over a settings file that sets no apiKeyHelper', () => {
    assert.deepEqual(decide({ apiKeyHelperSet: false, startedAt: BEFORE }), {
      agent: 'claude_sub',
      fact: 'step.started before 2026-12-07T00:00Z',
    });
  });

  it('takes the settings file of an attempt started at the cut-off', () => {
    assert.deepEqual(decide({ apiKeyHelperSet: true, startedAt: '2026-12-07T00:00:00.000Z' }), {
      agent: 'claude_api',
      fact: 'settings apiKeyHelper set',
    });
  });

  it('gives claude_sub to an attempt with no login and no settings file started before the cut-off', () => {
    assert.deepEqual(decide({ startedAt: '2026-12-06T23:59:59.999Z' }), {
      agent: 'claude_sub',
      fact: 'step.started before 2026-12-07T00:00Z',
    });
  });

  it('reads a start time without milliseconds as a time, not as text', () => {
    assert.deepEqual(decide({ startedAt: '2026-12-06T23:59:59Z' }), {
      agent: 'claude_sub',
      fact: 'step.started before 2026-12-07T00:00Z',
    });
  });

  it('gives no agent to an attempt with no login and no settings file started at the cut-off', () => {
    assert.equal(decide({ startedAt: '2026-12-07T00:00:00.000Z' }), undefined);
  });

  it('gives no agent to an attempt with no login and no settings file started after the cut-off', () => {
    assert.equal(decide({ startedAt: AFTER }), undefined);
  });

  it('goes on to the next fact for a login it names no agent for', () => {
    assert.deepEqual(decide({ apiKeySource: 'ANTHROPIC_API_KEY', startedAt: BEFORE }), {
      agent: 'claude_sub',
      fact: 'step.started before 2026-12-07T00:00Z',
    });
  });
});

describe('planMigration', () => {
  const plan = (
    files: LogFile[],
    apiKeyHelperSet: (attempt: AttemptRef) => boolean | undefined = noSettings,
  ): MigrationPlan => planMigration({ files, apiKeyHelperSet });

  const b1 = (text: string): LogFile => ({ path: 'batches/b1/events.jsonl', text });

  it('gives a started session its agent from the login its attempt reported, and strips the login', () => {
    const result = planned(
      plan([b1(log(started(1), finished(2, { apiKeySource: 'apiKeyHelper' })))]),
    );

    assert.equal(result.files.length, 1);
    assert.equal(result.files[0]?.path, 'batches/b1/events.jsonl');
    const [start, end] = eventsOf(result.files[0]);
    assert.deepEqual(start, {
      id: 1,
      event: {
        ...startedEvent(),
        session: { id: SESSION, worktree: WORKTREE, agent: 'claude_api' },
      },
    });
    assert.deepEqual((end?.event.claude as object) ?? {}, {
      version: '2.1.301',
      model: 'claude-sonnet-5-5',
    });
  });

  it('keeps every other line byte for byte, and the final newline', () => {
    const other = line(1, eventBuilders['wind_down.ended']());
    const text = log(other, started(2), finished(3, { apiKeySource: 'none' }), other);

    const result = planned(plan([b1(text)]));

    const lines = (result.files[0]?.text ?? '').split('\n');
    assert.equal(lines[0], other);
    assert.equal(lines[3], other);
    assert.equal(lines.at(-1), '');
    assert.equal(lines.length, 5);
  });

  it('matches a report to its own attempt, so a retry takes its own login', () => {
    const result = planned(
      plan([
        b1(
          log(
            started(1),
            finished(2, { apiKeySource: 'none' }),
            started(3, { attempt: 2 }),
            finished(4, { attempt: 2, apiKeySource: 'apiKeyHelper' }),
          ),
        ),
      ]),
    );

    const agents = eventsOf(result.files[0])
      .filter(({ event }) => event.type === 'step.started')
      .map(({ event }) => (event.session as { agent?: string }).agent);
    assert.deepEqual(agents, ['claude_sub', 'claude_api']);
  });

  it('asks the settings file of an attempt that reported no login, by its ids', () => {
    const asked: AttemptRef[] = [];
    const result = planned(
      plan([b1(log(started(1, { stepId: 'build', attempt: 2 })))], (attempt) => {
        asked.push(attempt);
        return true;
      }),
    );

    assert.deepEqual(asked, [{ batchId: 'b1', stepId: 'build', attempt: 2 }]);
    const [start] = eventsOf(result.files[0]);
    const session = (start?.event.session as { agent?: string } | undefined) ?? {};
    assert.equal(session.agent, 'claude_api');
  });

  it('gives an attempt started before the cut-off claude_sub, and does not ask its settings file', () => {
    const asked: AttemptRef[] = [];
    const result = planned(
      plan([b1(log(started(1, { at: BEFORE })))], (attempt) => {
        asked.push(attempt);
        return true;
      }),
    );

    assert.deepEqual(asked, []);
    assert.deepEqual(result.lines, ['id 1: claude_sub (step.started before 2026-12-07T00:00Z)']);
    const [start] = eventsOf(result.files[0]);
    const session = (start?.event.session as { agent?: string } | undefined) ?? {};
    assert.equal(session.agent, 'claude_sub');
  });

  it('gives an attempt that never finished the agent its settings file says', () => {
    const result = planned(plan([b1(log(started(1)))], () => false));

    assert.deepEqual(result.lines, ['id 1: claude_sub (settings apiKeyHelper not set)']);
  });

  it('leaves a step.started without a session alone, and prints nothing for it', () => {
    const check = line(
      1,
      eventBuilders['step.started']({ batchId: 'b1', stepId: 'test', attempt: 1, at: AFTER }),
    );

    const result = planned(plan([b1(log(check))]));

    assert.deepEqual(result.files, []);
    assert.deepEqual(result.lines, []);
  });

  it('leaves a claude report that has no login as it is', () => {
    const result = planned(plan([b1(log(started(1), finished(2)))], () => false));

    const [, end] = eventsOf(result.files[0]);
    assert.deepEqual(end?.event.claude, { version: '2.1.301', model: 'claude-sonnet-5-5' });
  });

  it('lists only the logs that change', () => {
    const other = line(1, eventBuilders['wind_down.ended']());
    const result = planned(
      plan([
        { path: 'events.jsonl', text: log(other) },
        { path: 'batches/b2/events.jsonl', text: log(other) },
        b1(log(started(2), finished(3, { apiKeySource: 'none' }))),
      ]),
    );

    assert.deepEqual(
      result.files.map(({ path }) => path),
      ['batches/b1/events.jsonl'],
    );
  });

  it('leaves a session that has its agent alone, and a second run changes nothing', () => {
    const first = planned(
      plan([b1(log(started(1), finished(2, { apiKeySource: 'apiKeyHelper' })))]),
    );
    const migrated = first.files[0] as LogFile;

    const second = planned(plan([migrated]));

    assert.deepEqual(second.files, []);
    assert.deepEqual(second.lines, []);
  });

  it('prints a run of started sessions with one agent and fact as one id range', () => {
    const result = planned(
      plan([
        b1(
          log(
            started(1),
            finished(2, { apiKeySource: 'apiKeyHelper' }),
            started(3, { stepId: 'build' }),
            finished(4, { stepId: 'build', apiKeySource: 'apiKeyHelper' }),
            started(5, { stepId: 'test' }),
            finished(6, { stepId: 'test', apiKeySource: 'none' }),
            started(7, { stepId: 'taste', at: BEFORE }),
          ),
        ),
      ]),
    );

    assert.deepEqual(result.lines, [
      'ids 1-3: claude_api (apiKeySource apiKeyHelper)',
      'id 5: claude_sub (apiKeySource none)',
      'id 7: claude_sub (step.started before 2026-12-07T00:00Z)',
    ]);
  });

  it('reads the logs of batches and of the archive together, in order of event id', () => {
    const archive: LogFile = {
      path: 'archive/2026-11-01/b0/events.jsonl',
      text: log(
        started(1, { batchId: 'b0' }),
        finished(2, { batchId: 'b0', apiKeySource: 'apiKeyHelper' }),
      ),
    };
    const batch = b1(log(started(3), finished(4, { apiKeySource: 'apiKeyHelper' })));

    const result = planned(plan([batch, archive]));

    assert.deepEqual(result.lines, ['ids 1-3: claude_api (apiKeySource apiKeyHelper)']);
    assert.deepEqual(result.files.map(({ path }) => path).sort(), [
      'archive/2026-11-01/b0/events.jsonl',
      'batches/b1/events.jsonl',
    ]);
  });

  it('prints only id ranges, agents and facts', () => {
    const result = planned(
      plan(
        [
          b1(
            log(
              started(1),
              finished(2, { apiKeySource: 'apiKeyHelper' }),
              started(3, { stepId: 'build' }),
            ),
          ),
        ],
        () => false,
      ),
    );

    assert.equal(result.lines.length, 2);
    for (const printed of result.lines) {
      assert.match(printed, /^ids? \d+(-\d+)?: claude_\w+ \([^)]+\)$/);
    }
    const all = result.lines.join('\n');
    for (const secret of [SESSION, WORKTREE, 'b1', 'build', 'claude-sonnet-5-5', '2.1.301']) {
      assert.ok(!all.includes(secret), `${secret} is printed`);
    }
  });

  it('refuses an attempt no fact gives an agent, naming its event id, and rewrites nothing', () => {
    const result = plan([
      b1(log(started(1), finished(2, { apiKeySource: 'none' }), started(9, { stepId: 'build' }))),
    ]);

    assert.equal(result.ok, false);
    assert.match(result.ok ? '' : result.reason, /\bid 9\b/);
  });

  for (const [title, ids] of [
    ['a batch id with a parent folder', { batchId: '../escape' }],
    ['a batch id with a back slash', { batchId: 'b1\\x' }],
    ['a batch id in upper case', { batchId: 'B1' }],
    ['a step id with a slash', { stepId: 'a/b' }],
    ['an attempt of zero', { attempt: 0 }],
    ['an attempt that is no whole number', { attempt: 1.5 }],
  ] as const) {
    it(`refuses ${title} without asking for a settings file`, () => {
      let asked = 0;
      const result = plan([b1(log(started(1, ids)))], () => {
        asked += 1;
        return true;
      });

      assert.equal(result.ok, false);
      assert.match(result.ok ? '' : result.reason, /\bid 1\b/);
      assert.equal(asked, 0);
    });
  }

  it('refuses a non-segment id even when the attempt reported its login', () => {
    const result = plan([
      b1(
        log(started(1, { stepId: '../x' }), finished(2, { stepId: '../x', apiKeySource: 'none' })),
      ),
    ]);

    assert.equal(result.ok, false);
  });

  it('refuses a line that is not JSON, naming its file', () => {
    const result = plan([b1(`${started(1)}\nnot json\n`)]);

    assert.equal(result.ok, false);
    assert.match(result.ok ? '' : result.reason, /batches\/b1\/events\.jsonl/);
  });
});
