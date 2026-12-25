// A runner may write the folder it ran in into what names a test, and a survivor's run has a folder of
// its own: the two runs still know the test as one. Pure, and createMappedProof on fakes; no process
// starts.

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { withoutRoots } from '../../src/checks/red-proof.ts';
import { proveSurvivorRound, ran, testFile, worktreePath } from '../helpers/later-round-proof.ts';
import {
  appended,
  fileText,
  junitTests,
  newFile,
  provenByKill,
  testcase,
  testsuite,
} from '../helpers/later-round-reports.ts';

const lines = ["test('adds two numbers', () => {", '  assert.equal(add(1, 2), 3);', '});'];
const added = ["test('clamps', () => {", '  assert.equal(clamp(0), 1);', '});'];

/** The names of a report whose run in `root` writes that folder into `field`. */
const named = (field: 'suite' | 'classname' | 'test', root: string) => {
  const held = (of: typeof field, name: string): string =>
    of === field ? `${root}/${name}` : name;
  return {
    suite: held('suite', 'Calc.Tests.dll'),
    classname: held('classname', 'Calc.Tests'),
    test: held('test', 'clamps'),
  };
};

describe('a test whose report writes the folder of its run', () => {
  for (const field of ['suite', 'classname', 'test'] as const) {
    it(`is the same test in a survivor's scratch tree, with the folder in its ${field} name`, async () => {
      const report = (root: string, fails: boolean) => {
        const { suite, classname, test } = named(field, root);
        const file = join(root, testFile);
        return junitTests(
          testsuite(
            suite,
            testcase({
              name: test,
              classname,
              file,
              ...(fails ? { failure: { message: 'boom', type: 'AssertionError' } } : {}),
            }),
          ),
        );
      };
      const { round, after } = appended(testFile, lines, added);
      const end = await proveSurvivorRound({
        first: newFile(testFile, lines),
        round,
        files: { [testFile]: { before: fileText(lines), after } },
        onCode: report(worktreePath, false),
        // The run writes the real path of its tree, which holds the path that links to it.
        mutated: ({ path }) => ran(report(path.replace('/scratch', '/private/scratch'), true)),
      });
      provenByKill(end.ending, /clamps$/);
    });
  }
});

describe('the folder of a run in a report', () => {
  const suiteAfter = (root: string, suite: string): string | undefined =>
    withoutRoots(
      [{ tests: junitTests(testsuite(suite, testcase({ name: 'x' }))), other: '' }],
      [root],
    )[0]?.tests[0]?.groups?.[0];

  it('is taken out wherever a name holds it, in either case and with either separator', () => {
    assert.deepEqual(
      [
        suiteAfter('/work/app', 'tests of /Work/App/calc.dll'),
        suiteAfter('C:\\work\\app', 'C:/work/app/calc.dll'),
        suiteAfter('/work/a+b (1)', '/work/a+b (1)/calc.dll'),
        suiteAfter('/work/app', 'run in /work/app'),
      ],
      ['tests of calc.dll', 'calc.dll', 'calc.dll', 'run in '],
    );
  });

  it('leaves a sibling folder whose name starts with its name', () => {
    assert.equal(suiteAfter('/work/app', '/work/app-old/calc.dll'), '/work/app-old/calc.dll');
  });
});
