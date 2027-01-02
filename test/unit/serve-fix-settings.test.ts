// Which repository a small fix is of, once the settings changed while serve runs. Every case ends
// before a worktree, a brewer or git is asked for.

import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import { fixSessionOf } from '../../src/cli/serve-fix.ts';
import { settingsNow, workRootSetup } from '../helpers/serve-brewery.ts';

describe('the repository a small fix is of', () => {
  /** A fix of `pullRequest` when the settings now list `now`; asking for an agent ends it. */
  const fix = (pullRequest: string, now: readonly string[]) => {
    const setup = workRootSetup(resolve('made-up', 'work'));
    const session = fixSessionOf({
      setup,
      git: async () => assert.fail('no git command'),
      platform: 'linux',
      worktrees: async () => assert.fail('no worktree'),
      runner: () => assert.fail('no brewer'),
      choose: async () => {
        throw new Error('an agent is asked for');
      },
    });
    const settings = settingsNow(setup, {
      repositories: now.map((repo) => ({ repo, tools: [] })),
    });
    return session(
      {
        batchId: '12-1',
        pullRequest,
        head: '12'.repeat(20),
        brewer: 'cellarman',
        order: 'Inline the helper halve.',
        settings,
      },
      new AbortController().signal,
    );
  };

  it('is found when the address writes it with other capitals', async () => {
    await assert.rejects(
      fix('https://github.com/Acme/Web/pull/1', ['acme/web']),
      /an agent is asked for/,
    );
  });

  it('is refused when only the settings of now list it, not those serve started with', async () => {
    await assert.rejects(
      fix('https://github.com/acme/api/pull/1', ['acme/api']),
      /acme\/api is no repository of this Brewery/,
    );
  });

  it('is refused when the settings no longer list it', async () => {
    await assert.rejects(
      fix('https://github.com/acme/web/pull/1', []),
      /acme\/web is no repository of this Brewery/,
    );
  });
});
