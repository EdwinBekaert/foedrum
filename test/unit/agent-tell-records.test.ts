// What claude's tell does with records left beside a live one, with an address or a record it
// cannot use and with a line break JSON leaves as it is.

import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it, type TestContext } from 'node:test';
import { claudeAgent } from '../../src/brewers/claude/agent.ts';
import { tellMachine } from '../helpers/tell-machine.ts';
import { makeTempDir } from '../helpers/temp-dir.ts';

const ID = '0f8fad5b-d9cb-469f-a165-708677289501';
const DEAD = '/tmp/cc-socks/1.sock';
const LIVE = '/tmp/cc-socks/2.sock';

const world = (t: TestContext) => {
  const dir = makeTempDir('tell-records');
  t.after(dir.remove);
  return tellMachine(dir.path, (address) =>
    address === DEAD ? Object.assign(new Error('refused'), { code: 'ECONNREFUSED' }) : undefined,
  );
};

const why = async (answer: ReturnType<typeof claudeAgent.tell>): Promise<string> => {
  const given = await answer;
  assert.equal(given.delivered, false, JSON.stringify(given));
  return given.delivered ? '' : given.why;
};

describe("claude's tell: records it cannot use", () => {
  it('goes on to the live record where a dead process left one of the same session', async (t) => {
    const w = world(t);
    w.record(1, ID, DEAD);
    w.record(2, ID, LIVE);
    const answer = await claudeAgent.tell(ID, 'hello', w.machine);
    assert.equal(answer.delivered, true, JSON.stringify(answer));
    assert.deepEqual(
      w.written.map(({ address }) => address),
      [DEAD, LIVE],
    );
  });

  it('sends the message once where a second record of the session would take it too', async (t) => {
    const w = world(t);
    w.record(2, ID, LIVE);
    w.record(3, ID, '/tmp/cc-socks/3.sock');
    const answer = await claudeAgent.tell(ID, 'hello', w.machine);
    assert.equal(answer.delivered, true, JSON.stringify(answer));
    assert.equal(w.written.length, 1);
  });

  it('says why a connection failed by the error’s code', async (t) => {
    const w = world(t);
    w.record(1, ID, DEAD);
    assert.match(await why(claudeAgent.tell(ID, 'hello', w.machine)), /\(ECONNREFUSED\)/);
  });

  it('connects to no relative address', async (t) => {
    const w = world(t);
    w.record(2, ID, 'cc.sock');
    assert.match(await why(claudeAgent.tell(ID, 'hello', w.machine)), /socket/);
    assert.equal(w.written.length, 0);
  });

  it('says that a record cannot be read where none of the session is found', async (t) => {
    const w = world(t);
    assert.doesNotMatch(await why(claudeAgent.tell(ID, 'hello', w.machine)), /cannot be read/);
    mkdirSync(join(w.sessions, '3.json'));
    assert.match(await why(claudeAgent.tell(ID, 'hello', w.machine)), /record cannot be read/);
  });

  it('sends nothing where the key file of the session cannot be read', async (t) => {
    const w = world(t);
    w.record(2, ID, LIVE);
    mkdirSync(join(w.sessions, '2.ab12.key'));
    assert.match(await why(claudeAgent.tell(ID, 'hello', w.machine)), /key file .* cannot be read/);
    assert.equal(w.written.length, 0);
  });

  it('writes no line or paragraph separator as itself', async (t) => {
    const w = world(t);
    w.record(2, ID, LIVE);
    await claudeAgent.tell(ID, 'a\u2028b\u2029c', w.machine);
    const written = w.written[0]?.text ?? '';
    assert.doesNotMatch(written, /[\u2028\u2029]/);
    assert.match(written, /a\\u2028b\\u2029c/);
  });
});
