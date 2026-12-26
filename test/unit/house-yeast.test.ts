import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { formatRule, proposeRule, readRules } from '../../src/brewers/house-yeast.ts';
import { HouseYeastCandidate, HouseYeastRule } from '../../src/schemas/house-yeast.ts';
import { Lesson } from '../../src/schemas/lesson.ts';
import { readDoc } from '../../src/schemas/read.ts';
import { cpuTimeMs } from '../helpers/load.ts';
import { scopedRuleText } from '../helpers/rule-file.ts';
import { WHY } from '../helpers/rule-why.ts';

const root = join(import.meta.dirname, '..', '..');
const fixture = join(import.meta.dirname, '..', 'fixtures', 'house-yeast', 'amounts-in-cents.md');

const rule = {
  id: 'no-swallowed-errors',
  scope: {},
  kind: 'structural',
  source: 'https://github.com/acme/web/pull/7#discussion_r2',
  ...WHY,
  created: '2026-10-15',
  status: 'active',
};

const exception = {
  when: 'the error is the one the caller asked to be told nothing of',
  case: 'the probe of pull request 9',
};

const accepted = (value: unknown): boolean => HouseYeastRule.safeParse(value).success;

/** Where the schema refuses `value`: the path of each issue. */
const refusedAt = (value: unknown) =>
  HouseYeastRule.safeParse(value).error?.issues.map(({ path }) => path);

describe('HouseYeastRule', () => {
  it('accepts the example rule file', () => {
    const result = readDoc(readFileSync(fixture, 'utf8'), HouseYeastRule);
    assert.equal(result.valid, true, result.valid ? '' : result.reason);
    assert.match(result.valid ? result.body : '', /integers in cents/);
  });

  it('accepts a rule without a scope limit, and a retired rule', () => {
    assert.deepEqual(HouseYeastRule.parse(rule), rule);
    assert.equal(accepted({ ...rule, status: 'retired' }), true);
  });

  it('accepts languages with symbols in their name', () => {
    for (const language of ['c#', 'c++', 'f#', 'objective-c']) {
      assert.equal(accepted({ ...rule, scope: { language } }), true, language);
    }
  });

  // A rule file's globs have no length and line limit, unlike those a lesson's scope takes.
  it('accepts a glob of 301 characters, and one with a line break', () => {
    for (const glob of ['x'.repeat(301), 'src/a\nb']) {
      assert.equal(accepted({ ...rule, scope: { globs: [glob] } }), true, JSON.stringify(glob));
    }
  });

  it('refuses a blank glob, at that glob', () => {
    assert.deepEqual(refusedAt({ ...rule, scope: { globs: [' '] } }), [['scope', 'globs', 0]]);
  });

  it('accepts a lens by its name, and by its folder and name', () => {
    for (const lens of ['security', 'diff/security', 'plan/security']) {
      assert.equal(accepted({ ...rule, scope: { lens } }), true, lens);
    }
  });

  const invalid: [string, unknown][] = [
    ['an unknown field', { ...rule, selected: 3 }],
    ['an id that is not path-safe', { ...rule, id: 'No Swallowed Errors' }],
    ['no scope', { ...rule, scope: undefined }],
    ['an unknown scope field', { ...rule, scope: { repository: 'acme/web' } }],
    ['an empty list of globs', { ...rule, scope: { globs: [] } }],
    ['an empty glob', { ...rule, scope: { globs: [''] } }],
    ['an upper-case language', { ...rule, scope: { language: 'TypeScript' } }],
    ['a lens name that is not path-safe', { ...rule, scope: { lens: '../security' } }],
    ['an unknown kind', { ...rule, kind: 'stylistic' }],
    ['an empty source', { ...rule, source: ' ' }],
    ['a created date with a time', { ...rule, created: '2026-10-15T10:00:00Z' }],
    ['a created date that does not exist', { ...rule, created: '2026-13-01' }],
    ['a created date in another format', { ...rule, created: '15/10/2026' }],
    ['an unknown status', { ...rule, status: 'draft' }],
    ['no status', { ...rule, status: undefined }],
  ];
  for (const [what, value] of invalid) {
    it(`rejects ${what}`, () => {
      assert.equal(accepted(value), false);
    });
  }
});

describe('HouseYeastRule: why a rule exists and when it does not apply (#1725)', () => {
  it('a rule file without because is refused by the schema and listed as invalid', () => {
    const { because: _, ...without } = rule;
    const path = `.foedrum/house-yeast/${rule.id}.md`;
    const read = readRules([{ path, text: `---\n${JSON.stringify(without)}\n---\nNo swallow.\n` }]);
    assert.deepEqual(read.rules, []);
    assert.deepEqual(
      read.invalid.map((file) => file.path),
      [path],
    );
    assert.match(read.invalid[0]?.reason ?? '', /because/);
  });

  it('refuses a blank because, at its because', () => {
    assert.deepEqual(refusedAt({ ...rule, because: '  ' }), [['because']]);
  });

  it('a rule whose because has a line break is refused', () => {
    const because = 'A swallowed error hides its fault.\nIt is found late.';
    assert.deepEqual(refusedAt({ ...rule, because }), [['because']]);
  });

  it('refuses a because broken by a lone carriage return, at its because', () => {
    const because = 'A swallowed error hides its fault.\rIt is found late.';
    assert.deepEqual(refusedAt({ ...rule, because }), [['because']]);
  });

  it('refuses a because that starts with a line feed, at its because', () => {
    const because = '\nA swallowed error hides its fault.';
    assert.deepEqual(refusedAt({ ...rule, because }), [['because']]);
  });

  it('refuses a because that starts with a carriage return, at its because', () => {
    const because = '\rA swallowed error hides its fault.';
    assert.deepEqual(refusedAt({ ...rule, because }), [['because']]);
  });

  it('a rule whose because is over 300 characters is refused', () => {
    assert.deepEqual(refusedAt({ ...rule, because: 'x'.repeat(301) }), [['because']]);
  });

  it('accepts a because of 300 characters', () => {
    assert.equal(accepted({ ...rule, because: 'x'.repeat(300) }), true);
  });

  it('refuses a candidate whose because is over 300 characters, at its because', () => {
    const candidate = seen('no-swallowed-errors', 'a', { because: 'x'.repeat(301) });
    assert.deepEqual(
      HouseYeastCandidate.safeParse(candidate).error?.issues.map(({ path }) => path),
      [['because']],
    );
  });

  it('refuses a lesson of the store whose because has a line break, at its because', () => {
    const lesson = {
      id: 'no-swallowed-errors',
      text: 'No error is swallowed.',
      kind: 'rule',
      sources: [],
      repo: 'brewery',
      scope: {},
      ruleKind: 'semantic',
      recipe: 'nip',
      because: 'A swallowed error hides its fault.\nIt is found late.',
    };
    assert.deepEqual(
      Lesson.safeParse(lesson).error?.issues.map(({ path }) => path),
      [['because']],
    );
  });

  it('accepts a rule that says when it does not apply, with the case that came from', () => {
    const excepted = { ...rule, doNotApplyWhen: exception };
    const read = HouseYeastRule.safeParse(excepted);
    assert.ok(read.success, JSON.stringify(read.error?.issues));
    assert.deepEqual(read.data, excepted);
  });

  const notExceptions: [string, unknown, string[]][] = [
    ['without its case', { when: exception.when }, ['doNotApplyWhen', 'case']],
    ['without its sentence', { case: exception.case }, ['doNotApplyWhen', 'when']],
    ['with a blank sentence', { ...exception, when: ' ' }, ['doNotApplyWhen', 'when']],
    ['with a blank case', { ...exception, case: ' ' }, ['doNotApplyWhen', 'case']],
    ['with a field of its own', { ...exception, until: 'May' }, ['doNotApplyWhen']],
    ['that is one line of text', exception.when, ['doNotApplyWhen']],
  ];
  for (const [what, doNotApplyWhen, path] of notExceptions) {
    it(`refuses a do not apply when ${what}, at that part`, () => {
      assert.deepEqual(refusedAt({ ...rule, doNotApplyWhen }), [path]);
    });
  }
});

describe('readRules: the line of a refusal reason (#2211)', () => {
  const path = '.foedrum/house-yeast/odd-key.md';
  /** Why a rule file whose scope has the unknown field `key` is refused: the reason quotes it. */
  const reasonFor = (key: string): string =>
    readRules([{ path, text: scopedRuleText('odd-key', { [key]: 1 }, 'x') }]).invalid[0]?.reason ??
    '';

  it('joins the lines of a reason with "; ", each trimmed, and a blank line adds none', () => {
    assert.equal(reasonFor('a  \r\n\r\n \t b'), '✖ Unrecognized key: "a; b"; → at scope');
  });

  // Linear work takes tens of ms, quadratic work several seconds; the timeout only ends a hang.
  it('joins the lines of a reason that quotes a long run of blanks in time linear in its length', {
    timeout: 60_000,
  }, () => {
    const key = `a${' '.repeat(150_000)}b`;
    const before = cpuTimeMs();
    const reason = reasonFor(key);
    const used = cpuTimeMs() - before;
    // Not assert.equal: a failure would print the whole run.
    assert.ok(reason === `✖ Unrecognized key: "${key}"; → at scope`, reason.slice(0, 40));
    assert.ok(used < 2_000, `used ${Math.round(used)} ms of CPU time`);
  });
});

describe("the repository's own house-yeast rules (#1725)", () => {
  const folder = join(root, '.foedrum', 'house-yeast');
  const files = () =>
    readdirSync(folder)
      .filter((name) => name.endsWith('.md'))
      .map((name) => ({
        path: `.foedrum/house-yeast/${name}`,
        text: readFileSync(join(folder, name), 'utf8'),
      }));

  it('each say why they exist, in one line', () => {
    const read = readRules(files());
    assert.deepEqual(read.invalid, []);
    assert.ok(read.rules.length > 0, 'no rule was read');
    const without = read.rules.filter(
      ({ rule: each }) => !/^[^\r\n]*\S[^\r\n]*$/.test(each.because),
    );
    assert.deepEqual(
      without.map(({ rule: each }) => each.id),
      [],
    );
  });

  it('say of a new ADR leaving older records alone why, and that the index rebuild of a last call is no case of it', () => {
    const found = readRules(files()).rules.find(
      ({ rule: each }) => each.id === 'a-new-adr-leaves-older-records-alone',
    );
    assert.ok(found !== undefined, 'the rule was not read');
    const { because, doNotApplyWhen } = found.rule;
    assert.match(
      because,
      /a merged ADR is the record of what was decided at that moment; editing it hides the history later ADRs build on\./i,
    );
    assert.match(
      doNotApplyWhen?.when ?? '',
      /index rebuild by `?scripts\/adr-index\.ts`? at a milestone's last call, which only writes the generated back links and the README table, never a record's decision text/i,
    );
    assert.match(doNotApplyWhen?.case ?? '', /last call's index rebuild/i);
  });
});

describe('the globs of every file, on the house-yeast page (#2194)', () => {
  it('says that ** is every file as **/* is, and that * is not', () => {
    const page = readFileSync(join(root, 'docs', 'design', 'house-yeast.md'), 'utf8');
    const line = page.split('\n').find((each) => each.startsWith('- `"everywhere"`')) ?? '';
    assert.match(line, /`\*\*\/\*`/);
    assert.match(line, /`\*\*`/);
    assert.match(line, /; `\*` matches the top folder only, so it is not every file,/);
  });
});

describe('why a rule exists, in the decision record and the design page (#1725)', () => {
  const read = (...path: string[]) => readFileSync(join(root, ...path), 'utf8');

  it('has a new ADR 1725 that amends 0015 and 1189', () => {
    const folder = join(root, 'docs', 'adr');
    const name = readdirSync(folder).find((file) => file.startsWith('1725-'));
    assert.ok(name !== undefined, 'no docs/adr/1725-*.md');
    const text = read('docs', 'adr', name);
    assert.match(text, /^# 1725\. /m);
    const status = text.split('\n').find((line) => line.startsWith('Date: ')) ?? '';
    assert.match(status, /Status: .*Amends .*0015/);
    assert.match(status, /Amends .*1189/);
    assert.match(text, /because/);
    assert.match(text, /doNotApplyWhen|[Dd]o not apply when/);
  });

  it('says on the house-yeast page what a rule holds, how a Taster reads it and what the learning list refuses', () => {
    const lines = read('docs', 'design', 'house-yeast.md').split('\n');
    const metadata = lines.findIndex((line) => line.startsWith('1. **Rules carry metadata'));
    const selected = lines.findIndex((line) => line.startsWith('2. **Selected per attempt'));
    const points = lines.slice(metadata, selected + 3).join('\n');
    assert.match(points, /`because`/);
    assert.match(points, /`doNotApplyWhen`|`Do not apply when`/);
    assert.ok(
      lines.some(
        (line) => /Taster/.test(line) && /`doNotApplyWhen`|`Do not apply when`/.test(line),
      ),
      'no sentence says how a Taster reads the exception',
    );
    const curation = lines.findIndex((line) => line.startsWith('**Curation**'));
    const after = lines.findIndex((line) => line.startsWith("**Foedrum's own reviews**"));
    assert.match(lines.slice(curation, after).join('\n'), /`because`/);
  });
});

const seen = (
  lesson: string,
  review: string,
  extra: Partial<HouseYeastCandidate> = {},
): HouseYeastCandidate => ({
  lesson,
  review,
  source: `https://github.com/acme/foedrum/pull/1#discussion_${review}`,
  seen: '2026-10-20',
  kind: 'semantic',
  scope: { globs: ['src/**'] },
  rule: 'Every wait has a deadline.',
  ...WHY,
  ...extra,
});

describe('proposeRule', () => {
  const lesson = 'deadline-on-every-wait';

  it('proposes a lesson seen in one batch at threshold 1', () => {
    const proposal = proposeRule([seen(lesson, 'one-batch')], lesson, 1);
    assert.deepEqual(proposal?.rule, {
      id: lesson,
      scope: { globs: ['src/**'] },
      kind: 'semantic',
      source: 'https://github.com/acme/foedrum/pull/1#discussion_one-batch',
      ...WHY,
      created: '2026-10-20',
      status: 'active',
    });
    assert.equal(proposal?.body, 'Every wait has a deadline.');
    assert.equal(proposal?.reviews, 1);
  });

  it('does not propose a lesson seen in one batch at threshold 2', () => {
    assert.equal(proposeRule([seen(lesson, 'one-batch')], lesson, 2), undefined);
  });

  it('does not count a batch twice, however often it saw the lesson', () => {
    const twice = [seen(lesson, 'one-batch'), seen(lesson, 'one-batch', { source: 'other' })];
    assert.equal(proposeRule(twice, lesson, 2), undefined);
    assert.equal(proposeRule(twice, lesson, 1)?.reviews, 1);
  });

  it('proposes a lesson seen in two batches at threshold 2', () => {
    const proposal = proposeRule([seen(lesson, 'a'), seen(lesson, 'b')], lesson, 2);
    assert.equal(proposal?.reviews, 2);
  });

  it('holds back a lesson seen in two batches at threshold 3, and proposes it in three', () => {
    const two = [seen(lesson, 'a'), seen(lesson, 'b')];
    assert.equal(proposeRule(two, lesson, 3), undefined);
    assert.equal(proposeRule([...two, seen(lesson, 'c')], lesson, 3)?.reviews, 3);
  });

  it('counts only the batches that saw the lesson asked for', () => {
    const others = [seen('no-shell-spawns', 'a'), seen('no-shell-spawns', 'b'), seen(lesson, 'a')];
    assert.equal(proposeRule(others, lesson, 2), undefined);
    assert.equal(proposeRule(others, 'never-seen', 1), undefined);
  });

  it('takes the newest occurrence for the rule and every distinct source', () => {
    const older = { because: 'An older reason.' };
    const newest = { because: 'The newest reason.' };
    const first = seen(lesson, 'a', {
      source: 's1',
      seen: '2026-10-20',
      scope: { globs: ['a/**'] },
      ...older,
    });
    const again = seen(lesson, 'a', { source: 's1', seen: '2026-10-21', ...older });
    const last = seen(lesson, 'b', {
      source: 's2',
      seen: '2026-10-22',
      kind: 'structural',
      scope: { language: 'typescript' },
      rule: ' Newest text.\n',
      ...newest,
    });
    const proposal = proposeRule([first, again, last], lesson, 2);
    assert.deepEqual(proposal?.rule, {
      id: lesson,
      scope: { language: 'typescript' },
      kind: 'structural',
      source: 's1, s2',
      ...newest,
      created: '2026-10-22',
      status: 'active',
    });
    assert.equal(proposal?.body, 'Newest text.');
  });
});

describe('formatRule', () => {
  const fields = {
    id: 'deadline-on-every-wait',
    scope: { globs: ['src/**'] },
    kind: 'semantic' as const,
    source: 'https://github.com/acme/foedrum/pull/1#discussion_a',
    ...WHY,
    doNotApplyWhen: exception,
    created: '2026-10-20',
    status: 'active' as const,
  };
  const made: HouseYeastRule = fields;

  it('writes JSON frontmatter, then the trimmed body and a line feed', () => {
    assert.equal(
      formatRule(made, '\nEvery wait has a deadline.\n\n'),
      `---\n${JSON.stringify(made, null, 2)}\n---\nEvery wait has a deadline.\n`,
    );
  });

  it('writes a file that readRules reads back as the same rule and body', () => {
    const path = `.foedrum/house-yeast/${made.id}.md`;
    const read = readRules([{ path, text: formatRule(made, 'Every wait has a deadline.') }]);
    assert.deepEqual(read.invalid, []);
    assert.deepEqual(read.rules[0]?.rule, made);
    assert.equal(read.rules[0]?.body, 'Every wait has a deadline.');
  });
});
