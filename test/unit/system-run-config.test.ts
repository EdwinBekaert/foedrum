// `systemRun` in foedrum.jsonc: what a repository's system run is, which a proven Dependabot bump
// is run once on its head after its checks. Exactly one of `command` (a line that runs the system and
// ends) and `start` (a line that starts the app, with the `settle` time of the start rule); the
// number of lines a guest brief shows of the run's log; and a repository that names none gets the
// default run, which the check runner applies. The generated JSON Schema carries the field.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { BreweryConfig, type SystemRun } from '../../src/schemas/brewery-config.ts';
import { breweryConfig, repositoryChecks, repositoryConfig } from '../helpers/brewery-config.ts';

const checks = repositoryChecks({ lint: 'npm run lint', test: 'npm test' });

const config = (repository: Record<string, unknown>) =>
  breweryConfig({
    permissionCeiling: ['Bash(npm *)'],
    repositories: { 'acme/web': repositoryConfig({ checks, ...repository }) },
  });

/** The `systemRun` of acme/web as the schema reads it, or why it refuses the config. */
const read = (systemRun: unknown) => {
  const result = BreweryConfig.safeParse(config({ systemRun }));
  const issues = result.error?.issues ?? [];
  return {
    ok: result.success,
    systemRun: (result.data?.repositories['acme/web'] as { systemRun?: SystemRun } | undefined)
      ?.systemRun,
    paths: issues.map(({ path }) => path.join('/')),
    why: JSON.stringify(issues),
  };
};

const field = 'repositories/acme/web/systemRun';

describe('systemRun, how a repository says what its system run is', () => {
  it('takes a command or a start, not both and not neither', () => {
    assert.equal(read({ command: 'npm run demo' }).ok, true);
    assert.equal(read({ start: 'npm start' }).ok, true);
    for (const both of [{ command: 'npm run demo', start: 'npm start' }, {}]) {
      const refused = read(both);
      assert.equal(refused.ok, false, JSON.stringify(both));
      // The refusal is the field's own, not an unknown field of the repository.
      assert.ok(refused.paths.length > 0, refused.why);
      assert.ok(
        refused.paths.every((path) => path === field || path.startsWith(`${field}/`)),
        refused.why,
      );
    }
  });

  it('reads a command with the brief lines it defaults to', () => {
    const { ok, systemRun, why } = read({ command: 'npm run demo' });
    assert.ok(ok, why);
    assert.deepEqual(systemRun, { command: 'npm run demo', briefLines: 30 });
  });

  it('reads a command line per platform, as a check has one', () => {
    const command = { run: 'npm run demo', windows: 'npm.cmd run demo' };
    const { ok, systemRun, why } = read({ command });
    assert.ok(ok, why);
    assert.deepEqual(systemRun, { command, briefLines: 30 });
  });

  it('reads a start with a settle time of 10s and 30 brief lines when it names none', () => {
    const { ok, systemRun, why } = read({ start: 'npm start' });
    assert.ok(ok, why);
    assert.deepEqual(systemRun, { start: 'npm start', settle: '10s', briefLines: 30 });
  });

  it('reads the settle time and the brief lines it names', () => {
    const { ok, systemRun, why } = read({ start: 'npm run serve', settle: '45s', briefLines: 12 });
    assert.ok(ok, why);
    assert.deepEqual(systemRun, { start: 'npm run serve', settle: '45s', briefLines: 12 });
  });

  it('reads the brief lines of a command', () => {
    const { ok, systemRun, why } = read({ command: 'npm run demo', briefLines: 5 });
    assert.ok(ok, why);
    assert.deepEqual(systemRun, { command: 'npm run demo', briefLines: 5 });
  });

  // The five minutes themselves are the longest settle time, however they are written.
  for (const settle of ['5m', '300s']) {
    it(`reads a settle time of exactly five minutes, written ${settle}`, () => {
      const { ok, systemRun, why } = read({ start: 'npm start', settle });
      assert.ok(ok, why);
      assert.deepEqual(systemRun, { start: 'npm start', settle, briefLines: 30 });
    });
  }

  // Each refusal points into the field, so a refusal that is only an unknown field fails.
  const refused: [string, unknown][] = [
    ['a settle time above five minutes', { start: 'npm start', settle: '6m' }],
    ['a settle time above five minutes in seconds', { start: 'npm start', settle: '301s' }],
    ['a settle time that is no duration', { start: 'npm start', settle: 'soon' }],
    [
      'a settle time beside a command, which never settles',
      { command: 'npm run demo', settle: '10s' },
    ],
    ['a command that is empty', { command: '' }],
    ['a start that is empty', { start: '' }],
    ['a command of two lines', { command: 'npm run build\nnpm run demo' }],
    ['a plain command line instead of an object', 'npm start'],
    ['a field it does not know', { start: 'npm start', port: 3000 }],
  ];
  for (const [what, value] of refused) {
    it(`refuses ${what}, pointing into the field`, () => {
      const result = read(value);
      assert.equal(result.ok, false, JSON.stringify(value));
      assert.ok(result.paths.length > 0, result.why);
      assert.ok(
        result.paths.every((path) => path === field || path.startsWith(`${field}/`)),
        result.why,
      );
    });
  }

  it('leaves a repository without systemRun with none, which the default run stands for (regression test)', () => {
    const result = BreweryConfig.safeParse(config({}));
    assert.ok(result.success);
    const repository = result.data.repositories['acme/web'];
    assert.equal('systemRun' in (repository ?? {}), false);
  });

  it('is a field of the generated JSON Schema of foedrum.jsonc', () => {
    const text = readFileSync(
      join(import.meta.dirname, '..', '..', 'schemas', 'foedrum.json'),
      'utf8',
    );
    assert.match(text, /"systemRun": \{/);
  });
});
