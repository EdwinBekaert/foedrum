import assert from 'node:assert/strict';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { escapedHeadOf } from '../../scripts/tasting-compare/escaped.ts';
import type { RunGit } from '../../scripts/tasting-compare/harness.ts';

describe("escapedHeadOf's reader of the head's texts", () => {
  it('reads each path as the head holds it, and the subject of the head', async () => {
    const root = join(import.meta.dirname, 'checkout');
    const start = 'a'.repeat(40);
    const head = 'b'.repeat(40);
    const git: RunGit = async (cwd, args) => {
      assert.equal(cwd, root);
      if (args[0] === 'diff') return 'M\0src/b.ts\0A\0src/a.ts\0';
      if (args[0] === 'log') {
        assert.equal(args.at(-1), head);
        return 'Read the side of a finding\n';
      }
      assert.equal(args[0], 'show');
      return `the text of ${args[1]}\n`;
    };

    const read = await escapedHeadOf(root, { start, head }, git);

    assert.equal(read.subject, 'Read the side of a finding');
    assert.deepEqual(await read.textsOf(read.changed), {
      'src/b.ts': `the text of ${head}:src/b.ts\n`,
      'src/a.ts': `the text of ${head}:src/a.ts\n`,
    });
  });
});
