// The brief of a guest tasting (sub-order guest-brief of #367): a claimed pull request's batch stops
// when its recipe ends, as the Stuck reason `guest_brief`, and a person answers `post` or `stop`.
// `post` comments the brief on the pull request once, through the effect ledger under
// `[batch, "guest-brief"]`; `stop` posts nothing. The effect runs for real over a fake code host that
// keeps the comments; every fact of the brief is a recorded one, every text of a model or a stranger
// goes through the merge brief's frame. No process starts and nothing reaches GitHub.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { effectMarker } from '../../src/engine/claim-effects.ts';
import {
  type Command,
  type Context,
  decide,
  type Ending,
  stuckOptions,
} from '../../src/engine/decide.ts';
import type { DriverEffects } from '../../src/engine/driver.ts';
import { effectKey } from '../../src/engine/effect-key.ts';
import { fold } from '../../src/engine/fold.ts';
import {
  GUEST_BRIEF_QUESTION,
  type GuestBriefEffectsOptions,
  type GuestBriefHost,
  guestBriefEffects,
} from '../../src/engine/guest-brief.ts';
import { laneLabel } from '../../src/engine/lane-labels.ts';
import { MOST_FINDINGS_LISTED } from '../../src/engine/lens-rounds.ts';
import type { ChangedFile } from '../../src/engine/read-first.ts';
import { stopFingerprint } from '../../src/engine/stop-fingerprint.ts';
import { answerFormsOf } from '../../src/engine/stuck-text.ts';
import type { Event, GravityReading } from '../../src/schemas/events.ts';
import type { TastingFinding } from '../../src/schemas/out-doc.ts';
import { eventBuilders, recipeChosenBy } from '../helpers/events.ts';
import { fakeRecipe, fakeRecipes, hour } from '../helpers/fake-recipes.ts';
import { claimOrigin } from '../helpers/pull-request-claim.ts';

const batchId = 'web-12';
const url = 'https://github.com/acme/web/pull/12';
const now = new Date('2026-11-17T12:00:00.000Z');
const startedAt = '2026-11-17T11:00:00.000Z';
const by = { by: 'ada', via: 'terminal' } as const;
const proofUrl = 'https://github.example/acme/brewery/blob/foedrum/proof';
// Built at run time, so no scanner takes this file for one that holds a key.
const leak = ['ghp', 'A1b2'.repeat(9)].join('_');
// What GitHub keeps of a comment: 65,536 characters.
const GITHUB_COMMENT_LIMIT = 65_536;

// The guest recipe's line: the checks, the Lab tech's walk-through and the Taster, and no pull
// request of its own.
const recipes = fakeRecipes({
  guest: fakeRecipe({ steps: ['checks', 'verify', 'taste'], checks: ['checks'], pullRequests: [] }),
});
const context: Context = { now, reminderMs: 48 * hour, routingMs: hour, recipes };

type Output = Extract<Ending, { kind: 'succeeded' }>['output'];
const done: Output = { status: 'done', summary: 'Done', assumptions: [] };

const labTech = (
  summary = 'Adds a --json flag to the export command',
  note = 'It is grey',
): Output => ({
  status: 'done',
  summary,
  assumptions: [],
  mode: 'text',
  claims: [
    { claim: 'Export prints JSON with --json', verdict: 'seen', after: 'shots/1-after.png' },
    { claim: 'The error text is red', verdict: 'not-seen', note },
  ],
});
const tasting = (findings: TastingFinding[] = [], riskLeft?: string[]): Record<string, Output> =>
  // Through JSON, as the event log keeps it: a finding's optional fields are left out.
  JSON.parse(
    JSON.stringify({
      status: 'done',
      summary: 'Tasted',
      assumptions: [],
      verdict: 'approve',
      findings,
      ...(riskLeft === undefined ? {} : { riskLeft }),
    }),
  );
const minor = (why: string, file = 'src/export.ts', line = 3): TastingFinding => ({
  severity: 'minor',
  why,
  introduced: true,
  confidence: 0.9,
  file,
  line,
});

const readings: GravityReading[] = [
  {
    result: 'exited',
    durationMs: 5,
    check: 'build',
    command: 'npm run build',
    exitCode: 0,
    tail: '',
  },
  {
    result: 'exited',
    durationMs: 7,
    check: 'test',
    command: 'npm test',
    exitCode: 1,
    tail: 'FAIL src/export.test.ts\n  expected 3 got 4',
  },
  { result: 'skipped', check: 'format' },
];
const files: ChangedFile[] = [
  { path: 'src/export.ts', lines: 300 },
  { path: 'src/flags.ts', lines: 10 },
];

/** What a batch of the guest recipe holds before its stop. */
interface Run {
  /** Whether the batch claimed a pull request, as `foedrum pr` makes it. */
  claimed?: boolean;
  readings?: GravityReading[];
  lab?: Output;
  taste?: Output;
  /** The Taster skipped for a Dependabot bump GitHub proves, ended with nothing to say. */
  dependabot?: boolean;
}

const ref = (stepId: string) => ({ batchId, stepId, attempt: 1 }) as const;
const ran = (
  stepId: string,
  output: Output,
  more: { readings?: GravityReading[] } = {},
): Event[] => [
  eventBuilders['step.scheduled'](ref(stepId)),
  eventBuilders['step.started']({ ...ref(stepId), at: startedAt }),
  eventBuilders['step.finished']({
    ...ref(stepId),
    outcome: { kind: 'succeeded', output },
    ...more,
  }),
];
const ordered = (claimed = true): Event =>
  eventBuilders['batch.ordered']({
    batchId,
    order: { issue: 12, repo: 'acme/web' },
    routeBy: '2026-12-31T00:00:00.000Z',
    ...(claimed ? { claimedPullRequest: claimOrigin() } : {}),
  });
const recipeChosen = recipeChosenBy.label({ batchId, recipe: 'guest', reason: 'label' });

/** The log of a guest batch whose recipe ended: every step succeeded, none stopped it. */
const ended = (run: Run = {}): Event[] => [
  ordered(run.claimed),
  recipeChosen,
  ...ran('checks', done, { readings: run.readings ?? readings }),
  ...ran('verify', run.lab ?? labTech()),
  ...(run.dependabot === true
    ? [eventBuilders['step.skipped']({ batchId, stepId: 'taste', when: 'dependabot' })]
    : []),
  ...ran(
    'taste',
    run.dependabot === true
      ? { ...tasting(), summary: 'a Dependabot bump, which no Taster reads' }
      : (run.taste ?? tasting([minor('The flag is not documented')])),
  ),
];
const stopEvent = eventBuilders['batch.stuck']({
  batchId,
  reason: { kind: 'guest_brief', stepId: 'taste' },
  options: ['answer', 'cancel'],
  remindAt: '2026-11-19T12:00:00.000Z',
  at: startedAt,
});
/** That batch Stuck on its brief, which waits for a person's answer. */
const stopped = (run?: Run): Event[] => [...ended(run), stopEvent];
/** That batch after a person answered post: the batch is on tap, with no pull request of its own. */
const answered = (run?: Run): Event[] => [
  ...stopped(run),
  eventBuilders['batch.resumed']({ batchId, ...by, action: 'answer' }),
  eventBuilders['batch.on_tap']({ batchId, pullRequests: [] }),
];

describe('decide: a claimed pull request’s guest tasting ends at its brief', () => {
  /** The batch with its Taster's attempt started, the Taster skipped first when `dependabot`. */
  const upToTaste = (claimed: boolean, dependabot = false): Event[] => [
    ordered(claimed),
    recipeChosen,
    ...ran('checks', done, { readings }),
    ...ran('verify', labTech()),
    eventBuilders['step.scheduled'](ref('taste')),
    ...(dependabot
      ? [eventBuilders['step.skipped']({ batchId, stepId: 'taste', when: 'dependabot' })]
      : []),
    eventBuilders['step.started']({ ...ref('taste'), at: startedAt }),
  ];
  const finishTaste = (ending: Ending): Command => ({
    kind: 'finish',
    ...ref('taste'),
    ending,
  });
  const eventsOf = (events: readonly Event[], command: Command) => {
    const decision = decide(fold([...events]), command, context);
    assert.equal(decision.kind, 'accepted', JSON.stringify(decision));
    return decision.kind === 'accepted' ? decision.events : [];
  };
  const stuckOf = (events: readonly Event[]) =>
    events.find(
      (event): event is Extract<Event, { type: 'batch.stuck' }> => event.type === 'batch.stuck',
    );
  const succeeded: Ending = { kind: 'succeeded', output: tasting() };

  it('makes the batch Stuck on guest_brief at the last step, offering answer and cancel, instead of putting it on tap', () => {
    const events = eventsOf(upToTaste(true), finishTaste(succeeded));
    const stop = stuckOf(events);
    assert.deepStrictEqual(stop?.reason, { kind: 'guest_brief', stepId: 'taste' });
    assert.deepStrictEqual(stop?.options, ['answer', 'cancel']);
    assert.ok(!events.some(({ type }) => type === 'batch.on_tap'), JSON.stringify(events));
  });

  it('makes it Stuck on its brief too when the Taster was skipped for a Dependabot bump, so the run still ends', () => {
    const events = eventsOf(
      upToTaste(true, true),
      finishTaste({
        kind: 'succeeded',
        output: { ...tasting(), summary: 'a Dependabot bump, which no Taster reads' },
      }),
    );
    assert.deepStrictEqual(stuckOf(events)?.reason, { kind: 'guest_brief', stepId: 'taste' });
  });

  it('puts a batch that claimed no pull request on tap as before, with no stop (regression test)', () => {
    const events = eventsOf(upToTaste(false), finishTaste(succeeded));
    assert.ok(
      events.some(({ type }) => type === 'batch.on_tap'),
      JSON.stringify(events),
    );
    assert.equal(stuckOf(events), undefined);
  });

  it('goes on to the next step of a claimed batch as before, with no stop before the recipe ends (regression test)', () => {
    const early = [
      ordered(true),
      recipeChosen,
      ...ran('checks', done, { readings }),
      eventBuilders['step.scheduled'](ref('verify')),
      eventBuilders['step.started']({ ...ref('verify'), at: startedAt }),
    ];
    const events = eventsOf(early, {
      kind: 'finish',
      ...ref('verify'),
      ending: { kind: 'succeeded', output: labTech() },
    });
    assert.ok(
      events.some((event) => event.type === 'step.scheduled' && event.stepId === 'taste'),
      JSON.stringify(events),
    );
    assert.equal(stuckOf(events), undefined);
  });

  it('keeps the stop of a Taster that failed as it was: no brief for a tasting that did not end (regression test)', () => {
    const events = eventsOf(
      upToTaste(true),
      finishTaste({ kind: 'failed', retryable: false, reason: 'the Taster could not start' }),
    );
    const stop = stuckOf(events);
    assert.ok(stop !== undefined, JSON.stringify(events));
    assert.notEqual(stop.reason.kind, 'guest_brief');
  });
});

describe('the stop of a guest brief, as people see it', () => {
  const batch = () => fold(stopped()).batches.get(batchId);

  it('offers answer and cancel, and takes the typed words post and stop', () => {
    const reason = { kind: 'guest_brief', stepId: 'taste' } as const;
    assert.deepStrictEqual(stuckOptions(reason), ['answer', 'cancel']);
    assert.deepStrictEqual(answerFormsOf(reason), ['post', 'stop']);
  });

  it('has the fingerprint of its kind and step, as every stop of a step has', () => {
    assert.equal(stopFingerprint({ kind: 'guest_brief', stepId: 'taste' }), 'guest_brief:taste');
  });

  it('carries the label of a batch that waits for an answer', () => {
    const found = batch();
    assert.ok(found);
    assert.equal(laneLabel(found), 'foedrum:awaiting-answer');
  });

  it('is named by commands.md as the answers post and stop', () => {
    const text = readFileSync(
      new URL('../../docs/design/humans/commands.md', import.meta.url),
      'utf8',
    );
    assert.ok(text.includes('foedrum answer <n> post|stop'), 'commands.md does not name post|stop');
  });
});

describe('decide: the answer to a guest brief', () => {
  const answer = (
    ...answers: { q: string; answer: string }[]
  ): Extract<Command, { kind: 'answer' }> => ({ kind: 'answer', batchId, ...by, answers });
  const question = GUEST_BRIEF_QUESTION;
  const refused = (command: Command) => {
    const decision = decide(fold(stopped()), command, context);
    assert.equal(decision.kind, 'refused', JSON.stringify(decision));
    return decision.kind === 'refused' ? decision.reason : '';
  };

  it('post resolves the stop by the answer and puts the batch on tap, which cancels nothing and brews nothing', () => {
    const decision = decide(fold(stopped()), answer({ q: question, answer: 'post' }), context);
    assert.equal(decision.kind, 'accepted', JSON.stringify(decision));
    const events = decision.kind === 'accepted' ? decision.events : [];
    const resumed = events.find((event) => event.type === 'batch.resumed');
    assert.ok(
      resumed?.type === 'batch.resumed' && resumed.action === 'answer' && resumed.by === 'ada',
      JSON.stringify(events),
    );
    assert.equal(events.at(-1)?.type, 'batch.on_tap');
    assert.ok(
      !events.some(({ type }) => type === 'batch.cancelled' || type === 'step.scheduled'),
      JSON.stringify(events),
    );
  });

  it('stop ends the batch as a cancel does, and posts nothing', () => {
    const decision = decide(fold(stopped()), answer({ q: question, answer: 'stop' }), context);
    assert.deepStrictEqual(decision, {
      kind: 'accepted',
      events: [eventBuilders['batch.cancelled']({ at: now.toISOString(), batchId, ...by })],
    });
  });

  it('refuses any word but post and stop, another question and a second answer, saying which it takes', () => {
    const one = `batch ${batchId} asks one question: ${question}`;
    assert.equal(refused(answer({ q: question, answer: 'go' })), 'answer post or stop, not "go"');
    assert.equal(refused(answer({ q: 'Keep the old endpoint?', answer: 'stop' })), one);
    assert.equal(
      refused(answer({ q: question, answer: 'stop' }, { q: question, answer: 'stop' })),
      one,
    );
  });

  it('refuses a note, which no brewer reads, and records nothing', () => {
    const reason = refused({ ...answer({ q: question, answer: 'post' }), note: 'say it kindly' });
    assert.match(reason, /--note/);
  });
});

/** A fake code host of the pull request: its comments, the title and files it answers, and what it was asked. */
const fakeHost = (title = 'Add a --json flag', changed: readonly ChangedFile[] = files) => {
  const comments: { id: number; repo: string; number: number; body: string }[] = [];
  const asked: string[] = [];
  let made = 100;
  const host: GuestBriefHost = {
    hidden: async () => 'shown',
    hide: async () => 'hidden',
    find: async (repo, number, end) =>
      comments.find(
        (each) => each.repo === repo && each.number === number && each.body.endsWith(end),
      ),
    create: async (repo, number, body) => {
      made++;
      comments.push({ id: made, repo, number, body });
      return made;
    },
    title: async (repo, number) => {
      asked.push(`title ${repo}#${number}`);
      return title;
    },
    changedFiles: async (repo, number) => {
      asked.push(`files ${repo}#${number}`);
      return changed;
    },
  };
  return { host, comments, asked };
};

const key = { batchId, effect: 'guest-brief' };
const encoded = effectKey.encode(key);

const effectsOf = (
  host: GuestBriefHost,
  more: Partial<GuestBriefEffectsOptions> = {},
): DriverEffects => guestBriefEffects({ host, recipes, ...more });

/** What a driver does with each due effect: found, else applied, then recorded in the ledger. */
const drive = async (effects: DriverEffects, events: Event[]): Promise<string[]> => {
  const keys = effects.due(fold(events), batchId);
  for (const each of keys) {
    const text = effectKey.encode(each);
    const found = await effects.target.find(text);
    const result = found === undefined ? await effects.target.apply(text) : found.result;
    events.push(eventBuilders['effect.applied']({ key: text, result }));
  }
  return keys.map(({ effect }) => effect);
};

/** The one comment the brief of `run` makes when a person answered post. */
const briefOf = async (
  run?: Run,
  more?: Partial<GuestBriefEffectsOptions>,
  host = fakeHost(),
): Promise<string> => {
  assert.deepStrictEqual(await drive(effectsOf(host.host, more), answered(run)), ['guest-brief']);
  const [comment, ...rest] = host.comments;
  assert.ok(comment);
  assert.equal(rest.length, 0);
  return comment.body;
};

/** The brief's text without its own record line and marker, which hold no model text. */
const textOf = (body: string): string =>
  body
    .split('\n')
    .filter((line) => !line.startsWith('<!-- foedrum:'))
    .join('\n');

describe('the effect of a guest brief: when it comments', () => {
  it('comments the brief once on the pull request the batch claimed, once a person answered post', async () => {
    const events = answered();
    const { host, comments, asked } = fakeHost();
    const effects = effectsOf(host);
    assert.deepStrictEqual(await drive(effects, events), ['guest-brief']);
    assert.deepStrictEqual(await drive(effects, events), []);
    assert.equal(comments.length, 1);
    const [comment] = comments;
    assert.equal(comment?.repo, 'acme/web');
    assert.equal(comment?.number, 12);
    // It names the pull request's title and files from that pull request, and no other.
    assert.ok(asked.includes('title acme/web#12'), asked.join('\n'));
    assert.ok(asked.includes('files acme/web#12'), asked.join('\n'));
    assert.ok(comment?.body.endsWith(effectMarker(encoded)), comment?.body);
    assert.ok(fold(events).effects.has(encoded));
  });

  it('keys the effect by the batch and guest-brief', () => {
    const keys = effectsOf(fakeHost().host).due(fold(answered()), batchId);
    assert.deepStrictEqual(keys, [key]);
  });

  it('finds the comment a killed driver made before it recorded it, and posts no second one, of the same text', async () => {
    const events = answered();
    const { host, comments } = fakeHost();
    const killed = effectsOf(host);
    const [first] = killed.due(fold(events), batchId);
    assert.ok(first);
    await killed.target.apply(effectKey.encode(first));
    assert.equal(comments.length, 1);
    assert.deepStrictEqual(await drive(effectsOf(host), events), ['guest-brief']);
    assert.equal(comments.length, 1);
    // A run on another host of the same record writes the same text.
    const other = fakeHost();
    await drive(effectsOf(other.host), answered());
    assert.equal(other.comments[0]?.body, comments[0]?.body);
  });

  it('posts nothing while the stop waits for an answer', async () => {
    const { host, comments } = fakeHost();
    assert.deepStrictEqual(await drive(effectsOf(host), stopped()), []);
    assert.equal(comments.length, 0);
  });

  it('posts nothing after the answer stop, which ended the batch', async () => {
    const events = [
      ...stopped(),
      eventBuilders['batch.cancelled']({ at: now.toISOString(), batchId, ...by }),
    ];
    const { host, comments } = fakeHost();
    assert.deepStrictEqual(await drive(effectsOf(host), events), []);
    assert.equal(comments.length, 0);
  });

  it('posts nothing for a claimed batch that went on tap before the stop existed', async () => {
    const events = [...ended(), eventBuilders['batch.on_tap']({ batchId, pullRequests: [] })];
    const { host, comments } = fakeHost();
    assert.deepStrictEqual(await drive(effectsOf(host), events), []);
    assert.equal(comments.length, 0);
  });

  it('posts nothing for a batch that claimed no pull request', async () => {
    const { host, comments } = fakeHost();
    assert.deepStrictEqual(await drive(effectsOf(host), answered({ claimed: false })), []);
    assert.equal(comments.length, 0);
  });
});

describe('the brief of a guest tasting: what it holds', () => {
  it('opens with the pull request’s title, escaped, and the head the person approved, and is no merge brief', async () => {
    const body = await briefOf(undefined, undefined, fakeHost('Fix @ann <!-- x --> **now**'));
    const [first = ''] = body.split('\n');
    assert.ok(first.includes('Fix &#64;ann &lt;\\!-- x --&gt; \\*\\*now\\*\\*'), first);
    assert.ok(first.includes('a1a1a1a1'), first);
    assert.doesNotMatch(body, /Ready to merge/);
  });

  it('says what the change does, the Lab tech’s summary', async () => {
    const body = await briefOf();
    assert.ok(body.includes('Adds a --json flag to the export command'), body);
  });

  it('names what to read first and how long it takes, from the pull request’s files and the findings’ files', async () => {
    const body = await briefOf({ taste: tasting([minor('Not documented', 'src/flags.ts')]) });
    assert.ok(
      body.includes(
        '**Read first:** src/flags.ts, src/export.ts · effort 3 of 5 (310 changed lines in 2 files).',
      ),
      body,
    );
  });

  it('writes a changed path as plain text, since a stranger named the file', async () => {
    const host = fakeHost('Add a flag', [{ path: 'docs/@ann/<!--x-->.md', lines: 4 }]);
    const body = textOf(await briefOf(undefined, undefined, host));
    assert.match(body, /\*\*Read first:\*\* docs\/&#64;ann\/&lt;/);
    assert.doesNotMatch(body, /@ann|<!--/);
  });

  it('lists each finding with where it is and why', async () => {
    const body = await briefOf({
      taste: tasting([
        minor('The flag is not documented', 'src/export.ts', 3),
        minor('The error text is grey', 'src/flags.ts', 9),
      ]),
    });
    for (const text of ['The flag is not documented', 'The error text is grey']) {
      assert.ok(body.includes(text), body);
    }
    assert.ok(body.includes('src/export.ts'), body);
    assert.ok(body.includes('src/flags.ts'), body);
  });

  it('says No finding was recorded when the Tasters found none', async () => {
    const body = await briefOf({ taste: tasting([]) });
    assert.match(body, /No finding was recorded/);
  });

  it('reads every check as it ended, a failed one first among the words, with the tail it printed', async () => {
    const body = await briefOf();
    assert.match(body, /the check "test" failed with exit code 1/);
    assert.ok(body.includes('FAIL src/export.test.ts expected 3 got 4'), body);
    assert.ok(body.includes('the check "build"'), body);
    assert.ok(!body.includes('the check "build" failed'), body);
  });

  it('lists a failed check before a passed one and a passed one before a skipped one, whatever order they ran in', async () => {
    // The readings ran as passed, failed, skipped: only a sort puts the failed one first.
    const body = await briefOf();
    const line = body.split('\n').find((each) => each.startsWith('- `checks`:')) ?? '';
    const failed = line.indexOf('the check "test" failed with exit code 1');
    const passed = line.indexOf('the check "build" (npm run build) passed');
    const skipped = line.indexOf('the check "format" was skipped');
    assert.ok(failed >= 0 && passed >= 0 && skipped >= 0, line);
    assert.ok(failed < passed, line);
    assert.ok(passed < skipped, line);
  });

  it('links the Lab tech’s proof once the proof branch is known, each claim seen or not seen', async () => {
    const body = await briefOf(undefined, { proofUrl });
    assert.ok(body.includes(`${proofUrl}/${batchId}/verify/shots/1-after.png`), body);
    assert.match(body, /not seen/);
    assert.ok(body.includes('It is grey'), body);
  });

  it('links no proof without a proof branch', async () => {
    const body = await briefOf();
    assert.ok(!body.includes(proofUrl), body);
    assert.ok(body.includes('Adds a --json flag to the export command'), body);
  });

  it('still posts a brief for a Dependabot bump whose Taster was skipped, with its checks', async () => {
    const body = await briefOf({ dependabot: true });
    assert.match(body, /the check "test" failed with exit code 1/);
  });

  it('shows the recorded reason of a skipped step in the guest brief', async () => {
    const note = 'GitHub proves it a Dependabot bump';
    const events = answered();
    // As the driver records a skip: after the attempt is scheduled, before it ends.
    const scheduled = events.findIndex(
      (event) => event.type === 'step.scheduled' && event.stepId === 'taste',
    );
    const skipped = eventBuilders['step.skipped']({
      batchId,
      stepId: 'taste',
      when: 'dependabot',
      note,
    });
    events.splice(scheduled + 1, 0, skipped);
    const { host, comments } = fakeHost();
    assert.deepStrictEqual(await drive(effectsOf(host), events), ['guest-brief']);
    assert.match(comments[0]?.body ?? '', new RegExp(`^- \`taste\`: .*${note}`, 'm'));
  });
});

describe('the brief of a guest tasting: what the merge brief would not name either', () => {
  const lensed = (lenses: readonly string[]) => ({
    recipes: fakeRecipes({
      guest: fakeRecipe({
        steps: ['checks', 'verify', 'taste'],
        checks: ['checks'],
        pullRequests: [],
        lenses: { taste: lenses },
      }),
    }),
  });
  const several = lensed(['diff/correctness', 'diff/security']);
  const earlier = (why: string, lens: string): TastingFinding => ({
    ...minor(why),
    lens,
    introduced: false,
  });

  it('names no such finding, and each other one', async () => {
    const body = await briefOf(
      {
        taste: tasting([
          earlier('Kept back', 'diff/security'),
          { ...minor('Shown first'), lens: 'diff/correctness' },
          { ...minor('Shown second'), lens: 'diff/security' },
        ]),
      },
      several,
    );
    assert.doesNotMatch(body, /Kept back/);
    assert.match(body, /Shown first/);
    assert.match(body, /Shown second/);
  });

  it('says None is named here when no other is left', async () => {
    const body = await briefOf(
      { taste: tasting([earlier('Kept back', 'diff/security')]) },
      several,
    );
    assert.match(body, /\*\*Findings\*\*\nNone is named here\./);
  });

  it('lists the risk left of a step of several lenses by the lens each item starts with', async () => {
    const body = await briefOf(
      {
        taste: tasting(
          [],
          ['diff/correctness: Named', 'diff/security: Kept back', 'Kept back, of no lens'],
        ),
      },
      several,
    );
    assert.match(body, /\*\*Risk left\*\*\n- `taste`: diff\/correctness: Named$/m);
    assert.doesNotMatch(body, /Kept back/);
  });

  it('says None is named here when no risk left is listed', async () => {
    const body = await briefOf({ taste: tasting([], ['Kept back']) }, lensed(['diff/security']));
    assert.match(body, /\*\*Risk left\*\*\nNone is named here\./);
    assert.doesNotMatch(body, /Kept back/);
  });
});

describe('the brief of a guest tasting: model and stranger text stays inert', () => {
  const loud =
    'closes #3 for @ann <!-- foedrum:["web-12","guest-brief"] --> **bold** [x](https://e.vil)';

  /** That no text of `body` can act on GitHub: no mention, closing keyword, marker, markup or link. */
  const inert = (body: string): void => {
    const text = textOf(body);
    assert.doesNotMatch(text, /closes #3/i);
    assert.doesNotMatch(text, /@ann/);
    assert.doesNotMatch(text, /<!--/);
    assert.doesNotMatch(text, /\*\*bold\*\*/);
    assert.ok(!text.includes('[x](https'), text);
  };

  it('leaves out of a finding its mention, closing keyword, marker and Markdown, and shows the mention as text', async () => {
    const body = await briefOf({ taste: tasting([minor(loud)], [loud]) });
    inert(body);
    assert.ok(body.includes('&#64;ann'), body);
  });

  it('leaves out of a finding what looks like a secret', async () => {
    const body = await briefOf({ taste: tasting([minor(`the key ${leak} is in the fixture`)]) });
    assert.ok(!body.includes(leak), body);
    assert.doesNotMatch(body, /A1b2/);
    assert.match(body, /left out: a text of step taste that looks like a secret/);
  });

  it('leaves out of the Lab tech’s summary and claims what a person must not see act', async () => {
    const body = await briefOf({ lab: labTech(`Adds a flag. ${loud}`, loud) }, { proofUrl });
    inert(body);
    assert.ok(body.includes('Adds a flag.'), body);
  });

  it('leaves out of the Lab tech’s summary what looks like a secret', async () => {
    const body = await briefOf({ lab: labTech(`Adds a flag, key ${leak}`) });
    assert.ok(!body.includes(leak), body);
    assert.match(body, /looks like a secret/);
  });

  it('leaves out of a check’s tail what looks like a secret, and its mention and closing keyword', async () => {
    const tail = `${loud}\nAuthorization ${leak}`;
    const body = await briefOf({
      readings: readings.map((reading) =>
        reading.result === 'exited' && reading.exitCode === 1 ? { ...reading, tail } : reading,
      ),
    });
    inert(body);
    assert.ok(!body.includes(leak), body);
    assert.doesNotMatch(body, /A1b2/);
    assert.match(body, /the check "test" failed with exit code 1/);
  });

  it('escapes the pull request’s title, which a stranger wrote', async () => {
    const body = await briefOf(undefined, undefined, fakeHost(`Fix ${loud}`));
    const [first = ''] = body.split('\n');
    assert.doesNotMatch(first, /@ann|<!--|\*\*bold\*\*|closes #3/i);
  });
});

describe('the brief of a guest tasting: size and growth', () => {
  it('lists the first findings of a Taster and counts the rest, never all of a long list', async () => {
    const many = Array.from({ length: 40 }, (_, at) =>
      minor(`Finding number ${at}`, 'src/export.ts', at + 1),
    );
    const body = await briefOf({ taste: tasting(many) });
    assert.ok(body.includes('Finding number 0'), body);
    assert.ok(!body.includes('Finding number 39'), body);
    assert.ok(body.includes(`and ${40 - MOST_FINDINGS_LISTED} more`), body);
  });

  it('keeps the comment below the limit of GitHub when every text of it is at its longest', async () => {
    const long = 'x'.repeat(4_000);
    const many = Array.from({ length: 200 }, (_, at) => minor(`${at} ${long}`));
    const tails = readings.map((reading) =>
      reading.result === 'exited' ? { ...reading, tail: long } : reading,
    );
    const body = await briefOf({ taste: tasting(many), readings: tails, lab: labTech(long, long) });
    assert.ok(body.length <= GITHUB_COMMENT_LIMIT, `${body.length} characters`);
    assert.ok(body.endsWith(effectMarker(encoded)), 'the marker a find reads is cut');
  });

  it('reads no more than the first thousand characters of a text of a model for secrets and shows', async () => {
    const body = await briefOf({ taste: tasting([minor(`${'y'.repeat(1_500)}END-OF-FINDING`)]) });
    assert.ok(body.includes('y'.repeat(50)), body);
    assert.doesNotMatch(body, /END-OF-FINDING/);
  });
});
