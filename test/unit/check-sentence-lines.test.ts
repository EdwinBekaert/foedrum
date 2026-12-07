// scripts/check-sentence-lines.ts without a process: the page names and texts are injected; one
// test reads this checkout's docs/design/.

import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { longLines, run, sentences } from '../../scripts/check-sentence-lines.ts';

const root = join(import.meta.dirname, '..', '..');

const runWith = (pages: Record<string, string>) => {
  const out: string[] = [];
  const code = run({
    list: () => Object.keys(pages),
    read: (path) => pages[path] ?? '',
    out: (text) => out.push(text),
  });
  return { code, out: out.join('') };
};

describe('sentences', () => {
  it('is the line itself for one sentence', () => {
    assert.deepEqual(sentences('One sentence only.'), ['One sentence only.']);
  });

  it('splits a line where a full stop is followed by a space and a capital letter', () => {
    assert.deepEqual(sentences('First one. Second one.'), ['First one.', 'Second one.']);
  });

  it('splits a line where two spaces follow the full stop', () => {
    assert.deepEqual(sentences('First one.  Second one.'), ['First one.', 'Second one.']);
  });

  it('ends a sentence on a question mark and an exclamation mark too', () => {
    assert.deepEqual(sentences('Why? Because. Done!'), ['Why?', 'Because.', 'Done!']);
  });

  it('is none for an empty line', () => {
    assert.deepEqual(sentences(''), []);
  });

  describe('near misses of a sentence ending', () => {
    it('does not end a sentence at e.g. before a capital letter', () => {
      assert.deepEqual(sentences('Use a tool, e.g. Git, here.'), ['Use a tool, e.g. Git, here.']);
    });

    it('does not end a sentence at i.e. before a capital letter', () => {
      assert.deepEqual(sentences('Some tools, i.e. Alpha and Beta.'), [
        'Some tools, i.e. Alpha and Beta.',
      ]);
    });

    it('keeps an ADR number with its full stop as the end of one sentence', () => {
      assert.deepEqual(sentences('Decided in ADR 0164.'), ['Decided in ADR 0164.']);
    });

    it('ends a sentence at the full stop after an ADR number', () => {
      assert.deepEqual(sentences('Decided in ADR 0164. It holds.'), [
        'Decided in ADR 0164.',
        'It holds.',
      ]);
    });

    it('does not end a sentence inside a version', () => {
      assert.deepEqual(sentences('Needs git 2.38 or later. Older ones fail.'), [
        'Needs git 2.38 or later.',
        'Older ones fail.',
      ]);
    });

    it('does not end a sentence at the dot of a file name in a path', () => {
      assert.deepEqual(sentences('Edit docs/design/humans/github.md and save. Then commit.'), [
        'Edit docs/design/humans/github.md and save.',
        'Then commit.',
      ]);
    });

    it('does not end a sentence at a dot with a capital letter straight after it', () => {
      assert.deepEqual(sentences('Call Foo.Bar now.'), ['Call Foo.Bar now.']);
    });

    it('does not end a sentence inside an inline code span', () => {
      assert.deepEqual(sentences('Run `a. B` first.'), ['Run `a. B` first.']);
    });

    it('ends a sentence at the full stop after an inline code span', () => {
      assert.deepEqual(sentences('Run `npm test`. It passes.'), ['Run `npm test`.', 'It passes.']);
    });
  });
});

describe('longLines', () => {
  it('is none for a text of one sentence per line', () => {
    assert.deepEqual(longLines('# Title\n\nFirst one.\nSecond one.\n'), []);
  });

  it('numbers from 1 the lines that hold more than one sentence', () => {
    assert.deepEqual(
      longLines('# Title\n\nFirst one. Second one.\nThird one.\nFourth. Fifth.\n'),
      [3, 5],
    );
  });

  it('leaves a list item of two sentences as one line', () => {
    assert.deepEqual(longLines('- First one. Second one.\n1. Third one. Fourth one.\n'), []);
  });

  it('leaves a numbered item written with a bracket as one line', () => {
    assert.deepEqual(longLines('1) First one. Second one.\n2) Third one. Fourth one.\n'), []);
  });

  it('leaves a nested list item of two sentences as one line', () => {
    assert.deepEqual(longLines('- Item.\n  * First one. Second one.\n'), []);
  });

  it('leaves a table row of two sentences as one line', () => {
    assert.deepEqual(
      longLines('| Name | Why |\n| --- | --- |\n| a | First one. Second one. |\n'),
      [],
    );
  });

  it('leaves the lines of a fenced code block as they are, and counts them', () => {
    assert.deepEqual(longLines('```\nFirst one. Second one.\n```\nThird one. Fourth one.\n'), [4]);
  });

  it('leaves the lines of a block fenced with tildes as they are', () => {
    assert.deepEqual(longLines('~~~\nFirst one. Second one.\n~~~\n'), []);
  });
});

describe('node scripts/check-sentence-lines.ts', () => {
  it('exits 1 naming the page and the line that holds two sentences', () => {
    const { code, out } = runWith({ 'docs/design/a.md': 'One.\nTwo. Three.\n' });
    assert.equal(code, 1);
    assert.match(out, /^docs\/design\/a\.md:2: /);
  });

  it('names a line in each page and each line, in the order of the list', () => {
    const { code, out } = runWith({
      'docs/design/a.md': 'One. Two.\nThree.\nFour. Five.\n',
      'docs/design/sub/b.md': 'Six. Seven.\n',
    });
    assert.equal(code, 1);
    assert.deepEqual(
      out
        .split('\n')
        .filter((line) => line !== '')
        .map((line) => /^(\S+:\d+): /.exec(line)?.[1]),
      ['docs/design/a.md:1', 'docs/design/a.md:3', 'docs/design/sub/b.md:1'],
    );
  });

  it('exits 0 and prints nothing for pages of one sentence per line', () => {
    assert.deepEqual(runWith({ 'docs/design/a.md': 'One.\nTwo.\n- Three. Four.\n' }), {
      code: 0,
      out: '',
    });
  });

  it('leaves a file that is not Markdown as it is', () => {
    assert.deepEqual(runWith({ 'docs/design/a.txt': 'One. Two.\n' }), { code: 0, out: '' });
  });

  it('exits 0 for no page', () => {
    assert.deepEqual(runWith({}), { code: 0, out: '' });
  });
});

describe("this checkout's docs/design/", () => {
  it('holds no line of more than one sentence', () => {
    const folder = join(root, 'docs', 'design');
    const paths = (readdirSync(folder, { recursive: true, encoding: 'utf8' }) as string[])
      .map((name) => `docs/design/${name.replaceAll('\\', '/')}`)
      .filter((path) => path.endsWith('.md'));
    assert.ok(paths.length > 0, 'no page found in docs/design/');
    const out: string[] = [];
    const code = run({
      list: () => paths,
      read: (path) => readFileSync(join(root, path), 'utf8'),
      out: (text) => out.push(text),
    });
    assert.deepEqual({ code, out: out.join('').split('\n').slice(0, 10) }, { code: 0, out: [''] });
  });
});
