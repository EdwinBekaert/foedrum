// The limits of the evaluation issue and of the stop's questions (ADR 1896): what an issue may
// hold, a path that holds a backtick or looks like a secret, and the files that do not fit.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { evaluateStep, evaluationOf } from '../../src/engine/evaluate-text.ts';
import { findSecrets } from '../../src/formats/secrets.ts';

const LIMIT = 65_536;
const CODE = 'src/engine/route.ts';
const noSecrets = (text: string): number => findSecrets(text, () => false).length;

describe('the evaluation issue of text that does not fit', () => {
  it('names a file whose text is too long even for a quarter of its share, and says the text is cut', () => {
    // A run of backticks makes the fence as long as the text, so the cut text is still too long.
    const ticks = '`'.repeat(100_000);
    const { body } = evaluationOf(
      [{ path: 'defaults/lenses/diff/ticks.md', old: ticks, new: `${ticks}x` }],
      12,
    );
    assert.ok(body.length <= LIMIT, `${body.length}`);
    assert.match(body, /## ` defaults\/lenses\/diff\/ticks\.md `/);
    assert.match(body, /cut/i);
    assert.doesNotMatch(body, /`{50}/);
  });

  it('shows the start of both texts of a file it cuts', () => {
    const lines = (word: string) =>
      Array.from({ length: 4_000 }, (_, n) => `${word} ${n}`).join('\n');
    const { body } = evaluationOf(
      [{ path: 'defaults/lenses/diff/long.md', old: lines('before'), new: lines('after') }],
      12,
    );
    assert.ok(body.length <= LIMIT, `${body.length}`);
    assert.ok(body.includes('before 0\nbefore 1\n'));
    assert.ok(body.includes('after 0\nafter 1\n'));
    assert.ok(!body.includes('before 3999'));
    assert.ok(!body.includes('after 3999'));
  });

  it('says how many files it does not name when their paths alone fill an issue', () => {
    const changes = Array.from({ length: 400 }, (_, n) => ({
      path: `defaults/lenses/diff/${'x'.repeat(200)}-${String(n).padStart(3, '0')}.md`,
      old: 'a',
      new: 'b',
    }));
    const { body } = evaluationOf(changes, 12);
    assert.ok(body.length <= LIMIT, `${body.length}`);
    const named = body.match(/^## `/gm)?.length ?? 0;
    const hidden = Number(/…and (\d+) more files/.exec(body)?.[1]);
    assert.ok(named > 0 && named < changes.length, `${named}`);
    assert.equal(named + hidden, changes.length);
    // The files it names are the first ones, in the order of the change.
    assert.ok(body.includes('-000.md'));
    assert.ok(!body.includes('-399.md'));
  });
});

// The body keeps 60,000 characters for the issue's own text; the issue's marker comes after.
const BODY_ROOM = 60_000;
// What a body spends before its first heading, besides the intro: the intro is the first paragraph.
const INTRO_EXTRA = 200;
const PREFIX = 'defaults/lenses/diff/';
// A heading is `## ` + `` ` path ` `` : the path and seven characters.
const HEADING_EXTRA = 7;

const introOf = (): number => {
  const { body } = evaluationOf([{ path: `${PREFIX}a.md`, old: 'a', new: 'b' }], 12);
  const [intro = ''] = body.split('\n\n');
  assert.ok(intro.startsWith('The batch of order #12 '), intro);
  return intro.length;
};

/** A path whose heading is `heading` characters long. */
const pathForHeading = (heading: number): string =>
  `${PREFIX}${'x'.repeat(heading - HEADING_EXTRA - PREFIX.length - '.md'.length)}.md`;

const lines = (word: string): string =>
  Array.from({ length: 600 }, (_, n) => `${word} ${n}`).join('\n');

describe('the evaluation issue at the edge of what its body holds', () => {
  // The heading and its blank line fill the body exactly (60,000 characters) with a path of this length.
  const exact = (): number => BODY_ROOM - 2 - (introOf() + INTRO_EXTRA);

  it('names a file whose heading fills the body exactly', () => {
    const path = pathForHeading(exact());
    const { body } = evaluationOf([{ path, old: 'a', new: 'b' }], 12);
    assert.ok(body.includes(`## \` ${path} \``), 'the heading is named');
    assert.doesNotMatch(body, /more files/);
  });

  it('leaves a file out, and counts it, when its heading is one character too long for the body', () => {
    const path = pathForHeading(exact() + 1);
    const { body } = evaluationOf([{ path, old: 'a', new: 'b' }], 12);
    assert.ok(!body.includes(path));
    assert.match(body, /…and 1 more files/);
  });

  // With room R left for one file, each text may show R/4 characters (rounded down).
  const withRoom = (room: number) => {
    const path = pathForHeading(exact() - room);
    const [old, now] = [lines('before'), lines('after')];
    assert.ok(old.length > room && now.length > room, 'the texts are too long to show whole');
    return { path, old, now, body: evaluationOf([{ path, old, new: now }], 12).body };
  };

  it('shows the first 400 characters of both texts when a quarter of the room is exactly 400', () => {
    const { old, now, body } = withRoom(1_600);
    assert.ok(body.includes(old.slice(0, 400)));
    assert.ok(body.includes(now.slice(0, 400)));
    assert.ok(!body.includes(old.slice(0, 401)));
    assert.ok(!body.includes(now.slice(0, 401)));
    assert.match(body, /cut/i);
  });

  it('only names the file, and says the text is cut, when a quarter of the room is 399', () => {
    const { path, old, now, body } = withRoom(1_599);
    assert.ok(body.includes(`## \` ${path} \``));
    assert.ok(!body.includes(old.slice(0, 100)));
    assert.ok(!body.includes(now.slice(0, 100)));
    assert.match(body, /cut/i);
  });
});

describe('a path in the evaluation issue and in the stop’s questions', () => {
  it('is written as code that a backtick in the path cannot end', () => {
    const { body } = evaluationOf(
      [{ path: 'defaults/lenses/diff/a`b.md', old: 'x', new: 'y' }],
      12,
    );
    assert.ok(body.includes('## `` defaults/lenses/diff/a`b.md ``'));
  });

  it('leaves a path that looks like a secret out of the title, the body and the question', () => {
    // Built at run time: the commit's own secret scan reads this file too.
    const leaked = ['ghp', 'A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8'].join('_');
    const path = `defaults/lenses/diff/${leaked}.md`;
    assert.ok(noSecrets(path) > 0, 'the fixture is no secret');
    const { title, body } = evaluationOf([{ path, old: 'x', new: 'y' }], 12);
    assert.equal(noSecrets(title), 0);
    assert.ok(!title.includes(leaked));
    assert.equal(noSecrets(body), 0);
    assert.ok(!body.includes(leaked));
    const step = evaluateStep([path, CODE], undefined);
    assert.ok(step.kind === 'ask', JSON.stringify(step));
    for (const { q } of step.questions) assert.ok(!q.includes(leaked));
  });
});
