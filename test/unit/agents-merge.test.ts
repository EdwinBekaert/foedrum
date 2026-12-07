// How serve merges the agents of the Brewery's models.jsonc over Foedrum's of the same name beyond
// what the setup's own tests show: the settings an agent's default has, and the `$schema` key of a
// file (ADR 1597).

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { serveSetup } from '../../src/cli/serve-config.ts';
import { agentsFile } from '../helpers/models.ts';
import { config, serveInputs } from '../helpers/serve-brewery.ts';

const mapped = { models: { light: 'claude-haiku-5-5' }, efforts: { small: 'low' } };
const helper = '/home/ann/bin/default-key-helper';
const own = '/home/ann/bin/own-key-helper';

/** The agent `name` serve resolves from Foedrum's `defaults` and the Brewery's `models` text. */
const resolved = (name: string, defaults: string, models?: string) => {
  const base = serveInputs();
  const result = serveSetup({
    ...base,
    files: {
      ...base.files,
      config: config({ agent: name }),
      models,
      brewery: {
        ...base.files.brewery,
        defaults: { brewers: [], models: { path: 'defaults/models.jsonc', text: defaults } },
      },
    },
  });
  assert.equal(result.kind, 'ready', result.kind === 'refused' ? result.problems.join('\n') : '');
  return result.kind === 'ready' ? result.setup.models : assert.fail();
};

describe('the settings of an agent Foedrum defines and the Brewery defines again (ADR 1597)', () => {
  const defaults = agentsFile({ claude_api: { ...mapped, settings: { apiKeyHelper: helper } } });

  it('keeps the default agent’s settings when the Brewery’s block of that name has none', () => {
    const models = agentsFile({ claude_api: { models: { light: 'claude-sonnet-5-5' } } });
    const agent = resolved('claude_api', defaults, models);
    assert.deepEqual(agent.settings, { apiKeyHelper: helper });
    assert.deepEqual(agent.models, { light: 'claude-sonnet-5-5' });
  });

  it('puts the Brewery’s settings in place of the default’s whole, not entry by entry', () => {
    const models = agentsFile({
      claude_api: { settings: { env: { ANTHROPIC_BASE_URL: 'https://gateway.example' } } },
    });
    const agent = resolved('claude_api', defaults, models);
    assert.deepEqual(agent.settings, { env: { ANTHROPIC_BASE_URL: 'https://gateway.example' } });
  });

  it('takes the Brewery’s own helper over the default’s: regression test', () => {
    const models = agentsFile({ claude_api: { settings: { apiKeyHelper: own } } });
    assert.deepEqual(resolved('claude_api', defaults, models).settings, { apiKeyHelper: own });
  });
});

describe('a Brewery agent whose env names a variable the runner sets (ADR 1597)', () => {
  it('is refused at start, with the models.jsonc line, even over a default that sets none', () => {
    const base = serveInputs();
    const models = agentsFile({
      claude_api: { settings: { env: { DISABLE_AUTOUPDATER: '0' } } },
    });
    const result = serveSetup({
      ...base,
      files: {
        ...base.files,
        config: config({ agent: 'claude_api' }),
        models,
        brewery: {
          ...base.files.brewery,
          defaults: {
            brewers: [],
            models: { path: 'defaults/models.jsonc', text: agentsFile({ claude_api: mapped }) },
          },
        },
      },
    });
    assert.equal(result.kind, 'refused');
    const problems = result.kind === 'refused' ? result.problems : [];
    assert.equal(problems.length, 1);
    assert.match(problems[0] ?? '', /^models\.jsonc: .*DISABLE_AUTOUPDATER/s);
  });
});

describe('a models.jsonc with a $schema key (ADR 1597)', () => {
  it('names no agent by it, in the Brewery’s file or in Foedrum’s', () => {
    const withSchema = (agents: string) =>
      JSON.stringify({ $schema: './.foedrum/schemas/models.json', ...JSON.parse(agents) });
    const defaults = withSchema(agentsFile({ claude_sub: mapped }));
    const models = withSchema(agentsFile({ claude_api: mapped }));
    const agent = resolved('claude_api', defaults, models);
    assert.deepEqual(agent.models, mapped.models);
    const base = serveInputs();
    const refused = serveSetup({
      ...base,
      files: {
        ...base.files,
        config: config({ agent: 'nope' }),
        models,
        brewery: {
          ...base.files.brewery,
          defaults: { brewers: [], models: { path: 'defaults/models.jsonc', text: defaults } },
        },
      },
    });
    assert.deepEqual(refused.kind === 'refused' ? refused.problems : [], [
      'foedrum.jsonc: the agent "nope" is not defined: models.jsonc defines claude_api, claude_sub',
    ]);
  });
});
