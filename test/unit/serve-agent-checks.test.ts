// What `foedrum serve`'s start says of the agent in use, on a fake machine and with no Cellar: the
// run after the start is a fake that returns at once.

import assert from 'node:assert/strict';
import { after, describe, it } from 'node:test';
import {
  AUTH,
  agentBrewery,
  type BreweryParts,
  machine,
  OPUS_LIMIT,
  serveStart,
} from '../helpers/agent-checks.ts';

const dirs: { remove: () => void }[] = [];
after(() => {
  for (const dir of dirs) dir.remove();
});
const breweryOf = (parts: BreweryParts = {}): string => {
  const dir = agentBrewery(parts);
  dirs.push(dir);
  return dir.path;
};

const unchecked = (lines: readonly string[]): string[] =>
  lines.filter((line) => /login\b.*could not be checked/i.test(line));

const at = '2026-12-08T10:15:00.000Z';

describe('serve’s start and the login of the agent', () => {
  it("starts after a login check past its deadline, and says at the start that this agent's login could not be checked", async () => {
    const brewery = breweryOf();
    const { started, refusals, lines } = await serveStart(brewery, machine(AUTH.pastDeadline).exec);
    assert.equal(started, true, refusals.join('\n'));
    assert.match(unchecked(lines).join('\n'), /claude_sub/);
    assert.deepEqual(unchecked((await serveStart(brewery, machine().exec)).lines), []);
  });

  it('starts after an auth status that cannot start or exits neither 0 nor 1, and says the same', async () => {
    const brewery = breweryOf();
    for (const auth of [AUTH.cannotStart, AUTH.otherExit]) {
      const { started, refusals, lines } = await serveStart(brewery, machine(auth).exec);
      assert.equal(started, true, refusals.join('\n'));
      assert.match(unchecked(lines).join('\n'), /claude_sub/);
    }
  });

  it("runs serve's login check in the brewers' base environment, without an exported key", async () => {
    const before = process.env.ANTHROPIC_API_KEY;
    process.env.ANTHROPIC_API_KEY = 'a key of this process';
    const asked = machine();
    try {
      await serveStart(breweryOf(), asked.exec);
    } finally {
      if (before === undefined) delete process.env.ANTHROPIC_API_KEY;
      else process.env.ANTHROPIC_API_KEY = before;
    }
    assert.ok(asked.logins().length > 0);
    for (const { options } of asked.logins()) {
      assert.notEqual(options.env, undefined);
      assert.equal(options.env?.ANTHROPIC_API_KEY, undefined);
    }
  });
});

describe('serve’s start and what Foedrum remembers of the agent', () => {
  it('reports an agent that ran out of tokens, with when and the reset, and starts all the same', async () => {
    const brewery = breweryOf({ runs: [{ at, outOfTokens: OPUS_LIMIT }] });
    const { started, refusals, lines } = await serveStart(brewery, machine().exec);
    assert.equal(started, true, refusals.join('\n'));
    const said = lines.filter((line) => line.includes('Mon 12:00am')).join('\n');
    assert.match(said, /2026-12-08[T ]10:15/);
    assert.match(said, /\bstrong\b/);
  });

  it('reports an agent whose key was refused, with when, and starts all the same', async () => {
    const brewery = breweryOf({ runs: [{ at, refusedKey: true }] });
    const { started, refusals, lines } = await serveStart(brewery, machine().exec);
    assert.equal(started, true, refusals.join('\n'));
    const said = lines.filter((line) => line.includes('2026-12-08') && /\bkey\b/i.test(line));
    assert.match(said.join('\n'), /2026-12-08[T ]10:15/);
    assert.match(said.join('\n'), /refused/i);
  });
});
