// What a review's level and effort are refused for beside an effort the agent lacks, and which
// agent's checks the level of the `review` key is part of. No process starts.

import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, it } from 'node:test';
import { levelsInUse } from '../../src/cli/serve-config.ts';
import { reviewSessionOf } from '../../src/cli/serve-review.ts';
import type { ReviewSettings } from '../../src/engine/review-session.ts';
import type { Agent } from '../../src/schemas/models.ts';
import { fakeGit } from '../helpers/attempt-worktrees.ts';
import { agentsFile } from '../helpers/models.ts';
import { handHead, verdictBrewery, webCliConfig, webSetup } from '../helpers/review-verdict.ts';
import { settingsNow } from '../helpers/serve-brewery.ts';

describe('foedrum review --effort where the agent cannot be told', () => {
  const w = verdictBrewery();

  /** The command's refusal with `models` as the Brewery's models.jsonc and `fields` of its config. */
  const refusal = async (models: string, fields: Record<string, unknown> = {}): Promise<string> => {
    writeFileSync(join(w.f.dir.path, 'models.jsonc'), models);
    w.fields = fields;
    const count = w.events();
    const refused = await w.cli(['review', 'web#1', '--effort', 'small'], { cwd: w.f.dir.path });
    assert.equal(refused.exitCode, 1, refused.stderr);
    assert.equal(w.events(), count);
    return refused.stderr;
  };

  it('is refused with the problem of a models.jsonc that does not pass', async () => {
    assert.match(await refusal('{'), /models\.jsonc/);
  });

  it('is refused where foedrum.jsonc names an agent models.jsonc does not define', async () => {
    assert.match(await refusal('{}', { agent: 'nobody' }), /"nobody" is not defined/);
  });

  it('says an agent with no effort at all has none', async () => {
    const team = agentsFile({ team: { models: { light: 'haiku' }, efforts: {} } });
    assert.match(await refusal(team, { agent: 'team' }), /no effort "small": it has none/);
  });
});

describe('a review whose level the agent does not have when it starts', () => {
  /** The reason a review fails for on an agent with `models`, which starts no claude. */
  const reason = async (
    models: Agent['models'],
    review?: ReviewSettings['review'],
  ): Promise<string> => {
    // serve refuses a work root without its drive on Windows.
    const setup = webSetup(resolve('/work/root'));
    const session = reviewSessionOf({
      setup,
      git: fakeGit(() => assert.fail('no git command')).git,
      platform: 'linux',
      setupExec: async () => assert.fail('no setup'),
      exec: async () => assert.fail('no claude'),
    });
    const result = await session(
      {
        batchId: '12-1',
        pullRequest: 'https://github.com/acme/web/pull/1',
        head: handHead,
        inputs: { issue: '', pullRequest: '', comments: [], brief: '' },
        settings: {
          agent: setup.agent,
          agents: setup.agents,
          models: { kind: 'claude', models, efforts: { small: 'low' }, tasted: [] },
          repositories: setup.repositories,
          ...(review === undefined ? {} : { review }),
        },
      },
      new AbortController().signal,
    );
    return result.kind === 'failed' ? result.reason : assert.fail(result.kind);
  };

  it('fails naming the level the review key names, and runs on no other', async () => {
    assert.match(await reason({ strong: 'opus' }, { model: 'extreme' }), /level extreme/);
  });

  it('fails naming the levels it falls back on, where the agent has none of them', async () => {
    assert.match(await reason({ extreme: 'fable' }), /level strong or standard or light/);
  });
});

describe('the repository a review is of', () => {
  /**
   * The reason a review of `pullRequest` fails for, when serve started with `acme/web` and the
   * settings now list `now`. Its agent has no level a review runs on, so one that gets past the
   * repository fails naming the levels.
   */
  const reason = async (pullRequest: string, now: readonly string[]): Promise<string> => {
    const setup = webSetup(resolve('/work/root'));
    const session = reviewSessionOf({
      setup,
      git: fakeGit(() => assert.fail('no git command')).git,
      platform: 'linux',
      setupExec: async () => assert.fail('no setup'),
      exec: async () => assert.fail('no claude'),
    });
    const result = await session(
      {
        batchId: '12-1',
        pullRequest,
        head: handHead,
        inputs: { issue: '', pullRequest: '', comments: [], brief: '' },
        settings: settingsNow(setup, {
          models: {
            kind: 'claude',
            models: { extreme: 'fable' },
            efforts: { small: 'low' },
            tasted: [],
          },
          repositories: now.map((repo) => ({ repo, tools: [] })),
        }),
      },
      new AbortController().signal,
    );
    return result.kind === 'failed' ? result.reason : assert.fail(result.kind);
  };

  it('is found when the address writes it with other capitals', async () => {
    const said = await reason('https://github.com/Acme/Web/pull/1', ['acme/web']);

    assert.match(said, /level strong or standard or light/);
  });

  it('is refused when the settings no longer list it', async () => {
    const said = await reason('https://github.com/acme/web/pull/1', []);

    assert.match(said, /acme\/web is no repository of this Brewery/);
  });

  it('is refused when serve did not start with it, though the settings list it now', async () => {
    const said = await reason('https://github.com/acme/api/pull/1', ['acme/web', 'acme/api']);

    assert.match(said, /acme\/api is no repository of this Brewery/);
  });
});

describe("the review key's level among the levels in use", () => {
  const config = webCliConfig({ review: { model: 'extreme' } });

  it("is one of the Brewery's agent, beside the Barkeeper's", () => {
    assert.deepEqual(levelsInUse(['light'], config, 'claude_sub'), ['light', 'extreme', 'strong']);
  });

  it('is one of the agent foedrum.jsonc names, not only of the default one', () => {
    const named = webCliConfig({ agent: 'team', review: { model: 'extreme' } });
    assert.deepEqual(levelsInUse(['light'], named, 'team'), ['light', 'extreme', 'strong']);
  });

  it('is none of another agent', () => {
    assert.deepEqual(levelsInUse(['light'], config, 'other'), ['light']);
  });

  it('stays one where the Barkeeper is turned off', () => {
    const off = webCliConfig({
      review: { model: 'extreme' },
      turnedOff: { brewers: ['barkeeper'] },
    });
    assert.deepEqual(levelsInUse(['light'], off, 'claude_sub'), ['light', 'extreme']);
  });
});
