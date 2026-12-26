// The default recipe pilot-batch (#1981): a spike or research order,
// scoped by one brewer, signed off by a person, tried by another and written up by the engine. This
// holds what the default files show once loaded, and a walk of the recipe on the engine's decide and
// on wireDriver over fakes: no brewer runs and no process starts.

import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { inputsOf } from '../../src/brewers/attempt-inputs.ts';
import { wireDriver } from '../../src/cli/driver-wiring.ts';
import type { ServeShell } from '../../src/cli/serve.ts';
import { settleAttempt } from '../../src/engine/brewer-runner.ts';
import { readBreweryFiles } from '../../src/engine/brewery-files.ts';
import { type Command, type Context, decide } from '../../src/engine/decide.ts';
import { fold } from '../../src/engine/fold.ts';
import type { ChangedFile } from '../../src/engine/learning-changes.ts';
import type { LearningWorktree } from '../../src/engine/learning-pull-requests.ts';
import { loadRecipes } from '../../src/engine/recipe-files.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import type { Event } from '../../src/schemas/events.ts';
import { attemptPlansOf } from '../helpers/docs-plans.ts';
import { eventBuilders, recipeChosenBy } from '../helpers/events.ts';
import { auditsScan } from '../helpers/fake-audits-scan.ts';
import { fakeBranchPush } from '../helpers/fake-branch-push.ts';
import { fakeGitHubApi } from '../helpers/fake-github-api.ts';
import { findingsDoc } from '../helpers/pilot-findings.ts';
import { panelDoc, scaledUp } from '../helpers/pilot-panel.ts';
import { scopeDoc } from '../helpers/pilot-scope.ts';
import { serveFixture, t0 } from '../helpers/serve-fixture.ts';

const root = join(import.meta.dirname, '..', '..');
const docs = join(root, 'docs');

/** The defaults under a Brewery with no files of its own. */
const defaults = () => {
  const loaded = loadRecipes(readBreweryFiles(join(root, 'no-brewery')));
  assert.ok(loaded.valid, loaded.valid ? '' : loaded.problems.join('\n'));
  return loaded;
};

const NAME = 'pilot-batch';

/** The loaded recipe, or a failure that says the file is missing. */
const pilotBatch = () => {
  const loaded = defaults();
  const recipe = loaded.recipes.find(NAME);
  assert.ok(recipe !== undefined, `defaults/recipes/${NAME}.jsonc is missing`);
  return { loaded, recipe };
};

/** The brewer of one of the recipe's steps. */
const stepOf = (id: string) => {
  const { loaded } = pilotBatch();
  return loaded.brewers.find(NAME, id) ?? assert.fail(`step ${id} of ${NAME} is no brewer's`);
};

const brewerSteps = ['formulate', 'trial'] as const;

describe('pilot-batch from defaults/ (#1981)', () => {
  it('is a recipe of type brew that formulates, tries and logs, in that order', () => {
    const { recipe } = pilotBatch();
    assert.equal(recipe.type, 'brew');
    assert.deepEqual(recipe.steps, ['formulate', 'trial', 'panel', 'log']);
    assert.equal(recipe.firstStep, 'formulate');
  });

  it("scopes with the pilot-formulate brewer, tries with pilot-trial, and logs with the engine's writeFindings", () => {
    const { recipe } = pilotBatch();
    const formulate = stepOf('formulate').brewer;
    const trial = stepOf('trial').brewer;
    assert.deepEqual(
      [formulate.name, formulate.output.schema, trial.name, trial.output.schema],
      ['pilot-formulate', 'pilotScope', 'pilot-trial', 'pilotFindings'],
    );
    assert.equal(recipe.action('log'), 'writeFindings');
    assert.equal(defaults().brewers.find(NAME, 'log'), undefined);
  });

  it("reads the order to scope it, and the trial reads formulate's out doc, the approved scope", () => {
    const formulate = stepOf('formulate').brewer.inputs.map(({ from }) => from);
    const trial = stepOf('trial').brewer.inputs.map(({ from }) => from);
    assert.ok(formulate.includes('order'), formulate.join(', '));
    assert.ok(trial.includes('step:formulate'), trial.join(', '));
  });

  for (const id of brewerSteps) {
    it(`runs ${id} on the strong level at moderate effort`, () => {
      const { brewer } = stepOf(id);
      assert.deepEqual([brewer.model, brewer.effort], ['strong', 'moderate']);
    });

    it(`gives ${id}'s brewer Read, Grep, Glob, Task and an edit of its own out doc, and no web`, () => {
      const { tools, output } = stepOf(id).brewer;
      assert.deepEqual(
        [...tools.allow].sort(),
        ['edit(' + output.doc + ')', 'find', 'search', 'read', 'helpers'].sort(),
      );
      assert.deepEqual([...tools.deny].sort(), ['web-fetch', 'web-search']);
    });

    it(`has ${id}'s brewer commit nothing`, () => {
      const { brewer } = stepOf(id);
      assert.notEqual(brewer.produces, 'commits');
      assert.ok(brewer.access === 'read' || !brewer.git.commit, `${id} may commit`);
    });
  }

  it('is offered by the Innkeeper with guidance for a spike or research whose answer is findings', () => {
    const { loaded } = pilotBatch();
    const offered = loaded.brewers.find('mash-in', 'innkeep')?.choices ?? [];
    const guidance = offered.find(({ name }) => name === NAME)?.guidance;
    assert.ok(guidance !== undefined, `${NAME} is not offered with guidance`);
    assert.match(guidance.chooseWhen, /spike|research/i);
    // An order that builds a change goes to a build recipe.
    assert.match(guidance.notWhen, /\b(?:pint|nip|deep-brew)\b/);
    assert.match(guidance.bestUsed, /scope/i);
  });
});

describe('pilot-batch in the docs and the decision record (#1981)', () => {
  const read = (...path: string[]) => readFileSync(join(docs, ...path), 'utf8');

  it('has its row in the default recipes page, which names its file and says it opens no pull request, and lists it with the recipes that carry guidance', () => {
    const text = read('design', 'recipes', 'defaults.md');
    const row = text.split('\n').find((line) => line.startsWith('| Pilot batch |')) ?? '';
    assert.match(row, /defaults\/recipes\/pilot-batch\.jsonc/);
    assert.match(row, /no pull request/i);
    const carries = text.split('\n').find((line) => /each carry guidance/.test(line)) ?? '';
    assert.match(carries, /Pilot batch/);
  });

  it('is named in the glossary row of the pilot batch', () => {
    const row =
      read('glossary.md')
        .split('\n')
        .find((line) => line.startsWith('| Pilot batch |')) ?? '';
    assert.match(row, /pilot-batch/);
  });

  it('has a new ADR 1981d that is titled for this sub-order and names the recipe', () => {
    const name = readdirSync(join(docs, 'adr')).find((file) => file.startsWith('1981d-'));
    assert.ok(name !== undefined, 'no docs/adr/1981d-*.md');
    const text = read('adr', name);
    assert.match(text, /^# 1981d\. \S/m);
    assert.match(text, /pilot-batch/);
  });
});

describe("pilot-batch's panel from defaults/ (#1982)", () => {
  it("runs the panel as a person's session of the panelist brewer, with a first message", () => {
    const { recipe } = pilotBatch();
    assert.equal(recipe.has('panel'), true, 'pilot-batch has no panel step');
    assert.equal(recipe.interactive('panel'), true);
    const found = stepOf('panel');
    assert.equal(found.brewer.name, 'panelist');
    assert.equal(found.brewer.output.schema, 'pilotPanel');
    assert.match(found.interactive?.prompt ?? '', /\S/);
  });

  it('gives the panelist a read-only session with no shell, no web and no commits', () => {
    const { brewer } = stepOf('panel');
    assert.equal(brewer.access, 'read');
    assert.notEqual(brewer.produces, 'commits');
    for (const rule of ['read', 'search', 'find', `edit(${brewer.output.doc})`]) {
      assert.ok(brewer.tools.allow.includes(rule), `${rule} is not allowed`);
    }
    const reaching = brewer.tools.allow.filter((rule) =>
      /^(?:run|powershell|write|web)/.test(rule),
    );
    assert.deepEqual(reaching, []);
    assert.deepEqual([...brewer.tools.deny].sort(), ['web-fetch', 'web-search']);
  });

  it("tells the trial what to do with the panel's answer, which its route input holds", () => {
    assert.ok(stepOf('trial').instructions.includes('{route}'));
  });
});

describe('the panel in the docs and the decision record (#1982)', () => {
  const read = (...path: string[]) => readFileSync(join(docs, ...path), 'utf8');

  it("names the panelist's file in a row of the default brewers' table", () => {
    const rows = read('design', 'recipes', 'defaults.md')
      .split('\n')
      .filter((line) => line.startsWith('|'));
    assert.ok(
      rows.some((row) => row.includes('panelist.md')),
      'no row names panelist.md',
    );
  });

  for (const [page, names] of [
    ['out-doc.md', /pilotPanel/],
    ['interactive-steps.md', /\bpanel\b/i],
    ['recipes.md', /\bpanel\b/i],
  ] as const) {
    it(`describes the panel in ${page}`, () => {
      assert.match(read('design', 'recipes', page), names);
    });
  }

  it('has a new ADR 1982 that is titled for the order and names the panel', () => {
    const name = readdirSync(join(docs, 'adr')).find((file) => file.startsWith('1982-'));
    assert.ok(name !== undefined, 'no docs/adr/1982-*.md');
    const text = read('adr', name);
    assert.match(text, /^# 1982\. \S/m);
    assert.match(text, /\bpanel\b/i);
  });
});

// A walk of the recipe's engine side: its scope waits for a person, approve goes on, the trial
// reads the approved scope, and the batch ends with the log and no pull request.
const context = (): Context => ({
  now: t0,
  reminderMs: 48 * 3_600_000,
  routingMs: 3_600_000,
  recipes: pilotBatch().loaded.recipes,
});
const atNow = t0.toISOString();
const by = { by: 'ann', via: 'comment' } as const;
const BATCH = '13-1';

const scheduled = (stepId: string, attempt = 1) =>
  eventBuilders['step.scheduled']({
    batchId: BATCH,
    stepId,
    attempt,
    deadlineAt: '2026-10-17T12:30:00.000Z',
  });
const started = (stepId: string, attempt = 1, worktree?: string) =>
  eventBuilders['step.started']({
    at: atNow,
    batchId: BATCH,
    stepId,
    attempt,
    ...(worktree === undefined
      ? {}
      : {
          worktree: {
            repo: 'acme/web',
            path: worktree,
            branch: `foedrum/${stepId}`,
            commit: '0a'.repeat(20),
          },
        }),
  });

/** `events` and what the engine records for `command` after them. */
const run = (events: readonly Event[], command: Command): Event[] => {
  const decision = decide(fold([...events]), command, context());
  assert.ok(decision.kind === 'accepted', JSON.stringify(decision));
  return [...events, ...decision.events];
};
const succeeded = (stepId: string, attempt: number, output: unknown): Command => ({
  kind: 'finish',
  batchId: BATCH,
  stepId,
  attempt,
  ending: { kind: 'succeeded', output: output as null },
});

/** The batch, ordered and routed to pilot-batch, with its formulate attempt running in `worktree`. */
const running = (worktree = '/work/scope'): Event[] => {
  pilotBatch();
  return [
    eventBuilders['batch.ordered']({
      batchId: BATCH,
      order: { issue: 13 },
      routeBy: '2026-12-31T00:00:00.000Z',
    }),
    recipeChosenBy.label({ batchId: BATCH, recipe: NAME, reason: 'label' }),
    scheduled('formulate'),
    started('formulate', 1, worktree),
  ];
};

const scope = scopeDoc(
  ['Measure the lookup of route 1', 'about 5k'],
  ['Measure the lookup of route 2', 'about 5k'],
  ['Measure the lookup of route 3', 'about 5k'],
);

describe('a walk of pilot-batch on the engine (#1981)', () => {
  it('leaves the batch Stuck as plan_review once formulate wrote a done scope, offering approve, retry, recipe and cancel', () => {
    const before = running();
    const added = run(before, succeeded('formulate', 1, scope)).slice(before.length);
    assert.deepEqual(
      added.map(({ type }) => type),
      ['step.finished', 'batch.stuck'],
    );
    const stuck = added.at(-1);
    assert.ok(stuck?.type === 'batch.stuck' && stuck.reason.kind === 'plan_review');
    assert.equal(stuck.reason.stepId, 'formulate');
    assert.deepEqual(stuck.options, ['approve', 'retry', 'recipe', 'cancel']);
  });

  it('starts the trial on approve and not the tap: the approval and the trial are scheduled, nothing else', () => {
    const waiting = run(running(), succeeded('formulate', 1, scope));
    const approved = run(waiting, { kind: 'approve', batchId: BATCH, ...by }).slice(waiting.length);
    assert.deepEqual(
      approved.map((event) =>
        event.type === 'step.scheduled' ? `scheduled ${event.stepId}` : event.type,
      ),
      ['batch.approved', 'scheduled trial'],
    );
  });

  it("reads the approved scope in the trial: formulate's out doc where its attempt ran", () => {
    const waiting = run(running('/work/scope'), succeeded('formulate', 1, scope));
    const events = run(waiting, { kind: 'approve', batchId: BATCH, ...by });
    const batch = fold(events).batches.get(BATCH) ?? assert.fail(`no batch ${BATCH}`);
    const { loaded } = pilotBatch();
    const trial = stepOf('trial').brewer;
    const [input, ...rest] = inputsOf({
      inputs: trial.inputs.filter(({ from }) => from === 'step:formulate'),
      batch,
      stepBrewer: (id) => loaded.brewers.find(NAME, id),
      worktree: '/work/trial',
    });
    assert.deepEqual(rest, []);
    assert.equal(input?.source.kind, 'out-doc');
    assert.deepEqual(input?.read, {
      kind: 'file',
      path: join('/work/scope', stepOf('formulate').brewer.output.doc),
      root: '/work/scope',
    });
  });

  it('reads the scope of the second attempt of formulate when the first ended blocked and a retry scoped again', () => {
    const blocked = run(running('/work/first'), {
      kind: 'finish',
      batchId: BATCH,
      stepId: 'formulate',
      attempt: 1,
      ending: { kind: 'blocked', blockerKind: 'environment', summary: 'The registry was down' },
    });
    const retried = run(blocked, { kind: 'retry', batchId: BATCH, ...by });
    const waiting = run(
      [...retried, started('formulate', 2, '/work/second')],
      succeeded('formulate', 2, scope),
    );
    const events = run(waiting, { kind: 'approve', batchId: BATCH, ...by });
    const batch = fold(events).batches.get(BATCH) ?? assert.fail(`no batch ${BATCH}`);
    const { loaded } = pilotBatch();
    const [input] = inputsOf({
      inputs: stepOf('trial').brewer.inputs.filter(({ from }) => from === 'step:formulate'),
      batch,
      stepBrewer: (id) => loaded.brewers.find(NAME, id),
      worktree: '/work/trial',
    });
    assert.equal(input?.read.kind === 'file' ? input.read.root : undefined, '/work/second');
  });
});

/** How the trial's attempt ends after `events` when its out doc has a finding for each of `points`. */
const trialEnding = (events: readonly Event[], ...points: number[]) => {
  const plans = attemptPlansOf(events, defaults().brewers);
  const doc = findingsDoc(points.map((point) => ({ point, text: `The answer to point ${point}` })));
  return settleAttempt(
    {
      exit: { kind: 'exited', code: 0 },
      outDoc: `---\n${JSON.stringify(doc)}\n---\nTried\n`,
      denials: 0,
      deniedTools: [],
      turns: 3,
    },
    plans.limits({ batchId: BATCH, stepId: 'trial', attempt: 1 }),
  );
};

/** `events` after a person approved the scope and the trial's attempt started. */
const trying = (events: readonly Event[]): Event[] => [
  ...run(events, { kind: 'approve', batchId: BATCH, ...by }),
  started('trial'),
];

/** Asserts `ending` is a retryable failure whose reason names point 4. */
const failsOnPointFour = (ending: ReturnType<typeof trialEnding>): void => {
  assert.ok(ending.kind === 'failed', JSON.stringify(ending));
  assert.equal(ending.retryable, true);
  assert.match(ending.reason, /\bpoint\b[^\n]*\b4\b/i);
};

describe('the findings of a trial against the approved scope (#2194)', () => {
  const approved = () => trying(run(running(), succeeded('formulate', 1, scope)));

  it('a pilot finding for a point outside the approved scope fails the attempt, naming the point', () => {
    failsOnPointFour(trialEnding(approved(), 1, 4));
  });

  it('takes a pilot finding for the last point of the approved scope', () => {
    assert.equal(trialEnding(approved(), 3).kind, 'succeeded');
  });

  it('holds a pilot finding to the scope that was approved, not to one scoped before it', () => {
    const longer = scopeDoc(
      ['Measure route 1', 'about 5k'],
      ['Measure route 2', 'about 5k'],
      ['Measure route 3', 'about 5k'],
      ['Measure route 4', 'about 5k'],
    );
    const retried = run(run(running(), succeeded('formulate', 1, longer)), {
      kind: 'retry',
      batchId: BATCH,
      ...by,
    });
    const waiting = run(
      [...retried, started('formulate', 2, '/work/second')],
      succeeded('formulate', 2, scope),
    );
    failsOnPointFour(trialEnding(trying(waiting), 4));
  });

  it('says in the out doc page and a new ADR 2194 that a point outside the approved scope fails', () => {
    const read = (...path: string[]) => readFileSync(join(docs, ...path), 'utf8');
    const page = read('design', 'recipes', 'out-doc.md')
      .split('\n')
      .find((line) => line.includes('`pilotFindings`'));
    assert.match(
      page ?? '',
      /anything else fails the attempt retryably, a point outside the approved scope included\b/,
    );
    assert.match(
      read('adr', '2194b-a-pilot-finding-names-a-point-of-the-approved-scope.md'),
      /^- A finding whose point is not in the approved scope fails the attempt retryably, and the reason names the point\.$/m,
    );
  });
});

const FILE_COMMIT = '6'.repeat(40);
const receipt = { complete: true, turns: 1, edits: 0, toolErrors: [], denied: [] };
const usage = { inputTokens: 100, outputTokens: 8, cacheReadTokens: 2, cacheWriteTokens: 1 };

type Finding = { point: number; text: string };
const found: readonly Finding[] = [
  { point: 1, text: 'FOUND-one the cache saves a third of the time' },
  { point: 2, text: 'FOUND-two the slowest query reads every row' },
  { point: 3, text: 'FOUND-three the index is never read' },
];

describe('a walk of pilot-batch through wireDriver: its log step (#1981)', () => {
  const f = serveFixture();

  /** The batch played to its running log attempt, then driven for eight ticks. */
  const logged = async () => {
    const loaded = defaults();
    const setup = { ...f.setup, recipes: loaded.recipes, brewers: loaded.brewers };
    const store = openSqliteEventStore(':memory:');
    let events = running();
    events = run(events, succeeded('formulate', 1, scope));
    events = run(events, { kind: 'approve', batchId: BATCH, ...by });
    events.push(started('trial'));
    const trialOutput: unknown = findingsDoc(found);
    events = run(events, {
      kind: 'finish',
      batchId: BATCH,
      stepId: 'trial',
      attempt: 1,
      ending: { kind: 'succeeded', output: trialOutput as null },
      usage,
      receipt,
    });
    assert.ok(fold(events).batches.get(BATCH)?.steps.has('panel'), 'no panel follows the trial');
    events.push(started('panel'));
    events = run(events, succeeded('panel', 1, panelDoc({ scaleUp: [scaledUp(1)] })));
    store.replay(events);

    const api = fakeGitHubApi({
      login: 'ann',
      issues: {
        'acme/brewery': [
          { number: 13, labels: [], author: 'ann', title: 'Try a cache', body: 'Try a cache.' },
        ],
      },
    });
    const written: ChangedFile[] = [];
    const worktree: LearningWorktree = {
      open: async (branch) => `/learning/${branch}`,
      write: async (_path, files) => {
        written.push(...files);
      },
      read: async () => undefined,
      commit: async () => FILE_COMMIT,
    };
    const pushes: string[] = [];
    const push = fakeBranchPush({
      remoteTip: async () => undefined,
      secretScan: async (_from, to) => {
        const files = Object.fromEntries(written.map(({ path, text }) => [path, text]));
        return auditsScan(to, '', files);
      },
      push: async (commit, branch) => {
        pushes.push(`${commit} ${branch}`);
        return undefined;
      },
    });
    const learning: Pick<ServeShell, 'learning'> = {
      learning: {
        brewery: () => ({ worktree, push, base: 'main' }),
        repository: () => ({ worktree, push }),
      },
    };
    let minutes = 0;
    const shell = f.shell({
      fetch: api.fetch,
      clock: () => new Date(t0.getTime() + minutes * 60_000),
      openStore: () => store,
      ...learning,
    });
    const { driver } = await wireDriver(
      setup,
      shell,
      { lock: f.lock },
      { takes: () => true, say: () => {}, report: () => {} },
    );
    for (; minutes < 8; minutes++) {
      await driver.tick();
      await driver.applyEffects();
    }
    const batch = driver.state().batches.get(BATCH) ?? assert.fail(`no batch ${BATCH}`);
    const marker = `<!-- foedrum:["${BATCH}","log",1,`;
    const comments = (api.comments.get('acme/brewery#13') ?? [])
      .map(({ body }) => body as string)
      .filter((body) => body.includes(marker));
    return { batch, written, pushes, comments };
  };

  it('ends the batch on tap with no pull request once the log attempt succeeded', async () => {
    const { batch } = await logged();
    const attempt = batch.steps.get('log')?.attempts.get(1);
    assert.equal(
      attempt?.phase === 'finished' ? attempt.outcome.kind : attempt?.phase,
      'succeeded',
    );
    assert.deepEqual(batch.lane, { kind: 'on_tap', pullRequests: [] });
  });

  it("writes a section for each point to one file of the Brewery's pilot branch, and links the file in one comment", async () => {
    const { written, pushes, comments } = await logged();
    assert.deepEqual(pushes, [`${FILE_COMMIT} foedrum/pilot/13`]);
    assert.equal(written.length, 1, JSON.stringify(written.map(({ path }) => path)));
    const { path, text } = written[0] ?? assert.fail('no file was written');
    const sections = text.split(/^## Point /m).slice(1);
    assert.equal(sections.length, found.length, text);
    for (const { point, text: said } of found) {
      const section = sections.find((each) => each.startsWith(`${point}\n`));
      assert.ok(
        section?.includes(said),
        `point ${point} has no section with its finding:\n${text}`,
      );
    }
    assert.equal(comments.length, 1, comments.join('\n---\n'));
    // By the commit, not the branch: a later pilot of the issue moves the branch on.
    assert.match(comments[0] ?? '', /https:\/\/github\.com\/acme\/brewery\/blob\//i);
    assert.ok(
      comments[0]?.includes(`/blob/${FILE_COMMIT}/${path.replace(/^\//, '')}`),
      comments[0],
    );
  });
});
