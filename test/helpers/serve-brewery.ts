// A throwaway Brewery's files for `foedrum serve`'s tests (ADR 0063): one target repository, a
// recipe whose brewer reads the order and commits, the same with a test check after it, each
// opening its pull request, and the inputs `serveSetup` reads them from.

import { resolve } from 'node:path';
import { diagnose } from '../../src/cli/doctor.ts';
import { type ServeInputs, type ServeSetup, serveSetup } from '../../src/cli/serve-config.ts';
import { stateWorktreePath } from '../../src/workspace/attempt-worktrees.ts';
import { breweryConfig, repositoryChecks, repositoryConfig } from './brewery-config.ts';
import { testGuidance } from './brewery-files.ts';
import { linux } from './doctor-facts.ts';
import { agentsFile } from './models.ts';
import { brewerStep, checkStep } from './recipe-steps.ts';

export const root = resolve('brewery');
export const home = resolve('home', 'ann');
export const clone = resolve('src', 'web');

export const config = (fields: Record<string, unknown> = {}, web: Record<string, unknown> = {}) =>
  JSON.stringify({
    brewery: 'Acme/Brewery',
    users: ['ann'],
    permissionCeiling: ['Bash(npm *)'],
    ...breweryConfig({
      repositories: {
        'acme/web': repositoryConfig({
          checks: repositoryChecks({ test: 'npm test' }),
          tools: ['Bash(npm test*)'],
          ...web,
        }),
      },
      ...fields,
    }),
  });
export const local = (fields: Record<string, unknown> = {}) =>
  JSON.stringify({ clones: { 'acme/web': clone }, ...fields });
export const models = (level = 'light') =>
  agentsFile({
    claude_sub: { models: { [level]: 'claude-haiku-5-5' }, efforts: { small: 'low' } },
  });

// Its brewer commits with no red proof before it, so it says testFirst: false (ADR 0064), and
// the commits go into a pull request (ADR 0084).
export const recipe = JSON.stringify({
  name: 'stout',
  type: 'brew',
  description: 'Brews an order in one step and opens its pull request.',
  guidance: testGuidance,
  steps: [
    brewerStep('brew', 'cellarman', { model: 'light', effort: 'small' }),
    { action: 'openPullRequest' },
  ],
  testFirst: false,
});
// The cellarman brews, then the repository's test check reads the task tree; a failing test sends
// the batch back to the cellarman once (ADR 0069).
export const porter = JSON.stringify({
  name: 'porter',
  type: 'brew',
  description: 'Brews an order and reads its tests.',
  guidance: testGuidance,
  steps: [
    brewerStep('brew', 'cellarman', { model: 'light', effort: 'small' }),
    checkStep('green', 'test', { onFail: { goto: 'brew', maxRounds: 1 } }),
    { action: 'openPullRequest' },
  ],
  testFirst: false,
});
// As the docs' example brewer: it produces commits with Read, Write and git.commit, which gives it
// git status, add and commit (ADR 0074).
export const brewer = `---
{
  "name": "cellarman",
  "description": "Brews the order.",
  "version": 1,
  "inputs": [{ "name": "order", "from": "order" }],
  "output": { "doc": "brew.md", "schema": "outDoc" },
  "produces": "commits",
  "tools": { "allow": ["Read", "Write"] },
  "access": "write",
  "tree": "task",
  "git": { "commit": true },
  "deadline": "10m",
  "maxAttempts": 1
}
---
Brew the order in {order}.
`;

export const serveInputs = (overrides: Partial<ServeInputs> = {}): ServeInputs => ({
  root,
  home,
  platform: 'linux',
  env: { PATH: '/usr/bin', HOME: home, GH_TOKEN: 'ghp_serve', AWS_SECRET_ACCESS_KEY: 'aws' },
  files: {
    config: config(),
    local: local(),
    models: models(),
    brewery: {
      recipes: [
        { path: 'recipes/stout.jsonc', text: recipe },
        { path: 'recipes/porter.jsonc', text: porter },
      ],
      brewers: [{ path: 'brewers/cellarman.md', text: brewer }],
    },
  },
  diagnosis: diagnose(linux()),
  ...overrides,
});

// The setup of serveInputs, parsed by the first test of a file that asks for it.
let parsed: ServeSetup | undefined;

/**
 * The setup of serveInputs with its work root at `workRoot`. The files are parsed once per test
 * file: only the work root and the state worktree in it differ from test to test.
 */
export const workRootSetup = (workRoot: string): ServeSetup => {
  if (parsed === undefined) {
    const result = serveSetup(
      serveInputs({ files: { ...serveInputs().files, local: local({ workRoot }) } }),
    );
    if (result.kind !== 'ready')
      throw new Error(`serveInputs refused: ${result.problems.join('; ')}`);
    parsed = result.setup;
  }
  return { ...parsed, workRoot, stateWorktree: stateWorktreePath(workRoot) };
};
