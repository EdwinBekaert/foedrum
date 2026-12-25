// What doctor says of a login in an agent's env, and of its address.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { type DoctorFacts, diagnose, formatDiagnosis } from '../../src/cli/doctor.ts';
import { linux } from '../helpers/doctor-facts.ts';
import { agentsFile } from '../helpers/models.ts';
import { config, serveInputs } from '../helpers/serve-brewery.ts';

describe('doctor: a login in the env of the agent in use', () => {
  const helper = '/home/ann/bin/anthropic-key-helper';
  const mapped = { models: { light: 'claude-haiku-5-5' }, efforts: { small: 'low' } };
  const diagnosed = (settings?: Record<string, unknown>, others?: Record<string, unknown>) =>
    diagnose({
      ...linux(),
      config: config(),
      models: agentsFile({
        claude_sub: { ...mapped, ...(settings === undefined ? {} : { settings }) },
        ...(others === undefined ? {} : { claude_api: { ...mapped, settings: others } }),
      }),
      brewery: serveInputs().files.brewery,
    });
  /** The problems that point to an apiKeyHelper. */
  const warnings = (settings?: Record<string, unknown>, others?: Record<string, unknown>) =>
    diagnosed(settings, others).problems.filter(({ fix }) => fix.includes('apiKeyHelper'));
  const warnsOf = (env: Record<string, string>, name: string, about = name) => {
    const found = warnings({ env });
    assert.equal(found.length, 1, about);
    assert.ok(found[0]?.what.includes(name), about);
  };
  const addressed = (address: string) =>
    warnsOf({ ANTHROPIC_BASE_URL: address }, 'ANTHROPIC_BASE_URL', address);

  it('warns of a login in env, names the agent and the variable, and never prints the value', () => {
    for (const name of ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN']) {
      const diagnosis = diagnosed({ env: { [name]: 'a login of the agent' } });
      const text = formatDiagnosis(diagnosis);
      const line = text.split('\n').find((shown) => shown.includes(name)) ?? '';
      assert.match(line, /\bclaude_sub\b.*\bapiKeyHelper\b/, name);
      assert.doesNotMatch(text, /a login of the agent/);
      assert.equal(diagnosis.ok, true, name);
    }
  });

  it('warns of a login in env beside an apiKeyHelper', () => {
    const env = { ANTHROPIC_API_KEY: 'a login of the agent' };
    assert.equal(warnings({ apiKeyHelper: helper, env }).length, 1);
  });

  it('names a variable Foedrum does not know, and not the origin-only address and default model beside it', () => {
    for (const name of ['MY_GATEWAY_TOKEN', 'LOG']) {
      const env = {
        ANTHROPIC_BASE_URL: 'https://gateway.example',
        ANTHROPIC_DEFAULT_OPUS_MODEL: 'opus',
        [name]: 'a value of its own',
      };
      warnsOf(env, name);
      assert.doesNotMatch(warnings({ env })[0]?.what ?? '', /ANTHROPIC_/, name);
    }
  });

  it('warns of a name that only looks like a default model or the address', () => {
    for (const name of [
      'ANTHROPIC_DEFAULT_MODEL',
      'ANTHROPIC_DEFAULT__MODEL',
      'ANTHROPIC_DEFAULT_OPUS_MODEL_NAME',
      'MY_ANTHROPIC_DEFAULT_OPUS_MODEL',
      'ANTHROPIC_SMALL_FAST_MODEL',
      'ANTHROPIC_BEDROCK_BASE_URL',
    ]) {
      warnsOf({ [name]: 'https://gateway.example' }, name);
    }
  });

  it('warns of an address with a user, a password, a path, a query or a fragment, each alone', () => {
    const made = ['made', 'up'].join('-');
    for (const address of [
      `https://${made}@gateway.example`,
      `https://:${made}@gateway.example`,
      'https://gateway.example/v1',
      'https://gateway.example//',
      `https://gateway.example?key=${made}`,
      `https://gateway.example#${made}`,
    ]) {
      addressed(address);
    }
  });

  it('warns of an address that cannot be parsed or is not http or https', () => {
    for (const address of [
      '',
      'gateway.example',
      'https://',
      'socks5://gateway.example',
      'ftp://gateway.example',
      'socks5+http://gateway.example',
    ]) {
      addressed(address);
    }
  });

  it('warns of a bare "?" or "#", a backslash and a port with no host in an address', () => {
    for (const address of [
      'https://gateway.example?',
      'https://gateway.example#',
      'https://gateway.example\\k',
      'https://:80',
    ]) {
      addressed(address);
    }
  });

  it('does not warn of an agent with no settings, an apiKeyHelper, an origin alone or default models', () => {
    const origins = [
      'https://gateway.example',
      'https://gateway.example/',
      'http://127.0.0.1:8080',
      'HTTPS://gateway.example',
      'https://gateway.example:443/',
    ];
    const models = { ANTHROPIC_DEFAULT_OPUS_MODEL: 'opus', ANTHROPIC_DEFAULT_HAIKU_MODEL: 'haiku' };
    assert.deepEqual(warnings(), []);
    assert.deepEqual(warnings({ apiKeyHelper: helper }), []);
    assert.deepEqual(warnings({ apiKeyHelper: helper, env: models }), []);
    for (const address of origins) {
      assert.deepEqual(warnings({ env: { ANTHROPIC_BASE_URL: address } }), [], address);
    }
  });

  it("does not warn of a login in another agent's env", () => {
    assert.deepEqual(warnings(undefined, { env: { ANTHROPIC_API_KEY: 'a login' } }), []);
  });
});

describe('doctor: the lines about the environment and the agent’s address', () => {
  const light = { models: { light: 'claude-haiku-5-5' }, efforts: { small: 'low' } };
  const sentTo = (address: string) => ({
    ...light,
    settings: { env: { ANTHROPIC_BASE_URL: address } },
  });
  const facts = (more: Partial<DoctorFacts> = {}): DoctorFacts => ({
    ...linux(),
    config: config(),
    models: agentsFile({ claude_sub: sentTo('https://sub.example') }),
    brewery: serveInputs().files.brewery,
    ...more,
  });
  const report = (given: DoctorFacts) => formatDiagnosis(diagnose(given));
  const withDefault = (more: Partial<DoctorFacts>): DoctorFacts => {
    const text = agentsFile({ claude_sub: sentTo('https://default.example') });
    const given = facts(more);
    return {
      ...given,
      brewery: {
        ...serveInputs().files.brewery,
        defaults: { brewers: [], models: { path: 'defaults/models.jsonc', text } },
      },
    };
  };

  it('names no address of a default when the Brewery’s models.jsonc cannot be read', () => {
    const shown = report(withDefault({ models: undefined, modelsUnreadable: 'EACCES' }));
    assert.match(shown, /models\.jsonc cannot be read/);
    assert.doesNotMatch(shown, /Model traffic/);
  });

  it('names no address when models.jsonc does not pass', () => {
    const shown = report(withDefault({ models: '{' }));
    assert.match(shown, /models\.jsonc/);
    assert.doesNotMatch(shown, /Model traffic/);
  });

  it('names no address when foedrum.jsonc does not read, so no agent is known', () => {
    const shown = report(facts({ config: '{' }));
    assert.match(shown, /foedrum\.jsonc/);
    assert.doesNotMatch(shown, /Model traffic|sub\.example/);
  });

  it('says an address set to nothing is no http address', () => {
    const models = agentsFile({ claude_sub: sentTo('') });
    assert.match(report(facts({ models })), /^Model traffic: .*\bnot an http\b/m);
  });

  it('reads an address spelled in lower case on Windows, where it is the same variable', () => {
    const env = { anthropic_base_url: 'https://lower.example' };
    const models = agentsFile({ claude_sub: { ...light, settings: { env } } });
    const shown = report(facts({ platform: 'win32', models }));
    assert.match(shown, /^Model traffic: https:\/\/lower\.example /m);
  });

  it('keeps a variable’s name on its one line', () => {
    const shown = report(facts({ ignoredVariables: ['ANTHROPIC_A\nIsolation: forged'] }));
    assert.doesNotMatch(shown, /^Isolation: forged/m);
    assert.match(shown, /^Ignored: .*ANTHROPIC_A/m);
  });
});
