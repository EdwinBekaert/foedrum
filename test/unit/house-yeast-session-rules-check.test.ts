// The check step of `npm run check` that fails while .claude/rules/house-yeast/ is not what
// `npm run house-yeast:rules` would write: the compare without a process, on an in-memory
// file system. The generator's own files are tested in house-yeast-session-rules.test.ts.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { sessionRuleFiles } from '../../scripts/house-yeast/session-rules.ts';
import {
  checkSessionRules,
  type RunDeps,
  regenerateSessionRules,
} from '../../scripts/house-yeast.ts';
import { WHY } from '../helpers/rule-why.ts';

const RULES = 'base/.foedrum/house-yeast';
const SESSION = 'base/.claude/rules/house-yeast';
const NOT_CURRENT =
  'the session rule files are not current: run npm run house-yeast:rules and commit .claude/rules/house-yeast/\n';

const ruleText = (id: string, body: string, glob: string, status = 'active'): string =>
  `---\n${JSON.stringify({ id, scope: { globs: [glob] }, kind: 'semantic', source: 's', ...WHY, created: '2026-10-01', status })}\n---\n${body}\n`;

// The files `npm run house-yeast:rules` writes for these rule files, by name and text.
const generated = (rules: Record<string, string>): { name: string; text: string }[] => {
  const { files, invalid } = sessionRuleFiles(
    Object.entries(rules).map(([name, text]) => ({ path: `${RULES}/${name}`, text })),
  );
  assert.deepEqual(invalid, []);
  return files;
};

const inSession = (files: { name: string; text: string }[]): Record<string, string> =>
  Object.fromEntries(files.map(({ name, text }) => [`${SESSION}/${name}`, text]));

const inRules = (rules: Record<string, string>): Record<string, string> =>
  Object.fromEntries(Object.entries(rules).map(([name, text]) => [`${RULES}/${name}`, text]));

// An in-memory file system: paths with `/`, folders implied by the files in them.
const memory = (start: Record<string, string>) => {
  const files = { ...start };
  const out: string[] = [];
  const missing = (path: string) =>
    Object.assign(new Error(`ENOENT: no such file or directory, open '${path}'`), {
      code: 'ENOENT',
    });
  const deps: RunDeps = {
    readFile: (path) => {
      const text = files[path];
      if (text === undefined) throw missing(path);
      return text;
    },
    readDir: (dir) => {
      const names = Object.keys(files)
        .filter((path) => path.startsWith(`${dir}/`))
        .map((path) => path.slice(dir.length + 1));
      if (names.length === 0) throw missing(dir);
      return names;
    },
    exists: (path) => path in files,
    writeFile: (path, text) => {
      files[path] = text;
    },
    appendFile: (path, text) => {
      files[path] = (files[path] ?? '') + text;
    },
    removeFile: (path) => {
      delete files[path];
    },
    out: (text) => out.push(text),
    err: (text) => out.push(text),
  };
  return { files, deps, output: () => out.join('') };
};

const checkWith = (rules: Record<string, string>, committed: Record<string, string>) => {
  const fs = memory({ ...inRules(rules), ...committed });
  const before = { ...fs.files };
  const code = checkSessionRules(RULES, fs.deps);
  return { code, out: fs.output(), untouched: JSON.stringify(fs.files) === JSON.stringify(before) };
};

describe('checkSessionRules', () => {
  // Two rules whose globs differ, so each has a session file of its own.
  const rules = {
    'first.md': ruleText('first', 'First body.', 'src/**/*.ts'),
    'second.md': ruleText('second', 'Second body.', 'docs/**'),
  };

  it('exits 0 and prints nothing while the committed files are what the generator writes', () => {
    assert.deepEqual(checkWith(rules, inSession(generated(rules))), {
      code: 0,
      out: '',
      untouched: true,
    });
  });

  it('exits 1 with the command to run when a rule changed and its session file did not', () => {
    const committed = inSession(generated(rules));
    const changed = { ...rules, 'first.md': ruleText('first', 'A new body.', 'src/**/*.ts') };
    assert.deepEqual(checkWith(changed, committed), {
      code: 1,
      out: NOT_CURRENT,
      untouched: true,
    });
  });

  it('exits 1 with the command to run when a rule was added and no file was made for it', () => {
    const committed = inSession(generated(rules));
    const added = { ...rules, 'third.md': ruleText('third', 'Third body.', 'test/**/*.ts') };
    assert.equal(
      generated(added).length,
      3,
      'the new rule must need a file of its own, or the case is not the one it names',
    );
    assert.deepEqual(checkWith(added, committed), { code: 1, out: NOT_CURRENT, untouched: true });
  });

  it('exits 1 with the command to run when a committed file is one no rule makes any more', () => {
    const committed = {
      ...inSession(generated(rules)),
      [`${SESSION}/gone-ts.md`]: '---\npaths:\n  - "**/gone/**"\n---\n\n## gone (semantic)\n',
    };
    assert.deepEqual(checkWith(rules, committed), { code: 1, out: NOT_CURRENT, untouched: true });
  });

  it('exits 1 with the command to run when the committed folder does not exist', () => {
    assert.deepEqual(checkWith(rules, {}), { code: 1, out: NOT_CURRENT, untouched: true });
  });

  it('exits 1 with the command to run when a rule was retired and its file was kept', () => {
    const committed = inSession(generated(rules));
    const retired = {
      ...rules,
      'second.md': ruleText('second', 'Second body.', 'docs/**', 'retired'),
    };
    assert.deepEqual(checkWith(retired, committed), {
      code: 1,
      out: NOT_CURRENT,
      untouched: true,
    });
  });

  it('reads only the .md files of the rules folder, as the generator does', () => {
    const withNotes = { ...rules, 'notes.txt': 'not a rule\n' };
    assert.deepEqual(checkWith(withNotes, inSession(generated(rules))), {
      code: 0,
      out: '',
      untouched: true,
    });
  });

  it('exits 1 naming an invalid rule file as the generator does, without the command that would refuse', () => {
    const invalid = { ...rules, 'broken.md': 'no frontmatter\n' };
    const result = checkWith(invalid, inSession(generated(rules)));
    assert.equal(result.code, 1);
    assert.match(
      result.out,
      /^cannot regenerate the session rules: base\/\.foedrum\/house-yeast\/broken\.md: .+\n$/,
    );
    assert.equal(result.untouched, true);
  });
});

describe('regenerateSessionRules', () => {
  it('writes the files the rules make into .claude/rules/house-yeast/ and removes the ones no rule makes: regression test', () => {
    const rules = {
      'first.md': ruleText('first', 'First body.', 'src/**/*.ts'),
      'second.md': ruleText('second', 'Second body.', 'docs/**'),
    };
    const fs = memory({
      ...inRules(rules),
      [`${SESSION}/old-ts.md`]: 'an older file\n',
    });
    assert.equal(regenerateSessionRules(RULES, fs.deps), 0);
    assert.deepEqual(
      Object.fromEntries(Object.entries(fs.files).filter(([path]) => path.startsWith(SESSION))),
      inSession(generated(rules)),
    );
    assert.equal(fs.output(), `regenerated ${SESSION}: 2 files\n`);
  });
});
