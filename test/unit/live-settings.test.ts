// What serve takes over from changed files and what it keeps until a restart, and the line it says of
// each change: the parts serve's own tests of the takeover do not reach. Files held in memory and a
// clock the test moves; no watcher.

import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { generations } from '../../src/cli/generations.ts';
import { liveSettings, QUIET_MS } from '../../src/cli/live-settings.ts';
import { type ServeInputs, serveSetup } from '../../src/cli/serve-config.ts';
import { setupFilesIn } from '../../src/cli/setup-files.ts';
import { attemptOf, isOver } from '../../src/engine/driver.ts';
import { effectKey } from '../../src/engine/effect-key.ts';
import { keyOwners, UnreadSources } from '../../src/engine/effects.ts';
import { fold } from '../../src/engine/fold.ts';
import { removeTree } from '../../src/platform/remove.ts';
import { repositoryChecks, repositoryConfig } from '../helpers/brewery-config.ts';
import { fakeSettings } from '../helpers/fake-settings.ts';
import { agentsFile } from '../helpers/models.ts';
import { attemptOf as endedAttempt, orderedEvents } from '../helpers/rewind-events.ts';
import {
  brewer,
  clone,
  config,
  local,
  serveInputs,
  workRootSetup,
} from '../helpers/serve-brewery.ts';
import { makeTempDir, type TempDir } from '../helpers/temp-dir.ts';

type Files = ServeInputs['files'];

const webChecks = repositoryChecks({ test: 'npm test' });
/** The repository the Brewery starts with, polled for issues, and one in a managed clone. */
const web = (fields: Record<string, unknown> = {}) =>
  repositoryConfig({
    checks: webChecks,
    tools: ['Bash(npm test*)'],
    alias: 'web',
    intake: { labels: ['foedrum'] },
    ...fields,
  });
const api = (fields: Record<string, unknown> = {}) =>
  repositoryConfig({ source: 'managed', ...fields });

const saved = (fields: Record<string, unknown> = {}): string =>
  config({ repositories: { 'acme/web': web(), 'acme/api': api() }, ...fields });

const files = (more: Partial<Files> = {}): Files => ({
  ...serveInputs().files,
  config: saved(),
  ...more,
});

const SUB = { models: { light: 'sub-light' }, efforts: { small: 'low' } };
const agents = (sub: Record<string, unknown> = {}, others: Record<string, unknown> = {}) =>
  agentsFile({
    claude_sub: { ...SUB, ...sub },
    ...(others as Record<string, Record<string, unknown>>),
  });

/** Serve's settings over `start`: `take` writes files and gives what serve says once they are quiet. */
const following = (start: Files) => {
  const result = serveSetup(serveInputs({ files: start }));
  assert.equal(result.kind, 'ready', result.kind === 'refused' ? result.problems.join('\n') : '');
  const started = result.kind === 'ready' ? result.setup : assert.fail();
  let now = 0;
  const watched = fakeSettings(start);
  const live = liveSettings(started, watched.settings, () => new Date(now));
  live.watch();
  /** What serve says at a tick `ms` later. */
  const tick = (ms: number): string[] => {
    now += ms;
    return live.look();
  };
  const take = (next: Partial<Files>): string[] => {
    watched.write(next);
    return tick(QUIET_MS);
  };
  return { live, started, watched, tick, take };
};

describe('liveSettings: what only a restart changes', () => {
  it('goes on with a repository taken out of foedrum.jsonc, its intake too, and asks a restart', () => {
    const serve = following(files());
    const lines = serve.take({ config: saved({ repositories: { 'acme/api': api() } }) });
    assert.match(lines.join('\n'), /^repositories\.acme\/web .* needs a restart$/);
    const now = serve.live.setup();
    assert.deepStrictEqual(
      now.repositories.map(({ repo }) => repo),
      ['acme/web', 'acme/api'],
    );
    assert.deepStrictEqual(
      now.intake.repositories.map(({ repo, alias }) => [repo, alias]),
      [['acme/web', 'web']],
    );
  });

  it('goes on with the last good settings of a repository taken out, not those of its start', () => {
    const serve = following(files());
    const changed = web({
      checks: repositoryChecks({ test: 'npm run all' }),
      intake: { labels: ['brew-me'] },
    });
    serve.take({ config: saved({ repositories: { 'acme/web': changed, 'acme/api': api() } }) });
    const before = serve.live.setup();
    assert.equal(before.repositories[0]?.checks.test, 'npm run all');
    const lines = serve.take({ config: saved({ repositories: { 'acme/api': api() } }) });
    assert.match(lines.join('\n'), /^repositories\.acme\/web .* needs a restart$/);
    const now = serve.live.setup();
    assert.deepStrictEqual(now.repositories, before.repositories);
    assert.deepStrictEqual(now.intake.repositories, before.intake.repositories);
    assert.notDeepStrictEqual(now.intake.repositories, serve.started.intake.repositories);
  });

  it('asks a restart for the other base of a repository taken out and added back', () => {
    const serve = following(files());
    serve.take({ config: saved({ repositories: { 'acme/api': api() } }) });
    const back = saved({ repositories: { 'acme/web': web({ base: 'next' }), 'acme/api': api() } });
    const line = 'repositories.acme/web.base origin/main -> origin/next needs a restart';
    assert.deepStrictEqual(serve.take({ config: back }), [line]);
    assert.equal(serve.live.setup().repositories[0]?.base, 'origin/main');
  });

  it('asks nothing for a repository taken out and added back as it was', () => {
    const serve = following(files());
    const lines = serve.take({ config: saved({ repositories: { 'acme/api': api() } }) });
    assert.match(lines.join('\n'), /needs a restart$/);
    assert.deepStrictEqual(serve.take({ config: saved() }), []);
  });

  it('keeps the alias and the clone it started with, and takes the other fields over', () => {
    const serve = following(files());
    const repositories = {
      'acme/web': web({ alias: 'www', checks: repositoryChecks({ test: 'npm run all' }) }),
      'acme/api': api(),
    };
    const lines = serve.take({
      config: saved({ repositories }),
      local: local({ clones: { 'acme/web': `${clone}-moved` } }),
    });
    // Once, as what needs a restart: never also as taken over.
    assert.deepStrictEqual(
      lines.filter((line) => line.includes('.alias')),
      ['repositories.acme/web.alias web -> www needs a restart'],
    );
    assert.match(lines.join('\n'), /repositories\.acme\/web\.clone .*-moved needs a restart/);
    assert.ok(lines.includes('repositories.acme/web.checks.test npm test -> npm run all'));
    const now = serve.live.setup();
    const kept = now.repositories[0];
    assert.equal(kept?.alias, 'web');
    assert.equal(kept?.clone, serve.started.repositories[0]?.clone);
    assert.equal(kept?.checks.test, 'npm run all');
    assert.deepStrictEqual(
      now.intake.repositories.map(({ alias }) => alias),
      ['web'],
    );
  });

  it('keeps the GitHub host it started with when githubApi changes, and asks a restart', () => {
    const serve = following(files());
    const githubApi = 'https://ghe.example/api/v3';
    assert.deepStrictEqual(serve.take({ config: saved({ githubApi }) }), [
      `githubApi none -> ${githubApi} needs a restart`,
    ]);
    assert.deepStrictEqual(serve.live.setup().github, serve.started.github);
  });

  it("keeps Foedrum's own defaults as it started with them when it takes other files over", () => {
    const withDefault = (lens: string, users: string[]): Partial<Files> => ({
      config: saved({ users }),
      brewery: {
        ...serveInputs().files.brewery,
        defaults: {
          lenses: [{ path: 'defaults/lenses/diff/own-lens.md', text: `# Own\n\n${lens}` }],
        },
      },
    });
    const start = files(withDefault('One.', ['ann']));
    const serve = following(start);
    const lines = serve.take(withDefault('Two.', ['ann', 'bo']));
    assert.deepStrictEqual(lines, ['users ann -> ann, bo']);
    assert.deepStrictEqual(
      serve.live.setup().files.brewery.defaults,
      start.brewery.defaults,
      'the defaults of another Foedrum were taken over',
    );
  });

  it('polls no repository that had no alias at the start, though it gets an intake', () => {
    const serve = following(files());
    const repositories = {
      'acme/web': web(),
      'acme/api': api({ alias: 'api', intake: { labels: ['foedrum'] } }),
    };
    const lines = serve.take({ config: saved({ repositories }) });
    assert.ok(lines.includes('repositories.acme/api.intake none -> {"labels":["foedrum"]}'));
    assert.deepStrictEqual(
      serve.live.setup().intake.repositories.map(({ repo }) => repo),
      ['acme/web'],
    );
  });
});

describe('liveSettings: at a later takeover', () => {
  it('takes over the schedules, but one of a repository serve does not serve yet', () => {
    const serve = following(files());
    const repositories = { 'acme/web': web(), 'acme/api': api(), 'acme/docs': api() };
    const schedule = { recipe: 'stout', every: '7d' };
    const schedules = [
      { ...schedule, repository: 'acme/docs' },
      schedule,
      { ...schedule, repository: 'acme/web' },
    ];
    serve.take({ config: saved({ repositories, schedules }) });
    assert.deepStrictEqual(
      serve.live.setup().schedules.map(({ repository }) => repository),
      [undefined, 'acme/web'],
    );
  });

  it('asks a restart for a setting once, not again when another one changes', () => {
    const serve = following(files());
    const first = serve.take({ config: saved({ brewery: 'Acme/Cellar' }) });
    assert.ok(
      first.includes('brewery Acme/Brewery -> Acme/Cellar needs a restart'),
      first.join('\n'),
    );
    const config = saved({ brewery: 'Acme/Cellar', users: ['ann', 'bo'] });
    assert.deepStrictEqual(serve.take({ config }), ['users ann -> ann, bo']);
  });

  it('names a mistake again when it comes back after it was mended', () => {
    const serve = following(files());
    const broken = { config: saved({ agent: 'nobody' }) };
    const named = /the agent "nobody" is not defined/;
    assert.match(serve.take(broken).join('\n'), named);
    assert.deepStrictEqual(serve.take({ config: saved() }), []);
    assert.match(serve.take(broken).join('\n'), named);
  });

  it('says again that the files cannot be read when that comes back after a read', () => {
    const serve = following(files());
    const busy = new Error('EBUSY: resource busy or locked');
    serve.watched.fail(busy);
    assert.match(serve.tick(QUIET_MS).join('\n'), /cannot be read: EBUSY/);
    serve.watched.fail(undefined);
    assert.deepStrictEqual(serve.tick(QUIET_MS), []);
    serve.watched.fail(busy);
    assert.match(serve.tick(QUIET_MS).join('\n'), /cannot be read: EBUSY/);
  });

  it('forgets an unreported change that was undone: made again, it is read twice before it counts', () => {
    const serve = following(files());
    const changed = { config: saved({ users: ['ann', 'bo'] }) };
    assert.deepStrictEqual(serve.tick(0), []);
    serve.watched.change(changed);
    assert.deepStrictEqual(serve.tick(60_000), [], 'the slow check reads it first');
    serve.watched.change({ config: saved() });
    assert.deepStrictEqual(serve.tick(5000), []);
    serve.watched.change(changed);
    // The files are read by the slow check alone again, not at every tick.
    assert.deepStrictEqual(serve.tick(5000), []);
    assert.deepStrictEqual(serve.tick(60_000), []);
    assert.deepStrictEqual(serve.tick(5000), ['users ann -> ann, bo']);
  });

  it('counts an unreported change at the next tick after the slow check first read it', () => {
    const start = files();
    const result = serveSetup(serveInputs({ files: start }));
    assert.ok(result.kind === 'ready');
    let now = 0;
    const watched = fakeSettings(start);
    const live = liveSettings(result.setup, watched.settings, () => new Date(now));
    assert.deepStrictEqual(live.look(), []);
    watched.change({ config: saved({ users: ['ann', 'bo'] }) });
    // Two ticks within the minute: were the files read at every tick, the second would take it over.
    now += 5000;
    assert.deepStrictEqual(live.look(), []);
    now += 5000;
    assert.deepStrictEqual(live.look(), []);
    now = 60_000;
    assert.deepStrictEqual(live.look(), []);
    now += 5000;
    assert.deepStrictEqual(live.look(), ['users ann -> ann, bo']);
  });
});

describe('liveSettings: each change in a line', () => {
  it('words a list, a switch and a value there was none of', () => {
    const serve = following(files());
    const repositories = {
      'acme/web': web({ checks: repositoryChecks({ test: 'npm test', build: 'npm run build' }) }),
      'acme/api': api(),
    };
    const lines = serve.take({
      config: saved({ repositories, users: ['ann', 'bo'], webAccess: false }),
    });
    assert.ok(lines.includes('users ann -> ann, bo'), lines.join('\n'));
    assert.ok(lines.includes('webAccess true -> false'), lines.join('\n'));
    assert.ok(
      lines.includes('repositories.acme/web.checks.build null -> npm run build'),
      lines.join('\n'),
    );
  });

  it('leaves the values out of a line that looks like it holds a secret', () => {
    const keyLike = ['ghp', 'a1B2c3D4e5'.repeat(4)].join('_');
    const serve = following(files());
    const repositories = {
      'acme/web': web({ checks: repositoryChecks({ test: `npm test -- ${keyLike}` }) }),
      'acme/api': api(),
    };
    const lines = serve.take({ config: saved({ repositories }) });
    assert.deepStrictEqual(lines, ['repositories.acme/web.checks.test changed']);
  });

  it('says that the notify command changed, never the command, and the quiet hours', () => {
    const named = (fields: Record<string, unknown>) => ({ local: local(fields) });
    const serve = following(files());
    assert.deepStrictEqual(serve.take(named({ notify: 'send TOPIC' })), ['notify changed']);
    assert.equal(serve.live.setup().notify?.command, 'send TOPIC');
    const hours = { from: '22:00', to: '07:00' };
    assert.deepStrictEqual(serve.take(named({ notify: 'send OTHER', quietHours: hours })), [
      'notify changed',
      'quietHours none -> {"from":"22:00","to":"07:00"}',
    ]);
    const later = { ...hours, from: '23:00' };
    assert.deepStrictEqual(serve.take(named({ notify: 'send OTHER', quietHours: later })), [
      'quietHours.from 22:00 -> 23:00',
    ]);
    assert.deepStrictEqual(serve.take(named({})), [
      'notify changed',
      'quietHours {"from":"23:00","to":"07:00"} -> none',
    ]);
    assert.equal(serve.live.setup().notify, undefined);
  });

  it('names an agent added, removed or tasted, and only the name of a changed setting', () => {
    const serve = following(files({ models: agents() }));
    assert.deepStrictEqual(serve.take({ models: agents({}, { claude_api: SUB }) }), [
      'models.jsonc: claude_api added',
    ]);
    assert.deepStrictEqual(serve.take({ models: agents() }), ['models.jsonc: claude_api removed']);
    const tasted = [
      {
        brewer: 'cellarman',
        recipe: 'stout',
        level: 'light',
        effort: 'small',
        model: 'sub-light',
        passed: 9,
        runs: 10,
        baseline: { passed: 8, runs: 10, model: 'sub-older' },
        tokensPerOrder: 4,
        tokensPerOrderSplit: { output: 1, cacheRead: 1, cacheWrite: 1, input: 1 },
        date: '2026-11-20',
      },
    ];
    assert.deepStrictEqual(serve.take({ models: agents({ tasted }) }), [
      'models.jsonc: claude_sub tasted changed',
    ]);
    const settings = { apiKeyHelper: '/usr/local/bin/helper' };
    assert.deepStrictEqual(serve.take({ models: agents({ tasted, settings }) }), [
      'models.jsonc: claude_sub apiKeyHelper changed',
    ]);
  });

  it('says why a house rule it can no longer read cannot be read, not that it changed', () => {
    const path = 'house-yeast/one-rule.md';
    const serve = following(files({ houseYeast: [{ path, text: 'Not read at a start.' }] }));
    assert.deepStrictEqual(serve.take({ houseYeast: [{ path, unreadable: 'EACCES' }] }), [
      'house rule one-rule cannot be read: EACCES',
    ]);
  });

  /** The Brewery's recipes and brewers, the brewer's instructions starting with `words`. */
  const breweryFiles = (words = 'Brew the order in', lens = 'One.') => ({
    ...serveInputs().files.brewery,
    brewers: [
      { path: 'brewers/cellarman.md', text: brewer.replace('Brew the order in', () => words) },
    ],
    lenses: [{ path: 'lenses/diff/own-lens.md', text: `# Own\n\n${lens}` }],
  });

  it('names a changed brewer', () => {
    const serve = following(files({ brewery: breweryFiles() }));
    assert.deepStrictEqual(serve.take({ brewery: breweryFiles('Brew with care') }), [
      'brewer cellarman changed',
    ]);
  });

  it('names a changed lens', () => {
    const serve = following(files({ brewery: breweryFiles() }));
    const brewery = breweryFiles('Brew the order in', 'Two.');
    assert.deepStrictEqual(serve.take({ brewery }), ['lens diff/own-lens changed']);
  });

  it('names a changed test map', () => {
    const map = (area: string) => [
      { path: 'test-maps/acme/web.jsonc', text: JSON.stringify({ modules: [area] }) },
    ];
    const repositories = { 'acme/web': web({ testMap: 'brewery' }), 'acme/api': api() };
    const serve = following(files({ config: saved({ repositories }), testMaps: map('one') }));
    assert.deepStrictEqual(serve.take({ testMaps: map('two') }), ['test map of acme/web changed']);
  });
});

describe('the parts a driver keeps of its settings', () => {
  it('lets go of what an attempt that is over began with, and keeps the rest', () => {
    const first = workRootSetup(resolve('work'));
    let setup = first;
    const over = { batchId: '12-1', stepId: 'brew', attempt: 1 };
    const running = { batchId: '12-1', stepId: 'taste', attempt: 1 };
    // The log as the driver reads it: brew finished, and was never abandoned.
    const state = fold([
      ...orderedEvents,
      ...endedAttempt('brew', 1),
      ...endedAttempt('taste', 1).slice(0, -1),
    ]);
    const built = generations(
      () => setup,
      (made) => made,
      (ref) => isOver(attemptOf(state, ref)),
    );
    built.begin(over);
    built.begin(running);
    setup = { ...first };
    assert.equal(built.current(), setup);
    assert.equal(built.of(over), setup);
    assert.equal(built.of(running), first);
  });

  it('applies no key that nothing gave', async () => {
    await assert.rejects(keyOwners().target.apply('1-1/brew/1/push'), /No effect .* is due/);
  });

  it('applies a key read before another source threw, on the target that gave it', async () => {
    const key = { batchId: '1-1', stepId: 'brew', attempt: 1, effect: 'push' };
    const target = { find: async () => undefined, apply: async () => 'applied' };
    const owners = keyOwners();
    const unread = new UnreadSources(new Error('one source is unread'), [key]);
    assert.throws(
      () =>
        owners.noting(target, () => {
          throw unread;
        }),
      unread,
    );
    assert.equal(await owners.target.apply(effectKey.encode(key)), 'applied');
  });

  it('notes no key of a source that threw outright', () => {
    const failure = new Error('unread');
    assert.throws(
      () =>
        keyOwners().noting({ find: async () => undefined, apply: async () => {} }, () => {
          throw failure;
        }),
      failure,
    );
  });
});

describe('setupFilesIn', () => {
  let brewery: TempDir;
  beforeEach(() => {
    brewery = makeTempDir('setup-files');
  });
  afterEach(() => removeTree(brewery.path));

  it('throws for a file that is there and cannot be read, rather than leaving it out', () => {
    mkdirSync(join(brewery.path, 'foedrum.jsonc'));
    assert.throws(() => setupFilesIn(brewery.path), { code: 'EISDIR' });
  });
});
