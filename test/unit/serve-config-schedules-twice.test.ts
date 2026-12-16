// An entry's issues are found among its label's by their title (ADR 1893), which names the recipe and
// the repository: so serve's setup refuses two entries that share both (#1893), and takes every
// pair that differs in one of them.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { type ServeInputs, serveSetup } from '../../src/cli/serve-config.ts';
import { config, serveInputs } from '../helpers/serve-brewery.ts';

const withSchedules = (...schedules: unknown[]): ServeInputs =>
  serveInputs({ files: { ...serveInputs().files, config: config({ schedules }) } });

const problemsOf = (...schedules: unknown[]): string[] => {
  const result = serveSetup(withSchedules(...schedules));
  return result.kind === 'refused' ? result.problems : [];
};

describe('serveSetup and two schedules that open the same issues (#1893)', () => {
  it('refuses a recipe listed twice for the Brewery, with one line naming both entries', () => {
    const problems = problemsOf(
      { recipe: 'stout', every: '7d', on: 'mon' },
      { recipe: 'stout', every: '7d', on: 'thu' },
    );
    assert.deepStrictEqual(problems, [
      'foedrum.jsonc: schedules[1] names the same recipe and repository as schedules[0]; list a recipe once for each repository',
    ]);
  });

  it('refuses a recipe listed twice for one repository, however the two spell its name', () => {
    const problems = problemsOf(
      { recipe: 'stout', every: '7d', repository: 'acme/web' },
      { recipe: 'stout', every: '28d', repository: 'ACME/Web' },
    );
    assert.equal(problems.length, 1, problems.join('\n'));
    assert.match(problems[0] ?? '', /^foedrum\.jsonc: schedules\[1\] names the same recipe/);
  });

  it('names the first entry each repeat repeats, one line for each', () => {
    const problems = problemsOf(
      { recipe: 'stout', every: '7d' },
      { recipe: 'porter', every: '7d' },
      { recipe: 'stout', every: '14d' },
      { recipe: 'porter', every: '14d' },
    );
    assert.equal(problems.length, 2, problems.join('\n'));
    assert.match(problems[0] ?? '', /schedules\[2\] .* as schedules\[0\];/);
    assert.match(problems[1] ?? '', /schedules\[3\] .* as schedules\[1\];/);
  });

  it('takes a recipe for the Brewery and for a repository, and two recipes for one repository', () => {
    const result = serveSetup(
      withSchedules(
        { recipe: 'stout', every: '7d' },
        { recipe: 'stout', every: '7d', repository: 'acme/web' },
        { recipe: 'porter', every: '7d', repository: 'acme/web' },
      ),
    );
    assert.equal(result.kind, 'ready', result.kind === 'refused' ? result.problems.join('\n') : '');
  });
});
