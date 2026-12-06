import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { asked, commonDirOf } from '../../src/workspace/clone-git.ts';
import type { Git } from '../../src/workspace/git.ts';

/** An ask that holds every call until its signal aborts or `release` answers them. */
const heldAsk = () => {
  const signals: (AbortSignal | undefined)[] = [];
  let release: (answer: string) => void = () => undefined;
  const held = new Promise<string>((resolve) => {
    release = resolve;
  });
  const ask = (signal?: AbortSignal): Promise<string> => {
    signals.push(signal);
    return new Promise<string>((resolve, reject) => {
      signal?.addEventListener('abort', () => reject(signal.reason), { once: true });
      held.then(resolve);
    });
  };
  return { ask, signals, release };
};

describe('asked: calls that overlap', () => {
  it("gives a call that joined the ask its answer when the first caller's abort ended the ask", async () => {
    const first = new AbortController();
    const second = new AbortController();
    const signals: (AbortSignal | undefined)[] = [];
    const answer = asked((signal) => {
      signals.push(signal);
      if (signal === first.signal) {
        return new Promise<string>((_, reject) => {
          signal.addEventListener('abort', () => reject(signal.reason), { once: true });
        });
      }
      return Promise.resolve('/clone/.git');
    });
    const a = answer(first.signal);
    const b = answer(second.signal);
    const failed = assert.rejects(a, { message: 'first stopped' });
    first.abort(new Error('first stopped'));
    await failed;
    assert.equal(await b, '/clone/.git');
    assert.deepEqual(signals, [first.signal, second.signal]);
  });

  it('lets a call stop waiting on its own signal while the ask goes on for the other', async () => {
    const { ask, signals, release } = heldAsk();
    const starter = new AbortController();
    const joiner = new AbortController();
    const answer = asked(ask);
    const a = answer(starter.signal);
    const b = answer(joiner.signal);
    const stopped = assert.rejects(b, { message: 'joiner stopped' });
    joiner.abort(new Error('joiner stopped'));
    await stopped;
    release('/clone/.git');
    assert.equal(await a, '/clone/.git');
    assert.deepEqual(signals, [starter.signal]);
  });

  it('gives each caller its own abort when both abort, with no second ask', async () => {
    const { ask, signals } = heldAsk();
    const first = new AbortController();
    const second = new AbortController();
    const answer = asked(ask);
    const a = assert.rejects(answer(first.signal), { message: 'first stopped' });
    const b = assert.rejects(answer(second.signal), { message: 'second stopped' });
    first.abort(new Error('first stopped'));
    second.abort(new Error('second stopped'));
    await Promise.all([a, b]);
    assert.equal(signals.length, 1);
  });

  it('does not ask for a call whose signal has aborted already', async () => {
    const { ask, signals } = heldAsk();
    const stopped = new AbortController();
    stopped.abort(new Error('already stopped'));
    await assert.rejects(asked(ask)(stopped.signal), { message: 'already stopped' });
    assert.deepEqual(signals, []);
  });

  it('keeps the answer for a call with no signal and a call with one that does not abort', async () => {
    let asks = 0;
    const answer = asked(() => Promise.resolve(`answer ${++asks}`));
    assert.equal(await answer(), 'answer 1');
    assert.equal(await answer(new AbortController().signal), 'answer 1');
    assert.equal(asks, 1);
  });
});

describe('commonDirOf', () => {
  const git =
    (stdout: string, calls: string[][] = []): Git =>
    async (_cwd, args) => {
      calls.push([...args]);
      return { code: 0, stdout, stderr: '' };
    };

  it("names the clone's directory without the line break git ends it with", async () => {
    const calls: string[][] = [];
    assert.equal(await commonDirOf(git('/clone/.git\n', calls), '/clone')(), '/clone/.git');
    assert.deepEqual(calls, [['rev-parse', '--path-format=absolute', '--git-common-dir']]);
  });

  it('throws when git names no directory, and asks again on the next call', async () => {
    const calls: string[][] = [];
    const common = commonDirOf(git(' \n', calls), '/clone');
    await assert.rejects(common(), /did not name the git directory of \/clone/);
    await assert.rejects(common(), /did not name the git directory of \/clone/);
    assert.equal(calls.length, 2);
  });
});
