// A finding on a path under `.claude/`: no brewer may change a file there, so such a finding
// never goes back along the findings route. The batch stops for a person with it, its file and line,
// and why no brewer can change it; the other findings of the round still go back. A person's
// answer is `ignore`: the batch goes on without changing the file. Played through `decide`
// on a recipe whose steps are implement, taste and tidy, taste's findings going back to implement.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { findingsRouteOf } from '../../src/brewers/attempt-routes.ts';
import { formatStuck } from '../../src/cli/stuck.ts';
import type { Ending } from '../../src/engine/decide.ts';
import { fold } from '../../src/engine/fold.ts';
import type { Event } from '../../src/schemas/events.ts';
import { answerFindings } from '../helpers/answer-findings.ts';
import {
  roundRef,
  scheduledAttempt,
  startedAttempt,
  succeededAttempt,
} from '../helpers/commit-round-events.ts';
import { findingsStopEvents } from '../helpers/findings-stop.ts';
import { accepted, scheduledBy, withoutGauger } from '../helpers/gauger-answer-stop.ts';

const tip = 'c'.repeat(40);

/** A finding of the Taster about the page of the hand sessions' rules. */
const onClaude = {
  file: '.claude/rules/demo.md',
  line: 11,
  severity: 'minor',
  why: 'the page still names four Tasters',
  introduced: true,
  confidence: 0.9,
} as const;
/** A finding about code, which a brewer may change. */
const onCode = {
  file: 'src/poll.ts',
  line: 3,
  severity: 'major',
  why: 'the poll has no deadline',
  introduced: true,
  confidence: 0.9,
} as const;

/** A batch whose Cellarman has written and whose Taster is reading, in its first round. */
const tasting: Event[] = [
  ...findingsStopEvents().slice(0, 2),
  scheduledAttempt('implement', 1),
  startedAttempt('implement', 1, tip),
  succeededAttempt('implement', 1, tip),
  scheduledAttempt('taste', 1),
  startedAttempt('taste', 1, tip),
];

/** How the Taster ends that asks for changes with `findings`. */
const asked = (
  ...findings: {
    file: string;
    line: number;
    severity: 'major' | 'minor';
    why: string;
    introduced: boolean;
    confidence: number;
  }[]
): Ending => ({
  kind: 'blocked',
  blockerKind: 'findings',
  summary: 'The Taster asks for changes',
  findings: findings.map((finding) => ({ ...finding })),
});

/** The events of the batch after its Taster's first round ends `ending`. */
const tasted = (ending: Ending): Event[] => [
  ...tasting,
  ...accepted(tasting, { kind: 'finish', ...roundRef('taste', 1), ending }, withoutGauger),
];
/** The steps the Taster's end scheduled, with the route that sent each. */
const sentBack = (events: readonly Event[]) =>
  scheduledBy(events.slice(tasting.length)).map(({ stepId, attempt, route }) => ({
    step: `${stepId}#${attempt}`,
    route,
  }));
const laneOf = (events: readonly Event[]) => fold(events).batches.get('b1')?.lane;
const optionsOf = (events: readonly Event[]) => {
  const lane = laneOf(events);
  return lane?.kind === 'stuck' ? lane.options : [];
};
/** The findings the round `implement#2` answers, as its brewer must name each. */
const answeredBy = (events: readonly Event[]) => {
  const batch = fold(events).batches.get('b1');
  assert.ok(batch !== undefined);
  return findingsRouteOf(batch, roundRef('implement', 2), () => undefined);
};

const backToImplement = [{ step: 'implement#2', route: { from: 'taste', why: 'findings' } }];

describe('a finding under .claude/ never goes back along the findings route (#1266)', () => {
  it('stops the batch for a person when it is the round’s only finding, and schedules no step', () => {
    const events = tasted(asked(onClaude));
    assert.deepStrictEqual(sentBack(events), []);
    assert.equal(laneOf(events)?.kind, 'stuck');
    assert.ok(optionsOf(events).includes('answer'), optionsOf(events).join(', '));
  });

  it('stops the batch when every finding of the round is under .claude/', () => {
    const second = { ...onClaude, file: '.claude/agents/taste.md', line: 4 } as const;
    const events = tasted(asked(onClaude, second));
    assert.deepStrictEqual(sentBack(events), []);
    assert.equal(laneOf(events)?.kind, 'stuck');
  });

  for (const file of [
    './.claude/rules/demo.md',
    '.claude\\rules\\demo.md',
    '.claude/rules/a/b.md',
  ]) {
    it(`stops the batch for a finding whose file is written ${file}`, () => {
      const events = tasted(asked({ ...onClaude, file }));
      assert.deepStrictEqual(sentBack(events), []);
      assert.equal(laneOf(events)?.kind, 'stuck');
    });
  }

  it('says in `foedrum stuck` which finding it is, at its file and line, and why no brewer can change it', () => {
    const text = formatStuck(fold(tasted(asked(onClaude))));
    assert.match(text, /\.claude\/rules\/demo\.md:11/);
    assert.match(text, /the page still names four Tasters/);
    assert.match(text, /no brewer can change/);
  });

  it('sends the other findings of the round back, with a round that answers only them', () => {
    const events = tasted(asked(onClaude, onCode));
    assert.deepStrictEqual(sentBack(events), backToImplement);
    assert.deepStrictEqual(answeredBy(events), {
      from: 'taste',
      findings: [{ file: 'src/poll.ts', line: 3 }],
    });
  });

  it('sends a round of findings that are none under .claude/ back with every one: regression test', () => {
    const events = tasted(asked(onCode, { ...onCode, file: 'src/other.ts', line: 8 }));
    assert.deepStrictEqual(sentBack(events), backToImplement);
    assert.deepStrictEqual(answeredBy(events), {
      from: 'taste',
      findings: [
        { file: 'src/poll.ts', line: 3 },
        { file: 'src/other.ts', line: 8 },
      ],
    });
  });

  it('sends a finding on a path that only starts like .claude/ back as any other: regression test', () => {
    const events = tasted(asked({ ...onClaude, file: '.claude-plugin/plugin.json', line: 2 }));
    assert.deepStrictEqual(sentBack(events), backToImplement);
  });

  it('sends a finding on a file named like .claude beside a folder of its own back: regression test', () => {
    const events = tasted(asked({ ...onClaude, file: 'docs/claude/rules/demo.md' }));
    assert.deepStrictEqual(sentBack(events), backToImplement);
  });
});

describe('a person’s answer to the stop of a finding under .claude/ (#1266, ADR 0469)', () => {
  const stopped = tasted(asked(onClaude));

  it('goes on after the step when the person ignores it, with no round back', () => {
    const answered = accepted(stopped, answerFindings([], [1]), withoutGauger);
    const steps = scheduledBy(answered).map(({ stepId, route }) => ({ stepId, route }));
    assert.deepStrictEqual(steps, [{ stepId: 'tidy', route: undefined }]);
  });

  it('keeps the finding with who ignored it, at its file and line, for the pull request', () => {
    const answered = accepted(stopped, answerFindings([], [1]), withoutGauger);
    const ignored = fold([...stopped, ...answered]).batches.get('b1')?.ignored ?? [];
    assert.deepStrictEqual(
      ignored.map(({ stepId, by, finding }) => ({
        stepId,
        by,
        file: finding.file,
        line: finding.line,
      })),
      [{ stepId: 'taste', by: 'octocat', file: '.claude/rules/demo.md', line: 11 }],
    );
  });

  it('takes `ignore all` for it too', () => {
    const answered = accepted(
      stopped,
      {
        kind: 'answer',
        batchId: 'b1',
        answers: [],
        findings: { fix: [], ignore: 'all' },
        by: 'octocat',
        via: 'comment',
      },
      withoutGauger,
    );
    assert.deepStrictEqual(
      scheduledBy(answered).map(({ stepId }) => stepId),
      ['tidy'],
    );
  });
});
