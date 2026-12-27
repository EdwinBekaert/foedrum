// The plan of the retry of an interactive attempt whose session left an out doc that was refused
// (#1977): it continues that session, and its prompt says the out doc was refused, with the reason
// the attempt before it failed for. Any other resumed retry keeps its words.

import assert from 'node:assert/strict';
import { dirname, join } from 'node:path';
import { describe, it } from 'node:test';
import { createAttemptPlans } from '../../src/brewers/attempt-plans.ts';
import { goOn } from '../../src/brewers/attempt-session.ts';
import { claudeAgent } from '../../src/brewers/claude/agent.ts';
import { interactiveBrewerRunnerWith } from '../../src/brewers/interactive-runner.ts';
import { fold } from '../../src/engine/fold.ts';
import { loadRecipes } from '../../src/engine/recipe-files.ts';
import type { OrderComment } from '../../src/github/order-text.ts';
import type { Event } from '../../src/schemas/events.ts';
import { OutDocFrontmatter } from '../../src/schemas/out-doc.ts';
import { brewerText, recipeText } from '../helpers/brewery-files.ts';
import { eventBuilders, recipeChosenBy } from '../helpers/events.ts';
import { outDoc } from '../helpers/fake-brewer-runner.ts';
import { claudeModels } from '../helpers/models.ts';
import { brewerStep } from '../helpers/recipe-steps.ts';

const nonce = '0123456789abcdef'.repeat(2);
const sessionId = '0f8fad5b-d9cb-469f-a165-70867728950e';
const worktree = join('/work', 'brew-1');
const deadlineAt = '2026-10-17T13:00:00.000Z';
const refusal = 'the out doc brew.md is invalid: Unrecognized key: alternatives at subOrders[0]';

/** A brewer whose step is interactive or not, with the brewer's retryMode. */
const loadedWith = (interactive: boolean, retryMode: 'fresh' | 'resume') => {
  const loaded = loadRecipes({
    recipes: [
      {
        path: 'recipes/pale.jsonc',
        text: recipeText('pale', [
          brewerStep('brew', 'brewmaster', {
            model: 'strong',
            effort: 'larger',
            ...(interactive ? { interactive: true, prompt: 'Talk it over.' } : {}),
          }),
        ]),
      },
    ],
    brewers: [
      {
        path: 'brewers/brewmaster.md',
        text: brewerText('brewmaster', {
          output: { doc: 'brew.md', schema: 'outDoc' },
          tools: { allow: ['read', 'write'] },
          inputs: [{ name: 'order', from: 'order' }],
          retryMode,
        }),
      },
    ],
  });
  assert.ok(loaded.valid, loaded.valid ? '' : loaded.problems.join('\n'));
  return loaded.brewers;
};

const ref = (attempt: number) => ({ batchId: '12-1', stepId: 'brew', attempt });

/** Attempt 1 ran a session in a worktree and ended with `reason`; attempt 2 continues that session. */
const resumedAfter = (reason: string, claude?: { version: string; model: string }): Event[] => [
  eventBuilders['batch.ordered']({
    batchId: '12-1',
    order: { issue: 12 },
    routeBy: deadlineAt,
  }),
  recipeChosenBy.label({ batchId: '12-1', recipe: 'pale', reason: 'label' }),
  eventBuilders['step.scheduled']({ ...ref(1), deadlineAt }),
  eventBuilders['step.started']({
    at: '2026-10-15T12:00:00.000Z',
    ...ref(1),
    session: { id: sessionId, agent: 'claude_sub', worktree },
    worktree: {
      repo: 'acme/api',
      path: worktree,
      branch: 'foedrum/12-1/brew/1',
      commit: 'c'.repeat(40),
    },
  }),
  eventBuilders['step.finished']({
    at: '2026-10-15T12:10:00.000Z',
    ...ref(1),
    outcome: { kind: 'failed', retryable: true, reason },
    ...(claude === undefined ? {} : { program: claude }),
  }),
  eventBuilders['step.scheduled']({ ...ref(2), deadlineAt, retry: true }),
  eventBuilders['step.started']({
    at: '2026-10-15T12:20:00.000Z',
    ...ref(2),
    session: { id: sessionId, agent: 'claude_sub', resumes: sessionId, worktree },
  }),
];

const plansOf = (
  events: readonly Event[],
  interactive: boolean,
  retryMode: 'fresh' | 'resume',
  comments: readonly OrderComment[] = [],
) =>
  createAttemptPlans({
    state: () => fold([...events]),
    brewers: loadedWith(interactive, retryMode),
    models: claudeModels({ standard: 'claude-sonnet-5-5', strong: 'claude-sonnet-5-5' }),
    repoTools: () => [],
    clone: (repo) => join('/clones', repo),
    sandbox: false,
    workRoot: join('/root'),
    env: { base: {}, forced: {} },
    platform: 'linux',
    orderText: async () => 'Add a --json flag.',
    orderComments: async () => comments,
    files: { read: () => ({ kind: 'missing' }), makeFolder: () => {} },
    random: () => Buffer.from(nonce, 'hex'),
  });

const startOf = (attempt: number) => ({
  ref: ref(attempt),
  limits: { outDoc: { file: 'brew.md', schema: OutDocFrontmatter } },
});

/** Each tagged input of `prompt`: its `source` and `name` attributes and its text. */
const inputsIn = (prompt: string) =>
  [
    ...prompt.matchAll(
      new RegExp(
        `^<untrusted-input-${nonce} source="([^"]*)" name="([^"]*)">\\n([\\s\\S]*?)\\n</untrusted-input-${nonce}>$`,
        'gm',
      ),
    ),
  ].map(([, source, name, text]) => ({ source, name, text }));

describe('the plan of the retry of an interactive attempt whose out doc was refused (#1977)', () => {
  for (const retryMode of ['fresh', 'resume'] as const) {
    it(`tells the continued session its out doc was refused, for a brewer whose retryMode is ${retryMode}`, async () => {
      const plans = plansOf(resumedAfter(refusal), true, retryMode);
      const { prompt } = await plans.plan(startOf(2));
      assert.ok(prompt.startsWith(goOn('brew.md', 'refused')), prompt);
    });
  }

  it('has its first message say the out doc was refused, and point at the prompt file that holds the reason', async () => {
    const plan = await plansOf(resumedAfter(refusal), true, 'fresh').plan(startOf(2));
    const file = plan.interactive?.file ?? '';
    const message = plan.interactive?.firstMessage ?? '';
    assert.ok(file.endsWith(join('2.prompt', 'prompt.md')), file);
    assert.ok(message.includes(file), message);
    assert.match(message, /refused/);
    assert.doesNotMatch(message, /[\r\n]/);
  });

  it("opens the prompt's folder to the continued session, so it can read the file its first message names", async () => {
    const plan = await plansOf(resumedAfter(refusal), true, 'fresh').plan(startOf(2));
    assert.deepEqual(plan.permissions.additionalDirectories, [
      dirname(plan.interactive?.file ?? ''),
    ]);
  });

  it('tells a retry the reason the attempt before it failed, quoting a refusal as it was recorded: regression test', async () => {
    const { prompt } = await plansOf(resumedAfter(refusal), true, 'fresh').plan(startOf(2));
    const retry = inputsIn(prompt).find(({ name }) => name === 'retry');
    assert.equal(retry?.text, `The attempt before this one, brew#1, failed: ${refusal}`);
  });

  it('continues the recorded session, as a resumed attempt does: regression test', async () => {
    const plan = await plansOf(resumedAfter(refusal), true, 'fresh').plan(startOf(2));
    assert.deepEqual(plan.call.session, { kind: 'resume', id: sessionId });
    assert.equal(plan.cwd, worktree);
  });

  it('reads no input again, and tells only the retry its reason: regression test', async () => {
    const { prompt } = await plansOf(resumedAfter(refusal), true, 'fresh').plan(startOf(2));
    assert.deepEqual(
      inputsIn(prompt).map(({ name }) => name),
      ['retry'],
    );
  });

  it('tells the continued session only the comments made since the session its refused attempt ran', async () => {
    const comment = (id: number, text: string): OrderComment => ({
      repo: 'acme/brewery',
      issue: 12,
      id,
      by: 'ada',
      association: 'OWNER',
      at: '2026-10-15T11:00:00.000Z',
      text,
    });
    const before = comment(501, 'Only the CLI.');
    const since = comment(502, 'And status.');
    const planned = resumedAfter(refusal);
    const first = plansOf(
      planned.filter((event) => !('attempt' in event) || event.attempt === 1).slice(0, -1),
      true,
      'fresh',
      [before],
    );
    const session = interactiveBrewerRunnerWith({
      claude: '/bin/claude',
      agent: claudeAgent,
      plan: (attempt) => first.plan(attempt),
      headless: () => assert.fail('an interactive step runs no headless attempt'),
      foreground: async () => 0,
      terminalEnv: {},
      platform: 'linux',
      files: {
        writeSettings: () => {},
        writeSystemPrompt: () => {},
        writePrompt: () => {},
        readOutDoc: () => ({ kind: 'text', text: outDoc({ status: 'finished', summary: 'Done' }) }),
        clearOutDoc: () => {},
        restoreOutDoc: () => {},
      },
      commits: () => assert.fail('the step needs no commit'),
      scan: () => assert.fail('a refused out doc is not scanned'),
      touches: () => assert.fail('a refused out doc names no paths'),
      now: () => new Date('2026-10-15T12:10:00.000Z'),
      say: () => {},
    });
    const end = await session.start(startOf(1)).ended;
    assert.match(end.ending.kind === 'failed' ? end.ending.reason : '', /^the out doc brew\.md is/);
    // The attempt's step.finished as the engine records it: with the marks its end carries.
    const events = planned.map((event) =>
      event.type === 'step.finished' && end.commentsHeard !== undefined
        ? { ...event, commentsHeard: [...end.commentsHeard] }
        : event,
    );
    const { prompt } = await plansOf(events, true, 'fresh', [before, since]).plan(startOf(2));
    assert.deepEqual(
      inputsIn(prompt)
        .filter(({ name }) => name === 'order')
        .map(({ text }) => text),
      ['And status.'],
    );
  });

  it('keeps the words of a retry for a step that is not interactive, whose brewer resumes after a refusal: regression test', async () => {
    const claude = { version: '2.1.301', model: 'claude-sonnet-5-5' };
    const events = resumedAfter(refusal, claude);
    const { prompt } = await plansOf(events, false, 'resume').plan(startOf(2));
    assert.ok(prompt.startsWith(goOn('brew.md', 'retry')), prompt);
  });

  it('keeps the words of a retry for a session that no refusal ended: regression test', async () => {
    const events = resumedAfter('the brewer process exited with code 3');
    const { prompt } = await plansOf(events, true, 'fresh').plan(startOf(2));
    assert.ok(prompt.startsWith(goOn('brew.md', 'retry')), prompt);
  });
});
