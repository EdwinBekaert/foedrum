// JUnit XML as a test report for the red proof: the `testcase` elements of a
// `testsuites` or `testsuite` root, read by Foedrum's small XML reader. Pure.

import { type ReadReport, type ReportedTest, testLocation } from './test-report.ts';
import { type Element, elements, NotXml, readXml, textOf } from './xml.ts';

/** A failure, error or skip as a line of what it says: its type, message and text. */
const said = (element: Element): string =>
  [element.attributes.get('type'), element.attributes.get('message'), textOf(element)]
    .filter((part) => part !== undefined && part.trim() !== '')
    .join('\n');

const SYSTEM_OUTPUT = new Set(['system-out', 'system-err']);

// The last name of the type a runner writes for a failed assertion: vitest's and JUnit's
// `AssertionError`, JUnit 5's `AssertionFailedError`.
const ASSERTION_TYPES = new Set(['AssertionError', 'AssertionFailedError']);

/** Whether a `<failure>` (never an `<error>`) is typed as an assertion error. */
const isAssertion = ({ name, attributes }: Element): boolean => {
  const type = attributes.get('type') ?? '';
  return name === 'failure' && ASSERTION_TYPES.has(type.slice(type.lastIndexOf('.') + 1));
};

// How the message of a failed assertion starts where its type says nothing: pytest's, which writes
// no type, and xunit's asserts. A thrown exception's message starts with the exception's type.
const ASSERTION_MESSAGE = /^(?:assert |AssertionError\b|Assert\.\w+\(\) Failure)/;

// The line xUnit's VSTest adapter logs into its suite's output as a run starts.
const XUNIT_ADAPTER = /^\[xUnit\.net [\d:.]+\] xUnit\.net VSTest Adapter /m;

// A line xUnit's adapter writes itself, such as why it could not load an assembly.
const XUNIT_LINE = /^(?:Error - )?\[xUnit\.net [\d:.]+\] /;

/** Whether a test shows that its suite loaded: it passed, or failed on an assertion. */
const showsLoaded = ({ result, assertion, ownAssertion }: ReportedTest): boolean =>
  result === 'passed' || assertion === true || ownAssertion === true;

/**
 * Whether node's `testCodeFailure`, its type for a failed assert and any thrown error, shows that
 * the thrown error has the assertion code. The text is node's print of a wrapper and its cause: the
 * code under test writes both messages, so their lines are skipped, and only a property of the
 * cause itself counts, after its stack, never of a cause of the cause. `thrown` is the message as
 * printed, which the testcase's `failure` attribute holds: the failure's `message` is trimmed.
 */
const threwAssertion = (failure: Element, thrown: string): boolean => {
  const messageLines = thrown.split('\n').length;
  const lines = textOf(failure).trim().split(/\r?\n/);
  const cause = lines.findIndex((line, at) => at >= messageLines && line.startsWith('  cause: '));
  if (cause < 0) return false;
  const printed = lines.slice(cause + messageLines);
  const properties = printed.findIndex((line) => /^ {6}\S.*\{$/.test(line));
  return (
    properties >= 0 &&
    printed.slice(properties).some((line) => /^ {4}code: 'ERR_ASSERTION',?$/.test(line))
  );
};

/** Whether a failure element shows that the test failed on an assertion of its own. */
const isOwnAssertion = (element: Element, thrown: string, xunit: boolean): boolean => {
  if (isAssertion(element)) return true;
  if (element.name !== 'failure') return false;
  const type = element.attributes.get('type') ?? '';
  if (type === 'testCodeFailure') return threwAssertion(element, thrown);
  const message = element.attributes.get('message') ?? '';
  // xUnit types every failure `failure`. It writes an assert's own message bare, and names the type
  // of any other exception, a wrapped one's too, before ` : `.
  if (xunit && type === 'failure' && !message.includes(' : ')) return true;
  const unsaid = type === '' || type === 'failure' || type.startsWith('Xunit.Sdk.');
  return unsaid && ASSERTION_MESSAGE.test(message);
};

// Node's failure of a whole test file, as it prints it: the cause is a plain text and the exit code
// follows. A test that throws that text has no exit code.
const FILE_FAILED = /\bcause: 'test failed',\s+exitCode: /;

/** Whether a failure element is node's of a whole test file, whose process failed. */
const isFileFailure = (element: Element): boolean =>
  element.name === 'failure' &&
  element.attributes.get('type') === 'testCodeFailure' &&
  element.attributes.get('message') === 'test failed' &&
  FILE_FAILED.test(textOf(element));

function testcase(element: Element, groups: readonly string[], xunit: boolean): ReportedTest {
  const children = elements(element);
  const failed = children.filter(({ name }) => name === 'failure' || name === 'error');
  const skipped = children.filter(({ name }) => name === 'skipped');
  const output = children.filter(({ name }) => SYSTEM_OUTPUT.has(name));
  const result = failed.length > 0 ? 'failed' : skipped.length > 0 ? 'skipped' : 'passed';
  const detail = [...failed, ...skipped, ...output].map(said).join('\n');
  const { attributes } = element;
  const name = attributes.get('name') ?? '';
  // Where the writer gives it, as node's (a file) and pytest's (a file and a line) do.
  const location = testLocation(attributes.get('file'), attributes.get('line'));
  const classname = attributes.get('classname') ?? '';
  const thrown = attributes.get('failure') ?? '';
  const own = failed.length > 0 && failed.every((each) => isOwnAssertion(each, thrown, xunit));
  return {
    name,
    result,
    leaf: true,
    detail,
    ...(location === undefined ? {} : { location }),
    ...(groups.length === 0 ? {} : { groups }),
    ...(classname === '' ? {} : { classname }),
    ...(failed.length > 0 && failed.every(isAssertion) ? { assertion: true as const } : {}),
    ...(own ? { ownAssertion: true as const } : {}),
  };
}

/** The groups inside `suite`: those around it and its own name, when it has one. */
const within = (suite: Element, groups: readonly string[]): readonly string[] => {
  const name = suite.attributes.get('name') ?? '';
  return name === '' ? groups : [...groups, name];
};

/** The tests of a JUnit XML report, or why it is not one. */
export function parseJunit(text: string): ReadReport {
  let root: Element;
  try {
    root = readXml(text.replace(/^﻿/, ''));
  } catch (error) {
    if (!(error instanceof NotXml)) throw error;
    return { readable: false, reason: `it is not XML: ${error.message}` };
  }
  if (root.name !== 'testsuites' && root.name !== 'testsuite') {
    return { readable: false, reason: `its root element <${root.name}> is no JUnit report` };
  }
  const tests: ReportedTest[] = [];
  const failedFiles = new Set<ReportedTest>();
  const other: string[] = [];
  const visit = (suite: Element, groups: readonly string[]): void => {
    // Only the suite's own output: a test writes its testcase's output and failure text.
    const xunit = elements(suite).some(
      (child) => child.name === 'system-out' && XUNIT_ADAPTER.test(textOf(child)),
    );
    const own: ReportedTest[] = [];
    const output: string[] = [];
    for (const child of elements(suite)) {
      if (child.name === 'testcase') {
        const test = testcase(child, groups, xunit);
        tests.push(test);
        own.push(test);
        if (elements(child).some(isFileFailure)) failedFiles.add(test);
      } else if (child.name === 'testsuite') visit(child, within(child, groups));
      else if (SYSTEM_OUTPUT.has(child.name)) output.push(textOf(child));
    }
    // Writers put what a suite's tests print here, which is no reason why a suite did not load.
    other.push(
      ...(own.some(showsLoaded)
        ? output.flatMap((text) => text.split('\n')).filter((line) => XUNIT_LINE.test(line))
        : output),
    );
  };
  visit(root, root.name === 'testsuite' ? within(root, []) : []);
  if (tests.length === 0) return { readable: false, reason: 'it has no testcase' };
  // A file can fail after its tests ran, by its exit code: that one loaded.
  const ran = new Set(
    tests.flatMap((test) => (failedFiles.has(test) ? [] : [test.location?.file])),
  );
  for (const test of failedFiles) {
    if (!ran.has(test.location?.file)) test.unloadedFile = true;
  }
  return { readable: true, report: { tests, other: other.join('\n') } };
}
