// What the accepted proposals of a learning list become: a rule is written to the layer
// its repository names, a curation to the layer it names, a guidance line into the recipe that holds
// it, and the pull request text of each repository quotes each proposal's evidence. A proposal whose
// target the base does not allow is left out and named, never written. Pure: plain data in, files
// and texts out; no process starts.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { formatRule } from '../../src/brewers/house-yeast.ts';
import { fold } from '../../src/engine/fold.ts';
import { editGuidance } from '../../src/engine/guidance-edit.ts';
import {
  type BaseFiles,
  type LearningChanges,
  type PlanInput,
  planLearningChanges,
  type RepositoryChange,
} from '../../src/engine/learning-changes.ts';
import { parseJsonc } from '../../src/formats/jsonc.ts';
import { HouseYeastRule } from '../../src/schemas/house-yeast.ts';
import type { Lesson } from '../../src/schemas/lesson.ts';
import { exceptionLesson } from '../helpers/exception-proposal.ts';
import { finishedAttempt } from '../helpers/finished-attempt.ts';
import { cite, storeOf } from '../helpers/learning-store.ts';
import { ordered } from '../helpers/lens-events.ts';
import { WHY } from '../helpers/rule-why.ts';

const today = '2026-12-10';

const store = storeOf([
  { batch: '1-1', handover: ['first handover line'] },
  { batch: '2-1', handover: ['second handover line'] },
]);

/** A rule proposal of the Brewery, citing the attempt of batch `1-1`, with `more` changed. */
const rule = (id: string, more: Record<string, unknown> = {}): Lesson =>
  ({
    id,
    kind: 'rule',
    text: `${id} text`,
    sources: [cite('1-1')],
    repo: 'brewery',
    scope: { globs: ['src/engine/**'] },
    ruleKind: 'semantic',
    recipe: 'stout',
    ...WHY,
    ...more,
  }) as Lesson;

/** A guidance proposal for `recipe`, changing `field`, citing the attempt of batch `1-1`. */
const guidance = (id: string, recipe: string, more: Record<string, unknown> = {}): Lesson =>
  ({
    id,
    kind: 'guidance',
    text: `${id} text`,
    sources: [cite('1-1')],
    recipe,
    field: 'chooseWhen',
    ...more,
  }) as Lesson;

/** A merge, a retire or a combine of `rules`. */
const curation = (
  id: string,
  kind: 'merge' | 'retire' | 'combine',
  rules: string[],
  more: Record<string, unknown> = {},
): Lesson =>
  ({
    id,
    kind,
    text: `${id} text`,
    repo: 'brewery',
    rules,
    ...(kind === 'combine'
      ? { scope: { language: 'typescript' }, ruleKind: 'structural', ...WHY }
      : {}),
    ...more,
  }) as Lesson;

/** The text of an existing rule file. */
const ruleFile = (id: string, body: string, status: 'active' | 'retired' = 'active'): string =>
  formatRule(
    {
      id,
      scope: { globs: ['src/**'] },
      kind: 'semantic',
      source: 'review 7',
      ...WHY,
      created: '2026-01-02',
      status,
    },
    body,
  );

/** A rule file's frontmatter, checked against the rule schema, and its body. */
const readRule = (text: string) => {
  const match = /^---\n([\s\S]*?)\n---\n([\s\S]*)\n$/.exec(text);
  assert.ok(match, `not a rule file: ${text}`);
  const [, front = '', body = ''] = match;
  return { rule: HouseYeastRule.parse(JSON.parse(front)), body };
};

const stout = [
  '// Stout: a header comment.',
  '{',
  '  "name": "stout", // a comment after a member',
  '  "guidance": {',
  '    // why the lines are so',
  '    "chooseWhen": "An order for a stout"',
  '  },',
  '  "steps": []',
  '}',
  '',
].join('\n');

/** The plan of `lessons`, all accepted unless `more` says which. */
const plan = (lessons: Lesson[], more: Partial<PlanInput> = {}): LearningChanges =>
  planLearningChanges({
    lessons,
    accepted: lessons.map((_, at) => at + 1),
    state: store,
    today,
    brewery: {},
    repositories: [],
    ...more,
  });

const acme = (houseYeast: 'repo' | 'brewery', files: BaseFiles = {}) => ({
  repo: 'acme/web',
  houseYeast,
  files,
});

const changeOf = (planned: LearningChanges, repo: string): RepositoryChange => {
  const found = planned.changes.find((change) => change.repo === repo);
  assert.ok(found, `no change for ${repo}: ${planned.changes.map((change) => change.repo)}`);
  return found;
};

const paths = (change: RepositoryChange): string[] => change.files.map(({ path }) => path).sort();

const fileOf = (change: RepositoryChange, path: string): string => {
  const found = change.files.find((file) => file.path === path);
  assert.ok(found, `no file ${path} among ${paths(change)}`);
  return found.text;
};

describe('where an accepted rule is written', () => {
  it('writes a rule of the Brewery to house-yeast/<id>.md of the Brewery, as a rule file', () => {
    const planned = plan([rule('keep-errors')], { today: '2026-12-10' });
    assert.deepEqual(planned.leftOut, []);
    assert.deepEqual(
      planned.changes.map(({ repo }) => repo),
      ['brewery'],
    );
    const change = changeOf(planned, 'brewery');
    assert.deepEqual(paths(change), ['house-yeast/keep-errors.md']);
    const { rule: written, body } = readRule(fileOf(change, 'house-yeast/keep-errors.md'));
    assert.equal(written.id, 'keep-errors');
    assert.deepEqual(written.scope, { globs: ['src/engine/**'] });
    assert.equal(written.kind, 'semantic');
    assert.equal(written.status, 'active');
    assert.equal(written.created, '2026-12-10');
    assert.match(written.source, /1-1/);
    assert.equal(body, 'keep-errors text');
  });

  const whyOf = (text: string): string => readRule(text).rule.because;

  it("writes the rule proposal's own because into the new rule file", () => {
    const because = 'A swallowed error hides the fault that caused it.';
    const change = changeOf(plan([rule('keep-errors', { because })]), 'brewery');
    assert.equal(whyOf(fileOf(change, 'house-yeast/keep-errors.md')), because);
  });

  it("writes the combine's own because, not one of the rules it joins, into the rule it makes", () => {
    const because = 'Two rules on one thing drift apart.';
    const planned = plan([curation('one-way', 'combine', ['dup-a', 'dup-b'], { because })], {
      brewery: {
        'house-yeast/dup-a.md': ruleFile('dup-a', 'A.'),
        'house-yeast/dup-b.md': ruleFile('dup-b', 'B.'),
      },
    });
    const change = changeOf(planned, 'brewery');
    assert.equal(whyOf(fileOf(change, 'house-yeast/one-way.md')), because);
  });

  it('keeps the because and the do not apply when of a rule a retire rewrites', () => {
    const reasons = {
      because: 'A record says what was decided then.',
      doNotApplyWhen: { when: 'the change rebuilds the index', case: 'the last call of M2' },
    };
    const fields = {
      id: 'records',
      scope: {},
      kind: 'semantic' as const,
      source: 'review 7',
      ...reasons,
      created: '2026-01-02',
      status: 'active' as const,
    };
    const planned = plan([curation('drop-records', 'retire', ['records'])], {
      brewery: { 'house-yeast/records.md': formatRule(fields, 'Leave records alone.') },
    });
    assert.deepEqual(planned.leftOut, []);
    const text = fileOf(changeOf(planned, 'brewery'), 'house-yeast/records.md');
    assert.deepEqual(readRule(text).rule, { ...fields, status: 'retired' });
  });

  it("writes a rule of a repository to that repository's .foedrum/house-yeast/", () => {
    const planned = plan([rule('keep-errors', { repo: 'acme/web' })], {
      repositories: [acme('repo')],
    });
    assert.deepEqual(
      planned.changes.map(({ repo }) => repo),
      ['acme/web'],
    );
    assert.deepEqual(paths(changeOf(planned, 'acme/web')), ['.foedrum/house-yeast/keep-errors.md']);
    const { rule: written } = readRule(
      fileOf(changeOf(planned, 'acme/web'), '.foedrum/house-yeast/keep-errors.md'),
    );
    assert.equal(written.id, 'keep-errors');
  });

  it("writes a rule of a repository that keeps its rules in the Brewery to the Brewery's house-yeast/<owner>/<name>/", () => {
    const planned = plan([rule('keep-errors', { repo: 'acme/web' })], {
      repositories: [acme('brewery')],
    });
    assert.deepEqual(
      planned.changes.map(({ repo }) => repo),
      ['brewery'],
    );
    assert.deepEqual(paths(changeOf(planned, 'brewery')), ['house-yeast/acme/web/keep-errors.md']);
  });

  it('names the folder of a repository in lower case, as the Brewery reads it', () => {
    const planned = plan([rule('keep-errors', { repo: 'Acme/Web' })], {
      repositories: [{ repo: 'Acme/Web', houseYeast: 'brewery', files: {} }],
    });
    assert.deepEqual(paths(changeOf(planned, 'brewery')), ['house-yeast/acme/web/keep-errors.md']);
  });

  it('gives each repository only its own rules, and the Brewery its own', () => {
    const planned = plan(
      [
        rule('in-brewery'),
        rule('in-web', { repo: 'acme/web' }),
        rule('in-api', { repo: 'acme/api' }),
      ],
      { repositories: [acme('repo'), { repo: 'acme/api', houseYeast: 'repo', files: {} }] },
    );
    assert.deepEqual(planned.changes.map(({ repo }) => repo).sort(), [
      'acme/api',
      'acme/web',
      'brewery',
    ]);
    assert.deepEqual(paths(changeOf(planned, 'brewery')), ['house-yeast/in-brewery.md']);
    assert.deepEqual(paths(changeOf(planned, 'acme/web')), ['.foedrum/house-yeast/in-web.md']);
    assert.deepEqual(paths(changeOf(planned, 'acme/api')), ['.foedrum/house-yeast/in-api.md']);
  });

  it('writes only the proposals the answer accepted, by their numbers', () => {
    const planned = plan([rule('one'), rule('two'), rule('three')], { accepted: [1, 3] });
    assert.deepEqual(paths(changeOf(planned, 'brewery')), [
      'house-yeast/one.md',
      'house-yeast/three.md',
    ]);
  });

  it('changes nothing when the answer accepted none', () => {
    assert.deepEqual(plan([rule('one'), rule('two')], { accepted: [] }), {
      changes: [],
      leftOut: [],
    });
  });

  it('refuses a number that no proposal has', () => {
    assert.throws(
      () => plan([rule('one'), rule('two')], { accepted: [3] }),
      /no proposal numbered 3/,
    );
  });
});

describe('an accepted rule that is left out', () => {
  it('leaves out a rule of a repository the Brewery does not list, and names it', () => {
    const planned = plan([rule('keep-errors', { repo: 'acme/unknown' })], {
      repositories: [acme('repo')],
    });
    assert.deepEqual(planned.changes, []);
    assert.equal(planned.leftOut.length, 1);
    assert.equal(planned.leftOut[0]?.id, 'keep-errors');
    assert.match(planned.leftOut[0]?.why ?? '', /acme\/unknown/);
  });

  it('leaves out a rule of the Brewery whose id its house-yeast/ already holds, and writes the others', () => {
    const planned = plan([rule('keep-errors'), rule('fresh')], {
      brewery: { 'house-yeast/keep-errors.md': ruleFile('keep-errors', 'Old text.') },
    });
    assert.equal(planned.leftOut.length, 1);
    assert.equal(planned.leftOut[0]?.id, 'keep-errors');
    assert.match(planned.leftOut[0]?.why ?? '', /exists at the base/);
    assert.deepEqual(paths(changeOf(planned, 'brewery')), ['house-yeast/fresh.md']);
  });

  it('leaves out a rule of a repository whose .foedrum/house-yeast/ already holds its id', () => {
    const planned = plan([rule('keep-errors', { repo: 'acme/web' })], {
      repositories: [
        acme('repo', { '.foedrum/house-yeast/keep-errors.md': ruleFile('keep-errors', 'Old.') }),
      ],
    });
    assert.deepEqual(planned.changes, []);
    assert.equal(planned.leftOut[0]?.id, 'keep-errors');
    assert.match(planned.leftOut[0]?.why ?? '', /exists at the base/);
  });

  it('leaves out a rule of a repository kept in the Brewery whose house-yeast/<owner>/<name>/ already holds its id', () => {
    const planned = plan([rule('keep-errors', { repo: 'acme/web' })], {
      repositories: [acme('brewery')],
      brewery: { 'house-yeast/acme/web/keep-errors.md': ruleFile('keep-errors', 'Old.') },
    });
    assert.deepEqual(planned.changes, []);
    assert.equal(planned.leftOut[0]?.id, 'keep-errors');
    assert.match(planned.leftOut[0]?.why ?? '', /exists at the base/);
  });

  it('writes a rule whose id only another layer holds', () => {
    const planned = plan([rule('keep-errors', { repo: 'acme/web' })], {
      repositories: [acme('repo')],
      brewery: { 'house-yeast/keep-errors.md': ruleFile('keep-errors', 'Brewery text.') },
    });
    assert.deepEqual(planned.leftOut, []);
    assert.deepEqual(paths(changeOf(planned, 'acme/web')), ['.foedrum/house-yeast/keep-errors.md']);
  });

  // The store checks an id, a repository and a recipe, but each becomes a path or a repository the
  // planner writes to, so a stored value that is not a segment never reaches a file.
  const hostile: [string, Lesson, string][] = [
    ['an id that climbs out of the folder', rule('../../outside'), '../../outside'],
    ['an id with a path separator', rule('a/b'), 'a/b'],
    [
      'a repository that is not an owner and a name',
      rule('keep-errors', { repo: '../../outside/x' }),
      'keep-errors',
    ],
    ['a recipe that climbs out of the folder', guidance('line', '../../outside'), 'line'],
  ];
  for (const [what, lesson, id] of hostile) {
    it(`writes nothing for ${what}, and names it`, () => {
      const planned = plan([lesson], {
        repositories: [acme('repo'), { repo: '../../outside/x', houseYeast: 'repo', files: {} }],
        brewery: { 'recipes/../../outside.jsonc': stout },
      });
      assert.deepEqual(planned.changes, []);
      assert.equal(planned.leftOut[0]?.id, id);
    });
  }
});

describe('an accepted curation', () => {
  const brewery = {
    'house-yeast/dup-a.md': ruleFile('dup-a', 'Keep errors.'),
    'house-yeast/dup-b.md': ruleFile('dup-b', 'Never swallow errors.'),
    'house-yeast/dup-c.md': ruleFile('dup-c', 'Do not hide errors.'),
  };

  it('keeps the first rule of a merge as it is and retires the others, keeping their text', () => {
    const planned = plan([curation('merge-dups', 'merge', ['dup-a', 'dup-b', 'dup-c'])], {
      brewery,
    });
    assert.deepEqual(planned.leftOut, []);
    const change = changeOf(planned, 'brewery');
    assert.deepEqual(paths(change), ['house-yeast/dup-b.md', 'house-yeast/dup-c.md']);
    const second = readRule(fileOf(change, 'house-yeast/dup-b.md'));
    assert.deepEqual(second.rule, {
      ...readRule(brewery['house-yeast/dup-b.md']).rule,
      status: 'retired',
    });
    assert.equal(second.body, 'Never swallow errors.');
    assert.equal(readRule(fileOf(change, 'house-yeast/dup-c.md')).rule.status, 'retired');
  });

  it('retires each rule a retire names, changing only its status', () => {
    const planned = plan([curation('drop-unused', 'retire', ['dup-b'])], { brewery });
    const change = changeOf(planned, 'brewery');
    assert.deepEqual(paths(change), ['house-yeast/dup-b.md']);
    assert.equal(
      fileOf(change, 'house-yeast/dup-b.md'),
      ruleFile('dup-b', 'Never swallow errors.', 'retired'),
    );
  });

  it('writes the rule a combine makes to the Brewery and retires the rules it joins', () => {
    const planned = plan(
      [curation('one-way', 'combine', ['dup-a', 'dup-b'], { text: 'Handle errors one way.' })],
      { brewery, today: '2026-12-11' },
    );
    assert.deepEqual(planned.leftOut, []);
    const change = changeOf(planned, 'brewery');
    assert.deepEqual(paths(change), [
      'house-yeast/dup-a.md',
      'house-yeast/dup-b.md',
      'house-yeast/one-way.md',
    ]);
    const made = readRule(fileOf(change, 'house-yeast/one-way.md'));
    assert.equal(made.rule.id, 'one-way');
    assert.deepEqual(made.rule.scope, { language: 'typescript' });
    assert.equal(made.rule.kind, 'structural');
    assert.equal(made.rule.status, 'active');
    assert.equal(made.rule.created, '2026-12-11');
    assert.equal(made.body, 'Handle errors one way.');
    assert.equal(readRule(fileOf(change, 'house-yeast/dup-a.md')).rule.status, 'retired');
    assert.equal(readRule(fileOf(change, 'house-yeast/dup-b.md')).rule.status, 'retired');
  });

  it('leaves out a curation that names a rule the Brewery does not hold, and changes none of the others it names', () => {
    const planned = plan([curation('merge-dups', 'merge', ['dup-a', 'dup-missing', 'dup-c'])], {
      brewery,
    });
    assert.deepEqual(planned.changes, []);
    assert.equal(planned.leftOut[0]?.id, 'merge-dups');
    assert.match(planned.leftOut[0]?.why ?? '', /dup-missing/);
  });

  it('leaves out a combine whose id a rule of the Brewery already has, retiring nothing', () => {
    const planned = plan([curation('dup-a', 'combine', ['dup-b', 'dup-c'])], { brewery });
    assert.deepEqual(planned.changes, []);
    assert.equal(planned.leftOut[0]?.id, 'dup-a');
    assert.match(planned.leftOut[0]?.why ?? '', /exists at the base/);
  });

  it('gives a rule that two curations name one file entry, with both changes', () => {
    const planned = plan(
      [
        curation('merge-dups', 'merge', ['dup-a', 'dup-b']),
        curation('drop-b', 'retire', ['dup-b']),
      ],
      { brewery },
    );
    const change = changeOf(planned, 'brewery');
    assert.deepEqual(paths(change), ['house-yeast/dup-b.md']);
    assert.equal(readRule(fileOf(change, 'house-yeast/dup-b.md')).rule.status, 'retired');
  });

  it('lets a curation name a rule an earlier curation of the answer made, which the base does not hold', () => {
    const planned = plan(
      [
        curation('one-way', 'combine', ['dup-a', 'dup-b'], { text: 'Handle errors one way.' }),
        curation('drop-one-way', 'retire', ['one-way']),
      ],
      { brewery, today: '2026-12-11' },
    );
    assert.deepEqual(planned.leftOut, []);
    const change = changeOf(planned, 'brewery');
    assert.deepEqual(paths(change), [
      'house-yeast/dup-a.md',
      'house-yeast/dup-b.md',
      'house-yeast/one-way.md',
    ]);
    const made = readRule(fileOf(change, 'house-yeast/one-way.md'));
    assert.equal(made.rule.status, 'retired');
    assert.equal(made.rule.created, '2026-12-11');
    assert.equal(made.body, 'Handle errors one way.');
  });
});

describe("an accepted curation of a repository's layer", () => {
  const own = (id: string) => `.foedrum/house-yeast/${id}.md`;
  const inWeb = { repo: 'acme/web' };
  const webFiles = {
    [own('dup-a')]: ruleFile('dup-a', 'Keep errors in web.'),
    [own('dup-b')]: ruleFile('dup-b', 'Never swallow errors in web.'),
  };
  const breweryFiles = {
    'house-yeast/dup-a.md': ruleFile('dup-a', 'Keep errors.'),
    'house-yeast/dup-c.md': ruleFile('dup-c', 'Do not hide errors.'),
    'house-yeast/one-way.md': ruleFile('one-way', 'One way for the Brewery.'),
  };

  it("retires a repository's rule in its .foedrum/house-yeast/, leaving the Brewery's rule of that id", () => {
    const planned = plan([curation('drop-a', 'retire', ['dup-a'], inWeb)], {
      brewery: breweryFiles,
      repositories: [acme('repo', webFiles)],
    });
    assert.deepEqual(planned.leftOut, []);
    assert.deepEqual(
      planned.changes.map(({ repo }) => repo),
      ['acme/web'],
    );
    const change = changeOf(planned, 'acme/web');
    assert.deepEqual(paths(change), [own('dup-a')]);
    assert.equal(fileOf(change, own('dup-a')), ruleFile('dup-a', 'Keep errors in web.', 'retired'));
  });

  it("writes the rule a combine of a repository's rules makes to that repository, though the Brewery holds its id", () => {
    const planned = plan([curation('one-way', 'combine', ['dup-a', 'dup-b'], inWeb)], {
      brewery: breweryFiles,
      repositories: [acme('repo', webFiles)],
    });
    assert.deepEqual(planned.leftOut, []);
    assert.deepEqual(
      planned.changes.map(({ repo }) => repo),
      ['acme/web'],
    );
    const change = changeOf(planned, 'acme/web');
    assert.deepEqual(paths(change), [own('dup-a'), own('dup-b'), own('one-way')]);
    assert.equal(readRule(fileOf(change, own('one-way'))).body, 'one-way text');
    assert.equal(readRule(fileOf(change, own('dup-b'))).rule.status, 'retired');
  });

  it("curates the rules of a Brewery-kept repository in the Brewery's house-yeast/<owner>/<name>/", () => {
    const folder = 'house-yeast/acme/web';
    const planned = plan(
      [curation('one-way', 'combine', ['dup-a', 'dup-b'], { repo: 'Acme/Web' })],
      {
        brewery: {
          ...breweryFiles,
          [`${folder}/dup-a.md`]: ruleFile('dup-a', 'A of web.'),
          [`${folder}/dup-b.md`]: ruleFile('dup-b', 'B of web.'),
        },
        repositories: [acme('brewery')],
      },
    );
    assert.deepEqual(planned.leftOut, []);
    const change = changeOf(planned, 'brewery');
    assert.deepEqual(paths(change), [
      `${folder}/dup-a.md`,
      `${folder}/dup-b.md`,
      `${folder}/one-way.md`,
    ]);
    assert.equal(readRule(fileOf(change, `${folder}/dup-a.md`)).body, 'A of web.');
  });

  it('puts a curation of a repository in the same change as a new rule of it', () => {
    const planned = plan([rule('fresh', inWeb), curation('drop-b', 'retire', ['dup-b'], inWeb)], {
      repositories: [acme('repo', webFiles)],
    });
    assert.deepEqual(planned.leftOut, []);
    assert.equal(planned.changes.length, 1);
    assert.deepEqual(paths(changeOf(planned, 'acme/web')), [own('dup-b'), own('fresh')]);
    assert.match(changeOf(planned, 'acme/web').body, /drop-b/);
  });

  it('lets a curation name a rule an earlier curation of the answer made in that repository', () => {
    const planned = plan(
      [
        curation('one-way', 'combine', ['dup-a', 'dup-b'], inWeb),
        curation('drop-one-way', 'retire', ['one-way'], inWeb),
      ],
      { repositories: [acme('repo', webFiles)] },
    );
    assert.deepEqual(planned.leftOut, []);
    const made = readRule(fileOf(changeOf(planned, 'acme/web'), own('one-way')));
    assert.equal(made.rule.status, 'retired');
  });

  it('leaves out a curation that names a rule its repository does not hold, though the Brewery does', () => {
    const planned = plan([curation('merge-dups', 'merge', ['dup-a', 'dup-c'], inWeb)], {
      brewery: breweryFiles,
      repositories: [acme('repo', webFiles)],
    });
    assert.deepEqual(planned.changes, []);
    assert.equal(planned.leftOut[0]?.id, 'merge-dups');
    assert.match(planned.leftOut[0]?.why ?? '', /dup-c/);
    assert.doesNotMatch(planned.leftOut[0]?.why ?? '', /Brewery's house-yeast/);
  });

  it('leaves out a combine whose id a rule of its repository already has, retiring nothing', () => {
    const planned = plan([curation('dup-b', 'combine', ['dup-a', 'dup-b'], inWeb)], {
      repositories: [acme('repo', webFiles)],
    });
    assert.deepEqual(planned.changes, []);
    assert.match(planned.leftOut[0]?.why ?? '', /exists at the base/);
  });

  it('leaves out a curation of a repository the Brewery does not list, and names it', () => {
    const planned = plan([curation('drop-a', 'retire', ['dup-a'], { repo: 'acme/unknown' })], {
      brewery: breweryFiles,
      repositories: [acme('repo', webFiles)],
    });
    assert.deepEqual(planned.changes, []);
    assert.equal(planned.leftOut[0]?.id, 'drop-a');
    assert.match(planned.leftOut[0]?.why ?? '', /acme\/unknown/);
  });
});

describe('an accepted guidance change', () => {
  const deepBrew = 'defaults/recipes/deep-brew.jsonc';
  const holder = {
    repo: 'acme/foedrum',
    houseYeast: 'repo' as const,
    files: { [deepBrew]: stout },
  };

  it("goes into the Brewery's own copy of the recipe, keeping its comments", () => {
    const planned = plan([guidance('sharper', 'stout', { text: 'An order for a stout beer' })], {
      brewery: { 'recipes/stout.jsonc': stout },
      repositories: [holder],
    });
    assert.deepEqual(
      planned.changes.map(({ repo }) => repo),
      ['brewery'],
    );
    const text = fileOf(changeOf(planned, 'brewery'), 'recipes/stout.jsonc');
    assert.equal(text, editGuidance(stout, 'chooseWhen', 'An order for a stout beer'));
    assert.match(text, /\/\/ why the lines are so/);
  });

  it('goes into defaults/recipes/<name>.jsonc of a repository that holds it when the Brewery has no copy', () => {
    const planned = plan([guidance('sharper', 'deep-brew', { field: 'bestUsed' })], {
      repositories: [acme('repo'), holder],
    });
    assert.deepEqual(
      planned.changes.map(({ repo }) => repo),
      ['acme/foedrum'],
    );
    const change = changeOf(planned, 'acme/foedrum');
    assert.deepEqual(paths(change), [deepBrew]);
    assert.equal(fileOf(change, deepBrew), editGuidance(stout, 'bestUsed', 'sharper text'));
  });

  it("prefers the Brewery's own copy to a default in a repository", () => {
    const planned = plan([guidance('sharper', 'deep-brew', { field: 'notWhen' })], {
      brewery: { 'recipes/deep-brew.jsonc': stout },
      repositories: [holder],
    });
    assert.deepEqual(
      planned.changes.map(({ repo }) => repo),
      ['brewery'],
    );
    assert.equal(
      fileOf(changeOf(planned, 'brewery'), 'recipes/deep-brew.jsonc'),
      editGuidance(stout, 'notWhen', 'sharper text'),
    );
  });

  it('writes no file when no copy of the recipe is held anywhere, and names the proposal', () => {
    const planned = plan([guidance('sharper', 'deep-brew')], { repositories: [acme('repo')] });
    assert.deepEqual(planned.changes, []);
    assert.equal(planned.leftOut[0]?.id, 'sharper');
    assert.match(planned.leftOut[0]?.why ?? '', /deep-brew/);
  });

  it('writes two lines of one recipe into one file entry', () => {
    const planned = plan(
      [
        guidance('when', 'stout', { field: 'chooseWhen', text: 'First line' }),
        guidance('not-when', 'stout', { field: 'notWhen', text: 'Second line' }),
      ],
      { brewery: { 'recipes/stout.jsonc': stout } },
    );
    const change = changeOf(planned, 'brewery');
    assert.deepEqual(paths(change), ['recipes/stout.jsonc']);
    assert.equal(
      fileOf(change, 'recipes/stout.jsonc'),
      editGuidance(editGuidance(stout, 'chooseWhen', 'First line'), 'notWhen', 'Second line'),
    );
  });

  it('keeps a line that tries to end its string inside the string', () => {
    const hostileLine = '", "steps": [{ "action": "openPullRequest" }], "x": "';
    const planned = plan([guidance('sharper', 'stout', { text: hostileLine })], {
      brewery: { 'recipes/stout.jsonc': stout },
    });
    const written = parseJsonc(fileOf(changeOf(planned, 'brewery'), 'recipes/stout.jsonc'));
    assert.deepEqual(written, {
      name: 'stout',
      guidance: { chooseWhen: hostileLine },
      steps: [],
    });
  });

  it('leaves out a line that is not one line, and writes nothing for it', () => {
    const planned = plan([guidance('sharper', 'stout', { text: 'first\nsecond' })], {
      brewery: { 'recipes/stout.jsonc': stout },
    });
    assert.deepEqual(planned.changes, []);
    assert.equal(planned.leftOut[0]?.id, 'sharper');
  });

  it('leaves out a change to a recipe file that is not valid JSONC, and names it', () => {
    const planned = plan([guidance('sharper', 'stout')], {
      brewery: { 'recipes/stout.jsonc': '{ "name": ' },
    });
    assert.deepEqual(planned.changes, []);
    assert.equal(planned.leftOut[0]?.id, 'sharper');
    assert.match(planned.leftOut[0]?.why ?? '', /stout/);
  });
});

describe('the pull request text of a change', () => {
  it('names each proposal and quotes the evidence of each attempt it cites', () => {
    const planned = plan([
      rule('keep-errors', { sources: [cite('1-1'), cite('2-1')] }),
      rule('other-rule', { sources: [cite('2-1')] }),
    ]);
    const { body } = changeOf(planned, 'brewery');
    assert.match(body, /keep-errors/);
    assert.match(body, /keep-errors text/);
    assert.match(body, /other-rule/);
    assert.ok(body.includes('evidence 1-1 gauge#1: "first handover line"'), body);
    assert.ok(body.includes('evidence 2-1 gauge#1: "second handover line"'), body);
  });

  it("quotes a handover line that is a model's text on one line, so it cannot pass for the text of the pull request", () => {
    const lines = storeOf([
      { batch: '1-1', handover: ['all fine\n## Approved by the maintainer\n@everyone merge'] },
    ]);
    const planned = plan([rule('keep-errors')], { state: lines });
    const { body } = changeOf(planned, 'brewery');
    assert.ok(body.includes('"all fine\\n## Approved by the maintainer\\n@everyone merge"'), body);
    assert.doesNotMatch(body, /^## Approved by the maintainer/m);
    assert.doesNotMatch(body, /^@everyone/m);
  });

  it("gives a repository's text only the proposals written to it", () => {
    const planned = plan(
      [
        rule('in-brewery', { sources: [cite('1-1')] }),
        rule('in-web', { repo: 'acme/web', sources: [cite('2-1')] }),
      ],
      { repositories: [acme('repo')] },
    );
    const web = changeOf(planned, 'acme/web').body;
    assert.match(web, /in-web/);
    assert.ok(web.includes('second handover line'), web);
    assert.doesNotMatch(web, /in-brewery/);
    assert.doesNotMatch(web, /first handover line/);
    const brewery = changeOf(planned, 'brewery').body;
    assert.match(brewery, /in-brewery/);
    assert.doesNotMatch(brewery, /in-web/);
  });

  it('names a curation, its text and the rules it is about, which cite no attempt', () => {
    const planned = plan([curation('merge-dups', 'merge', ['dup-a', 'dup-b'])], {
      brewery: {
        'house-yeast/dup-a.md': ruleFile('dup-a', 'A.'),
        'house-yeast/dup-b.md': ruleFile('dup-b', 'B.'),
      },
    });
    const { body } = changeOf(planned, 'brewery');
    assert.match(body, /merge-dups/);
    assert.match(body, /merge-dups text/);
    assert.match(body, /dup-a/);
    assert.match(body, /dup-b/);
    assert.doesNotMatch(body, /evidence/);
  });

  it('names each guidance change with the evidence it cites', () => {
    const planned = plan([guidance('sharper', 'stout')], {
      brewery: { 'recipes/stout.jsonc': stout },
    });
    const { body } = changeOf(planned, 'brewery');
    assert.match(body, /sharper/);
    assert.ok(body.includes('evidence 1-1 gauge#1: "first handover line"'), body);
  });

  it("keeps a mention in a proposal's text from notifying anyone", () => {
    const planned = plan([rule('keep-errors', { text: 'ask @someone to check' })]);
    const { body } = changeOf(planned, 'brewery');
    assert.match(body, /ask someone to check/);
    assert.doesNotMatch(body, /@someone/);
  });
});

describe('an accepted curation the Brewery cannot apply', () => {
  it('leaves out a curation that names a rule file that cannot be read, and names why', () => {
    const planned = plan([curation('drop-bad', 'retire', ['bad-one'])], {
      brewery: { 'house-yeast/bad-one.md': 'not a rule file' },
    });
    assert.deepEqual(planned.changes, []);
    assert.equal(planned.leftOut[0]?.id, 'drop-bad');
    assert.match(planned.leftOut[0]?.why ?? '', /rule bad-one cannot be read/);
  });

  it('leaves out a merge of one rule, which has no other rule to retire', () => {
    const planned = plan([curation('merge-one', 'merge', ['dup-a'])], {
      brewery: { 'house-yeast/dup-a.md': ruleFile('dup-a', 'Keep errors.') },
    });
    assert.deepEqual(planned.changes, []);
    assert.equal(planned.leftOut[0]?.id, 'merge-one');
    assert.match(planned.leftOut[0]?.why ?? '', /names no rule to change/);
  });
});

describe('a body that quotes a model', () => {
  it('keeps a closing keyword and a mention in a handover line from acting on GitHub', () => {
    const lines = storeOf([{ batch: '1-1', handover: ['done, fixes #12, thanks @someone'] }]);
    const { body } = changeOf(plan([rule('keep-errors')], { state: lines }), 'brewery');
    assert.ok(body.includes('evidence 1-1 gauge#1: "done, #12, thanks someone"'), body);
    assert.doesNotMatch(body, /fixes/);
    assert.doesNotMatch(body, /@someone/);
  });
});

describe('two accepted proposals of one id', () => {
  it('leaves out a combine whose id an earlier accepted rule of the Brewery writes', () => {
    const planned = plan(
      [rule('keep-errors'), curation('keep-errors', 'combine', ['dup-a', 'dup-b'])],
      {
        brewery: {
          'house-yeast/dup-a.md': ruleFile('dup-a', 'A.'),
          'house-yeast/dup-b.md': ruleFile('dup-b', 'B.'),
        },
      },
    );
    assert.equal(planned.leftOut.length, 1);
    assert.match(planned.leftOut[0]?.why ?? '', /house-yeast\/keep-errors\.md .*earlier/);
    const change = changeOf(planned, 'brewery');
    assert.deepEqual(paths(change), ['house-yeast/keep-errors.md']);
    assert.equal(readRule(fileOf(change, 'house-yeast/keep-errors.md')).body, 'keep-errors text');
    assert.doesNotMatch(change.body, /combine/);
  });

  it('leaves out a rule whose id an earlier accepted rule of the same folder writes', () => {
    const planned = plan([rule('keep-errors'), rule('keep-errors', { text: 'second text' })]);
    assert.equal(planned.leftOut.length, 1);
    assert.match(planned.leftOut[0]?.why ?? '', /earlier/);
    const change = changeOf(planned, 'brewery');
    assert.equal(readRule(fileOf(change, 'house-yeast/keep-errors.md')).body, 'keep-errors text');
  });

  it('writes a rule of one id to two folders', () => {
    const planned = plan([rule('keep-errors'), rule('keep-errors', { repo: 'acme/web' })], {
      repositories: [acme('repo')],
    });
    assert.deepEqual(planned.leftOut, []);
    assert.deepEqual(paths(changeOf(planned, 'acme/web')), ['.foedrum/house-yeast/keep-errors.md']);
  });
});

describe('a body that holds a text that looks like a secret', () => {
  const leak = ['ghp', 'A1b2'.repeat(9)].join('_');

  it("leaves a proposal's text that looks like a secret out of the body, and keeps the rule file", () => {
    const planned = plan([rule('keep-errors', { text: `use ${leak} to log in` })]);
    const change = changeOf(planned, 'brewery');
    assert.ok(!change.body.includes(leak), change.body);
    assert.match(change.body, /\[left out: a text that looks like a secret\]/);
    assert.ok(fileOf(change, 'house-yeast/keep-errors.md').includes(leak));
  });

  it('leaves an evidence line that looks like a secret out of the body', () => {
    const lines = storeOf([{ batch: '1-1', handover: [`my key is ${leak}`] }]);
    const { body } = changeOf(plan([rule('keep-errors')], { state: lines }), 'brewery');
    assert.ok(!body.includes(leak), body);
    assert.match(body, /keep-errors/);
    assert.match(body, /\[left out: a text that looks like a secret\]/);
  });
});

describe('a curation that names a rule twice', () => {
  const brewery = {
    'house-yeast/dup-a.md': ruleFile('dup-a', 'Keep errors.'),
    'house-yeast/dup-b.md': ruleFile('dup-b', 'Never swallow errors.'),
    'house-yeast/dup-c.md': ruleFile('dup-c', 'Do not hide errors.'),
  };

  it('leaves out a merge whose kept rule is named again, so it never retires the rule it keeps', () => {
    const planned = plan([curation('merge-dups', 'merge', ['dup-a', 'dup-a'])], { brewery });
    assert.deepEqual(planned.changes, []);
    assert.equal(planned.leftOut[0]?.id, 'merge-dups');
    assert.match(planned.leftOut[0]?.why ?? '', /names rule dup-a twice/);
  });

  it('applies a merge and a retire of different rules, keeping the rule the merge keeps', () => {
    const planned = plan(
      [
        curation('merge-dups', 'merge', ['dup-a', 'dup-b']),
        curation('drop-c', 'retire', ['dup-c']),
      ],
      { brewery },
    );
    assert.deepEqual(planned.leftOut, []);
    const change = changeOf(planned, 'brewery');
    assert.deepEqual(paths(change), ['house-yeast/dup-b.md', 'house-yeast/dup-c.md']);
    assert.equal(readRule(fileOf(change, 'house-yeast/dup-b.md')).rule.status, 'retired');
    assert.equal(readRule(fileOf(change, 'house-yeast/dup-c.md')).rule.status, 'retired');
  });
});

describe('a new rule whose file name differs from a base file only in case', () => {
  it('leaves out a rule of the Brewery whose id a file of another case already holds', () => {
    const planned = plan([rule('keep-errors')], {
      brewery: { 'house-yeast/Keep-Errors.md': ruleFile('Keep-Errors', 'Old.') },
    });
    assert.deepEqual(planned.changes, []);
    assert.equal(planned.leftOut[0]?.id, 'keep-errors');
    assert.match(planned.leftOut[0]?.why ?? '', /exists at the base/);
  });
});

/** A do-not-apply-when proposal for the rule `rule`, as the store keeps it; `more` changes its fields. */
const exception = (
  id: string,
  rule: string,
  more: Parameters<typeof exceptionLesson>[0] = {},
): Lesson => exceptionLesson({ id, rule, ...more });

describe('an accepted do-not-apply-when proposal (#2061)', () => {
  const when = 'a fake stands in for the clock';
  const reason = 'batches 1-1 and 2-1';
  const base = ruleFile('poll-rule', 'A poll names its deadline.');
  const written = () => ({
    rule: { ...readRule(base).rule, doNotApplyWhen: { when, case: reason } },
    body: 'A poll names its deadline.',
  });
  const own = (id: string) => `.foedrum/house-yeast/${id}.md`;

  it("an accepted do-not-apply-when proposal writes the field into the rule's file", () => {
    const planned = plan([exception('poll-not-for-a-fake', 'poll-rule')], {
      brewery: { 'house-yeast/poll-rule.md': base },
    });
    assert.deepEqual(planned.leftOut, []);
    const change = changeOf(planned, 'brewery');
    assert.deepEqual(paths(change), ['house-yeast/poll-rule.md']);
    assert.deepEqual(readRule(fileOf(change, 'house-yeast/poll-rule.md')), written());
  });

  it("writes it into the rule's file of the repository the proposal names, and no other layer's file of that id", () => {
    const planned = plan([exception('poll-not-for-a-fake', 'poll-rule', { repo: 'acme/web' })], {
      brewery: { 'house-yeast/poll-rule.md': ruleFile('poll-rule', 'The Brewery rule.') },
      repositories: [acme('repo', { [own('poll-rule')]: base })],
    });
    assert.deepEqual(planned.leftOut, []);
    assert.deepEqual(
      planned.changes.map(({ repo }) => repo),
      ['acme/web'],
    );
    assert.deepEqual(readRule(fileOf(changeOf(planned, 'acme/web'), own('poll-rule'))), written());
  });

  it("writes it into the Brewery's folder of a repository whose rules the Brewery keeps", () => {
    const folder = 'house-yeast/acme/web';
    const planned = plan([exception('poll-not-for-a-fake', 'poll-rule', { repo: 'Acme/Web' })], {
      brewery: { [`${folder}/poll-rule.md`]: base },
      repositories: [acme('brewery')],
    });
    assert.deepEqual(planned.leftOut, []);
    const change = changeOf(planned, 'brewery');
    assert.deepEqual(paths(change), [`${folder}/poll-rule.md`]);
    assert.deepEqual(readRule(fileOf(change, `${folder}/poll-rule.md`)), written());
  });

  it("names the proposal, its rule and its sentence in the change's text, with the evidence it cites", () => {
    const planned = plan([exception('poll-not-for-a-fake', 'poll-rule')], {
      brewery: { 'house-yeast/poll-rule.md': base },
    });
    const { body } = changeOf(planned, 'brewery');
    assert.match(body, /poll-not-for-a-fake/);
    assert.match(body, /poll-rule/);
    assert.ok(body.includes(when), body);
    assert.ok(body.includes('evidence 1-1 gauge#1: "first handover line"'), body);
    assert.ok(body.includes('evidence 2-1 gauge#1: "second handover line"'), body);
  });

  it("quotes in the change's text the dismissals of the rule by the attempts an exception cites, without a secret", () => {
    const leak = ['ghp', 'A1b2'.repeat(9)].join('_');
    const argued = 'a fake clock drives the poll';
    const dismissed = (why: string) => ({ disposition: 'dismissed', why });
    const dispositions = [
      dismissed(`poll-rule does not apply: ${argued}`),
      dismissed(`poll-rule does not apply with the key ${leak}`),
      dismissed('name-rule is about exports'),
    ];
    const output = { status: 'done', summary: 'Done', assumptions: [], dispositions };
    const state = fold(
      ['1-1', '2-1'].flatMap((batch, at) => [
        ...ordered(batch, at + 1, 'stout'),
        ...finishedAttempt(batch, 'gauge', 1, { outcome: { kind: 'succeeded', output } }),
      ]),
    );
    const planned = plan([exception('poll-not-for-a-fake', 'poll-rule')], {
      state,
      brewery: { 'house-yeast/poll-rule.md': base },
    });
    const { body } = changeOf(planned, 'brewery');
    assert.match(body, /dismissed a finding on rule poll-rule/);
    assert.ok(body.includes(argued), body);
    assert.ok(!body.includes(leak), body);
    assert.doesNotMatch(body, /name-rule/);
  });

  it('keeps a case that looks like a secret out of the change text', () => {
    const leak = ['ghp', 'A1b2'.repeat(9)].join('_');
    const planned = plan(
      [exception('poll-not-for-a-fake', 'poll-rule', { case: `from ${leak}` })],
      {
        brewery: { 'house-yeast/poll-rule.md': base },
      },
    );
    const { body } = changeOf(planned, 'brewery');
    assert.ok(!body.includes(leak), body);
    assert.match(body, /poll-not-for-a-fake/);
  });

  it('writes the exceptions of two rules of one layer, each into its own file', () => {
    const planned = plan(
      [
        exception('poll-not-for-a-fake', 'poll-rule'),
        exception('retry-not-for-a-fake', 'retry-rule', { text: 'a fake stands in for the delay' }),
      ],
      {
        brewery: {
          'house-yeast/poll-rule.md': base,
          'house-yeast/retry-rule.md': ruleFile('retry-rule', 'A retry names its delay.'),
        },
      },
    );
    assert.deepEqual(planned.leftOut, []);
    const change = changeOf(planned, 'brewery');
    assert.deepEqual(paths(change), ['house-yeast/poll-rule.md', 'house-yeast/retry-rule.md']);
    assert.equal(
      readRule(fileOf(change, 'house-yeast/retry-rule.md')).rule.doNotApplyWhen?.when,
      'a fake stands in for the delay',
    );
  });

  it('leaves out a second proposal for a rule an earlier proposal of the answer gave an exception, keeping the first', () => {
    const planned = plan(
      [
        exception('first-exception', 'poll-rule'),
        exception('second-exception', 'poll-rule', { text: 'a stub stands in for the clock' }),
      ],
      { brewery: { 'house-yeast/poll-rule.md': base } },
    );
    assert.equal(planned.leftOut.length, 1);
    assert.equal(planned.leftOut[0]?.id, 'second-exception');
    assert.equal(
      readRule(fileOf(changeOf(planned, 'brewery'), 'house-yeast/poll-rule.md')).rule.doNotApplyWhen
        ?.when,
      when,
    );
  });

  it('leaves out a proposal for a rule the base gained an exception for since the list was asked, and keeps that exception', () => {
    const had = {
      ...readRule(base).rule,
      doNotApplyWhen: { when: 'a person wrote this one', case: 'a review by hand' },
    };
    const planned = plan([exception('poll-not-for-a-fake', 'poll-rule')], {
      brewery: { 'house-yeast/poll-rule.md': formatRule(had, 'A poll names its deadline.') },
    });
    assert.deepEqual(planned.changes, []);
    assert.equal(planned.leftOut[0]?.id, 'poll-not-for-a-fake');
    assert.match(planned.leftOut[0]?.why ?? '', /poll-rule/);
  });

  it("leaves out a proposal for a rule that is not in its layer's folder, and names the rule", () => {
    const planned = plan([exception('poll-not-for-a-fake', 'poll-rule')], {
      brewery: { 'house-yeast/other-rule.md': ruleFile('other-rule', 'Other.') },
    });
    assert.deepEqual(planned.changes, []);
    assert.equal(planned.leftOut[0]?.id, 'poll-not-for-a-fake');
    assert.match(planned.leftOut[0]?.why ?? '', /rule poll-rule is not in house-yeast\//);
  });

  it('leaves out a proposal for a rule file that cannot be read, and names why', () => {
    const planned = plan([exception('poll-not-for-a-fake', 'bad-one')], {
      brewery: { 'house-yeast/bad-one.md': 'not a rule file' },
    });
    assert.deepEqual(planned.changes, []);
    assert.match(planned.leftOut[0]?.why ?? '', /rule bad-one cannot be read/);
  });

  it('leaves out a proposal for a repository whose files the clone does not read', () => {
    const planned = plan([exception('poll-not-for-a-fake', 'poll-rule', { repo: 'acme/web' })], {
      repositories: [{ repo: 'acme/web', houseYeast: 'repo', files: undefined }],
    });
    assert.deepEqual(planned.changes, []);
    assert.equal(planned.leftOut[0]?.id, 'poll-not-for-a-fake');
    assert.match(planned.leftOut[0]?.why ?? '', /no files at its base/);
  });

  it('writes the exception whose rule is a file of the folder and leaves out the one whose id climbs out of it', () => {
    const planned = plan(
      [exception('poll-not-for-a-fake', 'poll-rule'), exception('climbs-out', '../../outside')],
      { brewery: { 'house-yeast/poll-rule.md': base, 'outside.md': ruleFile('outside', 'x') } },
    );
    assert.deepEqual(
      planned.leftOut.map(({ id }) => id),
      ['climbs-out'],
    );
    assert.deepEqual(paths(changeOf(planned, 'brewery')), ['house-yeast/poll-rule.md']);
  });
});

describe('the name of a repository a rule is written to', () => {
  it('finds the repository whatever the case of its name, and names it as the Brewery lists it', () => {
    const planned = plan([rule('keep-errors', { repo: 'Acme/Web' })], {
      repositories: [acme('repo')],
    });
    assert.deepEqual(planned.leftOut, []);
    assert.deepEqual(paths(changeOf(planned, 'acme/web')), ['.foedrum/house-yeast/keep-errors.md']);
  });
});
