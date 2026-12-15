// serveShell's measuring step (ADR 1770): the attempt it gives the check runner reads the checkout
// Foedrum's code runs from, and starts the comparison's script through the process runner it is
// given, never a sandboxed check's.

import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { serveSetup } from '../../src/cli/serve-config.ts';
import { serveShell } from '../../src/cli/serve-shell.ts';
import type { ExecProcess } from '../../src/platform/processes.ts';
import type { Git } from '../../src/workspace/git.ts';
import { serveInputs } from '../helpers/serve-brewery.ts';
import { makeTempDir, type TempDir } from '../helpers/temp-dir.ts';
import { BRIEF, CORRECTNESS, KEYS, ROUTE, run } from '../helpers/text-comparison.ts';

describe('serveShell: the measuring step of a text a model reads', () => {
  const result = serveSetup(serveInputs());
  const setup = result.kind === 'ready' ? result.setup : assert.fail(JSON.stringify(result));
  let dir: TempDir | undefined;
  afterEach(() => dir?.remove());

  const shellOver = (more: { checkout: () => string | undefined; comparison?: ExecProcess }) => {
    const gitCalls: (readonly string[])[] = [];
    const git: Git = async (_cwd, args) => {
      gitCalls.push(args);
      // The batch changed one lens file, and its start has no lens file to read.
      return { code: 0, stdout: args[0] === 'diff' ? `${CORRECTNESS}\0` : '', stderr: '' };
    };
    return { shell: serveShell(setup, { root: 'brewery', git, out: () => {}, ...more }), gitCalls };
  };

  it('is absent for a Foedrum that runs from no checkout, so the step is blocked on its environment', () => {
    assert.equal(shellOver({ checkout: () => undefined }).shell.textMeasure, undefined);
  });

  it('measures the cases of the checkout with the script of the process runner it was given', async () => {
    dir = makeTempDir('serve-text');
    const checkout = dir.path;
    for (const [name, key] of Object.entries(KEYS)) {
      const file = join(checkout, 'tasting-room', 'escaped', name, 'key.json');
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, JSON.stringify(key));
    }
    const scripts: string[] = [];
    // The script's records, as it writes them: the stale-list case finds a defect in the new text.
    const comparison: ExecProcess = async (file, args) => {
      scripts.push(`${file} ${args[0]}`);
      const name = args[args.indexOf('--folder') + 1] ?? '';
      const found = name.startsWith('new-') ? [ROUTE, BRIEF] : [];
      const records = join(checkout, '.foedrum', 'tmp', 'tasting-compare', 'escaped-text', name);
      mkdirSync(records, { recursive: true });
      const lines = [1, 2, 3].map((n) => JSON.stringify(run('stale-list', n, found)));
      writeFileSync(join(records, 'results.jsonl'), lines.join('\n'));
      return { exitCode: 0, stdout: '', stderr: '', output: '' };
    };
    const { shell, gitCalls } = shellOver({ checkout: () => checkout, comparison });
    const measure = shell.textMeasure;
    assert.ok(measure !== undefined);
    const end = await measure(
      { repo: 'acme/app', path: join('/work', 'acme.app', 'attempts', '12-1', 'measure', '1') },
      undefined,
      new AbortController().signal,
      'd'.repeat(40),
    );
    assert.deepEqual(gitCalls[0], [
      'diff',
      '--name-only',
      '-z',
      '--no-renames',
      'd'.repeat(40),
      'HEAD',
    ]);
    assert.deepEqual(scripts, [
      `${process.execPath} ${join(checkout, 'scripts', 'tasting-compare.ts')}`,
      `${process.execPath} ${join(checkout, 'scripts', 'tasting-compare.ts')}`,
    ]);
    // Only stale-list has a defect of the changed lens, so it alone was measured.
    assert.ok(end.ending.kind === 'succeeded', JSON.stringify(end.ending));
    assert.match(end.measurement ?? '', /^old: found 0, 0, 0 of 2 defects/m);
    assert.match(end.measurement ?? '', /^new: found 2, 2, 2 of 2 defects/m);
  });
});
