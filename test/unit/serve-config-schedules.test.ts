// What serve's setup says of foedrum.jsonc's schedules beyond the lines it refuses (#1893): the
// schedules it carries, none for a file without them, the spelling of a repository GitHub reads
// alike, and no line about a recipe when the Brewery's recipe files do not load.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { type ServeInputs, serveSetup } from '../../src/cli/serve-config.ts';
import { config, serveInputs } from '../helpers/serve-brewery.ts';

const withSchedules = (...schedules: unknown[]): ServeInputs =>
  serveInputs({ files: { ...serveInputs().files, config: config({ schedules }) } });

describe('serveSetup and the schedules of foedrum.jsonc (#1893)', () => {
  it('carries the schedules the file lists, and none for a file without them', () => {
    const entry = { recipe: 'stout', every: '7d', on: 'mon', at: '09:00', repository: 'acme/web' };
    const listed = serveSetup(withSchedules(entry));
    assert.equal(listed.kind, 'ready');
    assert.deepStrictEqual(listed.kind === 'ready' ? listed.setup.schedules : undefined, [entry]);
    const unlisted = serveSetup(serveInputs());
    assert.equal(unlisted.kind, 'ready');
    assert.deepStrictEqual(unlisted.kind === 'ready' ? unlisted.setup.schedules : undefined, []);
  });

  it('takes a repository in another case, as GitHub reads it', () => {
    const result = serveSetup(
      withSchedules({ recipe: 'stout', every: '7d', repository: 'ACME/Web' }),
    );
    assert.equal(result.kind, 'ready', result.kind === 'refused' ? result.problems.join('\n') : '');
  });

  it('names no recipe of a schedule when the Brewery’s recipe files do not load', () => {
    const files = withSchedules({ recipe: 'nap', every: '7d' }).files;
    const result = serveSetup(
      serveInputs({
        files: {
          ...files,
          brewery: { recipes: [{ path: 'recipes/stout.jsonc', text: '{' }], brewers: [] },
        },
      }),
    );
    assert.equal(result.kind, 'refused');
    const problems = result.kind === 'refused' ? result.problems : [];
    assert.equal(problems.length, 1, problems.join('\n'));
    assert.match(problems[0] ?? '', /^the Brewery's recipes are not valid: /);
  });
});
