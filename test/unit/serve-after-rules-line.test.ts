// What `foedrum serve` says at its start of a repository's afterRules on native Windows (ADR 1190f):
// it runs where its setup runs, without an OS sandbox there.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { runServe } from '../../src/cli/serve.ts';
import type { ServeSetup } from '../../src/cli/serve-config.ts';
import { serveFixture } from '../helpers/serve-fixture.ts';

describe('runServe: the afterRules of a repository', () => {
  const f = serveFixture();
  const outside =
    "foedrum serve: acme/web's afterRules runs outside an OS sandbox on native Windows, after the accepted learnings are written to its clone: it can run code of the repository's, with network and home-folder access (ADR 1190f)";

  /** The fixture's setup with `afterRules` on its repository. */
  const withAfterRules = (): ServeSetup => {
    const [web] = f.setup.repositories;
    assert.ok(web !== undefined, 'the setup holds no repository');
    const afterRules = { command: 'npm run rules:write', timeout: '5m' };
    return { ...f.setup, repositories: [{ ...web, afterRules }] };
  };

  it("says at its start, once, that a repository's afterRules runs outside an OS sandbox on native Windows", async () => {
    assert.equal(await runServe({ ...withAfterRules(), unsandboxedChecks: true }, f.shell()), 0);
    assert.equal(f.lines.filter((line) => line === outside).length, 1, f.lines.join('\n'));
  });

  it('says nothing of it where afterRules runs in the sandbox, or where no repository has one', async () => {
    assert.equal(await runServe(withAfterRules(), f.shell()), 0);
    assert.ok(!f.lines.includes(outside), 'in a sandbox it says nothing of it');
    f.lines.length = 0;
    assert.equal(await runServe({ ...f.setup, unsandboxedChecks: true }, f.shell()), 0);
    assert.ok(!f.lines.includes(outside), 'with no afterRules it says nothing of it');
  });
});
