import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { Because } from '../../src/schemas/lesson.ts';
import { cpuTimeMs, descheduled } from '../helpers/load.ts';

describe('why a rule exists, as a long text (#2194)', () => {
  // A rule file's text is a repository's: a long one must not hold the driver.
  it('refuses a long because that ends in a line break in linear time', () => {
    const because = `${'x'.repeat(100_000)}\n`;
    // In CPU time, which a loaded machine leaves alone.
    const t0 = cpuTimeMs();
    // A loaded machine takes the CPU away for a while.
    descheduled(250);
    const read = Because.safeParse(because);
    const used = cpuTimeMs() - t0;
    assert.ok(used < 500, `used ${Math.round(used)} ms of CPU time`);
    assert.equal(read.success, false);
  });
});
