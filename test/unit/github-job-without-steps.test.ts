// A job GitHub answers without a `steps` array gives no steps, as one it answers an error to does
// (#1758): the pass counts its failure as before and records the checks, never throws for them.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { githubCheckReader } from '../../src/github/checks.ts';
import { createGitHubClient } from '../../src/github/client.ts';
import { createGitHubReads } from '../../src/github/reads.ts';
import { fakeFetch } from '../helpers/fake-fetch.ts';
import { ghOver } from '../helpers/fake-gh.ts';

const readerWith = (body: unknown) => {
  const fake = fakeFetch([{ status: 200, body }]);
  const client = createGitHubClient({ exec: ghOver(fake.fetch).exec });
  return githubCheckReader(createGitHubReads(client), client);
};
const stepsOf = (body: unknown) => {
  const reader = readerWith(body);
  assert.ok(reader.steps, 'the GitHub reader reads steps');
  return reader.steps('https://github.com/acme/web/pull/12', 9);
};

describe('githubCheckReader: a job without steps (#1758)', () => {
  it('gives no steps for a job answered with no steps array', async () => {
    assert.equal(await stepsOf({ id: 9, name: 'test', conclusion: 'failure' }), undefined);
  });

  it('gives the steps of the same job once it has them, and none for an empty list', async () => {
    assert.deepStrictEqual(
      await stepsOf({ id: 9, steps: [{ name: 'Test', conclusion: 'failure' }] }),
      [{ name: 'Test', conclusion: 'failure' }],
    );
    assert.deepStrictEqual(await stepsOf({ id: 9, steps: [] }), []);
  });
});
