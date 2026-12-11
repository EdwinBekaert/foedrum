// A brew's look at serve's lock that fails (#1753): the wiring counts serve as running and says so
// once, until a look works again, and the check of a merged tree goes on queuing; it never throws
// into the driver's drive. The driver wiring called on serve's fixture, the work root's `drivers`
// being a file, which no folder can be read from.

import assert from 'node:assert/strict';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { type Opened, wireDriver } from '../../src/cli/driver-wiring.ts';
import { mergedTreeRef } from '../../src/engine/check-slots.ts';
import { fakeLock } from '../helpers/fake-lock.ts';
import { serveFixture } from '../helpers/serve-fixture.ts';

describe("the driver wiring's look at serve's lock (#1753)", () => {
  const f = serveFixture();

  it('counts serve as running, saying so once, while the lock cannot be looked at, and says nothing when it can', async () => {
    const said: string[] = [];
    const opened: Opened = { lock: fakeLock('session-7') };
    const { driver } = await wireDriver(f.setup, f.shell(), opened, {
      takes: () => true,
      say: (line) => said.push(line),
      report: () => {},
    });
    const drivers = join(f.dir.path, 'drivers');
    rmSync(drivers, { recursive: true, force: true });
    writeFileSync(drivers, 'not a folder');
    assert.equal(driver.starts(mergedTreeRef('13-1')), true);
    assert.equal(driver.starts(mergedTreeRef('13-1')), true);
    assert.equal(said.length, 1, said.join('\n'));
    assert.match(
      said[0] ?? '',
      /^could not tell whether serve runs, so a check queues as if it does: /,
    );

    rmSync(drivers);
    mkdirSync(drivers);
    assert.equal(driver.starts(mergedTreeRef('13-1')), false, 'no serve holds the lock');
    assert.equal(said.length, 1, 'a look that works says nothing');

    rmSync(drivers, { recursive: true });
    writeFileSync(drivers, 'not a folder');
    assert.equal(driver.starts(mergedTreeRef('13-1')), true);
    assert.equal(said.length, 2, 'it says it again once a look worked in between');
  });
});
