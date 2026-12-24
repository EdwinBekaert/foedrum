// The edges of the two rules on an agent's env: which of it counts as a login, and what doctor says
// of its address.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { type DoctorFacts, diagnose, formatDiagnosis } from '../../src/cli/doctor.ts';
import { holdsLogin } from '../../src/schemas/attempt-settings.ts';
import { linux } from '../helpers/doctor-facts.ts';
import { agentsFile } from '../helpers/models.ts';
import { config, serveInputs } from '../helpers/serve-brewery.ts';

describe('holdsLogin: an address judged as it is written', () => {
  const addressed = (address: string) => holdsLogin({ env: { ANTHROPIC_BASE_URL: address } });

  it('counts a bare "?" or "#", a backslash and a port with no host as a login', () => {
    for (const address of [
      'https://gateway.example?',
      'https://gateway.example#',
      'https://gateway.example\\k',
      'https://:80',
    ]) {
      assert.equal(addressed(address), true, address);
    }
  });

  it('takes an upper-case scheme and a named default port as an origin', () => {
    for (const address of ['HTTPS://gateway.example', 'https://gateway.example:443/']) {
      assert.equal(addressed(address), false, address);
    }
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
