// The environment cliFromCheckout reads when its caller gives none, as the `foedrum` entry does.

import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import { cliFromCheckout } from '../../src/cli/cli-main.ts';
import { removeTree } from '../../src/platform/remove.ts';
import { makeTempDir, type TempDir } from '../helpers/temp-dir.ts';

describe('cliFromCheckout with no environment given', () => {
  const before = process.env.FOEDRUM_SURFACE;
  let checkout: TempDir | undefined;
  afterEach(() => {
    if (before === undefined) delete process.env.FOEDRUM_SURFACE;
    else process.env.FOEDRUM_SURFACE = before;
    if (checkout !== undefined) removeTree(checkout.path);
  });

  it("reads FOEDRUM_SURFACE from the process's environment", async () => {
    checkout = makeTempDir('cli-process-env');
    process.env.FOEDRUM_SURFACE = 'nobody';
    const result = await cliFromCheckout(['status'], checkout.path);
    assert.equal(result.exitCode, 1);
    assert.match(result.stderr, /^foedrum: FOEDRUM_SURFACE [^\n]+\n$/);
  });
});
