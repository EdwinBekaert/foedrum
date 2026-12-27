// The guide the Barkeeper's session starts with, checked against the schema's kinds of Stuck and
// the command registry. Pure: it reads the guide, no process starts.

import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { commands } from '../../src/cli/commands.ts';
import { stuckOptions } from '../../src/engine/decide.ts';
import { StuckReason } from '../../src/schemas/events.ts';

const file = join(import.meta.dirname, '..', '..', 'defaults', 'barkeeper', 'guide.md');

const guide = (): string => {
  assert.ok(existsSync(file), 'defaults/barkeeper/guide.md is missing');
  return readFileSync(file, 'utf8');
};

const kinds = StuckReason.options.map((option) => option.shape.kind.value);

/** `foedrum <name>` as a whole command, not as the start of a longer name. */
const command = (name: string) => new RegExp(`\\bfoedrum ${name}(?![a-z-])`);

describe("the Barkeeper's guide", () => {
  it('names every kind of Stuck and every command', () => {
    const text = guide();
    // `serve` is a command the registry does not hold.
    const names = [...commands.map(({ name }) => name), 'serve'];
    assert.deepEqual(
      kinds.filter((kind) => !text.includes(`\`${kind}\``)),
      [],
      'kinds of Stuck the guide does not name',
    );
    assert.deepEqual(
      names.filter((name) => !command(name).test(text)),
      [],
      'commands the guide does not name',
    );
  });

  it('says beside each kind of Stuck which command gets a batch out of it', () => {
    // A paragraph, a list item or a table row.
    const blocks = guide().split(/\n\s*\n|\n(?=- |\||#)/);
    const without = kinds.filter((kind) => {
      const [way = ''] = stuckOptions({ kind } as unknown as StuckReason);
      return !blocks.some((block) => block.includes(`\`${kind}\``) && command(way).test(block));
    });
    assert.deepEqual(without, []);
  });

  it('says what Foedrum is and where to find the rest', () => {
    const text = guide();
    assert.match(text, /\bFoedrum is\b/);
    for (const page of ['design/', 'glossary.md', 'architecture.md']) {
      assert.ok(text.includes(page), `the guide does not name ${page}`);
    }
  });
});
