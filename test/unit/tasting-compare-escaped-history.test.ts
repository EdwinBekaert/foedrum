import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { describe, it } from 'node:test';
import { appendHistory, historyPathOf } from '../../scripts/tasting-compare/escaped.ts';
import { makeTempDir } from '../helpers/temp-dir.ts';

describe('appendHistory', () => {
  /** A checkout whose two history folders exist, the real one with an earlier line. */
  const checkout = () => {
    const tmp = makeTempDir('tasting-compare-escaped');
    for (const dryRun of [false, true])
      mkdirSync(dirname(historyPathOf(tmp.path, dryRun)), { recursive: true });
    writeFileSync(historyPathOf(tmp.path, false), '{"run":0}\n');
    return tmp;
  };

  it("adds a real run's lines to the repository's history, one line each, after the earlier ones", () => {
    const tmp = checkout();
    try {
      appendHistory(tmp.path, false, ['{"run":1}', '{"run":2}']);
      assert.equal(
        readFileSync(historyPathOf(tmp.path, false), 'utf8'),
        '{"run":0}\n{"run":1}\n{"run":2}\n',
      );
    } finally {
      tmp.remove();
    }
  });

  it("keeps a dry run's lines out of the repository's history", () => {
    const tmp = checkout();
    try {
      appendHistory(tmp.path, true, ['{"run":1}']);
      assert.equal(readFileSync(historyPathOf(tmp.path, true), 'utf8'), '{"run":1}\n');
      assert.equal(readFileSync(historyPathOf(tmp.path, false), 'utf8'), '{"run":0}\n');
    } finally {
      tmp.remove();
    }
  });

  it('adds nothing to a history when a run has no new line', () => {
    const tmp = checkout();
    try {
      appendHistory(tmp.path, false, []);
      assert.equal(readFileSync(historyPathOf(tmp.path, false), 'utf8'), '{"run":0}\n');
      assert.equal(existsSync(historyPathOf(tmp.path, true)), false);
    } finally {
      tmp.remove();
    }
  });
});
