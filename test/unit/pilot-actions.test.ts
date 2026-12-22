// The writeFindings action alone, on plain events and fakes (#1981): the batches it cannot report,
// how the findings are worded in the file and the comment, the commit message, the attempt's signal,
// and how a find of the scan or a refused push ends it. Its wiring to the driver is
// driver-wiring-pilot.test.ts.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { effectKey } from '../../src/engine/effect-key.ts';
import { fold } from '../../src/engine/fold.ts';
import type { ChangedFile } from '../../src/engine/learning-changes.ts';
import {
  type PilotActionsOptions,
  pilotActions,
  pilotTrialOf,
} from '../../src/engine/pilot-actions.ts';
import type { BranchPush } from '../../src/engine/pull-request-actions.ts';
import type { StepBrewer, StepBrewers } from '../../src/engine/recipe-files.ts';
import { type Event, MOST_SUB_ORDERS } from '../../src/schemas/events.ts';
import { MAX_FINDING, PILOT_FINDINGS } from '../../src/schemas/pilot-findings.ts';
import { z } from '../../src/schemas/zod.ts';
import { eventBuilders, recipeChosenBy } from '../helpers/events.ts';
import { auditsScan } from '../helpers/fake-audits-scan.ts';
import { fakeBranchPush } from '../helpers/fake-branch-push.ts';
import { findingsDoc } from '../helpers/pilot-findings.ts';
import { filed, panelDoc, ran, scaledUp } from '../helpers/pilot-panel.ts';

const ref = { batchId: 'b1', stepId: 'write-findings', attempt: 1 };
const COMMIT = '6'.repeat(40);
/** The most characters GitHub takes of a comment. */
const COMMENT_LIMIT = 65_536;

interface Found {
  point: number;
  text: string;
}

// Out of order and with gaps: no point's number is its finding's place, in the list or sorted.
const gapped: readonly Found[] = [
  { point: 4, text: 'FOUND-four the cache saves a third of the time' },
  { point: 5, text: 'FOUND-five the slowest query reads every row' },
  { point: 2, text: 'FOUND-two the index is never read' },
];

const looksKey = ['ghp', 'B'.repeat(36)].join('_');
const leaky: readonly Found[] = [
  { point: 1, text: 'FOUND-one the cache saves a third of the time' },
  { point: 2, text: `FOUND-two the header carries ${looksKey}` },
  { point: 3, text: 'FOUND-three the index is never read' },
];

/**
 * The number of the point last named before `text` in `shown`, as `point n` or by the scope's text
 * of the point, which names route n.
 */
const pointNamedBefore = (shown: string, text: string): number | undefined => {
  const at = shown.indexOf(text);
  assert.ok(at >= 0, `${text} is left out:\n${shown}`);
  const named = [...shown.slice(0, at).matchAll(/\b(?:point|route)\W{0,4}(\d+)/gi)].at(-1);
  return named === undefined ? undefined : Number(named[1]);
};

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
  isTrial = ((_state, _ref, stepId) => stepId === 'trial') as PilotActionsOptions['isTrial'],
} = {}) => {
  const comments: string[] = [];
  const written: ChangedFile[] = [];
  const messages: string[] = [];
  /** The signal each commit, push and comment was given, in the order they were made. */
  const signals: (AbortSignal | undefined)[] = [];
  const actions = pilotActions({
    clone: clone
      ? {
          base: 'main',
          push: fakeBranchPush({
            push: async (_commit, _branch, signal) => {
              signals.push(signal);
            },
            ...push,
          }),
          worktree: {
            open: async () => '/pilot',
            write: async (_path, files) => {
              written.push(...files);
            },
            read: async () => undefined,
            commit: async (_path, message, signal) => {
              messages.push(message);
              signals.push(signal);
              return COMMIT;
            },
          },
        }
      : undefined,
    marks: {
      findComment: async () => commented,
      comment: async (_repo, _issue, body, signal) => {
        signals.push(signal);
        return comments.push(body);
      },
    },
    brewery: 'acme/brewery',
    isTrial,
  });
  /** Applies the one effect due after `events`. */
  const apply = async (events: readonly Event[]): Promise<void> => {
    const [key, ...more] = actions.due(fold([...events]), ref);
    assert.ok(key !== undefined && more.length === 0, 'not one effect is due');
    await actions.target.apply(effectKey.encode(key), new AbortController().signal);
  };
  return { actions, apply, comments, messages, signals, written };
};

/** The text of the one file the action writes in the clone for the trial's `findings`. */
const fileFor = async (findings: readonly Found[]): Promise<ChangedFile> => {
  const { apply, written } = acting({ clone: true });
  await apply(triedPoints(findings));
  const [file, ...more] = written;
  assert.ok(file !== undefined && more.length === 0, 'not one file was written');
  return file;
};

/** The comment the action makes without a clone for the trial's `findings`. */
const commentFor = async (findings: readonly Found[]): Promise<string> => {
  const { apply, comments } = acting();
  await apply(triedPoints(findings));
  return comments[0] ?? assert.fail('no comment was made');
};

/**
 * Plays the writing attempt as the driver does: each effect that is due and not yet recorded is
 * applied and its result recorded, until none is left.
 */
const driven = async (
  findings: readonly Found[],
  options: { scan?: BranchPush['secretScan']; rejects?: string } = {},
) => playedThrough(triedPoints(findings), options);

/** `driven` over a batch that left `batch`. */
const playedThrough = async (
  batch: readonly Event[],
  options: { scan?: BranchPush['secretScan']; rejects?: string } = {},
) => {
  const push: Partial<BranchPush> = {
    push: async () => (options.rejects === undefined ? undefined : { rejected: options.rejects }),
    ...(options.scan === undefined ? {} : { secretScan: options.scan }),
  };
  const acted = acting({ clone: true, push });
  const events: Event[] = [
    ...batch,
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
  return { ...acted, ending: acted.actions.ending(fold(events), ref) };
};

/**
 * A batch of two trials and two panels: the first panel scales up point 1 and sends point 2 back,
 * the second trial finds point 2 anew and point 4, and the second panel scales up point 4. Each
 * round's order is filed, and no point is in its place by number.
 */
const twoRounds: readonly Event[] = [
  eventBuilders['batch.ordered']({ order: { issue: 5 } }),
  ...ran(
    'trial',
    1,
    findingsDoc([
      { point: 3, text: 'FOUND-three the index is never read' },
      { point: 1, text: 'FOUND-one the cache saves a third of the time' },
      { point: 2, text: 'OLD-two the query reads every row' },
    ]),
  ),
  ...ran('panel', 1, panelDoc({ scaleUp: [scaledUp(1)], moreTrials: [2] })),
  filed(1, [41, 1]),
  ...ran(
    'trial',
    2,
    findingsDoc([
      { point: 4, text: 'FOUND-four the log grows without bound' },
      { point: 2, text: 'NEW-two the query reads one row' },
    ]),
  ),
  ...ran('panel', 2, panelDoc({ scaleUp: [scaledUp(4)] })),
  filed(2, [41, 1], [43, 4]),
];

/** The text of each section of point `point` in `shown`. */
const sectionsOf = (shown: string, point: number): string[] =>
  shown
    .split(/^## Point /m)
    .slice(1)
    .filter((section) => section.startsWith(`${point}\n`));

/** Each point of `twoRounds` has one section in `shown`, holding its latest finding alone. */
const showsLatestOfEveryPoint = (shown: string): void => {
  for (const [point, text] of [
    [1, 'FOUND-one'],
    [2, 'NEW-two'],
    [3, 'FOUND-three'],
    [4, 'FOUND-four'],
  ] as const) {
    const [section, ...more] = sectionsOf(shown, point);
    assert.ok(section?.includes(text) && more.length === 0, `point ${point}:\n${shown}`);
  }
  assert.ok(!shown.includes('OLD-two'), shown);
};

/** The orders of both rounds of `twoRounds` are linked or named by number in `shown`. */
const listsBothOrders = (shown: string): void => {
  for (const issue of [41, 43]) {
    assert.match(shown, new RegExp(`(?:#|issues/)${issue}\\b`));
  }
};

/** The comment the action makes without a clone after `twoRounds`. */
const commentAfterTwoRounds = async (): Promise<string> => {
  const { apply, comments } = acting();
  await apply(twoRounds);
  return comments[0] ?? assert.fail('no comment was made');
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

/** The brewers of recipe `pilot`, whose step `trial` writes the trial's findings. */
const pilotBrewers: Pick<StepBrewers, 'find'> = {
  find: (recipe, stepId) =>
    recipe === 'pilot' && stepId === 'trial'
      ? ({ brewer: { output: { schema: PILOT_FINDINGS } } } as unknown as StepBrewer)
      : undefined,
};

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
    assert.ok(body.length <= COMMENT_LIMIT, `the comment has ${body.length} characters`);
  });

  it('starts the first Point heading on its own paragraph when there is no clone', async () => {
    const comment = await commentFor([{ point: 1, text: 'The cache helps' }]);
    assert.match(comment, /of the Brewery\.\n\n## Point 1\n/);
  });

  it("names the pilot's issue in the findings commit message", async () => {
    const { apply, messages } = acting({ clone: true });
    await apply(tried('The cache helps'));
    assert.match(messages[0] ?? '', /\b5$/);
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

  it('names the missing recipe as why the findings of an attempt with none cannot be read', () => {
    const { actions } = acting({ isTrial: pilotTrialOf(pilotBrewers) });
    const ending = actions.ending(fold(tried('The cache helps')), ref);
    assert.ok(ending.kind === 'failed' && !ending.retryable, JSON.stringify(ending));
    assert.match(ending.reason, /no recipe/);
  });

  it("knows the trial by its brewer's findings schema under the attempt's recipe", () => {
    const { actions } = acting({ isTrial: pilotTrialOf(pilotBrewers) });
    const chosen = recipeChosenBy.label({ batchId: 'b1', recipe: 'pilot', reason: 'label' });
    const [ordered, ...trial] = tried('The cache helps');
    assert.ok(ordered !== undefined);
    const ending = actions.ending(fold([ordered, chosen, ...trial]), ref);
    assert.deepEqual(ending, { kind: 'succeeded', output: {} });
  });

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

  it("hands each writeFindings effect's signal to every call on the worktree, the push and the code host", async () => {
    const { signal } = new AbortController();
    const calls: [string, AbortSignal | undefined][] = [];
    /** A fake call that records the signal it was given and answers `answer`. */
    const seen = <T>(call: string, given: AbortSignal | undefined, answer: T): Promise<T> => {
      calls.push([call, given]);
      return Promise.resolve(answer);
    };
    const actions = pilotActions({
      clone: {
        base: 'main',
        push: fakeBranchPush({
          remoteTip: (_branch, given) => seen('remoteTip', given, undefined),
          baseTip: (_base, given) => seen('baseTip', given, 'b'.repeat(40)),
          secretScan: (_from, _to, given) => seen('secretScan', given, []),
          push: (_commit, _branch, given) => seen('push', given, undefined),
        }),
        worktree: {
          open: (_branch, given) => seen('open', given, '/pilot'),
          write: (_path, _files, given) => seen('write', given, undefined),
          read: async () => assert.fail('the findings file is written, never read'),
          commit: (_path, _message, given) => seen('commit', given, COMMIT),
        },
      },
      marks: {
        findComment: (_repo, _issue, _marker, given) => seen('findComment', given, undefined),
        comment: (_repo, _issue, _body, given) => seen('comment', given, 1),
      },
      brewery: 'acme/brewery',
      isTrial: (_state, _ref, stepId) => stepId === 'trial',
    });
    const events: Event[] = [
      ...tried('The cache helps'),
      eventBuilders['step.scheduled']({ stepId: ref.stepId }),
      eventBuilders['step.started']({ stepId: ref.stepId }),
    ];
    for (let round = 0; round < 10; round++) {
      const state = fold(events);
      const next = actions.due(state, ref).find((key) => !state.effects.has(effectKey.encode(key)));
      if (next === undefined) break;
      const key = effectKey.encode(next);
      const found = await actions.target.find(key, signal);
      const result = found === undefined ? await actions.target.apply(key, signal) : found.result;
      events.push(eventBuilders['effect.applied']({ key, result: z.json().parse(result) }));
    }
    assert.deepStrictEqual([...new Set(calls.map(([call]) => call))].sort(), [
      'baseTip',
      'comment',
      'commit',
      'findComment',
      'open',
      'push',
      'remoteTip',
      'secretScan',
      'write',
    ]);
    assert.deepStrictEqual(
      calls.filter(([, given]) => given !== signal).map(([call]) => call),
      [],
    );
  });

  it('gives the commit, the push and the comment of the findings the signal of the attempt', async () => {
    const { actions, signals } = acting({ clone: true });
    const { signal } = new AbortController();
    const pushed = { branch: 'foedrum/pilot/5', commit: COMMIT, from: COMMIT };
    // Each state leaves the next effect as the last one due.
    for (const applied of [
      {},
      { 'pilot.commit': COMMIT },
      { 'pilot.commit': COMMIT, 'pilot.push': pushed },
    ]) {
      const key = actions.due(writing(applied), ref).at(-1);
      assert.ok(key !== undefined, 'no effect is due');
      await actions.target.apply(effectKey.encode(key), signal);
    }
    assert.deepEqual(
      signals.map((given) => given === signal),
      [true, true, true],
    );
  });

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

  describe('how the findings are worded in the file (#1981)', () => {
    it('names each finding by its own point in the file, for points out of order with gaps', async () => {
      const { text } = await fileFor(gapped);
      for (const finding of gapped) {
        assert.equal(pointNamedBefore(text, finding.text), finding.point, text);
      }
    });

    it('keeps each finding whole in the file, with a finding of the longest text for each of 20 points', async () => {
      const findings = Array.from({ length: 20 }, (_, i) => ({
        point: i + 1,
        text: `${'x'.repeat(MAX_FINDING - 8)} END-${String(i + 1).padStart(2, '0')}x`,
      }));
      const { written, comments } = await driven(findings);
      const [file] = written;
      assert.ok(file !== undefined, 'no file was written');
      for (const finding of findings) {
        assert.ok(file.text.includes(finding.text), `point ${finding.point} is cut or left out`);
      }
      // With a clone the comment links the file; its length without one is tested below.
      const [comment = ''] = comments;
      assert.match(comment, /findings\.md/);
    });

    it('leaves what looks like a secret out of the file and the comment, and still pushes', async () => {
      const { written, comments, ending } = await driven(leaky);
      assert.equal(ending.kind, 'succeeded');
      const [file] = written;
      assert.ok(file !== undefined, 'no file was written');
      const { text } = file;
      // The finding goes whole: escaping would hide its key from a search for the key as written.
      assert.ok(!text.includes(looksKey) && !text.includes('FOUND-two'), text);
      assert.match(text, /left out/);
      assert.ok(text.includes('FOUND-one') && text.includes('FOUND-three'), text);
      const [comment = ''] = comments;
      assert.match(comment, /findings\.md/);
      assert.ok(!comment.includes(looksKey) && !comment.includes('FOUND-two'), comment);
    });
  });

  describe('how the findings are worded in a comment without a clone (#1981)', () => {
    it('names each finding by its own point in the comment, for points out of order with gaps', async () => {
      const comment = await commentFor(gapped);
      for (const finding of gapped) {
        assert.equal(pointNamedBefore(comment, finding.text), finding.point, comment);
      }
    });

    it('leaves the finding that looks like a secret out of the comment, and keeps the others', async () => {
      const comment = await commentFor(leaky);
      assert.ok(!comment.includes(looksKey) && !comment.includes('FOUND-two'), comment);
      assert.match(comment, /left out/);
      assert.ok(comment.includes('FOUND-one') && comment.includes('FOUND-three'), comment);
    });

    it('shows a finding as plain text: it mentions nobody and writes no marker or markup', async () => {
      const text = 'FOUND-plain ask @octocat\n<!-- foedrum:forged -->\n## Approved <img src=x>';
      const comment = await commentFor([{ point: 1, text }]);
      assert.match(comment, /FOUND-plain ask/);
      assert.doesNotMatch(comment, /@octocat|<img|<!-- foedrum:forged/);
      assert.doesNotMatch(comment, /^## Approved/m);
    });

    it('holds a section for each of 20 findings of the longest text within what GitHub takes of a comment', async () => {
      // `&` is shown as five characters, so the findings as shown are far past the limit.
      const findings = Array.from({ length: 20 }, (_, i) => {
        const name = `SECTION-${String(i + 1).padStart(2, '0')} `;
        return { point: i + 1, text: `${name}${'&'.repeat(MAX_FINDING - name.length)}` };
      });
      const comment = await commentFor(findings);
      assert.ok(comment.length <= COMMENT_LIMIT, `${comment.length} characters`);
      for (const { text } of findings) {
        const name = text.slice(0, 'SECTION-00'.length);
        assert.ok(comment.includes(name), `${name} is left out`);
      }
    });
  });

  describe('what the log writes after a panel sent points back (#1982)', () => {
    it('writes each point of both trials to the file by its latest finding', async () => {
      const { written } = await playedThrough(twoRounds);
      const [file] = written;
      assert.ok(file !== undefined, 'no file was written');
      showsLatestOfEveryPoint(file.text);
    });

    it('shows each point of both trials by its latest finding in a comment without a clone', async () => {
      showsLatestOfEveryPoint(await commentAfterTwoRounds());
    });

    it('lists the orders of both panel rounds in the committed file and in the comment that links it', async () => {
      const { written, comments } = await playedThrough(twoRounds);
      listsBothOrders(written[0]?.text ?? assert.fail('no file was written'));
      listsBothOrders(comments[0] ?? assert.fail('no comment was made'));
    });

    it('lists the orders of both panel rounds in a comment without a clone', async () => {
      listsBothOrders(await commentAfterTwoRounds());
    });

    it('keeps a comment without a clone within what GitHub takes beside the most orders an order holds', async () => {
      // `&` is shown as five characters, so each finding as shown is cut to its share of the room.
      const findings = Array.from({ length: 20 }, (_, i) => {
        const name = `SECTION-${String(i + 1).padStart(2, '0')} `;
        return { point: i + 1, text: `${name}${'&'.repeat(MAX_FINDING - name.length)}` };
      });
      const issues = Array.from({ length: MOST_SUB_ORDERS }, (_, i) => [101 + i, 1] as const);
      const { apply, comments } = acting();
      await apply([
        ...triedPoints(findings),
        ...ran('panel', 1, panelDoc({ scaleUp: [scaledUp(1)] })),
        filed(1, ...issues),
      ]);
      const [comment = ''] = comments;
      for (const { text } of findings) {
        const name = text.slice(0, 'SECTION-00'.length);
        assert.ok(comment.includes(name), `${name} is left out`);
      }
      assert.match(comment, new RegExp(`issues/${100 + MOST_SUB_ORDERS}\\b`));
      assert.ok(comment.length <= COMMENT_LIMIT, `${comment.length} characters`);
    });
  });

  describe('the committed file, its scan and its push (#1981)', () => {
    const plain: readonly Found[] = [
      { point: 9, text: 'the nightly build never reads the cache' },
      { point: 2, text: 'the slowest query reads every row' },
      { point: 4, text: 'the index is rebuilt for each request' },
    ];
    // A key in a finding cannot reach this scan: the finding is filtered by the same reading of
    // secrets before the file is written. So the fake scan answers for the commit alone.
    const scanFinds: BranchPush['secretScan'] = async (_from, to) => [
      { commit: to, place: 'pilot/5/findings.md', kind: 'GitHub token' },
    ];

    it('commits no section besides the points: regression test', async () => {
      const { text } = await fileFor(plain);
      assert.deepEqual([...text.matchAll(/^#{2,} (.*)$/gm)].map(([, heading]) => heading).sort(), [
        'Point 2',
        'Point 4',
        'Point 9',
      ]);
    });

    it('names the branch and the find as kind in place when the scan finds something: regression test', async () => {
      const { ending } = await driven(plain, { scan: scanFinds });
      assert.ok(ending.kind === 'blocked', JSON.stringify(ending));
      assert.match(ending.summary, /foedrum\/pilot\/5/);
      assert.match(ending.summary, /GitHub token in pilot\/5\/findings\.md/);
    });

    it('names the branch in the stop message when the remote refuses the push: regression test', async () => {
      const { ending } = await driven(plain, { rejects: 'the branch is protected' });
      assert.ok(ending.kind === 'blocked', JSON.stringify(ending));
      assert.match(ending.summary, /foedrum\/pilot\/5/);
    });
  });
});
