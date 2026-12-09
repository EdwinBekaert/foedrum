// The read of the store that `foedrum lauter` makes to find its batch (lauterTargetUnder): done under
// the mark, which is cleared before the answer, over a store file; none yet is no batch.

import assert from 'node:assert/strict';
import { existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { lauterTargetUnder } from '../../src/cli/brew-main.ts';
import type { WaitMark } from '../../src/cli/wait-mark.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import { removeTree } from '../../src/platform/remove.ts';
import { eventBuilders } from '../helpers/events.ts';
import { makeTempDir, type TempDir } from '../helpers/temp-dir.ts';

describe('lauterTargetUnder', () => {
  let dir: TempDir;
  let path: string;
  beforeEach(() => {
    dir = makeTempDir('lauter-mark');
    mkdirSync(join(dir.path, '.foedrum'));
    path = join(dir.path, '.foedrum', 'index.db');
  });
  afterEach(() => removeTree(dir.path));

  const marked = () => {
    const words: string[] = [];
    const mark: WaitMark = async (said, call) => {
      words.push(`begin ${said}`);
      try {
        return await call();
      } finally {
        words.push('end');
      }
    };
    return { mark, words };
  };

  it('finds the latest batch of the issue, reading the store under the mark', async () => {
    const writer = openSqliteEventStore(path);
    writer.withTransaction((tx) =>
      tx.append(eventBuilders['batch.ordered']({ batchId: '12-1', order: { issue: 12 } })),
    );
    writer.close();
    const { mark, words } = marked();
    const found = await lauterTargetUnder(mark, path, { issue: 12 }, []);
    assert.deepStrictEqual(found, { batchId: '12-1', target: { issue: 12 } });
    assert.deepEqual(words, ['begin reading the Brewery…', 'end']);
  });

  it('says the issue has no batch, and creates no store, where there is none yet', async () => {
    const { mark, words } = marked();
    const found = await lauterTargetUnder(mark, path, { issue: 12 }, []);
    assert.deepStrictEqual(found, { refused: '#12 has no batch' });
    assert.deepEqual(words, []);
    assert.equal(existsSync(path), false);
  });
});
