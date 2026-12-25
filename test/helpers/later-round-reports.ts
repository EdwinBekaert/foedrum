// The reports, test files and changes of the survivor-round cases whose tests are told apart by their
// groups, their classname or their failure's text: reports as node, vitest, pytest and xunit write
// them, read by the readers the red proof reads them with.

import assert from 'node:assert/strict';
import type { MapRead } from '../../src/checks/test-map.ts';
import type { Ending } from '../../src/engine/decide.ts';
import { survivorText } from '../../src/engine/survivors.ts';
import { parseJunit } from '../../src/formats/junit.ts';
import { parseTap } from '../../src/formats/tap.ts';
import type { ReadReport, ReportedTest } from '../../src/formats/test-report.ts';
import {
  addSurvivor,
  patch,
  proveSurvivorRound,
  ran,
  testFile,
  worktreePath,
} from './later-round-proof.ts';

const testsOf = (parsed: ReadReport): ReportedTest[] => {
  assert.ok(parsed.readable, parsed.readable ? '' : parsed.reason);
  return [...parsed.report.tests];
};

const escaped = (text: string): string =>
  text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll('\n', '&#10;');

/** One `<testcase>`, with the attributes given and a `<failure>` when `failure` is given. */
export const testcase = ({
  failure,
  ...attributes
}: {
  name: string;
  classname?: string;
  file?: string;
  line?: string;
  failure?: { message: string; type?: string; element?: 'failure' | 'error' };
}): string => {
  const written = Object.entries(attributes)
    .map(([key, value]) => `${key}="${escaped(value)}"`)
    .join(' ');
  if (failure === undefined) return `<testcase ${written}/>`;
  const { message, type, element = 'failure' } = failure;
  const typed = type === undefined ? '' : ` type="${escaped(type)}"`;
  return `<testcase ${written}><${element}${typed} message="${escaped(message)}">at the test</${element}></testcase>`;
};

export const testsuite = (name: string, ...body: string[]): string =>
  `<testsuite name="${escaped(name)}">${body.join('')}</testsuite>`;

/** The tests of a JUnit report of these suites. */
export const junitTests = (...suites: string[]): ReportedTest[] =>
  testsOf(parseJunit(`<testsuites>${suites.join('')}</testsuites>`));

/** A suite, or a test with no tests of its own, failing on an assertion at `failsAt`. */
export interface TapNode {
  name: string;
  of?: TapNode[];
  failsAt?: { file: string; line: number };
}

const fails = ({ of, failsAt }: TapNode): boolean =>
  failsAt !== undefined || of?.some(fails) === true;

const tapLines = (nodes: readonly TapNode[], indent: string): string[] =>
  nodes.flatMap((node, at) => {
    const { name, of, failsAt } = node;
    const inner = `${indent}    `;
    const block =
      failsAt === undefined
        ? []
        : [
            `${indent}  ---`,
            `${indent}  location: '${failsAt.file.replaceAll('\\', '\\\\')}:${failsAt.line}:3'`,
            `${indent}  error: 'boom'`,
            `${indent}  code: 'ERR_ASSERTION'`,
            `${indent}  ...`,
          ];
    return [
      `${indent}# Subtest: ${name}`,
      ...(of === undefined ? [] : [...tapLines(of, inner), `${inner}1..${of.length}`]),
      `${indent}${fails(node) ? 'not ok' : 'ok'} ${at + 1} - ${name}`,
      ...block,
    ];
  });

/** The tests of a TAP stream as node writes it, subtests before their parent. */
export const tapTests = (...nodes: TapNode[]): ReportedTest[] =>
  testsOf(parseTap(['TAP version 13', ...tapLines(nodes, ''), `1..${nodes.length}`].join('\n')));

/** The text of a file of these lines. */
export const fileText = (lines: readonly string[]): string => `${lines.join('\n')}\n`;

/** The change that adds a file of these lines. */
export const newFile = (path: string, lines: readonly string[]): string =>
  patch(path, '/dev/null', `@@ -0,0 +1,${lines.length} @@`, ...lines.map((line) => `+${line}`));

/** The change that writes `to[n]` in place of line `n` of `lines`, and the file it leaves. */
export const rewritten = (
  path: string,
  lines: readonly string[],
  to: Readonly<Record<number, string>>,
): { round: string; after: string } => {
  const hunks = Object.entries(to).flatMap(([line, text]) => [
    `@@ -${line} +${line} @@`,
    `-${lines[Number(line) - 1]}`,
    `+${text}`,
  ]);
  return {
    round: patch(path, `a/${path}`, ...hunks),
    after: fileText(lines.map((line, at) => to[at + 1] ?? line)),
  };
};

/** The change that adds `added` after the lines of `lines`, and the file it leaves. */
export const appended = (
  path: string,
  lines: readonly string[],
  added: readonly string[],
): { round: string; after: string } => ({
  round: patch(
    path,
    `a/${path}`,
    `@@ -${lines.length},0 +${lines.length + 1},${added.length} @@`,
    ...added.map((line) => `+${line}`),
  ),
  after: fileText([...lines, ...added]),
});

/** A test map of these modules, each with its code under `src/` and its JUnit report. */
export const junitMap = (...modules: { name: string; tests: string[] }[]): MapRead => ({
  kind: 'map',
  map: {
    derivedFrom: { globs: ['**/package.json'], paths: ['package.json'] },
    modules: modules.map(({ name, tests }) => ({
      name,
      code: [`${name}/src/**`, 'src/**'],
      tests: { paths: tests },
      testReport: { format: 'junit', path: `${name}.xml` },
      coverage: 'none',
    })),
  },
});

/**
 * The red proof of a survivor round that wrote `to` over lines of a first round's file of `lines`.
 * Every test passes on its code, and `report` says which fails on the survivor, run under `root`.
 */
export const proveRewritten = ({
  lines,
  to,
  report,
  path = testFile,
}: {
  lines: readonly string[];
  to: Readonly<Record<number, string>>;
  report: (root: string, survivorRun: boolean) => ReportedTest[];
  path?: string;
}) => {
  const { round, after } = rewritten(path, lines, to);
  return proveSurvivorRound({
    first: newFile(path, lines),
    round,
    files: { [path]: { before: fileText(lines), after } },
    listed: ['src/add.mjs', path],
    ...(path.endsWith('.py') ? { map: junitMap({ name: 'api', tests: ['tests/**'] }) } : {}),
    onCode: report(worktreePath, false),
    mutated: ({ path: tree }) => ran(report(tree, true)),
  });
};

/** The refusal of a round that removed line `at` of `file` outside the tests that count. */
export const weakenedAt = (file: string, at: number) => ({
  kind: 'failed',
  retryable: false,
  reason: `the red proof of step gauge failed: a line the first round added is removed at ${file}:${at}, outside every test that fails on the round's code or on a survivor, so a red test may be weakened`,
});

/** The refusal of a round none of whose tests kills the survivor. */
export const noKill = {
  kind: 'failed',
  retryable: false,
  reason: `the red proof of step gauge failed: no new test fails on a surviving mutant: ${survivorText(addSurvivor)}`,
};

/**
 * Asserts that a round was proven by the kill of one test, named `name`, and that no test of the
 * run was taken for a new one that killed nothing.
 */
export const provenByKill = (ending: Ending, name: RegExp): void => {
  assert.ok(ending.kind === 'succeeded', JSON.stringify(ending));
  const output = ending.output as { shownBy: string[] };
  assert.deepEqual(Object.keys(output), ['shownBy'], JSON.stringify(output));
  assert.equal(output.shownBy.length, 1, JSON.stringify(output));
  assert.match(output.shownBy[0] ?? '', name);
};
