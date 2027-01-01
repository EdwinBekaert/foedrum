// The model level and effort of a review: foedrum.jsonc's `review` key, the `--effort` of one
// `foedrum review`, and what the record says it ran at. The setting's choice on the real review
// session over a fake git and a fake claude; the command and the record through runCli and
// runServe on a fake GitHub. No process starts.

import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { type Choose, createAgentChain } from '../../src/cli/agent-chain.ts';
import { reviewSessionOf } from '../../src/cli/serve-review.ts';
import type { ReviewRequest, ReviewSettings } from '../../src/engine/review-session.ts';
import type { Agent } from '../../src/schemas/models.ts';
import { AUTH, answered } from '../helpers/agent-checks.ts';
import { fakeGit, ok } from '../helpers/attempt-worktrees.ts';
import { agentsFile, CLAUDE_EFFORTS, claudeModels } from '../helpers/models.ts';
import { reviewRecord, reviewStream, verdictBrewery, webSetup } from '../helpers/review-verdict.ts';

const H1 = '1a2b3c4d'.repeat(5);
const H2 = '5e6f7a8b'.repeat(5);
const H3 = '9c0d1e2f'.repeat(5);
const BASE = 'b'.repeat(40);

const REQUEST: ReviewRequest = {
  batchId: '12-1',
  pullRequest: 'https://github.com/acme/web/pull/1',
  head: H1,
  inputs: { issue: 'Add a --json flag.', pullRequest: '', comments: [], brief: '' },
};

const LIGHT = 'claude-haiku-5-5';
const STANDARD = 'claude-sonnet-5-6';
const STRONG = 'claude-opus-5-6';
const MODELS = { light: LIGHT, standard: STANDARD, strong: STRONG };

describe('the model level and effort of a review', () => {
  const w = verdictBrewery();

  /** serve's setup with foedrum.jsonc's `fields`, its agent mapping `models` and `efforts`. */
  const brewery = (
    fields: Record<string, unknown> = {},
    models: Record<string, string> = MODELS,
    efforts: Record<string, string> = CLAUDE_EFFORTS,
  ): void => {
    w.f.setup = webSetup(w.f.dir.path, fields, agentsFile({ claude_sub: { models, efforts } }));
    w.fields = fields;
  };

  type Started = { model: string; effort: string };

  /** The review session on the present setup, noting in `started` what each claude was given. */
  const sessionNoting = (started: Started[], choose?: Choose) => {
    const { git } = fakeGit((cwd, args) => {
      if (args.includes('diff')) return ok('src/price.js\0');
      if (args.includes('--git-common-dir')) return ok(`${join(cwd, '.git')}\n`);
      if (args.includes('--is-ancestor')) return ok('');
      if (args.includes('merge-base') || args.includes('rev-parse')) return ok(`${BASE}\n`);
      return undefined;
    });
    return reviewSessionOf({
      setup: w.f.setup,
      git,
      platform: 'linux',
      choose,
      setupExec: async () => assert.fail('the repository has no setup'),
      exec: async (_file, args) => {
        const after = (option: string): string => args[args.indexOf(option) + 1] ?? '';
        started.push({ model: after('--model'), effort: after('--effort') });
        const answered = { type: 'result', structured_output: reviewRecord() };
        const stdout = `${reviewStream}\n${JSON.stringify(answered)}\n`;
        return { exitCode: 0, stdout, stderr: '', output: '' };
      },
    });
  };

  /** One review on the session itself; answers what each claude it started was given. */
  const reviewedBySession = async (): Promise<Started[]> => {
    const started: Started[] = [];
    const result = await sessionNoting(started)(REQUEST, new AbortController().signal);
    assert.equal(result.kind, 'done', JSON.stringify(result));
    return started;
  };

  /** One run of serve; answers the model and effort each claude it started was given. */
  const run = async (): Promise<Started[]> => {
    const started: Started[] = [];
    const running: Promise<unknown>[] = [];
    const session = sessionNoting(started);
    await w.serve(
      {
        reviewSession: (request, signal) => {
          const result = session(request, signal);
          running.push(result);
          return result;
        },
      },
      {
        each: async () => {
          await Promise.all(running);
        },
      },
    );
    return started;
  };

  /** Asks for a review of the present head with `flags`, which must be taken. */
  const ask = async (...flags: string[]): Promise<void> => {
    const asked = await w.cli(['review', w.target(), ...flags]);
    assert.equal(asked.exitCode, 0, asked.stderr);
  };
  /** Serve brews the pull request, then one review of it is asked for with `flags` and run. */
  const reviewed = async (...flags: string[]) => {
    await w.serve();
    await ask(...flags);
    return run();
  };

  it('a review runs at the model level and effort foedrum.jsonc names', async () => {
    brewery({ review: { model: 'light', effort: 'larger' } });
    assert.deepEqual(await reviewedBySession(), [{ model: LIGHT, effort: 'high' }]);
  });

  it('a review key with a level alone keeps the effort a review runs at without it', async () => {
    brewery({ review: { model: 'light' } });
    assert.deepEqual(await reviewedBySession(), [{ model: LIGHT, effort: 'medium' }]);
  });

  it('a review key with an effort alone keeps the level a review runs on without it', async () => {
    brewery({ review: { effort: 'larger' } });
    assert.deepEqual(await reviewedBySession(), [{ model: STRONG, effort: 'high' }]);
  });

  it('without the setting a review runs as before', async () => {
    brewery();
    assert.deepEqual(await reviewedBySession(), [{ model: STRONG, effort: 'medium' }]);
  });

  it('without the setting a review runs on the next level an agent without strong names', async () => {
    brewery({}, { light: LIGHT, standard: STANDARD });
    assert.deepEqual(await reviewedBySession(), [{ model: STANDARD, effort: 'medium' }]);
  });

  it('an effort named on foedrum review counts for that review only', async () => {
    brewery({ review: { model: 'light', effort: 'small' } });
    assert.deepEqual(await reviewed('--effort', 'larger'), [{ model: LIGHT, effort: 'high' }]);
    await ask();
    assert.deepEqual(await run(), [{ model: LIGHT, effort: 'low' }]);
  });

  it('an effort named on foedrum review counts for a review of named files', async () => {
    brewery();
    assert.deepEqual(await reviewed('--files', 'src/price.js', '--effort', 'larger'), [
      { model: STRONG, effort: 'high' },
    ]);
    assert.match(await w.show(), /named files only: src\/price\.js/);
  });

  it('an effort named on foedrum review counts for a follow-up review', async () => {
    brewery();
    await w.serve();
    w.pushByHand(H1);
    await w.serve();
    await ask();
    await run();
    w.pushByHand(H2);
    await w.serve();

    await ask('--follow-up', '--effort', 'larger');
    assert.deepEqual(await run(), [{ model: STRONG, effort: 'high' }]);
    assert.match(await w.show(), /Follow-up review/);
  });

  it('an effort the agent does not have is refused', async () => {
    const team = { models: MODELS, efforts: { small: 'low', moderate: 'medium' } };
    writeFileSync(join(w.f.dir.path, 'models.jsonc'), agentsFile({ team }));
    await w.serve();
    w.fields = { agent: 'team' };
    const inBrewery = { cwd: w.f.dir.path };
    const count = w.events();

    const refused = await w.cli(['review', w.target(), '--effort', 'larger'], inBrewery);
    assert.equal(refused.exitCode, 1, refused.stderr);
    assert.match(refused.stderr, /\blarger\b/);
    assert.match(refused.stderr, /\bsmall\b/);
    assert.match(refused.stderr, /\bmoderate\b/);
    assert.doesNotMatch(refused.stderr, /\bfull\b/);
    assert.equal(w.events(), count);

    const taken = await w.cli(['review', w.target(), '--effort', 'moderate'], inBrewery);
    assert.equal(taken.exitCode, 0, taken.stderr);
  });

  it('a review whose effort the agent no longer has when it starts fails naming those it has, and starts no claude', async () => {
    brewery({}, MODELS, { small: 'low', moderate: 'medium' });
    await w.serve();
    // The command reads Foedrum's own agent, which has the effort; the one serve runs does not.
    await ask('--effort', 'larger');

    assert.deepEqual(await run(), []);
    assert.match(await w.show(), /It failed: .*\blarger\b.*\bsmall, moderate\b/);
  });

  describe("while the Brewery's agent is logged out", () => {
    /** A backup with a login of its own, whose models are named after it. */
    const backup = (name: string, over: Partial<Agent> = {}): Agent => ({
      ...claudeModels({ strong: `${name}-strong`, light: `${name}-light` }),
      settings: { apiKeyHelper: '/home/ann/bin/key-helper' },
      ...over,
    });

    /** One review on a logged out agent whose backups are `first`, then `second`. */
    const onChain = async (
      { first, second }: { first: Agent; second: Agent },
      { review, effort }: Pick<ReviewSettings, 'review'> & Pick<ReviewRequest, 'effort'>,
    ) => {
      brewery();
      const { setup } = w.f;
      const main: Agent = { ...claudeModels(MODELS), backup: 'first' };
      const choose = createAgentChain({
        setup,
        exec: async (_file, args) =>
          args[0] === 'auth' ? AUTH.loggedOut : answered(0, '2.1.350 (Claude Code)\n'),
        clock: () => new Date('2027-01-04T10:00:00Z'),
        events: () => [],
      });
      const started: Started[] = [];
      const settings: ReviewSettings = {
        agent: 'main',
        agents: { main, first: { ...first, backup: 'second' }, second },
        models: main,
        repositories: setup.repositories,
        ...(review === undefined ? {} : { review }),
      };
      const request = { ...REQUEST, settings, ...(effort === undefined ? {} : { effort }) };
      const result = await sessionNoting(started, choose)(request, new AbortController().signal);
      return { result, started };
    };
    const few: Agent['efforts'] = { small: 'low', moderate: 'medium' };

    it('a backup without the level the review key names is skipped and the next one is used', async () => {
      const first = backup('first', { models: { strong: 'first-strong' } });
      const { started } = await onChain(
        { first, second: backup('second') },
        { review: { model: 'light' } },
      );
      assert.deepEqual(started, [{ model: 'second-light', effort: 'medium' }]);
    });

    for (const [by, named] of [
      ['the review key', { review: { effort: 'larger' } }],
      ['--effort', { effort: 'larger' }],
    ] as const) {
      it(`a backup without the effort ${by} names is skipped and the next one is used`, async () => {
        const first = backup('first', { efforts: few });
        const { started } = await onChain({ first, second: backup('second') }, named);
        assert.deepEqual(started, [{ model: 'second-strong', effort: 'high' }]);
      });
    }

    it('a first backup without the moderate effort is used when no effort is named', async () => {
      const first = backup('first', { efforts: { small: 'low' } });
      const { started } = await onChain({ first, second: backup('second') }, {});
      assert.deepEqual(started, [{ model: 'first-strong', effort: 'low' }]);
    });

    it('a review whose effort every backup lacks fails naming the efforts each has', async () => {
      const first = backup('first', { efforts: few });
      const second = backup('second', { efforts: { full: 'max' } });
      const { result, started } = await onChain({ first, second }, { effort: 'larger' });
      assert.deepEqual(started, []);
      const reason = result.kind === 'failed' ? result.reason : assert.fail(result.kind);
      assert.match(reason, /agent main cannot serve: claude is not logged in/);
      assert.match(reason, /agent first cannot serve: .*"larger".*\bsmall, moderate\b/);
      assert.match(reason, /agent second cannot serve: .*"larger".*\bfull\b/);
    });
  });

  it('the record of a review names the level and effort it ran at', async () => {
    /** `--show`, of one head and so of one review, names `level` and `effort` and no other. */
    const names = async (level: string, effort: string): Promise<void> => {
      // What the setting says later is not what this review ran at.
      w.fields = { review: { model: 'extreme', effort: 'full' } };
      const shown = await w.show();
      const words = shown.match(/\b(light|standard|strong|extreme)\b/g) ?? [];
      assert.deepEqual([...new Set(words)], [level], shown);
      const efforts = shown.match(/\b(small|moderate|larger|full)\b/g) ?? [];
      assert.deepEqual([...new Set(efforts)], [effort], shown);
    };
    /** Serve takes `head`, then a review of it is asked for with `flags` and run. */
    const reviewedAt = async (head: string, ...flags: string[]): Promise<void> => {
      w.pushByHand(head);
      await w.serve();
      await ask(...flags);
      await run();
    };

    brewery();
    await reviewed();
    await names('strong', 'moderate');

    brewery();
    await reviewedAt(H1, '--effort', 'larger');
    await names('strong', 'larger');

    brewery({ review: { model: 'light', effort: 'small' } });
    await reviewedAt(H2);
    await names('light', 'small');

    brewery({}, { light: LIGHT, standard: STANDARD });
    await reviewedAt(H3);
    await names('standard', 'moderate');
  });
});
