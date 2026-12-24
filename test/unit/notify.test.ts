// What waits on the engineer, told through the notify command: the messages, their timing and what
// a failing command leaves behind. A fake runner and a clock the test moves; no process starts.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  createNotifier,
  kindOfStop,
  type NotifierOptions,
  type Waiting,
} from '../../src/cli/notify.ts';
import type { ExecProcess, ExecResult } from '../../src/platform/processes.ts';
import type { StuckReason } from '../../src/schemas/events.ts';

const ran = (exitCode: number): ExecResult => ({ exitCode, stdout: '', stderr: '', output: '' });

/** A thing that waits, about issue `n` of the repository `web`. */
const waiting = (n: number, fields: Partial<Waiting> = {}): Waiting => ({
  key: `key-${n}`,
  kind: 'stop',
  name: `web#${n}`,
  url: `https://github.com/acme/web/issues/${n}`,
  ...fields,
});

/** A notifier over a runner that records each message and ends as `exitCode` says. */
const notifying = (options: Partial<NotifierOptions> = {}, exitCode = 0) => {
  let now = Date.parse('2026-10-17T12:00:00.000Z');
  const sent: string[] = [];
  const lines: string[] = [];
  const exec: ExecProcess = async (_file, _args, { stdin }) => {
    sent.push(stdin ?? '');
    return ran(exitCode);
  };
  const notifier = createNotifier({
    command: 'send',
    cwd: '/work/brewery',
    exec,
    clock: () => new Date(now),
    zone: 'UTC',
    say: (line) => lines.push(line),
    ...options,
  });
  return {
    notifier,
    sent,
    lines,
    /** Moves the clock to `instant` and passes. */
    passAt: (instant: string): void => {
      now = Date.parse(instant);
      notifier.pass();
    },
    /** Moves the clock on by `seconds` and passes. */
    passAfter: (seconds: number): void => {
      now += seconds * 1000;
      notifier.pass();
    },
    at: (instant: string): void => {
      now = Date.parse(instant);
    },
  };
};

describe('the notify messages (#1062)', () => {
  it('says for each thing what waits and where', () => {
    const t = notifying();
    t.notifier.add(waiting(1, { kind: 'question' }));
    t.notifier.add(waiting(2, { kind: 'plan' }));
    t.notifier.add(waiting(3, { kind: 'stop' }));
    t.notifier.add(waiting(4, { kind: 'merge', url: 'https://github.com/acme/web/pull/9' }));
    t.passAfter(61);
    assert.equal(t.sent.length, 1);
    const [message = ''] = t.sent;
    assert.match(message, /web#1 waits for you: [^\n]*question/);
    assert.match(message, /web#2 waits for you: [^\n]*plan/);
    assert.match(message, /web#3 waits for you: \S/);
    assert.match(message, /web#4 waits for you: [^\n]*merge/);
    for (const url of ['issues/1', 'issues/2', 'issues/3', 'pull/9']) {
      assert.ok(message.includes(`https://github.com/acme/web/${url}`), message);
    }
  });

  it('several stops within a minute give one message', () => {
    const t = notifying();
    t.notifier.add(waiting(1));
    t.passAfter(30);
    assert.deepStrictEqual(t.sent, []);
    t.notifier.add(waiting(2));
    t.passAfter(31);
    assert.equal(t.sent.length, 1);
    assert.match(t.sent[0] ?? '', /web#1 waits for you/);
    assert.match(t.sent[0] ?? '', /web#2 waits for you/);
  });

  it('gives what comes after a message went a message of its own', () => {
    const t = notifying();
    t.notifier.add(waiting(1));
    t.passAfter(61);
    t.notifier.add(waiting(2));
    t.passAfter(61);
    assert.equal(t.sent.length, 2);
    assert.match(t.sent[1] ?? '', /web#2 waits for you/);
    assert.doesNotMatch(t.sent[1] ?? '', /web#1\b/);
  });

  it('tells one thing once, also when it is seen again, before its message and after', () => {
    const t = notifying();
    t.notifier.add(waiting(1));
    t.notifier.add(waiting(1));
    t.passAfter(61);
    t.notifier.add(waiting(1));
    t.passAfter(61);
    assert.equal(t.sent.length, 1);
    assert.equal(t.sent[0]?.match(/web#1 waits for you/g)?.length, 1);
  });

  it('a kind handed over sends nothing', () => {
    const t = notifying({ handedOver: ['question'] });
    t.notifier.add(waiting(1, { kind: 'question' }));
    t.passAfter(61);
    assert.deepStrictEqual(t.sent, []);
    t.notifier.add(waiting(2, { kind: 'merge' }));
    t.passAfter(61);
    assert.equal(t.sent.length, 1);
    assert.match(t.sent[0] ?? '', /web#2 waits for you/);
    assert.doesNotMatch(t.sent[0] ?? '', /web#1\b/);
  });

  it('a question the Barkeeper leaves to the engineer is told', () => {
    const t = notifying({ handedOver: ['question'] });
    t.notifier.add(waiting(1, { kind: 'question', leftToEngineer: true }));
    t.passAfter(61);
    assert.equal(t.sent.length, 1);
    assert.match(t.sent[0] ?? '', /web#1 waits for you: [^\n]*question/);
  });

  it('what comes in quiet hours is told afterwards', () => {
    // Tokyo is nine hours ahead of UTC: 14:00Z is 23:00 there, and 22:01Z is 07:01.
    const t = notifying({ zone: 'Asia/Tokyo', quietHours: { from: '22:00', to: '07:00' } });
    t.at('2026-10-17T14:00:00.000Z');
    t.notifier.add(waiting(1));
    t.passAfter(61);
    t.at('2026-10-17T18:00:00.000Z');
    t.notifier.add(waiting(2));
    t.passAfter(61);
    assert.deepStrictEqual(t.sent, []);
    t.passAt('2026-10-17T22:01:00.000Z');
    assert.equal(t.sent.length, 1);
    assert.match(t.sent[0] ?? '', /web#1 waits for you/);
    assert.match(t.sent[0] ?? '', /web#2 waits for you/);
  });

  it('holds back only from the start to the end of quiet hours within one day', () => {
    const t = notifying({ quietHours: { from: '13:00', to: '14:00' } });
    t.notifier.add(waiting(1));
    t.passAfter(61);
    assert.equal(t.sent.length, 1);
    t.at('2026-10-17T13:30:00.000Z');
    t.notifier.add(waiting(2));
    t.passAfter(61);
    assert.equal(t.sent.length, 1);
    t.passAt('2026-10-17T14:01:00.000Z');
    assert.equal(t.sent.length, 2);
    assert.match(t.sent[1] ?? '', /web#2 waits for you/);
  });

  it("names a command that fails in serve's output, and sends the next message all the same", async () => {
    const t = notifying({}, 3);
    t.notifier.add(waiting(1));
    t.passAfter(61);
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(t.lines.length, 1, t.lines.join('\n'));
    assert.match(t.lines[0] ?? '', /notify/i);
    assert.match(t.lines[0] ?? '', /\b3\b/);
    t.notifier.add(waiting(2));
    t.passAfter(61);
    assert.equal(t.sent.length, 2);
  });
});

describe('the kind of a Stuck batch (#1062)', () => {
  it('is a question, a plan to approve or a stop, as a hand-over names them', () => {
    const kind = (reason: StuckReason) => kindOfStop(reason);
    assert.equal(
      kind({
        kind: 'needs_input',
        stepId: 'brew',
        questions: [
          { q: 'Which?', options: ['a', 'b'], recommended: 'a', whyBlocking: 'Both fit' },
        ],
      }),
      'question',
    );
    assert.equal(kind({ kind: 'plan_review', stepId: 'plan', attempt: 1 }), 'plan');
    assert.equal(
      kind({ kind: 'blocked', stepId: 'brew', blockerKind: 'environment', summary: 'No disk' }),
      'stop',
    );
  });
});
