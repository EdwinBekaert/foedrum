// The folders that hold the people's own setup of an agent, as its object lists them: a plan, a
// finding and a fix round leave a path under one of any agent Foedrum knows to a person.

import assert from 'node:assert/strict';
import { describe, it, type TestContext } from 'node:test';
import type { AgentProgram } from '../../src/brewers/agent.ts';
import { AGENTS } from '../../src/brewers/agents.ts';
import { findingsRouteOf } from '../../src/brewers/attempt-routes.ts';
import { claudeAgent } from '../../src/brewers/claude/agent.ts';
import { fold } from '../../src/engine/fold.ts';
import type { OpenFinding } from '../../src/schemas/events.ts';
import { isPersons, PlanOutDoc } from '../../src/schemas/plan.ts';
import { answerFindings } from '../helpers/answer-findings.ts';
import {
  foundFindingsAttempt,
  roundRef,
  scheduledAttempt,
  startedAttempt,
} from '../helpers/commit-round-events.ts';
import { findingsStopEvents } from '../helpers/findings-stop.ts';
import {
  onCode,
  refusedWith,
  stopWithOpenFindings,
  withoutGauger,
} from '../helpers/gauger-answer-stop.ts';
import { sessionAgent } from '../helpers/session-agent.ts';

/** Makes a second agent, whose own folder is `.other`, a kind Foedrum knows for the test `t`. */
const knowAgentWithFolder = (t: TestContext): void => {
  const known = AGENTS as AgentProgram[];
  const agent: AgentProgram = { ...sessionAgent().agent, ownFolders: ['.other'] };
  known.push(agent);
  t.after(() => {
    known.splice(known.indexOf(agent), 1);
  });
};

const planned = (...paths: string[]) => ({
  status: 'done',
  summary: 'Planned',
  assumptions: [],
  subOrders: [
    {
      id: 'page',
      title: 'Build page',
      repo: 'acme/api',
      size: { lines: 300, mechanism: 'one page' },
      doneWhen: ['the page says so'],
      recipe: 'tdd',
      why: 'a new behaviour',
      ready: true,
      touches: paths.map((path) => ({ path })),
      dependencies: [],
    },
  ],
});

const onOther = {
  file: '.other/rules/demo.md',
  line: 11,
  severity: 'minor',
  why: 'the page still names four Tasters',
  introduced: true,
} as const satisfies OpenFinding;

describe('the folders an agent keeps for its people', () => {
  it("claude's object names .claude as its own folder", () => {
    assert.deepEqual(claudeAgent.ownFolders, ['.claude']);
  });

  it('refuses a plan’s sub-order that touches another agent’s folder beside another path', (t) => {
    knowAgentWithFolder(t);
    const read = PlanOutDoc.safeParse(planned('.other/rules/demo.md', 'src/server.ts'));
    assert.deepEqual(
      read.error?.issues.map(({ path }) => path.join('.')),
      ['subOrders.0.touches'],
    );
  });

  it('takes a plan’s entry that touches only another agent’s folder as a person’s', (t) => {
    knowAgentWithFolder(t);
    assert.equal(isPersons({ touches: [{ path: '.other/rules/demo.md' }] }), true);
  });

  it('takes a path that only starts like that folder as any other: regression test', (t) => {
    knowAgentWithFolder(t);
    const read = PlanOutDoc.safeParse(planned('.otherwise/a.json', 'src/server.ts'));
    assert.equal(read.success, true, read.error?.message);
  });

  it('refuses a person’s fix on a finding under another agent’s folder', (t) => {
    knowAgentWithFolder(t);
    refusedWith(
      stopWithOpenFindings({ open: [{ ...onOther, confidence: 0.9 }, onCode] }),
      answerFindings([1], [2]),
      withoutGauger,
      /no brewer can change a file under/,
    );
  });

  it('leaves a finding under another agent’s folder out of those a fix round must answer', (t) => {
    knowAgentWithFolder(t);
    const events = [
      ...findingsStopEvents().slice(0, 2),
      scheduledAttempt('taste', 1),
      startedAttempt('taste', 1, 'c'.repeat(40)),
      foundFindingsAttempt('taste', 1, [
        onOther,
        { ...onOther, file: 'src/poll.ts', line: 3, severity: 'major' },
      ]),
      scheduledAttempt('implement', 2, { from: 'taste', why: 'findings' }),
    ];
    const batch = fold(events).batches.get('b1');
    assert.ok(batch !== undefined);
    assert.deepEqual(
      findingsRouteOf(batch, roundRef('implement', 2), () => undefined),
      { from: 'taste', findings: [{ file: 'src/poll.ts', line: 3 }] },
    );
  });
});
