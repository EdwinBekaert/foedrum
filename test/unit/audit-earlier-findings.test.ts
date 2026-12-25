// A later audit gets the findings of the earlier audits with their dispositions, as a later
// Taster does (#2157): the prompts of the default recipe split-batch's audit step, planned from
// the log, on a fake git and fake files. No process starts.

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { createAttemptPlans } from '../../src/brewers/attempt-plans.ts';
import { MAX_EARLIER_FINDINGS_BYTES } from '../../src/brewers/attempt-rounds.ts';
import { FOEDRUM_DEFAULTS, readBreweryFiles } from '../../src/engine/brewery-files.ts';
import { type Context, decide } from '../../src/engine/decide.ts';
import { fold } from '../../src/engine/fold.ts';
import { loadRecipes } from '../../src/engine/recipe-files.ts';
import {
  type Event,
  MOST_RECORDED_FINDINGS,
  type ScheduleRoute,
} from '../../src/schemas/events.ts';
import type { Disposition, KeptFinding } from '../../src/schemas/out-doc.ts';
import { answerFindings } from '../helpers/answer-findings.ts';
import { brewerText, recipeText, writerFile } from '../helpers/brewery-files.ts';
import { eventBuilders, recipeChosenBy } from '../helpers/events.ts';
import { fakeRecipe, fakeRecipes, hour } from '../helpers/fake-recipes.ts';
import { claudeModels } from '../helpers/models.ts';
import { brewerStep } from '../helpers/recipe-steps.ts';
import { stored } from '../helpers/stored-finding.ts';

const AT = '2026-10-15T12:00:00.000Z';
const DEADLINE = '2026-10-25T13:00:00.000Z';
const SESSION = ['0f8fad5b', 'd9cb', '469f', 'a165', '70867728950e'].join('-');
const COMMIT = 'c'.repeat(40);
const FILE = 'defaults/brewers/cellarman.md';

const finding = (line: number, why: string): KeptFinding => ({
  file: FILE,
  line,
  severity: 'major',
  why,
  introduced: true,
});
const stale = finding(12, 'The line names a record this batch cannot add');
const emphasis = finding(30, 'The rule is written in capitals');
const older = finding(44, 'The two files state another limit');
const tool = finding(58, 'The command takes no such flag');

const fixed: Disposition = { file: FILE, line: 12, disposition: 'fixed' };
const dismissed: Disposition = {
  file: FILE,
  line: 30,
  disposition: 'dismissed',
  why: 'The capitals are a name',
};
const preExisting: Disposition = {
  file: FILE,
  line: 44,
  disposition: 'pre-existing',
  why: 'The limit was there before the change',
};

const ref = (stepId: string, attempt: number) => ({ batchId: 'b1', stepId, attempt });

/** `stepId`#`attempt` scheduled, by `route` when one sent it, and started in its worktree. */
const started = (stepId: string, attempt: number, route?: ScheduleRoute): Event[] => [
  eventBuilders['step.scheduled']({
    ...ref(stepId, attempt),
    deadlineAt: DEADLINE,
    ...(route === undefined ? {} : { route }),
  }),
  eventBuilders['step.started']({
    at: AT,
    ...ref(stepId, attempt),
    session: { id: SESSION, agent: 'claude_sub', worktree: join('/work', `${stepId}-${attempt}`) },
    worktree: {
      repo: 'acme/api',
      path: join('/work', `${stepId}-${attempt}`),
      branch: `foedrum/b1/${stepId}-${attempt}`,
      commit: COMMIT,
    },
  }),
];

const succeeded = (stepId: string, attempt: number, more: object = {}): Event =>
  eventBuilders['step.finished']({
    at: AT,
    ...ref(stepId, attempt),
    outcome: {
      kind: 'succeeded',
      output: { status: 'done', summary: 'Done', assumptions: [], ...more },
    },
  });

/** An audit blocked by `findings`, as its end records them, with `more` it did not record. */
const blocked = (
  attempt: number,
  findings: readonly KeptFinding[],
  more = 0,
  stepId = 'audit',
): Event =>
  eventBuilders['step.finished']({
    at: AT,
    ...ref(stepId, attempt),
    outcome: {
      kind: 'failed',
      retryable: false,
      reason: 'blocked (findings): the audit asks for changes',
    },
    findings: { kept: findings.map(stored), more },
  });

/** A whole attempt that succeeded, its out doc with `more`. */
const done = (stepId: string, attempt: number, more: object = {}, route?: ScheduleRoute) => [
  ...started(stepId, attempt, route),
  succeeded(stepId, attempt, more),
];

const fromAudit: ScheduleRoute = { from: 'audit', why: 'findings' };

const ordered = (recipe: string): Event[] => [
  eventBuilders['batch.ordered']({ batchId: 'b1', order: { issue: 100 }, routeBy: DEADLINE }),
  recipeChosenBy.label({ batchId: 'b1', recipe, reason: 'label' }),
];

/** split-batch up to the first audit, started. */
const FIRST_AUDIT: Event[] = [
  ...ordered('split-batch'),
  ...done('write', 1),
  ...done('measure', 1),
  ...started('audit', 1),
];

/** The first audit blocked by `findings`, and the write round it sent back done with `dispositions`. */
const answered = (
  findings: readonly KeptFinding[],
  dispositions: readonly Disposition[],
  more = 0,
): Event[] => [
  ...FIRST_AUDIT,
  blocked(1, findings, more),
  ...done('write', 2, { dispositions }, fromAudit),
  ...done('measure', 2),
];

const defaults = () => readBreweryFiles(join(FOEDRUM_DEFAULTS, 'no-such-brewery'));

/** The prompt of attempt `attempt` of `stepId` after `events`, with the brewers of `files`. */
const promptOf = async (
  events: readonly Event[],
  attempt: number,
  stepId = 'audit',
  files = defaults(),
): Promise<string> => {
  const loaded = loadRecipes(files);
  assert.ok(loaded.valid, loaded.valid ? '' : loaded.problems.join('\n'));
  const plans = createAttemptPlans({
    state: () => fold(events),
    brewers: loaded.brewers,
    models: claudeModels({
      standard: 'claude-sonnet-5-5',
      strong: 'claude-opus-5-5',
      light: 'claude-haiku-5-5',
    }),
    repoTools: () => [],
    clone: (repo) => join('/clones', repo),
    sandbox: false,
    workRoot: join('/root'),
    env: { base: { PATH: '/usr/bin' }, forced: {} },
    platform: 'linux',
    orderText: async () => 'Make the lens better.',
    orderComments: async () => [],
    git: async (_cwd, args) => ({
      code: 0,
      stdout: args.includes('log') ? 'f00dfee Name it\n' : 'diff --git a/x b/x\n',
      stderr: '',
    }),
    files: {
      read: () => ({
        kind: 'text',
        text: '---\n{"status":"done","summary":"Done","assumptions":[]}\n---\n',
      }),
      makeFolder: () => {},
    },
    random: () => Buffer.alloc(32, 7),
  });
  const target = ref(stepId, attempt);
  const { prompt } = await plans.plan({ ref: target, limits: plans.limits(target) });
  return String(prompt);
};

/** The text of the input `earlierFindings` of `prompt`. */
const earlierOf = (prompt: string): string => {
  const found = /<(untrusted-input-\w+) source="[^"]*" name="earlierFindings">\n([\s\S]*?)\n<\/\1>/
    .exec(prompt)
    ?.at(2);
  assert.ok(found !== undefined, 'the prompt has no input named earlierFindings');
  return found;
};

/** The lines of `prompt` outside its inputs. */
const engineLines = (prompt: string): string[] =>
  prompt.replace(/<(untrusted-input-\w+) [^>]*>\n[\s\S]*?\n<\/\1>/g, '').split('\n');

/**
 * The first audit's prompt, and the lines outside its inputs that a second audit's prompt has and
 * the first's has not.
 */
const introduction = async (): Promise<{ first: string; added: string }> => {
  const first = await promptOf(FIRST_AUDIT, 1);
  const before = new Set(engineLines(first));
  const second = await promptOf([...answered([emphasis], [dismissed]), ...started('audit', 2)], 2);
  const added = engineLines(second)
    .filter((line) => !before.has(line))
    .join('\n');
  return { first, added };
};

const ROUND_ONE_DISMISSED = [
  'Round audit#1:',
  `- major in ${FILE}:30: The rule is written in capitals`,
  '  dismissed: The capitals are a name',
].join('\n');

describe('a later audit gets the earlier findings with their dispositions (#2157)', () => {
  it('gives a second audit the findings of the first with their dispositions', async () => {
    const prompt = await promptOf(
      [
        ...answered([stale, emphasis, older, tool], [preExisting, dismissed, fixed]),
        ...started('audit', 2),
      ],
      2,
    );
    assert.ok(
      prompt.includes(
        `source="the earlier rounds' findings of step audit, with what was done with them" name="earlierFindings">`,
      ),
      prompt,
    );
    assert.equal(
      earlierOf(prompt),
      [
        'Round audit#1:',
        `- major in ${FILE}:12: The line names a record this batch cannot add`,
        '  fixed',
        `- major in ${FILE}:30: The rule is written in capitals`,
        '  dismissed: The capitals are a name',
        `- major in ${FILE}:44: The two files state another limit`,
        '  pre-existing: The limit was there before the change',
        `- major in ${FILE}:58: The command takes no such flag`,
        '  open',
      ].join('\n'),
    );
  });

  it("still shows the audit's dismissal after a later write round that answered the Taster", async () => {
    // The Taster's finding is at the place of the audit's, and the round that answered it fixed it.
    const tasted = {
      ...finding(30, 'The new rule contradicts the order'),
      confidence: 0.9,
    };
    const prompt = await promptOf(
      [
        ...answered([emphasis], [dismissed]),
        ...done('audit', 2),
        ...done('taste', 1, { verdict: 'changes', findings: [tasted] }),
        ...done(
          'write',
          3,
          { dispositions: [{ file: FILE, line: 30, disposition: 'fixed' }] },
          { from: 'taste', why: 'findings' },
        ),
        ...done('measure', 3),
        ...started('audit', 3),
      ],
      3,
    );
    const text = earlierOf(prompt);
    assert.ok(text.startsWith(ROUND_ONE_DISMISSED), text);
    assert.doesNotMatch(text, /contradicts the order/);
  });

  it("still shows the audit's dismissal after a later write round that answered the measuring step", async () => {
    const prompt = await promptOf(
      [
        ...FIRST_AUDIT,
        blocked(1, [emphasis]),
        ...done('write', 2, { dispositions: [dismissed] }, fromAudit),
        ...started('measure', 2),
        eventBuilders['step.finished']({
          at: AT,
          ...ref('measure', 2),
          outcome: { kind: 'failed', retryable: false, reason: 'a case is still missed' },
        }),
        ...done(
          'write',
          3,
          { dispositions: [{ file: FILE, line: 30, disposition: 'fixed' }] },
          { from: 'measure', why: 'failed' },
        ),
        ...done('measure', 3),
        ...started('audit', 2),
      ],
      2,
    );
    assert.equal(earlierOf(prompt), ROUND_ONE_DISMISSED);
  });

  it('gives a first audit no earlier findings', async () => {
    const prompt = await promptOf(FIRST_AUDIT, 1);
    assert.match(prompt, /name="order"/);
    assert.doesNotMatch(prompt, /name="earlierFindings"/);
    assert.doesNotMatch(prompt, /## The earlier rounds' findings/);
  });

  it('gives a third audit every earlier round, a finding a person ignored marked as ignored', async () => {
    const context: Context = {
      now: new Date(AT),
      reminderMs: 48 * hour,
      routingMs: hour,
      recipes: fakeRecipes({
        'split-batch': fakeRecipe({
          steps: ['write', 'audit', 'taste'],
          routes: { audit: { findings: 'write' } },
          maxRounds: 1,
          pullRequests: [],
        }),
      }),
    };
    const open = [stale, emphasis];
    const stuck: Event[] = [
      ...ordered('split-batch'),
      ...done('write', 1),
      ...started('audit', 1),
      blocked(1, open),
      ...done('write', 2, {}, fromAudit),
      ...started('audit', 2),
      blocked(2, open),
      eventBuilders['batch.stuck']({
        at: AT,
        batchId: 'b1',
        reason: {
          kind: 'blocked',
          stepId: 'audit',
          blockerKind: 'findings',
          summary: 'the audit asks for changes',
          roundsOut: { rounds: 1, open: open.map(stored), more: 0 },
        },
        options: ['answer', 'retry', 'skip', 'recipe', 'rewind', 'cancel'],
        remindAt: DEADLINE,
      }),
    ];
    const decision = decide(fold(stuck), answerFindings([1], [2]), context);
    assert.ok(decision.kind === 'accepted', JSON.stringify(decision));
    const events: Event[] = [
      ...stuck,
      ...decision.events,
      // The decision scheduled the fix round; it starts in its worktree and ends.
      ...started('write', 3).slice(1),
      succeeded('write', 3),
      ...started('audit', 3),
    ];
    const text = earlierOf(await promptOf(events, 3));
    assert.match(text, /^Round audit#1:$/m);
    assert.match(text, /^Round audit#2:$/m);
    assert.equal(
      text.match(/The rule is written in capitals\n {2}ignored by octocat/g)?.length,
      2,
      text,
    );
  });

  it("introduces a later audit's earlier findings as audits', not as tastings'", async () => {
    const { added } = await introduction();
    assert.match(added, /\{earlierFindings\}/);
    assert.match(added, /\baudit/i);
    assert.doesNotMatch(added, /\btast(er|ing)/i);
  });

  it('tells a later audit what each disposition under an earlier finding means', async () => {
    const { first, added } = await introduction();
    const meaning =
      /fixed, dismissed as not a defect, pre-existing \(there before the change\),[^;]*\bnoted\b[^;]*; a finding a person ignored says so/;
    assert.match(added, meaning);
    assert.doesNotMatch(first, meaning);
  });

  it('tells a later audit to keep no settled or ignored finding again', async () => {
    const { first, added } = await introduction();
    const rule =
      /Never keep a fixed, dismissed or pre-existing finding again as it was, nor one a person ignored/;
    assert.match(added, rule);
    assert.doesNotMatch(first, rule);
  });

  it('tells a later audit to keep a failed fix or a wrong dismissal once, as a new finding', async () => {
    const { first, added } = await introduction();
    const rule =
      /When a fix did not fix a finding, or you hold a dismissal wrong, keep it once as a new finding that names the old one and says why/;
    assert.match(added, rule);
    assert.doesNotMatch(first, rule);
  });

  it("tells a later audit to check the evidence a dismissal's why names", async () => {
    const { first, added } = await introduction();
    const rule =
      /Check the evidence a dismissed or pre-existing finding's why names\b.*as held wrong, and keep it once the same way/;
    assert.match(added, rule);
    assert.doesNotMatch(first, rule);
  });

  it('tells a later audit its earlier findings are in the order the audits ran', async () => {
    const { first, added } = await introduction();
    const order = /the findings of the earlier audits of this step, in the order they ran/;
    assert.match(added, order);
    assert.doesNotMatch(first, order);
  });

  it('tells a later audit to judge an open finding again', async () => {
    const { first, added } = await introduction();
    const rule = /Judge an open finding again, as you judge the rest of the text/;
    assert.match(added, rule);
    assert.doesNotMatch(first, rule);
  });

  it("holds a later audit's earlier findings to the limit of a Taster's", async () => {
    const many = Array.from({ length: MOST_RECORDED_FINDINGS }, (_, at) =>
      finding(at + 1, 'x'.repeat(1000)),
    );
    const text = earlierOf(await promptOf([...answered(many, []), ...started('audit', 2)], 2));
    assert.ok(text.startsWith('Round audit#1:\n'), text.slice(0, 200));
    assert.ok(Buffer.byteLength(text, 'utf8') <= MAX_EARLIER_FINDINGS_BYTES);
    assert.match(
      text,
      /\[cut: the rest is past the earlier findings input's limit of 65536 bytes\]$/,
    );
  });

  it('says how many more findings of an earlier audit were not recorded', async () => {
    const text = earlierOf(
      await promptOf([...answered([emphasis], [dismissed], 4), ...started('audit', 2)], 2),
    );
    assert.equal(text, `${ROUND_ONE_DISMISSED}\n4 more findings were not recorded.`);
  });

  it("gives them to a later round of a Brewery's own brewer that writes the audit out doc", async () => {
    const files = {
      ...defaults(),
      recipes: [
        {
          path: 'recipes/amber.jsonc',
          text: recipeText(
            'amber',
            [
              brewerStep('write', 'cellarman'),
              brewerStep('check-text', 'proofreader', {
                onBlocked: { findings: { goto: 'write', maxRounds: 1 } },
              }),
              { action: 'openPullRequest' },
            ],
            { testFirst: false },
          ),
        },
      ],
      brewers: [
        writerFile('cellarman'),
        {
          path: 'brewers/proofreader.md',
          text: brewerText('proofreader', { output: { doc: 'audit.md', schema: 'audit' } }),
        },
      ],
    };
    const prompt = await promptOf(
      [
        ...ordered('amber'),
        ...done('write', 1),
        ...started('check-text', 1),
        blocked(1, [emphasis], 0, 'check-text'),
        ...done('write', 2, { dispositions: [dismissed] }, { from: 'check-text', why: 'findings' }),
        ...started('check-text', 2),
      ],
      2,
      'check-text',
      files,
    );
    assert.equal(earlierOf(prompt), ROUND_ONE_DISMISSED.replace('audit#1', 'check-text#1'));
  });

  it("gives an audit none of the findings held by a step whose id starts with the audit's", async () => {
    const prompt = await promptOf(
      [
        ...ordered('split-batch'),
        ...done('write', 1),
        ...done('measure', 1),
        ...started('audit-wording', 1),
        eventBuilders['step.finished']({
          at: AT,
          ...ref('audit-wording', 1),
          outcome: {
            kind: 'succeeded',
            output: {
              status: 'done',
              summary: 'Done',
              assumptions: [],
              verdict: 'approve',
              findings: [
                {
                  file: FILE,
                  line: 44,
                  severity: 'major',
                  why: 'The two files state another limit',
                  introduced: true,
                  confidence: 0.9,
                },
              ],
            },
          },
          findings: { kept: [stored(older)], more: 0, held: true },
        }),
        ...started('audit', 1),
      ],
      1,
    );
    assert.doesNotMatch(prompt, /name="earlierFindings"/);
  });
});
