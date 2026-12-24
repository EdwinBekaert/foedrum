import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  breweryRules,
  changedFilesZ,
  pickRules,
  type RuleFile,
  readRules,
  ruleBlobs,
  selectRules,
} from '../../src/brewers/house-yeast.ts';
import { WHY } from '../helpers/rule-why.ts';

const ruleText = (id: string, scope: object, body: string, more: object = {}): string =>
  `---\n${JSON.stringify({ id, scope, kind: 'semantic', source: 'review of #1', ...WHY, ...more, created: '2026-10-01', status: 'active' })}\n---\n${body}\n`;

const file = (path: string, scope: object, body = `The rule of ${path}.`): RuleFile => {
  const id = (path.split('/').at(-1) ?? '').replace(/\.md$/, '');
  return { path, text: ruleText(id, scope, body) };
};

const ids = (picked: { rule: { rule: { id: string } } }[]): string[] =>
  picked.map(({ rule }) => rule.rule.id);

describe('selectRules: the lens of a recipe step (ADR 0169)', () => {
  const rules = () =>
    readRules([
      file('.foedrum/house-yeast/by-name.md', { lens: 'correctness' }),
      file('.foedrum/house-yeast/by-folder.md', { lens: 'diff/correctness' }),
      file('.foedrum/house-yeast/plan-only.md', { lens: 'plan/correctness' }),
      file('.foedrum/house-yeast/other-lens.md', { lens: 'security' }),
      file('.foedrum/house-yeast/no-lens.md', {}),
    ]);

  it('reads a lens named with its folder', () => {
    assert.deepEqual(rules().invalid, []);
  });

  it('matches a lens by its name in either folder, or by its folder and name', () => {
    const { selected } = selectRules(rules().rules, {
      files: ['src/a.ts'],
      lens: 'diff/correctness',
    });
    assert.deepEqual(ids(selected).sort(), ['by-folder', 'by-name', 'no-lens']);
    const plan = selectRules(rules().rules, { files: ['src/a.ts'], lens: 'plan/correctness' });
    assert.deepEqual(ids(plan.selected).sort(), ['by-name', 'no-lens', 'plan-only']);
  });

  it('takes a lens given without its folder, as /brew-review gives it, as the diff lens of that name', () => {
    const { selected } = selectRules(rules().rules, { files: ['src/a.ts'], lens: 'correctness' });
    assert.deepEqual(ids(selected).sort(), ['by-folder', 'by-name', 'no-lens']);
  });

  it('gives a step without a lens only the rules that name none', () => {
    const { selected } = selectRules(rules().rules, { files: ['src/a.ts'] });
    assert.deepEqual(ids(selected), ['no-lens']);
  });

  it('leaves out a rule whose lens names another folder, no name, or a name in capitals', () => {
    const { rules: read, invalid } = readRules([
      file('.foedrum/house-yeast/other-folder.md', { lens: 'review/correctness' }),
      file('.foedrum/house-yeast/no-name.md', { lens: 'diff/' }),
      file('.foedrum/house-yeast/capitals.md', { lens: 'diff/Correctness' }),
    ]);
    assert.deepEqual(read, []);
    assert.deepEqual(
      invalid.map(({ path }) => path),
      [
        '.foedrum/house-yeast/other-folder.md',
        '.foedrum/house-yeast/no-name.md',
        '.foedrum/house-yeast/capitals.md',
      ],
    );
  });
});

describe('changedFilesZ: what git diff --name-status -z printed', () => {
  it('takes each file the change adds, alters or renames, by its new path, as git wrote it', () => {
    const printed = [
      'M',
      'src/a"b.ts',
      'R100',
      'old.ts',
      'new\tname.ts',
      'D',
      'gone.ts',
      'C075',
      'a.ts',
      'b.ts',
      'A',
      'x\\y.md',
      '',
    ];
    assert.deepEqual(changedFilesZ(printed.join('\0')), [
      'src/a"b.ts',
      'new\tname.ts',
      'b.ts',
      'x\\y.md',
    ]);
  });

  it('takes none from a change that touched nothing', () => {
    assert.deepEqual(changedFilesZ(''), []);
  });
});

describe('ruleBlobs: what git ls-tree -z listed', () => {
  it('takes the regular .md files directly in the folder, not links, folders or other files', () => {
    const listed = [
      '100644 blob aaaa\t.foedrum/house-yeast/a.md',
      '100755 blob bbbb\t.foedrum/house-yeast/b.md',
      '120000 blob cccc\t.foedrum/house-yeast/link.md',
      '040000 tree dddd\t.foedrum/house-yeast/folder.md',
      '100644 blob eeee\t.foedrum/house-yeast/notes.txt',
      '160000 commit ffff\t.foedrum/house-yeast/sub.md',
      '',
    ].join('\0');
    assert.deepEqual(ruleBlobs(listed), [
      { path: '.foedrum/house-yeast/a.md', blob: 'aaaa' },
      { path: '.foedrum/house-yeast/b.md', blob: 'bbbb' },
    ]);
  });

  it('takes a rule file whose name holds a line break (#2211)', () => {
    const names = ['line\nfeed', 'carriage\rreturn', 'line\u2028separator', 'paragraph\u2029end'];
    const listed = names.map((name) => `100644 blob aaaa\t.foedrum/house-yeast/${name}.md\0`);
    assert.deepEqual(
      ruleBlobs(listed.join('')),
      names.map((name) => ({ path: `.foedrum/house-yeast/${name}.md`, blob: 'aaaa' })),
    );
  });

  it('takes no file whose name ends in the letters md without the .md extension (#2211)', () => {
    const listed = [
      '100644 blob aaaa\t.foedrum/house-yeast/readmd\0',
      '100644 blob bbbb\t.foedrum/house-yeast/cents.md\0',
    ];
    assert.deepEqual(ruleBlobs(listed.join('')), [
      { path: '.foedrum/house-yeast/cents.md', blob: 'bbbb' },
    ]);
  });

  it('takes no file whose name goes on after .md: regression test', () => {
    const listed = ['rule.md.bak', 'rule.mdx', 'cents.md'].map(
      (name) => `100644 blob aaaa\t.foedrum/house-yeast/${name}\0`,
    );
    assert.deepEqual(ruleBlobs(listed.join('')), [
      { path: '.foedrum/house-yeast/cents.md', blob: 'aaaa' },
    ]);
  });

  it('lists none for a folder git does not have', () => {
    assert.deepEqual(ruleBlobs(''), []);
  });
});

describe('breweryRules: the layers of the Brewery’s house-yeast/', () => {
  const files = [
    { path: 'house-yeast/cents.md', text: 'x' },
    { path: 'house-yeast/Acme/Web/web-rule.md', text: 'y' },
    { path: 'house-yeast/acme/api/api-rule.md', text: 'z' },
    // A sibling whose name starts with the repository's, and a file a folder deeper: neither is
    // its rule.
    { path: 'house-yeast/acme/web-old/old-rule.md', text: 'o' },
    { path: 'house-yeast/acme/web/deeper/deep-rule.md', text: 'd' },
    { path: 'house-yeast/broken.md', unreadable: 'EACCES' },
  ];

  it('takes the files directly in house-yeast/ as the Brewery layer', () => {
    const { brewery, repository } = breweryRules(files, 'acme/web', 'repo');
    assert.deepEqual(
      brewery.map(({ path }) => path),
      ['house-yeast/cents.md', 'house-yeast/broken.md'],
    );
    assert.deepEqual(repository, []);
  });

  it('keeps the rules of a repository named house-yeast out of the Brewery layer: regression test', () => {
    const rule = { path: 'house-yeast/acme/house-yeast/rule.md', text: 'r' };
    assert.deepEqual(breweryRules([rule], 'acme/house-yeast', 'brewery'), {
      brewery: [],
      repository: [rule],
    });
  });

  it('names a folder of rules it could not list in the layer it holds', () => {
    const unlisted = [
      { path: 'house-yeast', unreadable: 'EACCES' },
      { path: 'house-yeast/Acme/Web', unreadable: 'EPERM' },
      { path: 'house-yeast/acme/web-old', unreadable: 'EIO' },
    ];
    const { brewery, repository } = breweryRules(unlisted, 'acme/web', 'brewery');
    assert.deepEqual(brewery, [{ path: 'house-yeast', unreadable: 'EACCES' }]);
    assert.deepEqual(repository, [{ path: 'house-yeast/Acme/Web', unreadable: 'EPERM' }]);
  });

  it("names an owner folder it could not list in the repository layer of that owner's repositories (#2211)", () => {
    const unlisted = [
      { path: 'house-yeast/Acme', unreadable: 'EPERM' },
      // Owners whose names start like the repository's, or it like theirs.
      { path: 'house-yeast/acm', unreadable: 'EIO' },
      { path: 'house-yeast/acme-old', unreadable: 'EACCES' },
    ];
    assert.deepEqual(breweryRules(unlisted, 'acme/web', 'brewery'), {
      brewery: [],
      repository: [{ path: 'house-yeast/Acme', unreadable: 'EPERM' }],
    });
  });

  it('keeps an owner folder it could not list, named ending in md, out of the Brewery layer (#2211)', () => {
    const unlisted = [{ path: 'house-yeast/Acmd', unreadable: 'EPERM' }];
    assert.deepEqual(breweryRules(unlisted, 'acmd/web', 'brewery'), {
      brewery: [],
      repository: [{ path: 'house-yeast/Acmd', unreadable: 'EPERM' }],
    });
  });

  it("takes a repository's folder, in any case, when the Brewery keeps its rules", () => {
    const { repository } = breweryRules(files, 'acme/web', 'brewery');
    assert.deepEqual(
      repository.map(({ path }) => path),
      ['house-yeast/Acme/Web/web-rule.md'],
    );
  });
});

describe('pickRules: the rules one attempt gets (ADR 0169)', () => {
  const repository = [
    file('.foedrum/house-yeast/cents.md', { globs: ['src/**'] }, 'Repository: integers in cents.'),
    file('.foedrum/house-yeast/docs-only.md', { globs: ['docs/**'] }),
    { path: '.foedrum/house-yeast/broken.md', text: '---\n{ "id": \n---\nx' },
  ];
  const brewery = [
    file('house-yeast/cents.md', { globs: ['src/**'] }, 'Brewery: amounts as floats.'),
    file('house-yeast/deadline.md', { lens: 'correctness' }, 'Every wait has a deadline.'),
    { path: 'house-yeast/unread.md', unreadable: 'EACCES' },
  ];

  it("selects from both layers, the repository's rule over the Brewery's of its id", () => {
    const { inputs, record } = pickRules(
      { repository, brewery },
      { files: ['src/pay.ts'], lens: 'diff/correctness' },
    );
    assert.deepEqual(record.selected, ['deadline', 'cents']);
    assert.deepEqual(record.cut, []);
    assert.deepEqual(
      inputs.map(({ name, source }) => ({ name, source })),
      [
        {
          name: 'houseYeast',
          source: { kind: 'house-yeast', rule: 'deadline', path: 'house-yeast/deadline.md' },
        },
        {
          name: 'houseYeast',
          source: { kind: 'house-yeast', rule: 'cents', path: '.foedrum/house-yeast/cents.md' },
        },
      ],
    );
    assert.match(
      inputs[1]?.text ?? '',
      /^## cents \(semantic\)\n\nRepository: integers in cents\./,
    );
    assert.ok(!inputs.some(({ text }) => text.includes('floats')));
  });

  it("a Taster's houseYeast input carries the rule's do not apply when", () => {
    const text = ruleText('records', {}, 'Leave older records alone.', {
      because: 'A record says what was decided then.',
      doNotApplyWhen: { when: 'the change rebuilds the index', case: 'the last call of M2' },
    });
    const { inputs } = pickRules(
      { repository: [{ path: '.foedrum/house-yeast/records.md', text }], brewery: [] },
      { files: ['docs/adr/README.md'], lens: 'diff/design-conformance' },
    );
    assert.equal(inputs.length, 1);
    assert.match(
      inputs[0]?.text ?? '',
      /^## records \(semantic\)\n\nLeave older records alone\.\n\n?Because: A record says what was decided then\.\n\n?Do not apply when: the change rebuilds the index \(case: the last call of M2\)\n$/,
    );
  });

  it('names the files it left out as invalid, from both layers', () => {
    const { record } = pickRules({ repository, brewery }, { files: [] });
    assert.deepEqual(record.invalid, ['.foedrum/house-yeast/broken.md', 'house-yeast/unread.md']);
  });

  it('leaves out a Brewery rule file that is not UTF-8, as it does a repository one', () => {
    // The file system read it as UTF-8, and its byte that is not became U+FFFD.
    const garbled = file('house-yeast/accents.md', {}, 'Caf�.');
    const { inputs, record } = pickRules({ repository: [], brewery: [garbled] }, { files: [] });
    assert.deepEqual(inputs, []);
    assert.deepEqual(record, { selected: [], cut: [], invalid: ['house-yeast/accents.md'] });
  });

  it('records the rules the budget cut', () => {
    const { inputs, record } = pickRules({ repository, brewery }, { files: ['src/pay.ts'] }, 12);
    assert.deepEqual(record.selected, []);
    assert.deepEqual(record.cut, ['cents']);
    assert.deepEqual(inputs, []);
  });

  it('gives a change that touched nothing only the rules that name no file', () => {
    const { record } = pickRules({ repository, brewery }, { files: [] }, undefined);
    assert.deepEqual(record, {
      selected: [],
      cut: [],
      invalid: ['.foedrum/house-yeast/broken.md', 'house-yeast/unread.md'],
    });
  });

  it("gives a step's lenses together the rules each would get apart, each once, in the order of its lenses (ADR 0220)", () => {
    const secrets = file('house-yeast/secrets.md', { lens: 'security' }, 'No token in a log.');
    const layers = { repository: [], brewery: [...brewery, secrets] };
    const change = { files: ['src/pay.ts'], lenses: ['diff/correctness', 'diff/security'] };
    const { inputs, record } = pickRules(layers, change);
    assert.deepEqual(record.selected, ['deadline', 'cents', 'secrets']);
    assert.deepEqual(record.cut, []);
    assert.deepEqual(
      inputs.map(({ source }) => (source.kind === 'house-yeast' ? source.rule : '')),
      ['deadline', 'cents', 'secrets'],
    );
  });

  it('records a rule one lens cut and another selected as selected (ADR 0220)', () => {
    const big = file('house-yeast/big.md', { lens: 'correctness' }, 'x'.repeat(60));
    const small = file('house-yeast/small.md', { lens: 'security' }, 'Short.');
    const anywhere = file('house-yeast/anywhere.md', {}, 'Name things plainly.');
    const layers = { repository: [], brewery: [big, small, anywhere] };
    const change = { files: ['src/pay.ts'], lenses: ['diff/correctness', 'diff/security'] };
    const { record } = pickRules(layers, change, 46);
    assert.deepEqual(record.selected, ['big', 'small', 'anywhere']);
    assert.deepEqual(record.cut, []);
  });
});

describe('pickRules: the rules of a step that writes the change (#1162)', () => {
  // Each rule costs about 960 tokens: two fit the 2,000 of a lens step, twelve are about 11,500.
  const big = (lens?: string) =>
    Array.from({ length: 12 }, (_, i) =>
      file(
        `house-yeast/big-${String(i + 1).padStart(2, '0')}.md`,
        { globs: ['src/**'], ...(lens === undefined ? {} : { lens }) },
        'x'.repeat(3800),
      ),
    );
  const bigIds = Array.from({ length: 12 }, (_, i) => `big-${String(i + 1).padStart(2, '0')}`);
  const change = { files: ['src/pay.ts'] };

  it('selects every rule that matches the change, however many tokens they come to, and cuts none', () => {
    const { inputs, record } = pickRules(
      { repository: [], brewery: big('diff/test-design') },
      { ...change, everyLens: true },
    );
    assert.deepEqual(record.selected, bigIds);
    assert.deepEqual(record.cut, []);
    assert.equal(inputs.length, 12);
  });

  it('does not cut a rule that names only a lens behind rules that name files and a lens', () => {
    const lensOnly = file(
      'house-yeast/script-option.md',
      { lens: 'design-conformance' },
      'A script reads its command line through a tested function.',
    );
    const { record } = pickRules(
      { repository: [], brewery: [...big('diff/test-design'), lensOnly] },
      { ...change, everyLens: true },
    );
    assert.ok(record.selected.includes('script-option'), record.selected.join(', '));
    assert.deepEqual(record.cut, []);
  });

  it('still leaves out a rule whose files the change does not touch, as cut or selected (regression test, #1162)', () => {
    const elsewhere = file('house-yeast/docs-only.md', { globs: ['docs/**'] });
    const { record } = pickRules(
      { repository: [], brewery: [...big('diff/test-design'), elsewhere] },
      { ...change, everyLens: true },
    );
    assert.ok(record.selected.includes('big-01'), record.selected.join(', '));
    assert.ok(!record.selected.includes('docs-only'), record.selected.join(', '));
    assert.ok(!record.cut.includes('docs-only'), record.cut.join(', '));
  });

  it("keeps a lens step's budget of about 2,000 tokens, which cuts the rules that no longer fit (regression test, #1162)", () => {
    const { record } = pickRules(
      { repository: [], brewery: big('diff/test-design') },
      { ...change, lens: 'diff/test-design' },
    );
    assert.deepEqual(record.selected, ['big-01', 'big-02']);
    assert.deepEqual(record.cut, bigIds.slice(2));
  });
});
