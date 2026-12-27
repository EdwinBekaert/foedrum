import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { type AgentKind, ModelsConfig, modelsConfigWith } from '../../src/schemas/models.ts';
import { readJsonc } from '../../src/schemas/read.ts';
import { z } from '../../src/schemas/zod.ts';

const fixture = join(import.meta.dirname, '..', 'fixtures', 'config', 'models.jsonc');
const shipped = join(import.meta.dirname, '..', '..', 'defaults', 'models.jsonc');

const accepted = (value: unknown): boolean => ModelsConfig.safeParse(value).success;

/** Where `value` fails, as a dotted path, or undefined when it passes. */
const failsAt = (value: unknown): string | undefined => {
  const result = ModelsConfig.safeParse(value);
  return result.success ? undefined : (result.error.issues[0]?.path ?? []).join('.');
};

/** What `value` parses to, as plain data to read an agent from. */
const parsed = (value: unknown): Record<string, Record<string, unknown>> => {
  const result = ModelsConfig.safeParse(value);
  assert.equal(result.success, true, result.success ? '' : result.error.message);
  return result.data as unknown as Record<string, Record<string, unknown>>;
};

describe('ModelsConfig', () => {
  it('accepts the example models.jsonc, with its comments, $schema and two agents (ADR 1597)', () => {
    const result = readJsonc(readFileSync(fixture, 'utf8'), ModelsConfig);
    assert.equal(result.valid, true, result.valid ? '' : result.reason);
  });

  it('ships one agent, claude_sub, of the kind claude, with its own models, efforts and tasted list (ADR 1597)', () => {
    const result = readJsonc(readFileSync(shipped, 'utf8'), ModelsConfig);
    assert.equal(result.valid, true, result.valid ? '' : result.reason);
    const agents = result.valid ? (result.value as unknown as Record<string, unknown>) : {};
    assert.deepEqual(
      Object.keys(agents).filter((name) => name !== '$schema'),
      ['claude_sub'],
    );
    const sub = agents.claude_sub as Record<string, Record<string, unknown>>;
    assert.equal(sub.kind, 'claude');
    assert.equal(sub.models?.standard, 'sonnet');
    assert.equal(sub.efforts?.moderate, 'medium');
    assert.ok(Array.isArray(sub.tasted));
    // Foedrum adds no extra settings of its own: claude -p as the runner calls it.
    assert.equal('settings' in sub, false);
  });

  it('names agents at the top, each defaulting to no models, no efforts and no tasted list, and has no per-brewer swap (ADR 0397, ADR 1597)', () => {
    assert.deepEqual(
      ModelsConfig.parse({ claude_sub: { kind: 'claude', models: { standard: 'sonnet' } } }),
      { claude_sub: { kind: 'claude', models: { standard: 'sonnet' }, efforts: {}, tasted: [] } },
    );
  });

  it('keeps every agent its own full copy: one agent inherits nothing from another (ADR 1597)', () => {
    const agents = parsed({
      claude_sub: { kind: 'claude', models: { standard: 'sonnet' }, efforts: { small: 'low' } },
      claude_api: { kind: 'claude', models: { strong: 'opus' } },
    });
    assert.deepEqual(agents.claude_sub, {
      kind: 'claude',
      models: { standard: 'sonnet' },
      efforts: { small: 'low' },
      tasted: [],
    });
    assert.deepEqual(agents.claude_api, {
      kind: 'claude',
      models: { strong: 'opus' },
      efforts: {},
      tasted: [],
    });
  });

  it('passes an agent’s login settings through as the Brewery wrote them: a helper, the env, or both (ADR 1597)', () => {
    const helper = '/home/ann/bin/anthropic-key-helper';
    const env = { ANTHROPIC_BASE_URL: 'https://gateway.example', LOG: 'on' };
    for (const settings of [{ apiKeyHelper: helper }, { env }, { apiKeyHelper: helper, env }]) {
      const agents = parsed({ claude_api: { kind: 'claude', settings } });
      assert.deepEqual(agents.claude_api?.settings, settings);
    }
  });

  it('has no settings for an agent that names none (ADR 1597)', () => {
    const agents = parsed({ claude_sub: { kind: 'claude' } });
    assert.equal('settings' in (agents.claude_sub ?? {}), false);
  });

  it('accepts model families, full model ids and a context-window suffix', () => {
    for (const id of [
      'haiku',
      'claude-sonnet-5-5',
      'claude-opus-5-5[1m]',
      'claude-haiku-4-5-20251001',
    ]) {
      assert.equal(
        accepted({ claude_sub: { kind: 'claude', models: { standard: id } } }),
        true,
        id,
      );
    }
  });

  describe('refuses what no agent can be', () => {
    it('an agent with no kind, naming the field: the old claude block is one (ADR 1597)', () => {
      assert.equal(
        failsAt({ claude: { models: { standard: 'sonnet' }, efforts: {}, tasted: [] } }),
        'claude.kind',
      );
      assert.equal(failsAt({ claude_sub: { models: { standard: 'sonnet' } } }), 'claude_sub.kind');
    });

    it('a kind that is not claude, the only kind for now', () => {
      assert.equal(failsAt({ other: { kind: 'codex' } }), 'other.kind');
      assert.equal(failsAt({ claude_sub: { kind: 'Claude' } }), 'claude_sub.kind');
      assert.equal(accepted({ claude_sub: { kind: 'claude' } }), true);
    });

    it('settings that name a key the runner writes itself or one that is no login, so no agent widens a brewer (ADR 1597)', () => {
      for (const key of ['permissions', 'sandbox', 'attribution', 'hooks', 'model']) {
        const refused = failsAt({
          claude_api: { kind: 'claude', settings: { apiKeyHelper: 'helper', [key]: {} } },
        });
        assert.ok(
          refused?.startsWith('claude_api.settings'),
          `${key} was ${refused === undefined ? 'accepted' : `refused at ${refused}`}`,
        );
      }
      assert.equal(
        accepted({ claude_api: { kind: 'claude', settings: { apiKeyHelper: 'helper' } } }),
        true,
      );
    });

    it('an env name the runner forces on a brewer, a GitHub token or the model, naming the name, while the login variables pass (ADR 1597)', () => {
      const names = ['PATH', 'path', 'GIT_DIR', 'CLAUDE_CONFIG_DIR', 'ANTHROPIC_MODEL', 'GH_TOKEN'];
      for (const name of names) {
        assert.equal(
          failsAt({ claude_api: { kind: 'claude', settings: { env: { [name]: 'x' } } } }),
          `claude_api.settings.env.${name}`,
          name,
        );
      }
      assert.equal(
        accepted({
          claude_api: {
            kind: 'claude',
            settings: {
              env: { ANTHROPIC_API_KEY: 'x', ANTHROPIC_BASE_URL: 'https://gateway.example' },
            },
          },
        }),
        true,
      );
    });

    it('an env name the runner forces or sets on a brewer, such as the auto-updater switch or the temp folder, naming the name (ADR 1597)', () => {
      for (const name of ['DISABLE_AUTOUPDATER', 'TEMP', 'tmpdir', 'LOCALAPPDATA', 'WINDIR']) {
        assert.equal(
          failsAt({ claude_api: { kind: 'claude', settings: { env: { [name]: 'x' } } } }),
          `claude_api.settings.env.${name}`,
          name,
        );
      }
    });

    it('settings that are no object, and a login of the wrong type, naming the field', () => {
      for (const settings of ['helper', ['apiKeyHelper'], null, 3]) {
        assert.equal(
          failsAt({ claude_api: { kind: 'claude', settings } }),
          'claude_api.settings',
          JSON.stringify(settings),
        );
      }
      assert.equal(
        failsAt({ claude_api: { kind: 'claude', settings: { apiKeyHelper: 3 } } }),
        'claude_api.settings.apiKeyHelper',
      );
      assert.equal(
        failsAt({ claude_api: { kind: 'claude', settings: { env: { A: 1 } } } }),
        'claude_api.settings.env.A',
      );
    });

    it('an agent whose name is not path-safe, or that is no object', () => {
      assert.notEqual(failsAt({ 'Claude Sub': { kind: 'claude' } }), undefined);
      assert.notEqual(failsAt({ '../claude': { kind: 'claude' } }), undefined);
      assert.equal(failsAt({ claude_sub: 'claude' }), 'claude_sub');
    });
  });

  describe('with a second kind of agent, made for the test', () => {
    const second: AgentKind = {
      kind: 'other',
      efforts: z.enum(['calm', 'hard']),
      settings: z.strictObject({ env: z.record(z.string(), z.string()).optional() }),
    };
    /** Where `value` fails with both kinds known, or undefined when it passes. */
    const bothFailAt = (value: unknown): string | undefined => {
      const result = modelsConfigWith([second]).safeParse(value);
      return result.success ? undefined : (result.error.issues[0]?.path ?? []).join('.');
    };
    const block = (kind: string, small: string) => ({ kind, efforts: { small } });

    it("loads each kind's effort words on its own block, and refuses them on the other's", () => {
      const own = { claude_sub: block('claude', 'low'), other_sub: block('other', 'calm') };
      assert.equal(bothFailAt(own), undefined);
      assert.equal(
        bothFailAt({ ...own, claude_sub: block('claude', 'calm') }),
        'claude_sub.efforts.small',
      );
      assert.equal(
        bothFailAt({ ...own, other_sub: block('other', 'low') }),
        'other_sub.efforts.small',
      );
    });

    it("refuses a GitHub token in the second kind's settings, whose own shape takes any env", () => {
      const reserved = ['GH', 'TOKEN'].join('_');
      const withEnv = (name: string) => ({
        other_sub: { kind: 'other', settings: { env: { [name]: 'x' } } },
      });
      assert.equal(bothFailAt(withEnv('LOG')), undefined);
      assert.equal(bothFailAt(withEnv(reserved)), `other_sub.settings.env.${reserved}`);
    });
  });

  it("loads Foedrum's defaults/models.jsonc unchanged", () => {
    const text = readFileSync(shipped, 'utf8');
    const written = readJsonc(text, z.unknown());
    const loaded = readJsonc(text, ModelsConfig);
    assert.ok(written.valid && loaded.valid);
    assert.deepEqual(loaded.value, written.value);
  });

  // Model ids reach the `claude` command line, which runs through a shell on Windows.
  const kind = 'claude';
  const invalid: [string, unknown][] = [
    ['an unknown field', { claude_sub: { kind }, effort: {} }],
    ['an unknown field of the claude block', { claude_sub: { kind, model: {} } }],
    ['an upper-case level', { claude_sub: { kind, models: { Standard: 'sonnet' } } }],
    ['an empty model id', { claude_sub: { kind, models: { standard: '' } } }],
    ['a model id with a space', { claude_sub: { kind, models: { standard: 'claude sonnet' } } }],
    [
      'a model id with a shell operator',
      { claude_sub: { kind, models: { standard: 'sonnet&calc' } } },
    ],
    ['a model id with a quote', { claude_sub: { kind, models: { standard: 'sonnet"' } } }],
    [
      'a model id starting with a dash',
      { claude_sub: { kind, models: { standard: '--dangerously-skip-permissions' } } },
    ],
    [
      'a model id that is too long',
      { claude_sub: { kind, models: { standard: `claude-${'x'.repeat(128)}` } } },
    ],
    [
      'a brewer name that is not path-safe',
      { claude_sub: { kind, models: { standard: 'sonnet' } }, brewers: { Cellarman: 'standard' } },
    ],
    [
      'a brewer mapped to a level that is only an Object property',
      {
        claude_sub: { kind, models: { standard: 'sonnet' } },
        brewers: { cellarman: 'constructor' },
      },
    ],
    [
      'a brewer mapped to a level with no model',
      { claude_sub: { kind, models: { standard: 'sonnet' } }, brewers: { cellarman: 'strong' } },
    ],
  ];
  for (const [what, value] of invalid) {
    it(`rejects ${what}`, () => {
      assert.equal(accepted(value), false);
    });
  }
});
