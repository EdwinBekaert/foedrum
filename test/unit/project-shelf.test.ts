// The answers of the shelf over a repository's own files and of its loader where no files are at
// hand: a commit that could not be read, a name nobody has, a repository the Brewery does not list,
// and a run of the sanitizer asked for twice. Fakes only; no process starts.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { sanitizerOf } from '../../src/cli/driver-wiring.ts';
import { projectLoader } from '../../src/cli/project-loader.ts';
import { serveSetup } from '../../src/cli/serve-config.ts';
import type { AttemptEnd, BrewerRunner } from '../../src/engine/brewer-runner.ts';
import { fold } from '../../src/engine/fold.ts';
import { projectReads, projectShelf } from '../../src/engine/project-shelf.ts';
import type { Git } from '../../src/workspace/git.ts';
import { claudeModels } from '../helpers/models.ts';
import { commentPart, issuePart } from '../helpers/order-secrets.ts';
import { serveInputs } from '../helpers/serve-brewery.ts';
import { serveFixture, t0 } from '../helpers/serve-fixture.ts';
import { loadedFrom, stoutOff, twoRecipes } from '../helpers/shelf.ts';

const WEB = 'acme/web';
const COMMIT = 'a'.repeat(40);
const BASE = 'b'.repeat(40);
const asked = { repo: WEB, commit: COMMIT };

describe('the shelf over a repository whose files were not read', () => {
  const shelfWith = (reads = projectReads()) =>
    projectShelf(loadedFrom(twoRecipes, stoutOff), {
      brewery: twoRecipes,
      turnedOff: stoutOff,
      unsandboxed: false,
      counts: () => true,
      reads,
    });

  it('has no brewer, no measure and no system run for a commit whose read failed, and says why it waits', () => {
    const reads = projectReads();
    reads.fail(WEB, COMMIT, 'not a tree object');
    const shelf = shelfWith(reads);

    assert.match(
      shelf.recipes.turnedOff?.('pale', asked) ?? '',
      /cannot be read: not a tree object/,
    );
    assert.equal(shelf.brewers.has('pale', 'brew', asked), false);
    assert.equal(shelf.checks.measures?.('pale', 'brew', asked), false);
    assert.equal(shelf.checks.runsSystem?.('pale', 'brew', asked), false);
    // The Brewery's own answer, asked with no commit, is the other way round.
    assert.equal(shelf.brewers.has('pale', 'brew'), true);
  });

  it('names the Brewery as the origin of its recipe at a commit nothing was read at, and none for a name nobody has', () => {
    const shelf = shelfWith();

    assert.equal(shelf.recipes.origin?.('pale', asked), 'brewery');
    assert.equal(shelf.recipes.origin?.('lager', asked), undefined);
  });

  it('gives the reason a recipe is turned off when asked with no repository', () => {
    const shelf = shelfWith();

    assert.match(shelf.recipes.turnedOff?.('stout') ?? '', /stout/);
    assert.equal(shelf.recipes.turnedOff?.('pale'), undefined);
  });
});

describe('the loader of a repository whose files cannot be at hand', () => {
  const f = serveFixture();
  const git: Git = async () => {
    throw new Error('the loader asked git');
  };
  const wanting = () => ({
    ...f.setup,
    recipes: { ...f.setup.recipes, projectFiles: () => true },
  });

  it('gives the base back and reads nothing when the setup keeps no files', async () => {
    const { projects: _, ...bare } = wanting();
    const loader = projectLoader(git, () => bare);

    assert.equal(await loader.pinning(async () => BASE)(WEB), BASE);
  });

  it('gives the base back and reads nothing for a repository the Brewery does not list', async () => {
    const setup = { ...wanting(), projects: projectReads() };
    const loader = projectLoader(git, () => setup);

    assert.equal(await loader.pinning(async () => BASE)('acme/unlisted'), BASE);
    assert.equal(setup.projects.get('acme/unlisted', BASE), undefined);
    assert.equal(setup.projects.failed('acme/unlisted', BASE), undefined);
  });

  it('says nothing of a batch the state does not know', () => {
    const loader = projectLoader(git, () => wanting());

    assert.equal(loader.unread(fold([]), 'web-1'), undefined);
  });
});

describe('sanitizerOf', () => {
  const f = serveFixture();
  const defaultFile = readFileSync(
    join(import.meta.dirname, '..', '..', 'defaults', 'brewers', 'sanitizer.md'),
    'utf8',
  );

  it('runs one brewer file through one run, so its cooldown after a failure holds for the next ask', async () => {
    const inputs = serveInputs();
    const result = serveSetup({
      ...inputs,
      files: {
        ...inputs.files,
        brewery: {
          ...inputs.files.brewery,
          defaults: { brewers: [{ path: 'defaults/brewers/sanitizer.md', text: defaultFile }] },
        },
      },
    });
    assert.ok(result.kind === 'ready');
    const setup = {
      ...result.setup,
      workRoot: f.setup.workRoot,
      models: claudeModels({ light: 'claude-haiku-5-5', standard: 'claude-sonnet-5-5' }),
    };
    let starts = 0;
    const ended: AttemptEnd = {
      ending: { kind: 'failed', retryable: false, reason: 'claude is down' },
    };
    const runner = (): BrewerRunner => ({
      progress: () => undefined,
      start: () => {
        starts += 1;
        return { ended: Promise.resolve(ended), stop: () => {} };
      },
    });
    const sanitize = sanitizerOf(setup, { runner, clock: () => t0 });
    const parts = [
      { part: issuePart, text: 'T' },
      { part: commentPart(5), text: 'T' },
    ];

    await assert.rejects(sanitize(parts), /claude is down/);
    await assert.rejects(sanitize(parts), /failed a moment ago/);
    assert.equal(starts, 1);
  });
});
