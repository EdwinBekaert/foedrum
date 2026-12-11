// Which scheduled checks a driver says it starts (#1753): the check of a merged tree only for serve,
// which runs it, and any other attempt only for a batch it holds a lease of. The driver wiring
// called on serve's fixture, with the lock of the owner each test names.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { type Opened, wireDriver } from '../../src/cli/driver-wiring.ts';
import { mergedTreeRef } from '../../src/engine/check-slots.ts';
import { fakeLock } from '../helpers/fake-lock.ts';
import { serveFixture } from '../helpers/serve-fixture.ts';

describe('the driver says which scheduled checks it starts (#1753)', () => {
  const f = serveFixture();

  const driverOf = async (owner: string) => {
    const opened: Opened = { lock: fakeLock(owner) };
    const { driver } = await wireDriver(f.setup, f.shell(), opened, {
      takes: () => true,
      say: () => {},
      report: () => {},
    });
    return driver;
  };
  const green = { batchId: '12-1', stepId: 'green', attempt: 1 };

  it('starts the check of a merged tree when it is serve', async () => {
    const driver = await driverOf('cellar');
    assert.equal(driver.starts(mergedTreeRef('13-1')), true);
  });

  it('starts no check of a merged tree when it is a brew of a session', async () => {
    const driver = await driverOf('session-7');
    assert.equal(driver.starts(mergedTreeRef('13-1')), false);
  });

  it('starts the check of a batch no driver holds for neither serve nor a brew: regression test', async () => {
    assert.equal((await driverOf('cellar')).starts(green), false);
    assert.equal((await driverOf('session-7')).starts(green), false);
  });
});
