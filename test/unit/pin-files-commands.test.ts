// A command on a batch reads the repository's own files at the commit the batch recorded before it
// decides, and a refusal says why when they could not be read. Through runCli on a store in memory
// with a fake `pinFiles`: no git runs.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { runCli } from '../../src/cli/run.ts';
import { BARKEEPER, REASON } from '../helpers/barkeeper.ts';
import {
  issuesConfig,
  onTap,
  refused,
  sendBackRecipes,
  succeeds,
} from '../helpers/barkeeper-issues.ts';
import { storeCliContext } from '../helpers/cli-context.ts';

const NOTE = 'Call the flag --as-json, as the order says.';
const UNREAD = 'the files of acme/api at 1234567 cannot be read: no such commit';

/** `foedrum send-back api#12` where `pinFiles` answers `why`; the batches it was asked to pin. */
const sendBack = async (recipes = sendBackRecipes(), why?: string) => {
  const pinned: string[] = [];
  const result = await runCli(
    ['send-back', 'api#12', NOTE, '--reason', REASON],
    storeCliContext(onTap(), recipes, {
      surface: BARKEEPER,
      config: () => issuesConfig,
      pinFiles: async (_state, batchId) => {
        pinned.push(batchId);
        return why;
      },
    }),
  );
  return { result, pinned };
};

describe("foedrum send-back over a batch's own repository files", () => {
  it("reads the files at the batch's recorded commit before it decides", async () => {
    const { result, pinned } = await sendBack();

    succeeds(result);
    assert.deepEqual(pinned, ['b1']);
  });

  it('says why the files could not be read when it refuses', async () => {
    const { result, pinned } = await sendBack(sendBackRecipes({}), UNREAD);

    refused(result, /onPullRequestFail|way back|recipe/i);
    assert.deepEqual(pinned, ['b1']);
    assert.match(result.stderr, new RegExp(`foedrum send-back: ${UNREAD}`));
  });

  it('says nothing of files that could not be read when it succeeds', async () => {
    const { result } = await sendBack(sendBackRecipes(), UNREAD);

    succeeds(result);
    assert.doesNotMatch(result.stderr, /cannot be read/);
  });
});
