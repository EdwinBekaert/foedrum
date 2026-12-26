// The operating system's reports of a changed file of the Brewery, as serve's shell passes them on
// for the real machine. Real files in a folder of the test's own; no process starts.

import assert from 'node:assert/strict';
import { mkdirSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import type { ServeShell } from '../../src/cli/serve.ts';
import { serveSetup } from '../../src/cli/serve-config.ts';
import { serveShell } from '../../src/cli/serve-shell.ts';
import { removeTree } from '../../src/platform/remove.ts';
import { fakeGit } from '../helpers/attempt-worktrees.ts';
import { config, serveInputs } from '../helpers/serve-brewery.ts';
import { makeTempDir, type TempDir } from '../helpers/temp-dir.ts';

/** Only a guard against a hang: a report comes as soon as the operating system tells of a change. */
const HANG_MS = 30_000;
/**
 * How long a save waits for its report before it is made again: on macOS a watch starts a moment
 * after `fs.watch` has returned, and a save made before that is never reported.
 */
const SAVE_AGAIN_MS = 500;

const WATCHED = [
  'foedrum.jsonc',
  'models.jsonc',
  '.foedrum/local.jsonc',
  'recipes/stout.jsonc',
  'brewers/cellarman.md',
  'lenses/diff/own.md',
  'lenses/plan/own.md',
  'house-yeast/rule.md',
  'house-yeast/acme/web/rule.md',
  'test-maps/acme/web.jsonc',
];

describe("serve's shell watches the Brewery's files", () => {
  let brewery: TempDir;
  beforeEach(() => {
    brewery = makeTempDir('settings-wiring');
  });
  afterEach(() => removeTree(brewery.path));

  const save = (path: string, text: string): void => {
    const file = join(brewery.path, path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, text);
  };
  const settings = (): NonNullable<ServeShell['settings']> => {
    const result = serveSetup(serveInputs());
    const setup = result.kind === 'ready' ? result.setup : assert.fail(JSON.stringify(result));
    const shell = serveShell(setup, {
      root: brewery.path,
      git: fakeGit().git,
      out: () => {},
      listen: () => {},
    });
    return shell.settings ?? assert.fail('the shell gives serve no files to watch');
  };

  /** The reports of one watch: `after` does `act`, again and again until a report comes. */
  const watching = () => {
    let heard = (): void => {};
    const stop = settings().watch(() => heard());
    const after = async (what: string, act: () => void): Promise<void> => {
      let timer: NodeJS.Timeout | undefined;
      let again: NodeJS.Timeout | undefined;
      const report = new Promise<void>((resolve, reject) => {
        heard = resolve;
        timer = setTimeout(() => reject(new Error(`no change reported for ${what}`)), HANG_MS);
      });
      try {
        act();
        again = setInterval(act, SAVE_AGAIN_MS);
        await report;
      } finally {
        clearInterval(again);
        clearTimeout(timer);
      }
    };
    return { after, stop };
  };

  it('reports a change of each file and folder a start reads', async () => {
    for (const path of WATCHED) save(path, 'before');
    for (const path of WATCHED) {
      // A watch of its own for each, so no late report of the file before counts for this one.
      const watch = watching();
      try {
        await watch.after(path, () => save(path, 'after'));
      } finally {
        watch.stop();
      }
    }
  });

  it('goes on reporting a file that is saved by renaming another over it', async () => {
    save('foedrum.jsonc', config());
    const replace = (text: string): void => {
      save('foedrum.jsonc.new', text);
      renameSync(join(brewery.path, 'foedrum.jsonc.new'), join(brewery.path, 'foedrum.jsonc'));
    };
    const watch = watching();
    try {
      await watch.after('the first save', () => replace(config({ concurrency: 2 })));
      // The reports of one save arrive together: none of the first is left for the second.
      await new Promise((resolve) => setImmediate(resolve));
      await watch.after('the second save', () => replace(config({ concurrency: 3 })));
    } finally {
      watch.stop();
    }
  });

  it('watches a Brewery that has none of the files it may leave out', async () => {
    save('foedrum.jsonc', config());
    const watch = watching();
    try {
      await watch.after('foedrum.jsonc', () => save('foedrum.jsonc', config({ concurrency: 2 })));
    } finally {
      watch.stop();
    }
  });
});
