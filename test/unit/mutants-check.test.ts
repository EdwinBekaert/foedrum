// Brett's mutants of a target repository's change: each is checked on its
// own against the lines the batch's change added, in a code area of the effective test map, and
// comes back as an exact line edit or with the reason it is invalid.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { withoutMoved } from '../../src/checks/moved-lines.ts';
import { type Mutant, mutantCheck, type TargetChange } from '../../src/checks/mutants.ts';
import { areaOf, type EffectiveModule } from '../../src/checks/test-map.ts';
import { parseDiff } from '../../src/formats/unified-diff.ts';
import { MutantsOutDoc, mutantsOf } from '../../src/schemas/out-doc.ts';
import { moved } from '../helpers/adr-list.ts';
import {
  colouredMoveDiff,
  EDITED,
  editedFile,
  FRESH,
  movedFile,
  plainMoveDiff,
  RATE,
} from '../helpers/moved-diff.ts';

const calc: EffectiveModule = {
  module: {
    name: 'calc',
    code: ['calc/**', 'web/**'],
    tests: { paths: ['tests/**'] },
    testReport: { format: 'junit', path: 'reports/junit.xml' },
    coverage: { format: 'cobertura', path: 'reports/coverage.xml' },
  },
  added: false,
};

const rates = [
  'def rate(amount, limit):',
  '    if amount > limit:',
  '        return 0.2  # was: return rate',
  '    return 0.1',
  '    share = amount // limit',
  '',
].join('\n');
const total = [
  'export const total = (a: number, b: number): number => {',
  '  if (a > b) return a; // or c',
  '  return b;',
  '};',
  '// the larger of the two',
  '',
].join('\n');

const diff = `diff --git a/calc/rates.py b/calc/rates.py
--- a/calc/rates.py
+++ b/calc/rates.py
@@ -1,2 +1,5 @@
 def rate(amount, limit):
+    if amount > limit:
+        return 0.2  # was: return rate
     return 0.1
+    share = amount // limit
diff --git a/tests/test_rates.py b/tests/test_rates.py
new file mode 100644
--- /dev/null
+++ b/tests/test_rates.py
@@ -0,0 +1,2 @@
+def test_rate():
+    assert rate(5, 1) == 0.2
diff --git a/README.md b/README.md
--- a/README.md
+++ b/README.md
@@ -1 +1,2 @@
 # Calc
+Rates: 0.1 and 0.2
diff --git a/web/total.ts b/web/total.ts
new file mode 100644
--- /dev/null
+++ b/web/total.ts
@@ -0,0 +1,5 @@
+export const total = (a: number, b: number): number => {
+  if (a > b) return a; // or c
+  return b;
+};
+// the larger of the two
diff --git a/web/MAX.TS b/web/MAX.TS
new file mode 100644
--- /dev/null
+++ b/web/MAX.TS
@@ -0,0 +1 @@
+if (a > b) return a; // or c
`;

const contents: Record<string, string> = {
  'calc/rates.py': rates,
  'calc/other.py': 'def other():\n    return 1\n',
  'tests/test_rates.py': 'def test_rate():\n    assert rate(5, 1) == 0.2\n',
  'README.md': '# Calc\nRates: 0.1 and 0.2\n',
  'web/total.ts': total,
  'web/MAX.TS': 'if (a > b) return a; // or c\n',
};

/** The change as the engine reads it: git's diff of the batch, and the files at its head. */
const change: TargetChange = (() => {
  const added = new Map(
    parseDiff(diff).flatMap(({ newPath, addedAt }) =>
      newPath === undefined ? [] : [[newPath, new Set(addedAt ?? [])] as const],
    ),
  );
  return {
    inCode: (path) => areaOf([calc], path, false)?.area === 'code',
    changed: (path) => {
      const lines = added.get(path);
      const content = contents[path];
      return lines === undefined || content === undefined ? undefined : { content, added: lines };
    },
  };
})();

const mutant = (fields: Partial<Mutant>): Mutant => ({
  file: 'calc/rates.py',
  line: 2,
  original: 'if amount > limit:',
  replacement: 'if amount >= limit:',
  ...fields,
});

const reasonOf = (fields: Partial<Mutant>): string | undefined => {
  const verdict = mutantCheck(mutant(fields), change);
  return verdict.ok ? undefined : verdict.reason;
};

describe('mutantCheck: a target repository (ADR 0311)', () => {
  it('a mutant on a line the change did not add is invalid, with its reason', () => {
    assert.equal(
      reasonOf({ line: 4, original: 'return 0.1', replacement: 'return 0.2' }),
      'line 4 of calc/rates.py is not a line the change added',
    );
    // Found by its text when its number is off, the line is still one the change did not add.
    assert.equal(
      reasonOf({ line: 9, original: 'return 0.1', replacement: 'return 0.2' }),
      'line 4 of calc/rates.py is not a line the change added',
    );
    assert.equal(
      reasonOf({ file: 'calc/other.py', original: 'return 1', replacement: 'return 0' }),
      '"calc/other.py" is not a file the change added a line to',
    );
    // The same line moved to the line the change added is valid, edited in place.
    const verdict = mutantCheck(mutant({}), change);
    assert.ok(verdict.ok, verdict.ok ? '' : verdict.reason);
    assert.equal(verdict.line, 2);
    assert.equal(verdict.content, rates.replace('if amount > limit:', 'if amount >= limit:'));
  });

  it('a mutant in a file outside every code area of the test map is invalid', () => {
    assert.equal(
      reasonOf({
        file: 'tests/test_rates.py',
        line: 2,
        original: 'assert rate(5, 1) == 0.2',
        replacement: 'assert rate(5, 1) != 0.2',
      }),
      '"tests/test_rates.py" is in no code area of the test map',
    );
    assert.equal(
      reasonOf({
        file: 'README.md',
        line: 2,
        original: 'Rates: 0.1 and 0.2',
        replacement: 'Rates: 0.1 and 0.3',
      }),
      '"README.md" is in no code area of the test map',
    );
    // A path that is not plain is refused before the map reads it.
    assert.equal(
      reasonOf({ file: 'calc/../calc/rates.py' }),
      '"calc/../calc/rates.py" is not a plain relative path',
    );
  });

  it('a mutant that adds a word the original lacks is invalid in any language', () => {
    assert.equal(
      reasonOf({ replacement: 'if amount > limit or debug:' }),
      'the replacement adds or, debug',
    );
    assert.equal(
      reasonOf({
        file: 'web/total.ts',
        line: 2,
        original: 'if (a > b) return a; // or c',
        replacement: 'if (a > b || c) return a;',
      }),
      'the replacement adds c',
    );
    assert.equal(
      reasonOf({ replacement: 'if amount > limit :' }),
      'the replacement changes nothing',
    );
    assert.equal(
      reasonOf({ replacement: 'if amount >= limit:\n    pass' }),
      'the replacement is more than one line',
    );
  });

  it("a comment counts as a line's text where the language's comments are not known", () => {
    // Python's `#` is not stripped, so its words are the original's.
    const verdict = mutantCheck(
      mutant({ line: 3, original: 'return 0.2  # was: return rate', replacement: 'return rate' }),
      change,
    );
    assert.ok(verdict.ok, verdict.ok ? '' : verdict.reason);
    assert.equal(verdict.line, 3);
  });

  it('a replacement that only drops a trailing comment changes nothing where comments are known', () => {
    assert.equal(
      reasonOf({
        file: 'web/total.ts',
        line: 2,
        original: 'if (a > b) return a; // or c',
        replacement: 'if (a > b) return a;',
      }),
      'the replacement changes nothing',
    );
  });

  it('deleting a line that is only a comment changes nothing where comments are known', () => {
    assert.equal(
      reasonOf({
        file: 'web/total.ts',
        line: 5,
        original: '// the larger of the two',
        replacement: '',
      }),
      'the replacement changes nothing',
    );
  });

  it('a mutant whose original is on no line of its file is invalid', () => {
    assert.equal(
      reasonOf({ original: 'return 0.3', replacement: 'return 0.4' }),
      'no line of calc/rates.py is the original',
    );
  });

  it("a `//` is code where the language's comments are not known", () => {
    // Python's floor division: stripped as a comment, `limit` would count as added.
    const verdict = mutantCheck(
      mutant({
        line: 5,
        original: 'share = amount // limit',
        replacement: 'share = limit // amount',
      }),
      change,
    );
    assert.ok(verdict.ok, verdict.ok ? '' : verdict.reason);
    assert.equal(verdict.line, 5);
  });

  it("dropping a `//` and what follows is a change where the language's comments are not known", () => {
    const verdict = mutantCheck(
      mutant({ line: 5, original: 'share = amount // limit', replacement: 'share = amount' }),
      change,
    );
    assert.ok(verdict.ok, verdict.ok ? '' : verdict.reason);
    assert.equal(verdict.line, 5);
  });

  it('strips the comments of a file whose extension is in capitals', () => {
    assert.equal(
      reasonOf({
        file: 'web/MAX.TS',
        line: 1,
        original: 'if (a > b) return a; // or c',
        replacement: 'if (a > b || c) return a;',
      }),
      'the replacement adds c',
    );
  });

  it('reads the mutants of a done out doc only', () => {
    const proposed = {
      ...mutant({}),
      description: 'The top rate starts at the limit',
      tests: ['tests/test_rates.py'],
    };
    const fields = { summary: 'Mutants of the rate change', mutants: [proposed] };
    assert.deepEqual(mutantsOf({ status: 'done', ...fields }), [proposed]);
    assert.equal(mutantsOf({ status: 'blocked', blockerKind: 'findings', ...fields }), undefined);
  });

  it('an out doc of three mutants gives one edit and two named reasons', () => {
    const doc = MutantsOutDoc.parse({
      status: 'done',
      summary: 'Three mutants of the rate change',
      mutants: [
        { ...mutant({}), description: 'The top rate starts at the limit', tests: [] },
        {
          ...mutant({ line: 4, original: 'return 0.1', replacement: 'return 0.2' }),
          description: 'The base rate is the top rate',
          tests: ['tests/test_rates.py'],
        },
        {
          ...mutant({ replacement: 'if amount > limit or debug:' }),
          description: 'Debug takes the top rate',
          tests: [],
        },
      ],
    });
    const verdicts = (mutantsOf(doc) ?? []).map((proposed) => mutantCheck(proposed, change));
    assert.deepEqual(
      verdicts.map((verdict) =>
        verdict.ok ? `edit ${verdict.mutant.file}:${verdict.line}` : verdict.reason,
      ),
      [
        'edit calc/rates.py:2',
        'line 4 of calc/rates.py is not a line the change added',
        'the replacement adds or, debug',
      ],
    );
  });
});

describe('mutantCheck: a line the change only moved is no candidate', () => {
  const file = 'calc/moved.ts';

  /** The change as the engine builds it: git's diff of the batch without the lines it only moved. */
  const changeOf = (edited: boolean): TargetChange => {
    const files = withoutMoved(
      parseDiff(plainMoveDiff(file, edited ? EDITED : undefined)),
      colouredMoveDiff(file, moved, { edited }),
    );
    const added = new Map(
      files.flatMap(({ newPath, addedAt }) =>
        newPath === undefined ? [] : [[newPath, new Set(addedAt ?? [])] as const],
      ),
    );
    return {
      inCode: () => true,
      changed: (path) => {
        const lines = added.get(path);
        return lines === undefined
          ? undefined
          : { content: edited ? editedFile : movedFile, added: lines };
      },
    };
  };

  const rate: Mutant = {
    file,
    line: 2,
    original: RATE,
    replacement: RATE.replace('n > 10', 'n >= 10'),
  };

  it('a line the change only moved is not a mutant candidate', () => {
    const verdict = mutantCheck(rate, changeOf(false));
    assert.equal(verdict.ok, false);
    assert.equal(
      verdict.ok ? '' : verdict.reason,
      'line 2 of calc/moved.ts is not a line the change added',
    );
  });

  it('a line the change wrote beside the moved block stays a candidate', () => {
    const verdict = mutantCheck(
      { file, line: 4, original: FRESH, replacement: FRESH.replace('n * 3', 'n + 3') },
      changeOf(false),
    );
    assert.ok(verdict.ok, verdict.ok ? '' : verdict.reason);
    assert.equal(verdict.line, 4);
  });

  it('a moved line the change also edits stays a candidate', () => {
    const change = changeOf(true);
    const edit = mutantCheck(
      { file, line: 3, original: EDITED, replacement: EDITED.replace('n < 1', 'n <= 1') },
      change,
    );
    assert.ok(edit.ok, edit.ok ? '' : edit.reason);
    assert.equal(edit.line, 3);
    // The line moved beside it, with no edit of its own, is still no candidate.
    const beside = mutantCheck(rate, change);
    assert.equal(beside.ok, false);
    assert.equal(
      beside.ok ? '' : beside.reason,
      'line 2 of calc/moved.ts is not a line the change added',
    );
  });
});
