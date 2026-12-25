// The docs that describe the Barkeeper: the surface, the kinds it can be handed, the commands
// and events, what an unset variable leaves open, what can steer it, and a new ADR that records
// why. Pure: it reads the repository's Markdown, no process starts.

import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';

import { KINDS } from '../helpers/barkeeper.ts';

const root = join(import.meta.dirname, '..', '..');
const read = (...path: string[]) => readFileSync(join(root, ...path), 'utf8');

/** Paragraphs and list items: what one claim of a page is written in. */
const blocks = (text: string) => text.split(/\n\s*\n|\n(?=- )/);

const linesNaming = (text: string, word: string) =>
  text
    .split('\n')
    .filter((line) => line.includes(word))
    .join('\n');

describe('the commands page and the Barkeeper', () => {
  const commands = () => read('docs', 'design', 'humans', 'commands.md');

  it('names the variable that sets the surface, and the grant and revoke commands', () => {
    for (const said of ['FOEDRUM_SURFACE', 'foedrum grant', 'foedrum revoke']) {
      assert.ok(commands().includes(said), `commands.md does not say ${said}`);
    }
  });

  it('has a table row for each kind the engineer can hand over', () => {
    const rows = commands()
      .split('\n')
      .filter((line) => line.startsWith('|'));
    const missing = KINDS.filter(
      (kind) => !rows.some((row) => new RegExp(`\\b${kind}\\b`).test(row)),
    );
    assert.deepEqual(missing, []);
  });

  it('says which commits the Barkeeper’s rewind takes', () => {
    const found = blocks(commands()).some(
      (block) =>
        /Barkeeper/.test(block) &&
        /rewind/.test(block) &&
        /first-parent/.test(block) &&
        /attempt/.test(block),
    );
    assert.ok(found, 'commands.md does not say which commits the Barkeeper’s rewind takes');
  });

  it('lists the commands of the real proof in order', () => {
    const typed = [...commands().matchAll(/foedrum (answer|grant|revoke|replay)\b/g)]
      .map((match) => match[1])
      .join(' ');
    // refused, handed over, answered, taken back, refused again, replay
    assert.ok(
      typed.includes('answer grant answer revoke answer replay'),
      `commands.md names them in another order: ${typed}`,
    );
  });
});

describe('the events page and the Barkeeper', () => {
  it('has a row for each event of a right and of a refusal', () => {
    const page = read('docs', 'design', 'engine', 'events.md');
    for (const type of ['right.granted', 'right.revoked', 'command.refused']) {
      assert.ok(
        page.split('\n').some((line) => line.startsWith(`| \`${type}\` |`)),
        `events.md has no row for ${type}`,
      );
    }
  });
});

describe('the pages that say who may do what, and the Barkeeper', () => {
  const pages = [
    ['docs', 'design', 'security.md'],
    ['docs', 'trust-boundaries.md'],
    ['docs', 'glossary.md'],
  ];

  for (const path of pages) {
    it(`${path.at(-1)} names the Barkeeper, its rights and the hole of an unset variable`, () => {
      const text = read(...path);
      const said = linesNaming(text, 'Barkeeper');
      assert.ok(said !== '', 'the page does not name the Barkeeper');
      assert.match(said, /\bright/i);
      assert.ok(
        blocks(text).some(
          (block) => /FOEDRUM_SURFACE|variable/.test(block) && /\bunset\b|not set/i.test(block),
        ),
        'the page does not say what an unset variable leaves open',
      );
    });
  }

  const security = () => blocks(read('docs', 'design', 'security.md'));

  it('security.md says the reading commands print text that can steer the Barkeeper', () => {
    assert.ok(
      security().some((block) =>
        [/Barkeeper/, /reading/i, /issue/i, /brewer/i, /steer/i].every((word) => word.test(block)),
      ),
      'security.md does not say that issue and brewer text can steer the Barkeeper',
    );
  });

  it('security.md names the rights and the kinds never handed over as what limits it', () => {
    assert.ok(
      security().some((block) =>
        [/steer/i, /\bright/i, /\bkinds?\b/i, /never|cannot/i, /hand(ed)? over/i].every((word) =>
          word.test(block),
        ),
      ),
      'security.md does not say what limits the steering',
    );
  });

  it('the row on a brewer’s note no longer says a handover reaches the cropper’s prompt alone', () => {
    const row = read('docs', 'trust-boundaries.md')
      .split('\n')
      .find(
        (line) =>
          line.startsWith('| A brewer’s note steering') ||
          line.startsWith("| A brewer's note steering"),
      );
    assert.ok(row !== undefined, 'trust-boundaries.md has no row on a brewer’s note');
    assert.doesNotMatch(row, /the one prompt a handover reaches is the cropper/);
    assert.match(row, /Barkeeper/);
  });
});

describe('the ADR of the Barkeeper’s rights', () => {
  const record = () => {
    const found = readdirSync(join(root, 'docs', 'adr')).filter((name) =>
      name.startsWith('2226a-'),
    );
    assert.equal(found.length, 1, `docs/adr/ holds ${found.length} records numbered 2226a`);
    return read('docs', 'adr', found[0] ?? '');
  };

  it('is the one record numbered 2226a, titled with its number', () => {
    assert.match(record().split('\n')[0] ?? '', /^# 2226a\. \S/);
  });

  it('records the Barkeeper, its rights and the variable that sets its surface', () => {
    const text = record();
    assert.match(text, /Barkeeper/);
    assert.match(text, /\bright/i);
    assert.match(text, /FOEDRUM_SURFACE/);
  });
});
