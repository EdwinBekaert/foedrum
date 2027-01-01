// The limits of Foedrum's default brewers: claude's --max-turns is the only turn
// limit, so each brewer's maxTurns is a far backstop; the stall is a hung process, no line from
// claude's stream for 30 minutes; the brewers that write have a generous wall clock.

import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { BrewerFrontmatter } from '../../src/schemas/brewer.ts';
import { durationMs } from '../../src/schemas/primitives.ts';
import { readDoc } from '../../src/schemas/read.ts';

const dir = join(import.meta.dirname, '..', '..', 'defaults', 'brewers');

/** Each default brewer by its name, as its file reads. */
const defaults = new Map(
  readdirSync(dir)
    .filter((file) => file.endsWith('.md'))
    .map((file) => {
      const read = readDoc(readFileSync(join(dir, file), 'utf8'), BrewerFrontmatter);
      assert.ok(read.valid, `${file}: ${read.valid ? '' : read.reason}`);
      return [file.replace(/\.md$/, ''), read.frontmatter] as const;
    }),
);

const writers = [
  'gauger',
  'cellarman',
  'finer-fine',
  'finer-polish',
  'brewmaster',
  'blender',
  'microbiologist-reproduce',
  'nipper',
];
// A turn count each of the others' maxTurns is at least twice, so it stays a far backstop.
const others = {
  brett: 60,
  cropper: 60,
  innkeeper: 30,
  'lab-tech': 60,
  'maltster-map': 60,
  'maltster-survey': 60,
  'microbiologist-validate': 60,
  sanitizer: 30,
  scrivener: 100,
  'scrivener-docs': 60,
  tallyman: 60,
  taster: 150,
} as const;

// The Stocktaker, the hunter, the sceptic, the walk-through and the Watchman read a whole
// repository, so each has at least a Taster's far backstop.
const stocktaking = [
  'stocktaker',
  'stocktaker-hunter',
  'stocktaker-refute',
  'stocktaker-walkthrough',
  'watchman',
];

// The Pilot's two brewers research an approved scope for hours in one session, with no commit: a
// wall clock of 240 minutes, a far backstop of 600 turns and a stall of 60 minutes of silence.
const pilots = ['pilot-formulate', 'pilot-trial'];

// The Panelist is a person's session over a pilot's findings, built like the walk-through.
const panel = 'panelist';

// The Hop scout looks an order's outside questions up on the web.
const scout = 'hop-scout';

// The Barkeeper's two sessions are the engineer's own, which no runner starts: their files set
// neither a turn limit nor a stall.
const barkeeper = ['barkeeper', 'barkeeper-discussion'];

const brewer = (name: string) => {
  const found = defaults.get(name);
  assert.ok(found !== undefined, `defaults/brewers/${name}.md is missing`);
  return found;
};

describe('the default brewers (ADR 0457)', () => {
  it('holds the brewers this test judges, and no other', () => {
    assert.deepEqual(
      [...defaults.keys()].sort(),
      [
        ...writers,
        ...Object.keys(others),
        ...stocktaking,
        ...pilots,
        panel,
        scout,
        ...barkeeper,
      ].sort(),
    );
  });

  it("gives panelist, a person's session, a far backstop of at least 300 turns", () => {
    const { maxTurns } = brewer(panel);
    assert.ok(maxTurns !== undefined && maxTurns >= 300, `maxTurns is ${maxTurns}`);
  });

  for (const name of pilots) {
    it(`gives ${name}, the Pilot's, a wall clock of 240 minutes`, () => {
      assert.equal(durationMs(brewer(name).deadline), 240 * 60_000);
    });

    it(`gives ${name}, the Pilot's, a far backstop of 600 turns`, () => {
      assert.equal(brewer(name).maxTurns, 600);
    });
  }

  for (const name of stocktaking) {
    it(`gives ${name}, which reads a whole repository, a far backstop of at least 300 turns`, () => {
      const { maxTurns } = brewer(name);
      assert.ok(maxTurns !== undefined && maxTurns >= 300, `maxTurns is ${maxTurns}`);
    });
  }

  for (const name of writers) {
    it(`gives ${name}, which writes, a far backstop of 300 turns`, () => {
      assert.equal(brewer(name).maxTurns, 300);
    });

    it(`gives ${name}, which writes, a wall clock of 60 minutes`, () => {
      assert.equal(durationMs(brewer(name).deadline), 60 * 60_000);
    });
  }

  for (const [name, before] of Object.entries(others)) {
    it(`gives ${name} at least twice its former ${before} turns`, () => {
      const { maxTurns } = brewer(name);
      assert.ok(maxTurns !== undefined && maxTurns >= 2 * before, `maxTurns is ${maxTurns}`);
    });
  }

  it("stalls every default brewer for a hung process only: no line for 30 minutes, 60 for the Pilot's, no turns", () => {
    const all = [...writers, ...Object.keys(others), ...stocktaking, ...pilots, panel, scout];
    for (const name of all) {
      assert.deepEqual(brewer(name).stall, { minutes: pilots.includes(name) ? 60 : 30 }, name);
    }
  });

  // The runner starts every brewer with --disable-slash-commands, which removes the Skill tool, so a brewer that asks for it stops at its session start.
  it('asks for no Skill tool in any default brewer', () => {
    for (const [name, { tools }] of defaults) {
      const skill = tools.allow.filter((rule) => rule === 'Skill' || rule.startsWith('Skill('));
      assert.deepEqual(skill, [], name);
    }
  });
});
