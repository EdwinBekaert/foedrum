import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import {
  changedFiles,
  type Rule,
  readCandidates,
  readRules,
  recurringRules,
  renderRules,
  selectRules,
} from '../../scripts/house-yeast/core.ts';
import { formatRule, proposeRule } from '../../src/brewers/house-yeast.ts';
import { cpuTimeMs } from '../helpers/load.ts';
import { WHY } from '../helpers/rule-why.ts';

const fixtures = join(import.meta.dirname, '..', 'fixtures', 'house-yeast');
const ruleFiles = readdirSync(join(fixtures, 'rules')).map((name) => ({
  path: `.foedrum/house-yeast/${name}`,
  text: readFileSync(join(fixtures, 'rules', name), 'utf8'),
}));
// Read in each test, so a broken reader fails the tests and not the file.
const fixtureRules = (): Rule[] => readRules(ruleFiles).rules;
const candidates = readFileSync(join(fixtures, 'candidates.jsonl'), 'utf8');

const ids = (priced: readonly { rule: Rule }[]): string[] => priced.map(({ rule }) => rule.rule.id);
const selectedFor = (files: string[], lens = 'correctness', budget?: number): string[] =>
  ids(selectRules(fixtureRules(), { files, lens }, budget).selected);

const rule = (id: string, scope: Rule['rule']['scope'], body: string, created = '2026-10-01') => ({
  path: `.foedrum/house-yeast/${id}.md`,
  rule: { id, scope, kind: 'semantic', source: 's', ...WHY, created, status: 'active' } as const,
  body,
});

describe('readRules', () => {
  it('reads every fixture rule with its body', () => {
    const read = readRules(ruleFiles);
    assert.deepEqual(read.invalid, []);
    assert.equal(read.rules.length, ruleFiles.length);
    const lease = read.rules.find((r) => r.rule.id === 'lease-deadline');
    assert.match(lease?.body ?? '', /has a deadline/);
  });

  it('reports a rule whose language no file extension has, since it could never match', () => {
    const first = ruleFiles.find(({ path }) => path.endsWith('/lease-deadline.md'));
    const text = (first?.text ?? '').replace('"typescript"', '"python"');
    const read = readRules([{ path: '.foedrum/house-yeast/lease-deadline.md', text }]);
    assert.deepEqual(read.rules, []);
    assert.match(read.invalid[0]?.reason ?? '', /language "python"/);
  });

  it('reports a file it cannot read, and one whose id is not its file name', () => {
    const [first] = ruleFiles;
    const read = readRules([
      { path: '.foedrum/house-yeast/broken.md', text: '---\n{ "id": \n---\nx' },
      { path: '.foedrum/house-yeast/other-name.md', text: first?.text ?? '' },
    ]);
    assert.deepEqual(read.rules, []);
    assert.deepEqual(
      read.invalid.map(({ path }) => path),
      ['.foedrum/house-yeast/broken.md', '.foedrum/house-yeast/other-name.md'],
    );
    assert.match(read.invalid[1]?.reason ?? '', /other-name/);
  });
});

describe('changedFiles', () => {
  it('takes added, altered and renamed files by their new path, and leaves out deleted ones', () => {
    const nameStatus = 'M\tsrc/a.ts\nA\tdocs/b.md\nR087\tsrc/old.ts\tsrc/new.ts\nD\tsrc/gone.ts\n';
    assert.deepEqual(changedFiles(nameStatus), ['src/a.ts', 'docs/b.md', 'src/new.ts']);
  });

  it('tolerates CRLF and blank lines', () => {
    assert.deepEqual(changedFiles('M\tsrc/a.ts\r\n\r\nC100\tsrc/a.ts\tsrc/c.ts\r\n'), [
      'src/a.ts',
      'src/c.ts',
    ]);
  });
});

describe('selectRules', () => {
  it('selects a rule for a file its scope matches, and not for an unrelated file', () => {
    assert.ok(selectedFor(['src/engine/lease.ts']).includes('lease-deadline'));
    assert.ok(!selectedFor(['docs/architecture.md']).includes('lease-deadline'));
    assert.ok(selectedFor(['test/unit/lease.test.ts']).includes('no-process-in-unit-tests'));
    assert.ok(!selectedFor(['src/engine/lease.ts']).includes('no-process-in-unit-tests'));
  });

  it('needs one file to match both the globs and the language', () => {
    assert.ok(!selectedFor(['src/engine/notes.md']).includes('lease-deadline'));
    assert.ok(
      selectedFor(['src/engine/notes.md', 'src/engine/lease.ts']).includes('lease-deadline'),
    );
  });

  it('selects a rule without globs or language for every change', () => {
    assert.ok(selectedFor(['README.md']).includes('lf-only'));
  });

  it('selects a rule scoped to a lens only for that lens, and first', () => {
    assert.ok(!selectedFor(['src/engine/lease.ts'], 'correctness').includes('tokens-in-logs'));
    assert.deepEqual(selectedFor(['src/engine/lease.ts'], 'security'), [
      'tokens-in-logs',
      'lease-deadline',
      'lf-only',
    ]);
  });

  it('never selects a retired rule, even when its scope matches', () => {
    assert.ok(!selectedFor(['src/engine/lease.ts', 'src/a.ts']).includes('string-paths'));
    assert.ok(!selectedFor(['src/a.ts']).includes('string-paths'));
  });

  it('cuts the lowest-priority rules to fit the budget, and names them', () => {
    const all = selectRules(fixtureRules(), {
      files: ['src/engine/lease.ts'],
      lens: 'correctness',
    });
    assert.deepEqual(ids(all.selected), ['lease-deadline', 'lf-only']);
    const budget = all.selected[0]?.tokens ?? 0;
    const cut = selectRules(
      fixtureRules(),
      { files: ['src/engine/lease.ts'], lens: 'correctness' },
      budget,
    );
    assert.deepEqual(ids(cut.selected), ['lease-deadline']);
    assert.deepEqual(ids(cut.cut), ['lf-only']);
  });

  it('orders newer rules first within one scope, and lets a short rule in after a long one', () => {
    const own = [
      rule('older', {}, 'Short.', '2026-01-01'),
      rule('long', {}, 'Long. '.repeat(100), '2026-03-01'),
      rule('newer', {}, 'Short too.', '2026-02-01'),
    ];
    const all = selectRules(own, { files: ['a.ts'], lens: 'correctness' });
    assert.deepEqual(ids(all.selected), ['long', 'newer', 'older']);
    const short = all.selected[1]?.tokens ?? 0;
    const fit = selectRules(own, { files: ['a.ts'], lens: 'correctness' }, short * 3);
    assert.deepEqual(ids(fit.selected), ['newer', 'older']);
    assert.deepEqual(ids(fit.cut), ['long']);
  });

  it('prices a rule at about a quarter of its length in characters', () => {
    const [priced] = selectRules([rule('x', {}, 'a'.repeat(400))], {
      files: ['a.ts'],
      lens: 'correctness',
    }).selected;
    assert.ok(priced !== undefined);
    // The heading, its blank line, the body and its line break are 418 characters. The `Because:`
    // line adds 40, and a blank line before it one more: 115 tokens either way.
    assert.equal(priced.tokens, 115);
  });

  it('keeps the rules within about 2,000 tokens when no budget is given', () => {
    // Each rule costs a little over 700 tokens: two fit, the third would pass 2,000.
    const own = ['a', 'b', 'c'].map((id) => rule(id, {}, 'x'.repeat(2800)));
    const selection = selectRules(own, { files: ['a.ts'], lens: 'correctness' });
    assert.deepEqual(ids(selection.selected), ['a', 'b']);
    assert.deepEqual(ids(selection.cut), ['c']);
  });

  it('orders globs before a language alone before the whole repository, then by id', () => {
    const own = [
      rule('whole', {}, 'W.'),
      rule('language', { language: 'typescript' }, 'L.'),
      rule('globs-b', { globs: ['**'] }, 'G.'),
      rule('globs-a', { globs: ['**'] }, 'G.'),
    ];
    const all = selectRules(own, { files: ['a.ts'], lens: 'correctness' });
    assert.deepEqual(ids(all.selected), ['globs-a', 'globs-b', 'language', 'whole']);
  });

  it('breaks a tie by the code units of the ids, whatever the locale', () => {
    // A locale's collation puts "_" before "-"; code units put "-" (45) before "_" (95).
    const own = [rule('x_a', {}, 'A.'), rule('x-a', {}, 'B.')];
    const selected = selectRules(own, { files: ['a.ts'], lens: 'correctness' }).selected;
    assert.deepEqual(ids(selected), ['x-a', 'x_a']);
  });

  it('a rule whose glob is ** counts as every file, and one whose glob is * does not', () => {
    const own = [rule('all', { globs: ['**'] }, 'A.'), rule('top', { globs: ['*'] }, 'T.')];
    // With no file changed yet, and for a file in a folder that starts with a dot.
    for (const files of [[], ['.claude/x.md']]) {
      const selected = selectRules(own, { files, lens: 'correctness' }).selected;
      assert.deepEqual(ids(selected), ['all'], JSON.stringify(files));
    }
  });

  it('selects a rule without globs or language when no file changed yet', () => {
    const selected = selectRules([rule('whole', {}, 'W.')], { files: [], lens: 'correctness' });
    assert.deepEqual(ids(selected.selected), ['whole']);
  });

  it('matches a folder that starts with a dot only by a glob that names it', () => {
    const own = [
      rule('any', { globs: ['**/*.md'] }, 'A.'),
      rule('dot', { globs: ['.claude/**'] }, 'D.'),
    ];
    const selected = selectRules(own, { files: ['.claude/x.md'], lens: 'correctness' }).selected;
    assert.deepEqual(ids(selected), ['dot']);
  });
});

describe('renderRules', () => {
  it('gives the lens each selected rule with its id, kind and body', () => {
    const text = renderRules(
      'security',
      selectRules(fixtureRules(), { files: ['src/engine/lease.ts'], lens: 'security' }),
    );
    assert.match(text, /## tokens-in-logs \(semantic\)\n\nNo log line holds a token/);
    assert.match(text, /## lf-only \(structural\)/);
    assert.ok(text.indexOf('tokens-in-logs') < text.indexOf('lf-only'));
  });

  it('says so when no rule matches', () => {
    assert.match(renderRules('correctness', { selected: [], cut: [] }), /No house-yeast rule/);
  });
});

describe('readCandidates', () => {
  it('reads every line of the fixture reviews and skips blank lines', () => {
    const read = readCandidates(candidates);
    assert.deepEqual(read.invalid, []);
    assert.equal(read.candidates.length, 4);
  });

  it('tolerates a byte order mark at the start', () => {
    const [line] = candidates.split('\n');
    const read = readCandidates(String.fromCodePoint(0xfeff) + line);
    assert.deepEqual(read.invalid, []);
    assert.equal(read.candidates.length, 1);
  });

  it('reports an invalid line by its number', () => {
    const read = readCandidates('{"lesson":"x"}\n\nnot json\n');
    assert.deepEqual(read.candidates, []);
    assert.deepEqual(
      read.invalid.map((line) => line.split(':')[0]),
      ['line 1', 'line 3'],
    );
  });

  it('lists a candidate line that does not say why the rule exists as invalid, naming because', () => {
    const [line = ''] = candidates.split('\n');
    const { because: _, ...without } = JSON.parse(line);
    const read = readCandidates(`${JSON.stringify(without)}\n`);
    assert.deepEqual(read.candidates, []);
    assert.match(read.invalid[0] ?? '', /^line 1: .*because/);
  });

  /** Why a candidate line with the unknown field `key` is invalid: the reason quotes it. */
  const reasonFor = (key: string): string => {
    const [line = ''] = candidates.split('\n');
    const text = JSON.stringify({ ...JSON.parse(line), [key]: 1 });
    return readCandidates(`${text}\n`).invalid[0] ?? '';
  };

  it('joins the lines of a reason with "; ", each trimmed, and a blank line adds none', () => {
    assert.equal(reasonFor('a  \r\n\r\n \t b'), 'line 1: ✖ Unrecognized key: "a; b"');
  });

  // The timeout only ends a hang.
  it('joins the lines of a reason that quotes a long run of blanks in time linear in its length', {
    timeout: 60_000,
  }, () => {
    const key = `a${' '.repeat(75_000)}b`;
    const expected = `line 1: ✖ Unrecognized key: "${key}"`;
    const before = cpuTimeMs();
    const reason = reasonFor(key);
    const used = cpuTimeMs() - before;
    // Not assert.equal: a failure would print the whole run.
    assert.ok(reason === expected, reason.slice(0, 80));
    assert.ok(used < 2_000, `used ${Math.round(used)} ms of CPU time`);
  });
});

describe('proposeRule', () => {
  const fixtureSeen = () => readCandidates(candidates).candidates;

  it('proposes a lesson seen in two fixture reviews as a rule, from its newest occurrence', () => {
    const proposal = proposeRule(fixtureSeen(), 'deadline-on-every-wait', 2);
    assert.deepEqual(proposal, {
      rule: {
        id: 'deadline-on-every-wait',
        scope: { globs: ['src/engine/**', 'src/cli/**'] },
        kind: 'semantic',
        source:
          'https://github.com/acme/foedrum/pull/101#issuecomment-1, https://github.com/acme/foedrum/pull/101#issuecomment-2, https://github.com/acme/foedrum/pull/102#discussion_r9',
        because: 'A batch that waits for ever is never done.',
        created: '2026-10-21',
        status: 'active',
      },
      body: 'Every wait in the engine or the Cellar has a deadline, so a batch never sits silently.',
      reviews: 2,
    });
  });

  it('does not propose a lesson seen in one review only, however often', () => {
    assert.equal(proposeRule(fixtureSeen(), 'no-shell-spawns', 2), undefined);
    const once = fixtureSeen().filter((c) => c.review === '101-engine-waits');
    assert.equal(proposeRule(once, 'deadline-on-every-wait', 2), undefined);
  });

  it('proposes a lesson seen once at threshold 1, and none for an unknown lesson', () => {
    assert.equal(proposeRule(fixtureSeen(), 'no-shell-spawns', 1)?.reviews, 1);
    assert.equal(proposeRule(fixtureSeen(), 'never-seen', 1), undefined);
  });

  it('lists a source once when one finding was recorded twice', () => {
    const [first] = fixtureSeen();
    assert.ok(first !== undefined);
    const again = { ...first, review: '103-other-waits' };
    assert.equal(proposeRule([first, again], first.lesson, 2)?.rule.source, first.source);
  });

  it('writes a rule file that a later review selects for a matching file only', () => {
    const proposal = proposeRule(fixtureSeen(), 'deadline-on-every-wait', 2);
    assert.ok(proposal !== undefined);
    const read = readRules([
      {
        path: '.foedrum/house-yeast/deadline-on-every-wait.md',
        text: formatRule(proposal.rule, proposal.body),
      },
    ]);
    assert.deepEqual(read.invalid, []);
    assert.deepEqual(read.rules[0]?.rule, proposal.rule);
    const select = (file: string) =>
      ids(selectRules(read.rules, { files: [file], lens: 'correctness' }).selected);
    assert.deepEqual(select('src/cli/serve.ts'), ['deadline-on-every-wait']);
    assert.deepEqual(select('docs/glossary.md'), []);
  });
});

describe('recurringRules', () => {
  const adopted = (id: string, created: string) => rule(id, {}, 'b', created).rule;
  const seen = (lesson: string, review: string, on: string) => ({
    lesson,
    review,
    source: `${review}#discussion_r1`,
    seen: on,
    kind: 'semantic' as const,
    scope: {},
    rule: 'r',
    ...WHY,
  });

  it("counts the reviews that recorded a rule's lesson after its adoption", () => {
    const counted = recurringRules(
      [adopted('waits', '2026-10-20'), adopted('globs', '2026-10-24')],
      [
        seen('waits', '3-b', '2026-10-25'),
        seen('globs', '4-c', '2026-10-26'),
        seen('waits', '1-early', '2026-10-19'),
        seen('waits', '2-a', '2026-10-21'),
        seen('globs', '3-b', '2026-10-25'),
        seen('waits', '2-a', '2026-10-22'),
        seen('other', '5-d', '2026-10-27'),
      ],
      '2026-10-25',
    );
    assert.deepEqual(counted.unnamed, []);
    assert.deepEqual(counted.counted, [
      { id: 'globs', created: '2026-10-24', reviews: 2, of: 3, sinceReviews: 1, sinceOf: 2 },
      { id: 'waits', created: '2026-10-20', reviews: 2, of: 4, sinceReviews: 0, sinceOf: 2 },
    ]);
  });

  it('lists the most recorded rule first, whatever its id', () => {
    const counted = recurringRules(
      [adopted('alpha', '2026-10-20'), adopted('zeta', '2026-10-20')],
      [
        seen('zeta', '1-a', '2026-10-21'),
        seen('alpha', '2-b', '2026-10-22'),
        seen('zeta', '3-c', '2026-10-23'),
      ],
      '2026-10-01',
    );
    assert.deepEqual(
      counted.counted.map(({ id, reviews }) => [id, reviews]),
      [
        ['zeta', 2],
        ['alpha', 1],
      ],
    );
  });

  it('lists the rules no candidate names by id, whatever order they come in', () => {
    const counted = recurringRules(
      [adopted('zeta', '2026-10-20'), adopted('alpha', '2026-10-20')],
      [seen('other', '1-a', '2026-10-21')],
      '2026-10-01',
    );
    assert.deepEqual(counted, { counted: [], unnamed: ['alpha', 'zeta'] });
  });

  it('leaves out a review recorded on the day the rule was adopted', () => {
    const counted = recurringRules(
      [adopted('waits', '2026-10-20')],
      [seen('waits', '1-adopting', '2026-10-20'), seen('waits', '2-later', '2026-10-21')],
      '2026-10-01',
    );
    assert.deepEqual(counted.counted, [
      { id: 'waits', created: '2026-10-20', reviews: 1, of: 1, sinceReviews: 1, sinceOf: 1 },
    ]);
  });
});
