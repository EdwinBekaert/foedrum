// A repository's systemRun reaches serve's setup from foedrum.jsonc, where the check runner reads it.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { serveSetup } from '../../src/cli/serve-config.ts';
import { config, serveInputs } from '../helpers/serve-brewery.ts';

const repositoriesOf = (web: Record<string, unknown>) => {
  const result = serveSetup(
    serveInputs({ files: { ...serveInputs().files, config: config({}, web) } }),
  );
  assert.equal(result.kind, 'ready', result.kind === 'refused' ? result.problems.join('\n') : '');
  return result.kind === 'ready' ? result.setup.repositories : assert.fail();
};

describe("serveSetup: a repository's systemRun", () => {
  it('reaches the repository of the setup, with its defaults filled in', () => {
    const systemRun = { start: 'npm run serve' };
    assert.deepStrictEqual(repositoriesOf({ systemRun })[0]?.systemRun, {
      start: 'npm run serve',
      settle: '10s',
      briefLines: 30,
    });
  });

  it('is absent from a repository that names none', () => {
    assert.equal('systemRun' in (repositoriesOf({})[0] ?? {}), false);
  });
});
