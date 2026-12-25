// The out doc a lost session left: moved aside only inside its worktree, and only for a session
// that continues the lost one. Temp folders and a fake foreground claude; no process starts.

import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, it, type TestContext } from 'node:test';
import { setAsideOutDocFile } from '../../src/brewers/claude-runner.ts';
import { interactiveBrewerRunnerWith } from '../../src/brewers/interactive-runner.ts';
import { assembleBrewerPrompt } from '../../src/brewers/prompt.ts';
import { OutDocFrontmatter } from '../../src/schemas/out-doc.ts';
import { makeTempDir } from '../helpers/temp-dir.ts';

const assembled = assembleBrewerPrompt('Brew the order.', []);
if (assembled.kind !== 'assembled') throw new Error('the test prompt was refused');
const { prompt } = assembled;

/** A folder of the test's own, removed once it ends. */
const tempDir = (t: TestContext): string => {
  const dir = makeTempDir('aside');
  t.after(dir.remove);
  return dir.path;
};

describe('setAsideOutDocFile', () => {
  it('moves the out doc to a name of the attempt beside it', (t) => {
    const root = tempDir(t);
    const file = join(root, 'brew.md');
    writeFileSync(file, 'half a plan');
    const aside = setAsideOutDocFile(file, root, 3);
    assert.equal(aside, join(root, 'brew.md.lost-before-3'));
    assert.equal(existsSync(file), false);
    assert.equal(readFileSync(aside, 'utf8'), 'half a plan');
  });

  it('moves nothing that is outside the worktree', (t) => {
    const root = tempDir(t);
    const worktree = join(root, 'tree');
    mkdirSync(worktree);
    const file = join(root, 'brew.md');
    writeFileSync(file, 'not the sessions');
    assert.throws(() => setAsideOutDocFile(file, worktree, 2), /outside the worktree/);
    assert.equal(readFileSync(file, 'utf8'), 'not the sessions');
  });
});

describe('interactiveBrewerRunnerWith, a new session after a lost one', () => {
  it("names the lost session's out doc where it is, and leaves it there", async (t) => {
    const root = tempDir(t);
    const lostIn = join(root, 'lost');
    mkdirSync(lostIn);
    const left = resolve(lostIn, 'brew.md');
    writeFileSync(left, 'half a plan');
    const said: string[] = [];
    const runner = interactiveBrewerRunnerWith({
      claude: '/bin/claude',
      plan: async () => ({
        cwd: join(root, 'new'),
        env: {},
        prompt,
        call: {
          model: 'claude-haiku-5-5',
          effort: 'low',
          tools: ['Read'],
          session: { kind: 'new', id: '0f8fad5b-d9cb-469f-a165-70867728950e' },
        },
        permissions: { allow: ['Read'], deny: [], sandbox: false },
        settingsFile: join(root, 'settings.json'),
        interactive: { file: join(root, 'prompt.md'), firstMessage: 'Brew.' },
        lostIn,
      }),
      headless: () => assert.fail('an interactive step runs in the foreground'),
      foreground: async () => 0,
      terminalEnv: {},
      platform: 'linux',
      files: {
        writeSettings: () => {},
        writeSystemPrompt: () => {},
        writePrompt: () => {},
        readOutDoc: (file) =>
          file === left ? { kind: 'text', text: 'half a plan' } : { kind: 'missing' },
        clearOutDoc: () => {},
        restoreOutDoc: () => {},
      },
      commits: async () => ({ kind: 'counted', count: 0 }),
      scan: async () => ({ kind: 'scanned', findings: [] }),
      touches: async () => ({ kind: 'read', present: new Set() }),
      now: () => new Date('2026-10-23T12:00:00.000Z'),
      say: (line) => said.push(line),
    });
    await runner.start({
      ref: { batchId: '12-1', stepId: 'brew', attempt: 2 },
      limits: { outDoc: { file: 'brew.md', schema: OutDocFrontmatter } },
    }).ended;
    assert.ok(
      said.includes(`foedrum brew: the session lost before this one left its out doc in ${left}`),
      said.join('\n'),
    );
    assert.equal(readFileSync(left, 'utf8'), 'half a plan');
  });
});
