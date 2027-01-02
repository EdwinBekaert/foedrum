// What Foedrum says with a second agent beside claude: the lines on its own check steps stay when
// that agent has no sandbox, and every text on the folders a brewer may not change names both.

import assert from 'node:assert/strict';
import { describe, it, type TestContext } from 'node:test';
import type { AgentProgram } from '../../src/brewers/agent.ts';
import { AGENTS, isolationOf } from '../../src/brewers/agents.ts';
import { routeOf } from '../../src/brewers/attempt-routes.ts';
import { fold } from '../../src/engine/fold.ts';
import { bodyOf } from '../../src/engine/plan-issues.ts';
import { renderStatus } from '../../src/engine/status-comment.ts';
import { PlanOutDoc, planOutDocOf } from '../../src/schemas/plan.ts';
import { answerFindings } from '../helpers/answer-findings.ts';
import {
  foundFindingsAttempt,
  roundRef,
  scheduledAttempt,
  startedAttempt,
} from '../helpers/commit-round-events.ts';
import { linux, macos, windows } from '../helpers/doctor-facts.ts';
import { findingsStopEvents } from '../helpers/findings-stop.ts';
import {
  accepted,
  onCode,
  refusedWith,
  stopWithOpenFindings,
  withoutGauger,
} from '../helpers/gauger-answer-stop.ts';
import { sessionAgent } from '../helpers/session-agent.ts';
import { planTouching } from '../helpers/sub-order-plan.ts';

/** Makes a second agent, whose own folder is `.other`, a kind Foedrum knows for the test `t`. */
const knowAgentWithFolder = (t: TestContext): void => {
  const known = AGENTS as AgentProgram[];
  const agent: AgentProgram = { ...sessionAgent().agent, ownFolders: ['.other'] };
  known.push(agent);
  t.after(() => {
    known.splice(known.indexOf(agent), 1);
  });
};

const onOther = {
  file: '.other/rules/demo.md',
  line: 11,
  severity: 'minor',
  why: 'the page still names four Tasters',
  introduced: true,
  confidence: 0.9,
} as const;

/** The events up to a lone Taster's end on `onOther` alone. */
const tasting = [
  ...findingsStopEvents().slice(0, 2),
  scheduledAttempt('taste', 1),
  startedAttempt('taste', 1, 'c'.repeat(40)),
];

const batchOf = (events: Parameters<typeof fold>[0]) => {
  const batch = fold(events).batches.get('b1');
  assert.ok(batch !== undefined);
  return batch;
};

describe('doctor on an agent with no sandbox', () => {
  const held = sessionAgent().agent;

  it('says bubblewrap is missing on Linux, which check steps need', () => {
    assert.deepEqual(isolationOf(held, linux({ bwrap: undefined })).problems, [
      {
        required: false,
        what: 'bubblewrap (bwrap) not found',
        fix: 'install bubblewrap: check steps run only in its sandbox',
      },
    ]);
    assert.deepEqual(isolationOf(held, linux()).problems, []);
  });

  it('says nothing of a missing bubblewrap on macOS, whose checks run in sandbox-exec', () => {
    assert.equal(macos.tools.bwrap, undefined);
    assert.deepEqual(isolationOf(held, macos).problems, []);
  });

  it('says on native Windows that check steps run outside any sandbox', () => {
    const { advice, problems } = isolationOf(held, windows);
    assert.deepEqual(advice, [
      "A brewer or a check step runs as you here, so it can still read gh's login from the OS keyring or its hosts file. On native Windows, check steps run outside any sandbox, so they can still read gh's login.",
    ]);
    assert.deepEqual(problems, []);
  });
});

describe("the texts on the folders no brewer may change, with a second agent's", () => {
  it('names both where a person’s fix is refused', (t) => {
    knowAgentWithFolder(t);
    refusedWith(
      stopWithOpenFindings({ open: [onOther, onCode] }),
      answerFindings([1], [2]),
      withoutGauger,
      /no brewer can change a file under \.claude\/ or \.other\/: ignore it/,
    );
  });

  it('names both in the route input of a round that mixes such a finding with others', (t) => {
    knowAgentWithFolder(t);
    const batch = batchOf([
      ...tasting,
      foundFindingsAttempt('taste', 1, [
        onOther,
        { ...onOther, file: 'src/poll.ts', line: 3, severity: 'major' },
      ]),
      scheduledAttempt('implement', 2, { from: 'taste', why: 'findings' }),
    ]);
    const route = routeOf(batch, roundRef('implement', 2), () => undefined);
    assert.match(
      route?.text ?? '',
      /these are under \.claude\/ or \.other\/, which no brewer may change/,
    );
  });

  it('names both in the reason of a stop whose findings are all there, and in its comment', (t) => {
    knowAgentWithFolder(t);
    const ending = {
      kind: 'blocked',
      blockerKind: 'findings',
      summary: 'The Taster asks for changes',
      findings: [{ ...onOther }],
    } as const;
    const batch = batchOf([
      ...tasting,
      ...accepted(tasting, { kind: 'finish', ...roundRef('taste', 1), ending }, withoutGauger),
    ]);
    assert.ok(batch.lane.kind === 'stuck' && batch.lane.reason.kind === 'blocked');
    assert.equal(
      batch.lane.reason.summary,
      'no brewer can change a file under .claude/ or .other/, and every finding of the round is under it: The Taster asks for changes',
    );
    assert.match(
      renderStatus(batch, ['brew', 'taste']),
      /^Left for a person: no brewer can change a file under \.claude\/ or \.other\/:$/m,
    );
  });

  it('names both in the issue of a person’s entry', (t) => {
    knowAgentWithFolder(t);
    const plan = PlanOutDoc.parse(planTouching(['.other/rules/demo.md']));
    const [entry] = plan.subOrders ?? [];
    assert.ok(entry !== undefined);
    assert.match(
      bodyOf(batchOf(findingsStopEvents()), 100, 'plan', entry, 0),
      /no brewer may change a file under `\.claude\/` or `\.other\/`, so no batch brews/,
    );
  });

  it('names both in each refusal of a plan', (t) => {
    knowAgentWithFolder(t);
    const messages = (doc: unknown): string[] =>
      planOutDocOf(['amber'])
        .safeParse(doc)
        .error?.issues.map(({ message }) => message) ?? [];
    const [brewed] = planTouching(['src/server.ts']).subOrders;
    const [persons] = planTouching(['.other/rules/demo.md']).subOrders;
    const of = (...subOrders: unknown[]) => ({ ...planTouching([]), subOrders });

    assert.deepEqual(messages(planTouching(['.other/a.md', 'src/server.ts'])), [
      'A change under .claude/ or .other/ is its own sub-order for a person, which no brewer builds: touch nothing else in it',
    ]);
    assert.deepEqual(messages(of(persons)), [
      'A done plan has a brewed sub-order: every entry touches only .claude/ or .other/, which no brewer builds, so the order would never end',
    ]);
    assert.deepEqual(
      messages(
        of({ ...brewed, dependencies: [{ on: 'page', kind: 'code' }] }, { ...persons, id: 'page' }),
      ),
      [
        'Must not be a sub-order for a person (it touches only .claude/ or .other/): no brewer builds it, so this sub-order would wait for it forever',
      ],
    );
  });
});
