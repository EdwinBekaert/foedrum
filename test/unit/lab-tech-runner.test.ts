// A Lab tech's step on a machine without agent-browser (ADR 1879): it stops at once with one line
// that names the install, and starts no brewer; every other attempt, and a machine that has the
// tool, run as they did. Played on the fake brewer runner: no process starts.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { diagnose } from '../../src/cli/doctor.ts';
import type { AttemptStart } from '../../src/engine/brewer-runner.ts';
import { withAgentBrowser } from '../../src/engine/proof.ts';
import { defaultLimits } from '../helpers/brewing.ts';
import { linux } from '../helpers/doctor-facts.ts';
import { behave, fakeBrewerRunner } from '../helpers/fake-brewer-runner.ts';

const attempt = (stepId: string, n = 1): AttemptStart => ({
  ref: { batchId: 'web-7', stepId, attempt: n },
  limits: defaultLimits,
});
const labTechOnly = ({ ref }: AttemptStart): boolean => ref.stepId === 'verify';
const found = (name: string): string | undefined =>
  name === 'agent-browser' ? '/usr/local/bin/agent-browser' : undefined;
const missing = (): string | undefined => undefined;

/** What doctor tells a person to do about a missing agent-browser. */
const doctorsInstall = (): string => {
  const problem = diagnose(linux({ 'agent-browser': undefined })).problems.find(({ what }) =>
    what.includes('agent-browser'),
  );
  assert.ok(problem !== undefined, 'doctor says nothing of a missing agent-browser');
  return problem.fix;
};

describe('a Lab tech’s step without agent-browser (ADR 1879)', () => {
  it('ends at once, failed for good, with one line that names the install doctor gives', {
    timeout: 10_000,
  }, async () => {
    const inner = fakeBrewerRunner({ verify: [behave.succeed()] });
    const runner = withAgentBrowser(inner, { needs: labTechOnly, resolve: missing });
    const { ended } = runner.start(attempt('verify'));
    const { ending } = await ended;
    assert.equal(ending.kind, 'failed');
    assert.ok(ending.kind === 'failed' && ending.retryable === false, JSON.stringify(ending));
    const reason = ending.kind === 'failed' ? ending.reason : '';
    assert.match(reason, /agent-browser/);
    assert.doesNotMatch(reason, /\n/);
    assert.ok(reason.includes(doctorsInstall()), `${reason} does not hold: ${doctorsInstall()}`);
  });

  it('starts no brewer, and has no attempt to report progress on or to stop', async () => {
    const inner = fakeBrewerRunner({ verify: [behave.succeed()] });
    const runner = withAgentBrowser(inner, { needs: labTechOnly, resolve: missing });
    const running = runner.start(attempt('verify'));
    await running.ended;
    assert.deepEqual(inner.started, []);
    assert.equal(runner.progress(attempt('verify').ref), undefined);
    running.stop();
  });

  it('asks for agent-browser by its name', async () => {
    const asked: string[] = [];
    const inner = fakeBrewerRunner({ verify: [behave.succeed()] });
    const resolve = (name: string) => {
      asked.push(name);
      return undefined;
    };
    await withAgentBrowser(inner, { needs: labTechOnly, resolve }).start(attempt('verify')).ended;
    assert.deepEqual(asked, ['agent-browser']);
  });

  it('is asked again at every start: installing the tool lets the next attempt run', async () => {
    const inner = fakeBrewerRunner({ verify: [behave.succeed()] });
    let installed = false;
    const runner = withAgentBrowser(inner, {
      needs: labTechOnly,
      resolve: (name) => (installed ? found(name) : undefined),
    });
    assert.equal((await runner.start(attempt('verify', 1)).ended).ending.kind, 'failed');
    installed = true;
    assert.equal((await runner.start(attempt('verify', 2)).ended).ending.kind, 'succeeded');
    assert.equal(inner.started.length, 1);
  });
});

describe('the other attempts, and a machine with agent-browser (ADR 1879)', () => {
  it('runs a Lab tech’s attempt on the inner runner when agent-browser is on PATH', async () => {
    const inner = fakeBrewerRunner({ verify: [behave.succeed()] });
    const runner = withAgentBrowser(inner, { needs: labTechOnly, resolve: found });
    const { ending } = await runner.start(attempt('verify')).ended;
    assert.equal(ending.kind, 'succeeded');
    assert.deepEqual(
      inner.started.map(({ ref }) => ref.stepId),
      ['verify'],
    );
  });

  it('runs an attempt of any other brewer without agent-browser, as before', async () => {
    const inner = fakeBrewerRunner({ implement: [behave.succeed()] });
    const runner = withAgentBrowser(inner, { needs: labTechOnly, resolve: missing });
    const { ending } = await runner.start(attempt('implement')).ended;
    assert.equal(ending.kind, 'succeeded');
    assert.equal(inner.started.length, 1);
  });

  it('reports the progress of an attempt the inner runner runs', async () => {
    const progress = { lastProgressAt: new Date(0), turnsWithoutProgress: 0 };
    const inner = fakeBrewerRunner({ implement: [behave.hang(progress)] });
    const runner = withAgentBrowser(inner, { needs: labTechOnly, resolve: missing });
    const running = runner.start(attempt('implement'));
    assert.deepEqual(runner.progress(attempt('implement').ref), progress);
    running.stop();
    await running.ended;
    assert.equal(inner.stopped.length, 1);
  });

  it('asks `needs` of each attempt it is given', () => {
    const seen: string[] = [];
    const inner = fakeBrewerRunner({ one: [behave.succeed()], two: [behave.succeed()] });
    const runner = withAgentBrowser(inner, {
      needs: ({ ref }) => {
        seen.push(ref.stepId);
        return false;
      },
      resolve: missing,
    });
    runner.start(attempt('one'));
    runner.start(attempt('two'));
    assert.deepEqual(seen, ['one', 'two']);
  });
});
