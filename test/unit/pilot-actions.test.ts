// The writeFindings action where its wiring test does not reach (#1981): a batch it cannot report,
// sessions that recorded no usage, and a finding that only its escaped form makes look like a secret.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { effectKey } from '../../src/engine/effect-key.ts';
import { fold } from '../../src/engine/fold.ts';
import type { ChangedFile } from '../../src/engine/learning-changes.ts';
import { pilotActions } from '../../src/engine/pilot-actions.ts';
import type { BranchPush } from '../../src/engine/pull-request-actions.ts';
import type { Event } from '../../src/schemas/events.ts';
import { z } from '../../src/schemas/zod.ts';
import { eventBuilders } from '../helpers/events.ts';
import { auditsScan } from '../helpers/fake-audits-scan.ts';
import { fakeBranchPush } from '../helpers/fake-branch-push.ts';
import { findingsDoc } from '../helpers/pilot-findings.ts';

const ref = { batchId: 'b1', stepId: 'write-findings', attempt: 1 };
const COMMIT = '6'.repeat(40);

interface Found {
  point: number;
  text: string;
}

/** A batch whose trial found `findings`, each of the point it names, with no usage recorded. */
const triedPoints = (findings: readonly Found[]): Event[] => [
  eventBuilders['batch.ordered']({ order: { issue: 5 } }),
  eventBuilders['step.scheduled']({ stepId: 'trial' }),
  eventBuilders['step.started']({ stepId: 'trial' }),
  eventBuilders['step.finished']({
    stepId: 'trial',
    outcome: { kind: 'succeeded', output: z.json().parse(findingsDoc(findings)) },
  }),
];

/** A batch whose trial found `texts`, one for each point from 1, with no usage recorded. */
const tried = (...texts: string[]): Event[] =>
  triedPoints(texts.map((text, i) => ({ point: i + 1, text })));

const acting = ({
  clone = false,
  commented = undefined as number | undefined,
  push = {} as Partial<BranchPush>,
} = {}) => {
  const comments: string[] = [];
  const written: ChangedFile[] = [];
  const actions = pilotActions({
    clone: clone
      ? {
          base: 'main',
          push: fakeBranchPush(push),
          worktree: {
            open: async () => '/pilot',
            write: async (_path, files) => {
              written.push(...files);
            },
            read: async () => undefined,
            commit: async () => COMMIT,
          },
        }
      : undefined,
    marks: {
      findComment: async () => commented,
      comment: async (_repo, _issue, body) => comments.push(body),
    },
    brewery: 'acme/brewery',
    isTrial: (_state, _ref, stepId) => stepId === 'trial',
  });
  /** Applies the one effect due after `events`. */
  const apply = async (events: readonly Event[]): Promise<void> => {
    const [key, ...more] = actions.due(fold([...events]), ref);
    assert.ok(key !== undefined && more.length === 0, 'not one effect is due');
    await actions.target.apply(effectKey.encode(key), new AbortController().signal);
  };
  return { actions, apply, comments, written };
};

/**
 * Plays the writing attempt as the driver does: each effect that is due and not yet recorded is
 * applied and its result recorded, until none is left. `pushed` holds the commits the push was given.
 */
const driven = async (
  findings: readonly Found[],
  options: { scan?: BranchPush['secretScan']; rejects?: string } = {},
) => {
  const pushed: string[] = [];
  const push: Partial<BranchPush> = {
    push: async (commit) => {
      pushed.push(commit);
      return options.rejects === undefined ? undefined : { rejected: options.rejects };
    },
    ...(options.scan === undefined ? {} : { secretScan: options.scan }),
  };
  const acted = acting({ clone: true, push });
  const events: Event[] = [
    ...triedPoints(findings),
    eventBuilders['step.scheduled']({ stepId: ref.stepId }),
    eventBuilders['step.started']({ stepId: ref.stepId }),
  ];
  for (let round = 0; round < 10; round++) {
    const state = fold(events);
    const next = acted.actions
      .due(state, ref)
      .find((key) => !state.effects.has(effectKey.encode(key)));
    if (next === undefined) break;
    const encoded = effectKey.encode(next);
    const result = await acted.actions.target.apply(encoded, new AbortController().signal);
    events.push(eventBuilders['effect.applied']({ key: encoded, result: z.json().parse(result) }));
  }
  const state = fold(events);
  const due = acted.actions.due(state, ref).map((key) => ('effect' in key ? key.effect : key));
  return { ...acted, pushed, due, ending: acted.actions.ending(state, ref) };
};

/** The trial's batch with the writing attempt scheduled and each result of `applied` recorded. */
const writing = (applied: Record<string, unknown>) =>
  fold([
    ...tried('The cache helps'),
    eventBuilders['step.scheduled']({ stepId: ref.stepId }),
    eventBuilders['step.started']({ stepId: ref.stepId }),
    ...Object.entries(applied).map(([effect, result]) =>
      eventBuilders['effect.applied']({
        key: effectKey.encode({ ...ref, effect }),
        result: z.json().parse(result),
      }),
    ),
  ]);

describe('the writeFindings action (#1981)', () => {
  it('says that no tokens were recorded when no session recorded its usage', async () => {
    const { apply, comments } = acting();
    await apply(tried('The cache helps'));
    assert.match(comments[0] ?? '', /1 round, no tokens recorded\./);
  });

  it('shows 20 findings of 2000 characters whole in a comment without a clone', async () => {
    const texts = Array.from({ length: 20 }, (_, i) =>
      `route ${i + 1} ${'saves time '.repeat(200)}`.slice(0, 1990).concat(` tail ${i + 1}`),
    ).map((text) => text.padEnd(2000, 'z'));
    const { apply, comments } = acting();
    await apply(tried(...texts));
    const [body = ''] = comments;
    assert.deepEqual(
      texts.flatMap((text, i) => (body.includes(text) ? [] : [i + 1])),
      [],
      'points whose finding the comment does not show whole',
    );
    // The most characters GitHub takes in a comment.
    assert.ok(body.length <= 65_536, `the comment has ${body.length} characters`);
  });

  for (const [what, events, reason] of [
    [
      'a claimed order has no Brewery issue',
      [eventBuilders['batch.ordered']({ order: { issue: 7, repo: 'acme/web' } })],
      /has no Brewery issue/,
    ],
    [
      'the batch ran no trial',
      [eventBuilders['batch.ordered']({ order: { issue: 5 } })],
      /left no findings to read/,
    ],
  ] as const) {
    it(`calls for no effect and fails for good when ${what}`, () => {
      const { actions } = acting();
      const state = fold([...events]);
      assert.deepEqual(actions.due(state, ref), []);
      const ending = actions.ending(state, ref);
      assert.ok(ending.kind === 'failed' && !ending.retryable, JSON.stringify(ending));
      assert.match(ending.reason, reason);
    });
  }

  it('reads no findings from a trial whose latest attempt has not succeeded', () => {
    const { actions } = acting();
    const running = fold(tried('The cache helps').slice(0, -1));
    const ending = actions.ending(running, ref);
    assert.ok(ending.kind === 'failed', JSON.stringify(ending));
    assert.match(ending.reason, /left no findings to read/);
  });

  it('finds the comment it made before, by its key', async () => {
    const { actions } = acting({ commented: 7 });
    const [key] = actions.due(fold(tried('The cache helps')), ref);
    assert.ok(key !== undefined, 'no effect is due');
    const found = await actions.target.find(effectKey.encode(key), new AbortController().signal);
    assert.deepEqual(found, { result: 7 });
  });

  it("leaves out a finding that names a full commit, which the Brewery's clone holds none of", async () => {
    const { apply, comments } = acting();
    await apply(tried(`Read at ${'a1'.repeat(20)}`));
    assert.match(comments[0] ?? '', /left out/);
  });

  it('calls for no comment while no push is recorded', () => {
    const { actions } = acting({ clone: true });
    const due = actions.due(writing({ 'pilot.commit': COMMIT }), ref);
    assert.deepEqual(
      due.map((key) => ('effect' in key ? key.effect : key)),
      ['pilot.commit', 'pilot.push'],
    );
  });

  for (const [what, clone, applied, output] of [
    [
      'names the pushed findings file in its output',
      true,
      {
        'pilot.commit': COMMIT,
        'pilot.push': { branch: 'foedrum/pilot/5', commit: COMMIT, from: 'main' },
      },
      { findingsPath: 'pilot/5/findings.md' },
    ],
    ['names no findings file in its output without a clone', false, {}, {}],
  ] as const) {
    it(what, () => {
      const { actions } = acting({ clone });
      assert.deepEqual(actions.ending(writing(applied), ref), { kind: 'succeeded', output });
    });
  }

  it('refuses an effect that was not due', async () => {
    const { actions } = acting();
    const signal = new AbortController().signal;
    await assert.rejects(actions.target.find('pilot.comment', signal), /is due/);
  });

  it('leaves out a finding that only its escaping makes a secret to the scan of the push', async () => {
    // As written it holds no digit; the entity `@` is shown as does.
    const text = `${['pass', 'word'].join('')}: abc@x`;
    assert.deepEqual(auditsScan(COMMIT, 'findings', { 'as-written.md': text }), []);
    const { apply, written } = acting({ clone: true });
    await apply(tried(text));
    const [file] = written;
    assert.ok(file !== undefined, 'no file was written');
    assert.deepEqual(auditsScan(COMMIT, 'findings', { [file.path]: file.text }), []);
    assert.match(file.text, /left out/);
  });

  describe('the committed file, its scan and its push (#1981)', () => {
    const plain: readonly Found[] = [
      { point: 9, text: 'the nightly build never reads the cache' },
      { point: 2, text: 'the slowest query reads every row' },
      { point: 4, text: 'the index is rebuilt for each request' },
    ];
    const hexKey = ['ghp', 'C'.repeat(36)].join('_');
    const scanFinds: BranchPush['secretScan'] = async (_from, to) => [
      { commit: to, place: 'pilot/5/findings.md', kind: 'GitHub token' },
    ];

    it('commits one section for each point under its own number, and no other section', async () => {
      const { written } = await driven(plain);
      const [file, ...more] = written;
      assert.ok(file !== undefined && more.length === 0, 'not one file was written');
      const sectionsOf = [...file.text.matchAll(/^## (.*)\n\n(.*)$/gm)]
        .map(([, heading, body]) => `${heading}: ${body}`)
        .sort();
      assert.deepEqual(sectionsOf, [
        'Point 2: the slowest query reads every row',
        'Point 4: the index is rebuilt for each request',
        'Point 9: the nightly build never reads the cache',
      ]);
      assert.equal((file.text.match(/^#{2,} /gm) ?? []).length, plain.length);
    });

    it('pushes nothing, links nothing and blocks on the environment, naming what the scan found', async () => {
      // The scan answers for the commit: what escaping and the shown text leave out is not its subject.
      const findings = [...plain, { point: 5, text: `the header carries ${hexKey}` }];
      const { pushed, comments, due, ending } = await driven(findings, { scan: scanFinds });
      assert.deepEqual(pushed, []);
      assert.deepEqual(comments, []);
      assert.deepEqual(due, ['pilot.commit', 'pilot.push']);
      assert.ok(
        ending.kind === 'blocked' && ending.blockerKind === 'environment',
        JSON.stringify(ending),
      );
      assert.match(ending.summary, /foedrum\/pilot\/5/);
      assert.match(ending.summary, /GitHub token in pilot\/5\/findings\.md/);
      assert.doesNotMatch(ending.summary, new RegExp(hexKey));
    });

    it('links nothing and blocks on the environment, naming the refusal, when the remote refuses the push', async () => {
      const { pushed, comments, due, ending } = await driven(plain, {
        rejects: 'the branch is protected',
      });
      assert.equal(pushed.length, 1);
      assert.deepEqual(comments, []);
      assert.deepEqual(due, ['pilot.commit', 'pilot.push']);
      assert.ok(
        ending.kind === 'blocked' && ending.blockerKind === 'environment',
        JSON.stringify(ending),
      );
      assert.match(ending.summary, /foedrum\/pilot\/5/);
      assert.match(ending.summary, /the branch is protected/);
    });

    it('pushes once and links the file once when the scan finds nothing and the remote takes the push', async () => {
      const { pushed, comments, due, ending } = await driven(plain);
      assert.deepEqual(pushed, [COMMIT]);
      assert.deepEqual(due, ['pilot.commit', 'pilot.push', 'pilot.comment']);
      assert.equal(comments.length, 1);
      assert.match(comments[0] ?? '', /blob\/6{40}\/pilot\/5\/findings\.md/);
      assert.deepEqual(ending, {
        kind: 'succeeded',
        output: { findingsPath: 'pilot/5/findings.md' },
      });
    });
  });
});
