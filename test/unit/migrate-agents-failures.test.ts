// How migrate-agents --write fails: a write, add or commit that fails leaves the state worktree as it
// found it, so a rerun goes through, and a failure prints the step that failed, never git's text or a
// path. A fake git models the worktree: `status` lists the logs that differ from the last commit, and
// putting a log back (`checkout` or `restore`) brings it to that commit.

import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { migrateAgents } from '../../scripts/migrate-agents.ts';
import type { Git } from '../../scripts/worktrees-clean.ts';
import { eventBuilders } from '../helpers/events.ts';
import { makeTempDir, type TempDir } from '../helpers/temp-dir.ts';

const SESSION = '0f8fad5b-d9cb-469f-a165-709f8fad5b01';
const AT = '2026-12-08T10:00:00.000Z';
// Built at run time, so that no literal here looks like a key.
const GIT_TEXT = ['fatal', 'canary', 'remote', 'text'].join('-');
const LOG_PATH = 'batches/b1/events.jsonl';

const LOG = `${[
  {
    id: 1,
    event: eventBuilders['step.started']({
      batchId: 'b1',
      stepId: 'plan',
      attempt: 1,
      at: AT,
      session: { id: SESSION, worktree: '/work/attempts/b1/plan/1' },
    }),
  },
  {
    id: 2,
    event: eventBuilders['step.finished']({
      batchId: 'b1',
      stepId: 'plan',
      attempt: 1,
      at: AT,
      claude: { version: '2.1.301', model: 'claude-sonnet-5-5', apiKeySource: 'apiKeyHelper' },
    }),
  },
]
  .map((record) => JSON.stringify(record))
  .join('\n')}\n`;

describe('migrateAgents --write that fails', () => {
  let dir: TempDir;
  let root: string;
  let workRoot: string;
  let logFile: string;
  let committed: string;
  let failing: string | undefined;
  let stderr: string;

  const git: Git = async (_cwd, args) => {
    const verb = args[0];
    if (verb === 'status') {
      const changed = readFileSync(logFile, 'utf8') !== committed;
      return { ok: true, stdout: changed ? ` M ${LOG_PATH}\n` : '', stderr: '' };
    }
    if (verb === 'rev-list') return { ok: true, stdout: '0\n', stderr: '' };
    if (verb === failing) return { ok: false, stdout: '', stderr };
    if (verb === 'commit') committed = readFileSync(logFile, 'utf8');
    if ((verb === 'checkout' || verb === 'restore') && args.includes(LOG_PATH)) {
      writeFileSync(logFile, committed);
    }
    return { ok: true, stdout: '', stderr: '' };
  };
  const run = () => migrateAgents({ root, workRoot, write: true, lockWaitMs: 0 }, git);

  beforeEach(() => {
    dir = makeTempDir('migrate-agents-failures');
    root = join(dir.path, 'brewery');
    workRoot = join(dir.path, 'work');
    logFile = join(workRoot, 'state', LOG_PATH);
    mkdirSync(join(logFile, '..'), { recursive: true });
    writeFileSync(logFile, LOG);
    committed = LOG;
    failing = undefined;
    stderr = '';
  });
  afterEach(() => dir.remove());

  for (const verb of ['add', 'commit']) {
    it(`puts the logs back when git ${verb} fails, so a rerun goes through`, async () => {
      failing = verb;

      const failed = await run();

      assert.equal(failed.ok, false, failed.lines.join('\n'));
      assert.equal(readFileSync(logFile, 'utf8'), LOG);

      failing = undefined;
      const rerun = await run();

      assert.equal(rerun.ok, true, rerun.lines.join('\n'));
      assert.ok(!readFileSync(logFile, 'utf8').includes('apiKeySource'));
    });
  }

  it('prints the failed commit, not the failure of putting the logs back', async () => {
    failing = 'commit';
    const base = git;
    const putBack: string[] = [];
    const restoreFails: Git = async (cwd, args) => {
      if (args[0] === 'checkout' || args[0] === 'restore' || args[0] === 'reset') {
        putBack.push(args[0]);
        return { ok: false, stdout: '', stderr: 'could not put the logs back' };
      }
      return base(cwd, args);
    };

    const result = await migrateAgents(
      { root, workRoot, write: true, lockWaitMs: 0 },
      restoreFails,
    );

    assert.ok(putBack.length > 0, 'the logs were not put back');
    assert.equal(result.ok, false);
    assert.match(result.lines.join('\n'), /^failed: .*git commit/m);
    assert.ok(!result.lines.join('\n').includes('put the logs back'));
  });

  for (const verb of ['add', 'commit', 'push']) {
    it(`prints that git ${verb} failed, without git's text`, async () => {
      failing = verb;
      stderr = `${GIT_TEXT} ${workRoot}`;

      const result = await run();

      const printed = result.lines.join('\n');
      assert.equal(result.ok, false);
      assert.match(printed, new RegExp(`^failed: .*git ${verb}`, 'm'));
      assert.ok(!printed.includes(GIT_TEXT), printed);
      assert.ok(!printed.includes(workRoot), printed);
    });
  }

  it('prints an unexpected error’s code, not its message or the path in it', async () => {
    mkdirSync(join(workRoot, 'attempt-settings', 'b1', 'plan', '1.json'), { recursive: true });
    const unrecorded = LOG.split('\n')[0] ?? '';
    writeFileSync(logFile, `${unrecorded}\n`);
    committed = `${unrecorded}\n`;

    const result = await run();

    const printed = result.lines.join('\n');
    assert.equal(result.ok, false);
    assert.match(printed, /^failed: .*EISDIR/m);
    assert.ok(!printed.includes(workRoot), printed);
    assert.ok(!printed.includes('illegal operation'), printed);
  });
});
