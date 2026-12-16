// The Lab tech's proof, linked (ADR 1879): the status comment's line of the step names the proof
// folder and how many claims were not seen, and the merge brief lists each claim as seen or not seen
// with its files, filtered as every model text is. Rendered from plain batches and the command log:
// nothing reaches GitHub.

import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { type CommandLog, createCommandLog } from '../../src/engine/command-log.ts';
import type { Ending } from '../../src/engine/decide.ts';
import { effectKey } from '../../src/engine/effect-key.ts';
import type { EventStore } from '../../src/engine/event-store.ts';
import type { Attempt, Batch, Step } from '../../src/engine/fold.ts';
import { type MergeBriefHost, mergeBriefEffects } from '../../src/engine/merge-brief-post.ts';
import { pullRequestKey, pushKey } from '../../src/engine/pull-request.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import { renderStatus } from '../../src/engine/status-comment.ts';
import { eventBuilders } from '../helpers/events.ts';
import { fakeRecipe, fakeRecipes } from '../helpers/fake-recipes.ts';

const proofUrl = 'https://github.example/acme/brewery/blob/foedrum/proof';
const stateBranchUrl = 'https://github.example/acme/brewery/blob/foedrum/state';
// Built at run time, so no scanner takes this file for one that holds a token.
const token = ['ghp', 'A1b2'.repeat(9)].join('_');

/** What a succeeded step's output may hold: JSON. */
type Output = Extract<Ending, { kind: 'succeeded' }>['output'];

const claims: Output[] = [
  {
    claim: 'Saving shows a spinner',
    verdict: 'seen',
    before: 'shots/1-before.png',
    after: 'shots/1-after.png',
  },
  { claim: 'The error text is red', verdict: 'not-seen', note: 'It is grey' },
  { claim: 'The page needs no reload', verdict: 'seen', after: 'shots/3-after.png' },
];
const labTechOutput = (more: Record<string, Output> = {}): Record<string, Output> => ({
  status: 'done',
  summary: 'Walked it through on the base and the head',
  assumptions: [],
  mode: 'browser',
  claims,
  video: { file: 'walkthrough.webm', seconds: 42 },
  ...more,
});

describe('the status comment’s line of a Lab tech’s step (ADR 1879)', () => {
  const at = '2026-10-18T09:00:00.000Z';
  const done = (output: Output): Attempt => ({
    phase: 'finished',
    finishedAt: at,
    startedAt: at,
    attempt: 1,
    deadlineAt: at,
    outcome: { kind: 'succeeded', output },
  });
  const failedAttempt: Attempt = {
    phase: 'finished',
    finishedAt: at,
    startedAt: at,
    attempt: 1,
    deadlineAt: at,
    outcome: {
      kind: 'failed',
      retryable: false,
      reason: 'the brewer could not start: agent-browser was not found on PATH',
    },
  };
  const batchOf = (attempt: Attempt): Batch => {
    const step: Step = { id: 'verify', attempts: new Map([[1, attempt]]), inputs: [] };
    return {
      id: '7-1',
      issue: 7,
      recipe: { name: 'amber', reason: 'label', source: 'label' },
      lane: { kind: 'brewing' },
      steps: new Map([['verify', step]]),
      rewinds: [],
    };
  };
  const render = (batch: Batch, proof?: string): string =>
    renderStatus(
      batch,
      ['verify'],
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      [],
      stateBranchUrl,
      undefined,
      undefined,
      [],
      undefined,
      undefined,
      [],
      undefined,
      [],
      proof,
    );
  const lineOf = (text: string): string =>
    text.split('\n').find((line) => line.startsWith('- ') && line.includes('`verify`')) ?? '';

  it('links the batch’s proof folder and counts the claims and those not seen', () => {
    const line = lineOf(render(batchOf(done(labTechOutput())), proofUrl));
    assert.ok(line.startsWith('- ✅ `verify`: done, its report: '), line);
    assert.ok(line.includes(`<${proofUrl}/7-1/verify>`), line);
    assert.match(line, /proof: \[3 claims, 1 not seen\]/);
  });

  it('says no claim was not seen when every one was seen', () => {
    const allSeen = labTechOutput({ claims: claims.filter((_, at) => at !== 1) });
    const line = lineOf(render(batchOf(done(allSeen)), proofUrl));
    assert.ok(line.includes(`<${proofUrl}/7-1/verify>`), line);
    assert.match(line, /proof: \[2 claims/);
    assert.doesNotMatch(line, /not seen/);
  });

  it('is as it was without a proof branch address, and for a step that is no Lab tech’s', () => {
    const linked = `- ✅ \`verify\`: done, its report: [verify-1.md](<${stateBranchUrl}/batches/7-1/verify-1.md?plain=1>)`;
    assert.equal(lineOf(render(batchOf(done(labTechOutput())))), linked);
    const plain = { status: 'done', summary: 'Done', assumptions: [] };
    assert.equal(lineOf(render(batchOf(done(plain)), proofUrl)), linked);
  });

  it('links no proof for an attempt that failed, as when agent-browser is missing', () => {
    const line = lineOf(render(batchOf(failedAttempt), proofUrl));
    assert.ok(line.startsWith('- ❌ `verify`: attempt 1 failed: '), line);
    assert.doesNotMatch(line, /proof/);
  });

  it('never shows a claim’s words: the brief lists them', () => {
    const line = lineOf(render(batchOf(done(labTechOutput())), proofUrl));
    assert.match(line, /proof: /);
    assert.doesNotMatch(line, /spinner|error text|reload/);
  });
});

describe('the merge brief’s proof (ADR 1879)', () => {
  const url = 'https://github.com/acme/web/pull/12';
  const now = new Date('2026-10-26T09:00:00.000Z');
  const head = 'a'.repeat(40);
  const recipes = fakeRecipes({
    amber: fakeRecipe({
      steps: ['implement', 'verify', 'open'],
      actions: { open: 'openPullRequest' },
      pullRequests: [],
    }),
  });
  const saying = (output: Output): Ending => ({ kind: 'succeeded', output });

  let store: EventStore;
  let log: CommandLog;
  beforeEach(() => {
    store = openSqliteEventStore(':memory:');
    log = createCommandLog({ store, recipes });
  });
  afterEach(() => store.close());

  const accept = (command: Parameters<CommandLog['issue']>[0]): void => {
    const decision = log.issue(command, now);
    assert.equal(decision.kind, 'accepted', JSON.stringify(decision));
  };
  const run = (stepId: string, ending: Ending): void => {
    const attempts = log.state().batches.get('web-7')?.steps.get(stepId)?.attempts;
    const attempt = Math.max(...(attempts?.keys() ?? []));
    const ref = { batchId: 'web-7', stepId, attempt };
    accept({
      kind: 'record',
      event: eventBuilders['step.started']({ at: '2026-10-15T12:00:00.000Z', ...ref }),
    });
    accept({ kind: 'finish', ...ref, ending });
  };
  /** The brief of a batch whose verify step ended with `verified`, built with `proof` as its option. */
  const briefOf = async (verified: Ending, proof: string | undefined): Promise<string> => {
    accept({ kind: 'order', batchId: 'web-7', order: { issue: 7 } });
    accept({ kind: 'route', batchId: 'web-7', recipe: 'amber', reason: 'label', source: 'label' });
    run('implement', saying({ status: 'done', summary: 'Done', assumptions: [] }));
    run('verify', verified);
    const attempt = 1;
    accept({
      kind: 'record',
      event: eventBuilders['step.started']({
        at: '2026-10-15T12:00:00.000Z',
        batchId: 'web-7',
        stepId: 'open',
        attempt,
      }),
    });
    const pushed = { branch: 'foedrum/web-7/acme.web', commit: head, from: 'start' };
    accept({
      kind: 'record',
      event: eventBuilders['effect.applied']({
        key: effectKey.encode(pushKey('web-7', 1)),
        result: pushed,
      }),
    });
    accept({
      kind: 'record',
      event: eventBuilders['effect.applied']({
        key: effectKey.encode(pullRequestKey('web-7')),
        result: url,
      }),
    });
    accept({
      kind: 'finish',
      batchId: 'web-7',
      stepId: 'open',
      attempt,
      ending: saying({ status: 'done', summary: 'Opened', assumptions: [] }),
    });
    accept({
      kind: 'record',
      event: eventBuilders['pull_request.checks_finished']({
        batchId: 'web-7',
        pullRequest: url,
        head,
        checks: [{ name: 'ci/build', kind: 'check_run', conclusion: 'success' }],
      }),
    });
    const bodies: string[] = [];
    const host: MergeBriefHost = {
      find: async () => undefined,
      create: async (_repo, _number, body) => bodies.push(body),
      title: async () => 'Add a spinner',
      hidden: async () => 'gone',
      hide: async () => 'gone',
    };
    const effects = mergeBriefEffects({
      host,
      recipes,
      redProof: () => undefined,
      ...(proof === undefined ? {} : { proofUrl: proof }),
    });
    for (const key of effects.due(log.state(), 'web-7')) {
      await effects.target.apply(effectKey.encode(key));
    }
    const [body] = bodies;
    assert.ok(body, 'a brief was posted');
    return body;
  };
  const link = (file: string): string => `<${proofUrl}/web-7/verify/${file}>`;

  it('lists each claim as seen or not seen, with the links to its screenshots and the video', async () => {
    const body = await briefOf(saying(labTechOutput()), proofUrl);
    assert.match(body, /\*\*Proof/);
    const lines = body.split('\n');
    const seen = lines.find(
      (line) => line.startsWith('- seen: ') && line.includes('Saving shows a spinner'),
    );
    assert.ok(seen?.includes(link('shots/1-before.png')), seen);
    assert.ok(seen?.includes(link('shots/1-after.png')), seen);
    const notSeen = lines.find((line) => line.startsWith('- not seen: '));
    assert.ok(notSeen?.includes('The error text is red'), notSeen);
    assert.ok(body.includes(link('walkthrough.webm')));
  });

  it('says in one line that only people with access to the Brewery see the files', async () => {
    const body = await briefOf(saying(labTechOutput()), proofUrl);
    const access = body
      .split('\n')
      .filter((line) => /only people with access to the Brewery/i.test(line));
    assert.equal(access.length, 1);
  });

  it('leaves out a claim or a note that looks like a secret, and never quotes it', async () => {
    const leaky = labTechOutput({
      claims: [
        { claim: `The header holds ${token}`, verdict: 'seen', after: 'shots/1-after.png' },
        { claim: 'The error text is red', verdict: 'not-seen', note: `It is ${token}` },
      ],
    });
    const body = await briefOf(saying(leaky), proofUrl);
    assert.doesNotMatch(body, /ghp|A1b2/);
    assert.match(body, /\[left out: a text of step verify that looks like a secret\]/);
  });

  it('shows no markup of a claim: a tag is escaped as any model text is', async () => {
    const tagged = labTechOutput({
      claims: [{ claim: 'Shows <img src=x onerror=alert(1)>', verdict: 'seen', after: 'a.png' }],
    });
    const body = await briefOf(saying(tagged), proofUrl);
    assert.doesNotMatch(body, /<img/);
    assert.match(body, /&lt;img/);
  });

  it('has no proof section for a batch whose Lab tech step reported nothing', async () => {
    const body = await briefOf(
      saying({ status: 'done', summary: 'Done', assumptions: [] }),
      proofUrl,
    );
    assert.doesNotMatch(body, /\*\*Proof/);
    assert.doesNotMatch(body, /with access to the Brewery/);
  });
});
