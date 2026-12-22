// Which findings of a Taster name a file of the base's docs part: a file in the decisions folder, or
// one a page's `paths` glob matches. A finding with no file, or at a near miss of either, is no docs
// finding. Through the pure classifier, with plain findings and a docs part.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { docsFindings } from '../../src/checks/docs-findings.ts';
import type { DocsPart } from '../../src/engine/docs-step.ts';

const docs: DocsPart = {
  decisions: 'docs/adr',
  pages: [
    { paths: ['docs/design/checks/*.md'], describes: ['src/checks/**'] },
    { paths: ['README.md'], describes: ['src/cli/**'] },
  ],
};

const at = (...files: (string | undefined)[]) =>
  files.map((file) => (file === undefined ? {} : { file }));

describe('the findings that name a file of the docs part', () => {
  it('counts a file in the decisions folder', () => {
    assert.deepEqual(docsFindings(at('docs/adr/0528-a-gauger-round.md'), docs), [0]);
  });

  it("counts a file a page's paths glob matches, and the README a page names", () => {
    assert.deepEqual(docsFindings(at('docs/design/checks/test-map.md', 'README.md'), docs), [0, 1]);
  });

  it('numbers the docs findings from 0 in the order of the findings, among code findings', () => {
    const findings = at(
      'src/poll.ts',
      'docs/adr/0001-first.md',
      'test/unit/poll.test.ts',
      'README.md',
      undefined,
    );
    assert.deepEqual(docsFindings(findings, docs), [1, 3]);
  });

  it("counts no near miss of the decisions folder or of a page's paths", () => {
    const near = at(
      'src/docs/adr/0001-first.md',
      'docs/adr-old/0001-first.md',
      'docs/adr',
      'notes/README.md',
      'docs/design/checks/sub/deeper.md',
      'docs/design/checks/test-map.txt',
      'docs/design/recipes/tasting.md',
      'src/checks/docs-guard.ts',
    );
    assert.deepEqual(docsFindings(near, docs), []);
  });

  it('counts no file of a decisions folder the docs part does not name', () => {
    const noFolder: DocsPart = { pages: docs.pages };
    assert.deepEqual(docsFindings(at('docs/adr/0001-first.md', 'README.md'), noFolder), [1]);
  });

  it('reads a file written with backslashes or a leading ./ as git names it', () => {
    assert.deepEqual(docsFindings(at('.\\docs\\adr\\0001-first.md', './README.md'), docs), [0, 1]);
  });

  it('compares the cases of two files alike only where the file system folds them', () => {
    const findings = at('Docs/ADR/0001-first.md', 'readme.md');
    assert.deepEqual(docsFindings(findings, docs, true), [0, 1]);
    assert.deepEqual(docsFindings(findings, docs, false), []);
  });

  it('compares a decisions folder written with capitals by that same rule', () => {
    const capitals: DocsPart = { decisions: 'Docs/ADR', pages: [] };
    const findings = at('Docs/ADR/0001-first.md', 'docs/adr/0002-second.md');
    assert.deepEqual(docsFindings(findings, capitals, false), [0]);
    assert.deepEqual(docsFindings(findings, capitals, true), [0, 1]);
  });
});
