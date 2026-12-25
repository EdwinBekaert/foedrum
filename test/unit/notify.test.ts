// What waits on the engineer, told through the notify command: the messages, their timing and what
// a failing command leaves behind. A fake runner and a clock the test moves; no process starts.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { kindOfStop } from '../../src/cli/notify.ts';
import type { StuckReason } from '../../src/schemas/events.ts';
import { notifying, ran, recordingRunner, waiting } from '../helpers/notify.ts';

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
    t.passAfter(59);
    assert.deepStrictEqual(t.sent, []);
    t.notifier.add(waiting(2));
    // A minute to the second after the first one.
    t.passAfter(1);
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
    // Tokyo is nine hours ahead of UTC: 13:00Z is 22:00 there, and 22:00Z is 07:00.
    const t = notifying({ zone: 'Asia/Tokyo', quietHours: { from: '22:00', to: '07:00' } });
    // The pass comes in the first minute of the quiet hours.
    t.at('2026-10-17T12:58:59.000Z');
    t.notifier.add(waiting(1));
    t.passAfter(61);
    t.at('2026-10-17T18:00:00.000Z');
    t.notifier.add(waiting(2));
    t.passAfter(61);
    assert.deepStrictEqual(t.sent, []);
    t.passAt('2026-10-17T22:00:00.000Z');
    assert.equal(t.sent.length, 1);
    assert.match(t.sent[0] ?? '', /web#1 waits for you/);
    assert.match(t.sent[0] ?? '', /web#2 waits for you/);
  });

  it('holds back only from the start to the end of quiet hours within one day', () => {
    const t = notifying({ quietHours: { from: '13:00', to: '14:00' } });
    t.notifier.add(waiting(1));
    t.passAfter(61);
    assert.equal(t.sent.length, 1);
    // The pass comes in the first minute of the quiet hours.
    t.at('2026-10-17T12:58:59.000Z');
    t.notifier.add(waiting(2));
    t.passAfter(61);
    assert.equal(t.sent.length, 1);
    t.passAt('2026-10-17T13:30:00.000Z');
    assert.equal(t.sent.length, 1);
    t.passAt('2026-10-17T14:00:00.000Z');
    assert.equal(t.sent.length, 2);
    assert.match(t.sent[1] ?? '', /web#2 waits for you/);
  });

  it('holds nothing back when quiet hours end at the time they start', () => {
    const t = notifying({ quietHours: { from: '12:00', to: '12:00' } });
    t.notifier.add(waiting(1));
    t.passAfter(61);
    assert.equal(t.sent.length, 1);
  });

  it('is settled only once an earlier command ends too, not the last one alone', async () => {
    const ends: (() => void)[] = [];
    const { exec } = recordingRunner(
      () => new Promise((resolve) => ends.push(() => resolve(ran()))),
    );
    const t = notifying({ exec });
    t.notifier.add(waiting(1));
    t.passAfter(61);
    t.notifier.add(waiting(2));
    t.passAfter(61);
    let settled = false;
    const all = t.notifier.settled().then(() => {
      settled = true;
    });
    ends[1]?.();
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(settled, false);
    ends[0]?.();
    await all;
    assert.equal(settled, true);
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
