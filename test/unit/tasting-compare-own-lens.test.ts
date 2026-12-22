// A changed text's escaped run with a diff lens that no setup has a Taster for: the recipe gets one
// only when the text holds the lens's file, and the run's record reads what that Taster did. The
// tasting room and the text are files in a temporary folder; no process starts.

import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { escapedRunOf } from '../../scripts/tasting-compare/escaped.ts';
import { tastingModeOf } from '../../scripts/tasting-compare/options.ts';
import { realRecordOf } from '../../scripts/tasting-compare/real.ts';
import { eventBuilders } from '../helpers/events.ts';
import { makeTempDir, type TempDir } from '../helpers/temp-dir.ts';
import { defectOf, keyOf, lensesOfRecipe } from '../helpers/text-comparison.ts';

const made: TempDir[] = [];
afterEach(() => {
  for (const dir of made.splice(0)) dir.remove();
});

/** A temporary folder that holds `files`, by path. */
const folderWith = (files: Record<string, string>): string => {
  const dir = makeTempDir('own-lens');
  made.push(dir);
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir.path, path)), { recursive: true });
    writeFileSync(join(dir.path, path), text);
  }
  return dir.path;
};

/** The lenses of the recipe a text run brews of a case that names `diff/naming`. */
const tastedWith = (texts: Record<string, string>): string[] => {
  const room = folderWith({
    'escaped/case-a/order.md': 'Order',
    'escaped/case-a/key.json': JSON.stringify(keyOf(defectOf('diff/naming'))),
    'escaped/case-a/case.json': JSON.stringify({ start: 'a'.repeat(40), head: 'b'.repeat(40) }),
  });
  const mode = tastingModeOf({
    escaped: true,
    cases: 'case-a',
    texts: folderWith(texts),
    folder: 'new-1',
    room,
  } as Parameters<typeof tastingModeOf>[0]);
  assert.ok(mode.kind === 'escaped', JSON.stringify(mode));
  const run = escapedRunOf(mode, folderWith({}));
  return lensesOfRecipe(run.breweryFiles()[`recipes/${run.recipe}.jsonc`] ?? '');
};

describe('a diff lens that no setup has a Taster for', () => {
  it('gets a Taster when the text holds its file', () => {
    assert.ok(tastedWith({ 'diff/naming.md': 'Names.\n' }).includes('diff/naming'));
  });

  it('gets none when the text holds no file of it, as at the base of a change that adds it', () => {
    const tasted = tastedWith({ 'diff/correctness.md': 'Correct.\n' });
    assert.ok(tasted.includes('diff/correctness'), tasted.join());
    assert.ok(!tasted.includes('diff/naming'), tasted.join());
  });

  it('reads an own-lens Taster with its own transcript', () => {
    const at = '2026-10-15T12:00:00.000Z';
    const worktree = resolve('scratch', 'attempts', 'taste');
    /** One Taster's two events, in a session named after its step. */
    const tasted = (stepId: string) =>
      [
        eventBuilders['step.started']({
          at,
          batchId: '1-1',
          stepId,
          attempt: 1,
          session: { id: `session-${stepId}`, agent: 'claude_sub', worktree },
        }),
        eventBuilders['step.finished']({
          at,
          batchId: '1-1',
          stepId,
          attempt: 1,
          outcome: { kind: 'succeeded', output: { findings: [] } },
        }),
      ].map((event) => ({ event }));
    /** A transcript of one read of `file`, as claude writes the call and its result. */
    const reading = (file: string): string =>
      [
        {
          type: 'assistant',
          message: {
            content: [
              {
                type: 'tool_use',
                id: 'r1',
                name: 'Read',
                input: { file_path: join(worktree, file) },
              },
            ],
          },
        },
        { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'r1' }] } },
      ]
        .map((line) => JSON.stringify(line))
        .join('\n');
    const transcripts = new Map([
      ['session-own-naming', reading('naming.ts')],
      ['session-correctness', reading('correctness.ts')],
    ]);
    const { attempts } = realRecordOf(
      [...tasted('own-naming'), ...tasted('correctness')],
      (sessionId) => transcripts.get(sessionId),
    );
    assert.deepEqual(
      attempts.map(({ stepId, opened }) => ({ stepId, opened })),
      [
        { stepId: 'own-naming', opened: ['naming.ts'] },
        { stepId: 'correctness', opened: ['correctness.ts'] },
      ],
    );
  });

  it('is read back from its Taster’s step in the record of a run', () => {
    const finished = eventBuilders['step.finished']({
      at: '2026-10-15T12:00:00.000Z',
      batchId: '1-1',
      stepId: 'own-naming',
      attempt: 1,
      outcome: { kind: 'succeeded', output: { findings: [] } },
    });
    const { attempts } = realRecordOf([{ event: finished }], () => undefined);
    assert.deepEqual(
      attempts.map(({ stepId, lenses }) => ({ stepId, lenses })),
      [{ stepId: 'own-naming', lenses: ['diff/naming'] }],
    );
  });
});
