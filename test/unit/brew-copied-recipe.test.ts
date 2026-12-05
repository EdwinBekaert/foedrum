// `foedrum brew` of a claimed issue routes by the recipe label copied onto its Brewery issue when it
// opened (ADR 0537): a copied label that names no recipe of the Brewery is refused, and a read of
// the new Brewery issue's labels that fails ends the run with its error. serve's shell with an
// in-memory store, a fake GitHub and the scripted runner; no process starts (ADR 0021).

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { BREW_EXIT, runBrew } from '../../src/cli/brew.ts';
import { type ServeSetup, serveSetup } from '../../src/cli/serve-config.ts';
import { brewFixture, request } from '../helpers/brew-fixture.ts';
import { behave } from '../helpers/fake-brewer-runner.ts';
import { ghOver } from '../helpers/fake-gh.ts';
import { type FakeGitHubApi, fakeGitHubApi } from '../helpers/fake-github-api.ts';
import { config, local, serveInputs } from '../helpers/serve-brewery.ts';

describe('runBrew of a claimed issue whose recipe label is copied (ADR 0537)', () => {
  const f = brewFixture();
  const { log, shell } = f;
  const web = { alias: 'web', intake: { labels: ['foedrum'] } };
  const targetSetup = (): ServeSetup => {
    const result = serveSetup(
      serveInputs({
        files: {
          ...serveInputs().files,
          config: config({}, web),
          local: local({ workRoot: f.dir.path }),
        },
      }),
    );
    return result.kind === 'ready' ? result.setup : assert.fail(JSON.stringify(result));
  };
  const issues = (label: string) => ({
    'acme/web': [
      { number: 7, labels: ['foedrum', label], author: 'ann', title: 'Dark', body: 'Dark.' },
    ],
  });
  const target = { ...request, target: { alias: 'web', issue: 7 } };
  const brew = (host: FakeGitHubApi) =>
    runBrew(targetSetup(), shell(behave.succeed(), { gh: ghOver(host.fetch).exec }), target);

  it('refuses a copied label that names no recipe of the Brewery, and routes nothing', async () => {
    const host = fakeGitHubApi({ login: 'ann', issues: issues('recipe:ghost') });
    const code = await brew(host);
    assert.equal(code, BREW_EXIT.refused, f.lines.join('\n'));
    assert.match(f.lines.at(-1) ?? '', /ghost/);
    assert.equal(log().state().batches.get('web-7')?.recipe, undefined);
    assert.deepStrictEqual(f.started, []);
  });

  it('routes a copied label that names a recipe of the Brewery: regression test', async () => {
    const host = fakeGitHubApi({ login: 'ann', issues: issues('recipe:stout') });
    assert.equal(await brew(host), 0, f.lines.join('\n'));
    assert.equal(log().state().batches.get('web-7')?.recipe?.name, 'stout');
  });

  it('ends with the error when the read of the new Brewery issue fails, routing nothing', async () => {
    const hosted: FakeGitHubApi = fakeGitHubApi({
      login: 'ann',
      issues: issues('recipe:stout'),
      instead: (method, url) =>
        method === 'GET' &&
        /^\/repos\/acme\/brewery\/issues\/\d+$/.test(url.pathname.toLowerCase()) &&
        (hosted.issues['acme/brewery'] ?? []).length > 0
          ? { status: 500, body: { message: 'Server Error' } }
          : undefined,
    });
    const code = await brew(hosted);
    assert.equal(code, BREW_EXIT.failed, f.lines.join('\n'));
    assert.match(f.lines.at(-1) ?? '', /^foedrum brew: GitHub answered 500 to the issue .*#1: /);
    assert.equal(log().state().batches.get('web-7')?.recipe, undefined);
    assert.deepStrictEqual(f.started, []);
  });
});
