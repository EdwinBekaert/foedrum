// The driver wiring gives the openPullRequest action its evaluation (ADR 1896): a batch whose
// change holds text a model reads and code stops before its pull request with the two questions,
// through the shell's push, and nothing is pushed. A fake GitHub and fake worktrees; no process starts.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { type Opened, wireDriver } from '../../src/cli/driver-wiring.ts';
import { fakeBranchPush } from '../helpers/fake-branch-push.ts';
import { serveFixture } from '../helpers/serve-fixture.ts';
import { CORRECTNESS } from '../helpers/text-comparison.ts';

const CODE = 'src/engine/route.ts';

describe('wireDriver with a batch whose change holds text a model reads and code', () => {
  const f = serveFixture();

  it('stops the batch before its pull request, asking what to do with the text', async () => {
    const opened: Opened = { lock: f.lock };
    const shell = f.shell({
      push: () =>
        fakeBranchPush({
          touchedFiles: async () => [CORRECTNESS, CODE],
          push: async () => assert.fail('nothing is pushed before the answer'),
        }),
    });
    const wired = await wireDriver(f.setup, shell, opened, {
      takes: () => true,
      say: () => {},
      report: () => {},
    });
    const lane = () => wired.driver.state().batches.get('12-1')?.lane;
    for (let tick = 0; tick < 10 && lane()?.kind !== 'stuck'; tick++) {
      await wired.driver.tick();
      await wired.driver.applyEffects();
    }
    const stuck = lane();
    assert.ok(stuck?.kind === 'stuck', JSON.stringify(stuck));
    assert.ok(stuck.reason.kind === 'needs_input', JSON.stringify(stuck.reason));
    const [first] = stuck.reason.questions;
    assert.ok(first?.q.includes(CORRECTNESS) && !first.q.includes(CODE), first?.q);
  });
});
