// A throwaway Brewery's files for `foedrum serve`'s tests: one target repository, a
// recipe whose brewer reads the order and commits, the same with a test check after it, each
// opening its pull request, and the inputs `serveSetup` reads them from.

import { resolve } from 'node:path';
import { diagnose } from '../../src/cli/doctor.ts';
import { type ServeInputs, type ServeSetup, serveSetup } from '../../src/cli/serve-config.ts';
import { buildBrewerEnv } from '../../src/engine/brewer-env.ts';
import type { ReviewSettings } from '../../src/engine/review-session.ts';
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
    permissionCeiling: ['run(npm *)'],
    ...breweryConfig({
      repositories: {
        'acme/web': repositoryConfig({
          checks: repositoryChecks({ test: 'npm test' }),
          tools: ['run(npm test*)'],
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

/** The settings a running serve hands a session: those of `setup`, with `changed` on top. */
export const settingsNow = (
  setup: ServeSetup,
  changed: Partial<ReviewSettings> = {},
): ReviewSettings => ({
  agent: setup.agent,
  agents: setup.agents,
  models: setup.models,
  repositories: setup.repositories,
  ...changed,
});

// Its brewer commits with no red proof before it, so it says testFirst: false, and the commits go
// into a pull request.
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
// the batch back to the cellarman once.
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
// As the docs' example brewer: it produces commits with read, write and git.commit, which gives it
// git status, add and commit.
export const brewer = `---
{
  "name": "cellarman",
  "description": "Brews the order.",
  "version": 1,
  "inputs": [{ "name": "order", "from": "order" }],
  "output": { "doc": "brew.md", "schema": "outDoc" },
  "produces": "commits",
  "tools": { "allow": ["read", "write"] },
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

/** What a person exports for their own use of claude: none of it may reach a brewer. */
export const MACHINE_ANTHROPIC_ENV = {
  ANTHROPIC_API_KEY: 'a key of the machine',
  ANTHROPIC_AUTH_TOKEN: 'a bearer of the machine',
  ANTHROPIC_PROFILE: 'a profile of the machine',
  ANTHROPIC_BASE_URL: 'https://machine.example',
};

/**
 * serve's setup from the environment `env`, where claude_sub, the agent in use, has `settings` in
 * models.jsonc, and claude_api, which no brewer runs on, has `others`.
 */
export const agentSetup = (
  settings?: Record<string, unknown>,
  env: Readonly<Record<string, string>> = { PATH: '/usr/bin', HOME: home },
  others?: Record<string, unknown>,
): ServeSetup => {
  const mapped = { models: { light: 'claude-haiku-5-5' }, efforts: { small: 'low' } };
  const inputs = serveInputs();
  const agents = agentsFile({
    claude_sub: { ...mapped, ...(settings === undefined ? {} : { settings }) },
    ...(others === undefined ? {} : { claude_api: { ...mapped, settings: others } }),
  });
  const result = serveSetup({ ...inputs, env, files: { ...inputs.files, models: agents } });
  if (result.kind !== 'ready') throw new Error(`serve refused: ${result.problems.join('; ')}`);
  return result.setup;
};

/** The environment serve's setup gives claude for a brewer that sets no variable of its own. */
export const brewerEnvOf = ({ brewerEnv }: ServeSetup): Record<string, string> =>
  buildBrewerEnv({ ...brewerEnv, brewer: {}, platform: 'linux' });

/** The names of `env` that start as claude's own variables do, in any case. */
export const anthropicNames = (env: object): string[] =>
  Object.keys(env).filter((name) => /^ANTHROPIC_/i.test(name));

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
