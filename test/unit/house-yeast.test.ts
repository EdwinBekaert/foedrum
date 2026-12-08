import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { formatRule, proposeRule, readRules } from '../../src/brewers/house-yeast.ts';
import { type HouseYeastCandidate, HouseYeastRule } from '../../src/schemas/house-yeast.ts';
import { readDoc } from '../../src/schemas/read.ts';

const fixture = join(import.meta.dirname, '..', 'fixtures', 'house-yeast', 'amounts-in-cents.md');

const rule = {
  id: 'no-swallowed-errors',
  scope: {},
  kind: 'structural',
  source: 'https://github.com/acme/web/pull/7#discussion_r2',
  created: '2026-10-15',
  status: 'active',
};

const accepted = (value: unknown): boolean => HouseYeastRule.safeParse(value).success;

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
    const first = seen(lesson, 'a', {
      source: 's1',
      seen: '2026-10-20',
      scope: { globs: ['a/**'] },
    });
    const again = seen(lesson, 'a', { source: 's1', seen: '2026-10-21' });
    const last = seen(lesson, 'b', {
      source: 's2',
      seen: '2026-10-22',
      kind: 'structural',
      scope: { language: 'typescript' },
      rule: ' Newest text.\n',
    });
    const proposal = proposeRule([first, again, last], lesson, 2);
    assert.deepEqual(proposal?.rule, {
      id: lesson,
      scope: { language: 'typescript' },
      kind: 'structural',
      source: 's1, s2',
      created: '2026-10-22',
      status: 'active',
    });
    assert.equal(proposal?.body, 'Newest text.');
  });
});

describe('formatRule', () => {
  const made = HouseYeastRule.parse({
    id: 'deadline-on-every-wait',
    scope: { globs: ['src/**'] },
    kind: 'semantic',
    source: 'https://github.com/acme/foedrum/pull/1#discussion_a',
    created: '2026-10-20',
    status: 'active',
  });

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
