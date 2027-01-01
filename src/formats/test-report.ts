// A structured test report as the red proof reads it (docs/design/checks/red-proof.md): each test
// with its result and what it said, and the text outside any test.

/** A report file's largest size: a test report of a large suite, or a coverage report. */
export const MAX_REPORT_BYTES = 16 * 1024 * 1024;

export type TestResult = 'passed' | 'failed' | 'skipped';

export interface ReportedTest {
  /** As the report names it: a TAP description, a JUnit `name`. */
  name: string;
  result: TestResult;
  /** False for a test that has tests of its own (a TAP subtest's parent, a suite). */
  leaf: boolean;
  /** What the report says about it: a TAP diagnostic block, a JUnit failure's message and text. */
  detail: string;
  /** Where the report places it, when it does: never read from the source. */
  location?: TestLocation;
  /** What it stands in, outermost first, when anything: TAP's parent subtests, JUnit's suites. */
  groups?: readonly string[];
  /** A JUnit testcase's `classname`, when it has one. */
  classname?: string;
  /**
   * Set, and only on a failed test, when the report's own field says it failed on an assertion:
   * node's diagnostic `code: 'ERR_ASSERTION'`, a JUnit `<failure>` typed as an assertion error.
   */
  assertion?: true;
  /**
   * Set, and only on a failed JUnit test, when the report shows it failed on an assertion of its
   * own: by a type, by how an untyped failure starts, or, in an xUnit suite, by a message that names
   * no exception type. It never leaves a text out of the load-error search, which only `assertion`
   * does.
   */
  ownAssertion?: true;
  /**
   * Set, and only on a failed JUnit test, when it is no test but node's failure of a whole file none
   * of whose tests the report holds: the file never loaded, and node leaves its output out.
   */
  unloadedFile?: true;
}

/** A test as far as its name and the groups a report gives it say which it is. */
export type NamedTest = Pick<ReportedTest, 'name' | 'groups' | 'classname'>;

/** A test's path, which tells it from a namesake: what it stands in, its classname and its name. */
export const testPath = ({ groups = [], classname, name }: NamedTest): string =>
  [...groups, ...(classname === undefined ? [] : [classname]), name].join(' > ');

/** A test's place as its report writes it: the file of its declaration, and its line where given. */
export interface TestLocation {
  /** As the report writes it: absolute, or relative to the worktree's root. */
  file: string;
  line?: number;
}

/** The location a report writes as a file and a line: none without a file, no line but a positive number. */
export const testLocation = (
  file: string | undefined,
  line: string | undefined,
): TestLocation | undefined => {
  if (file === undefined || file === '') return undefined;
  const number = line !== undefined && /^\d+$/.test(line) ? Number(line) : 0;
  return number > 0 ? { file, line: number } : { file };
};

export interface TestReport {
  tests: readonly ReportedTest[];
  /**
   * What the report holds outside any test: TAP comments and other lines, JUnit system output. What
   * only tests that loaded can have printed is left out, where the report shows it: the text may
   * hold why a test file did not load.
   */
  other: string;
  /** Why the run stopped early, when the report says so (TAP's `Bail out!`). */
  bailedOut?: string;
}

export type ReadReport =
  { readable: true; report: TestReport } | { readable: false; reason: string };
