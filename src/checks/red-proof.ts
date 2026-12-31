// The red proof's verdict: whether a run shows the behaviour a step's tests describe missing, by
// checks that read no test name. Pure; mapped-proof.ts runs the tests. The rules are
// docs/design/checks/red-proof.md's.

import { posix } from 'node:path';
import { isAbsolutePath, reportPath } from '../formats/coverage-report.ts';
import {
  type NamedTest,
  type ReportedTest,
  type TestReport,
  testPath,
} from '../formats/test-report.ts';
import type { DiffFile } from '../formats/unified-diff.ts';
import type { StepOutcome } from '../schemas/step-outcome.ts';
import { inSupportFolder } from './gravity.ts';
import { areaOf, type EffectiveModule, kindFiles } from './test-map.ts';

/**
 * What a run says when a test did not load, compile, import or get collected: such a test never
 * reached the behaviour it tests, so it proves nothing missing, even when the code under test threw.
 */
const LOAD_ERRORS: readonly RegExp[] = [
  /\bSyntaxError\b/,
  /\bReferenceError\b/,
  /\bCannot find module\b/i,
  /\bERR_MODULE_NOT_FOUND\b/,
  /\bdoes not provide an export named\b/,
  /\bTest suite failed to run\b/,
  /\bModuleNotFoundError\b/,
  /\bImportError\b/,
  /\bNameError\b/,
  /\bERROR collecting\b/,
  /\berrors? during collection\b/i,
  /\bcollection (?:failure|error)\b/i,
  /\berror TS\d+\b/,
  /\berror CS\d+\b/,
  // .NET's, as an exception's text: `System.IO.FileLoadException : …` (xunit) or `…Exception: …`.
  // `typeof(System.TypeLoadException)` or a quoted message in a failed assertion is no load error,
  // nor a FileNotFoundException of a file.
  /\bSystem\.(?:IO\.FileLoadException|BadImageFormatException|TypeLoadException) ?:/,
  /\bSystem\.IO\.FileNotFoundException ?: Could not load file or assembly\b/,
  /\bcannot find symbol\b/,
  /\bNoClassDefFoundError\b/,
  /\bClassNotFoundException\b/,
  /\bcompil(?:e|ation) (?:error|failed|failure)\b/i,
  /\b(?:failed to|could not) compile\b/i,
];

const NO_KILL = 'no new test fails on a surviving mutant: ';

const REFUSED_FOR_NO_KILL = new RegExp(`^the red proof of step \\S+ failed: ${NO_KILL}`);

/** Whether a red proof refused a round only because no new test of it kills a survivor. */
export const refusedForNoKill = (outcome: StepOutcome): boolean =>
  outcome.kind === 'failed' && REFUSED_FOR_NO_KILL.test(outcome.reason);

/** Longer quotes of a run are cut to this, for the reason that reaches the event log. */
const MAX_QUOTE = 200;

export const cut = (line: string): string =>
  line.length <= MAX_QUOTE ? line : `${line.slice(0, MAX_QUOTE - 1)}…`;

/** The first line of `text` that names a load error, trimmed. */
function loadError(text: string): string | undefined {
  const line = text.split('\n').find((each) => LOAD_ERRORS.some((error) => error.test(each)));
  return line === undefined ? undefined : cut(line.replace(/^\s*#?\s*/, '').trim());
}

/** A module's test report, with the name of the module that wrote it. */
export type MappedReport = TestReport & { module?: string };

/** A test as a module's report has it. */
export type PlacedTest = ReportedTest & { module?: string | undefined };

/** The tests of `reports`, suites among them, each with its report's module. */
export const testsOf = (reports: readonly MappedReport[]): PlacedTest[] =>
  reports.flatMap(({ tests, module }) => tests.map((test) => ({ ...test, module })));

/** The tests that failed in `reports`, suites among them. */
export const failuresOf = (reports: readonly MappedReport[]): PlacedTest[] =>
  testsOf(reports).filter(({ result }) => result === 'failed');

/**
 * `reports` with the folder of the run, under any of `roots`, taken out of what tells a test from
 * another: some runners write it there, and a survivor's run has a folder of its own.
 */
export const withoutRoots = (
  reports: readonly MappedReport[],
  roots: readonly string[],
): MappedReport[] => {
  const folders = roots.map((root) =>
    root
      .split(/[\\/]/)
      .map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
      .join('[\\\\/]'),
  );
  const folder = new RegExp(`(?:${folders.join('|')})(?:[\\\\/]|$)`, 'gi');
  const bare = (text: string): string => text.replace(folder, '');
  return reports.map((report) => ({
    ...report,
    tests: report.tests.map(({ name, groups, classname, ...test }) => ({
      ...test,
      name: bare(name),
      ...(groups === undefined ? {} : { groups: groups.map(bare) }),
      ...(classname === undefined ? {} : { classname: bare(classname) }),
    })),
  }));
};

/**
 * A Gauger round a findings route, the Cellarman's hand-over or a rewind sent back, which the red
 * proof may prove by a run that shows no failing test when it only updated older tests, or, started
 * on code, changed nothing.
 */
export interface SentBackRound {
  /** The round's own change: its commits from where its worktree started to its success. */
  diff: readonly DiffFile[];
  /** The paths of the round's change that the batch's base holds or the batch itself added. */
  held: readonly string[];
  /** Whether the round added a test. */
  addsTest: boolean;
  /** Whether the round started on code: the commits before it hold code no Gauger round wrote. */
  onCode: boolean;
  /** The red tests the batch's first round named, which still show the behaviour missing. */
  redTests: readonly string[];
  /**
   * Whether the round started on the Cellarman's code and its findings, or those of the Taster of
   * the tests, sent it back: it updates tests to that code's behaviour, so a helper or fixture
   * outside every area, a new one too, is test support, not code.
   */
  corrects?: boolean;
  /**
   * Set for a round a mutant step's findings route sent back that added a test, or added none and
   * changed a test file and otherwise only helpers in no area, unless it dismissed every survivor:
   * how its tests fared.
   */
  kills?: RoundKills;
  /**
   * Set for a round a mutant step's findings route sent back that dismissed every survivor, which
   * commits no test and needs no failing one.
   */
  dismissed?: boolean;
}

/**
 * How such a round's tests fared against the survivors it was sent for. A test in `killing` passes
 * on the round's code and fails on a survivor: an added one, or, when the round added none or its
 * own red test fails on its code, also one in a file it changed.
 */
export interface RoundKills {
  /** Each test by its path (`testPath`), as `killing` and `red` hold theirs. */
  added: readonly string[];
  killing: readonly string[];
  /** The name of each path, which the verdict names a test by; else the path is the name. */
  names?: ReadonlyMap<string, string>;
  /** The survivors as a reason names them. */
  survivors: readonly string[];
  /**
   * The tests that fail on the round's code as its own red tests: added or changed by it, by their
   * own assertion.
   */
  red?: readonly string[];
  /**
   * A line the first round added that the round removed outside every test of `red` and `killing`,
   * as `path:line` where it stood before.
   */
  weakened?: string;
}

/** What a red proof in a repository with a test map judges. */
export interface MappedRun {
  /** Set for a Gauger round a findings route or the guard's hand-over sent back, absent for any other. */
  round?: SentBackRound;
  /** The test report of each module that wrote one. */
  reports: readonly MappedReport[];
  /** Why each module the base's map lists counts as a load error: it wrote no report. */
  unreported: readonly string[];
  /** The proven step's commits. */
  diff: readonly DiffFile[];
  /** The effective map's modules. */
  modules: readonly EffectiveModule[];
  /** The worktree's root, which a report's absolute paths start at. */
  root: string;
  /**
   * The root's real path, where a run started in the worktree writes its absolute paths when a
   * link leads to it (macOS's /tmp, a junction), when it differs.
   */
  realRoot?: string;
  /** Whether the worktree's file system takes paths that differ only in case for one. */
  foldCase: boolean;
  /**
   * What the reason adds when no failing test shows the behaviour missing and the run reports some
   * test the step named under no name: why, perhaps, none fails.
   */
  namedHint?: string;
}

/** A path as the step's files are compared: in either case where the file system folds case. */
export const keyOf = (path: string, foldCase: boolean): string =>
  foldCase ? path.toLowerCase() : path;

/**
 * A test's file relative to the worktree's root with `/` between folders, from either of `roots`
 * (the worktree's path and its real path), or undefined outside both.
 */
export const testFileOf = (
  { location }: ReportedTest,
  roots: readonly string[],
): string | undefined => {
  if (location === undefined) return undefined;
  return roots.map((root) => reportPath(location.file, root)).find((path) => path !== undefined);
};

/** A test's file as a reason shows it: relative to the root, else with `/` between folders. */
const shownFile = (test: ReportedTest, roots: readonly string[]): string =>
  testFileOf(test, roots) ?? posix.normalize((test.location?.file ?? '').replaceAll('\\', '/'));

/**
 * The key in `files` of the file a test's location names, by its path from the root, or by the end
 * of a path of `ofModule`'s, as a runner such as pytest may write a location from a module's folder.
 */
const placedIn = (
  test: ReportedTest,
  files: ReadonlySet<string>,
  roots: readonly string[],
  foldCase: boolean,
  ofModule: (key: string) => boolean = () => true,
): string | undefined => {
  const file = testFileOf(test, roots);
  if (file === undefined) return undefined;
  const key = keyOf(file, foldCase);
  if (files.has(key)) return key;
  if (isAbsolutePath(test.location?.file ?? '')) return undefined;
  return [...files].find((each) => each.endsWith(`/${key}`) && ofModule(each));
};

/**
 * Whether `test` may stand in the file at `path`: its report places it there, from either of
 * `roots` or by a path from its module's folder (`moduleOf` tells a file's module), or places it
 * nowhere.
 */
export const mayStandIn = (
  test: PlacedTest,
  path: string,
  roots: readonly string[],
  foldCase: boolean,
  moduleOf?: (path: string) => string | undefined,
): boolean =>
  test.location === undefined ||
  placedIn(
    test,
    new Set([keyOf(path, foldCase)]),
    roots,
    foldCase,
    inModuleOf(moduleOf, test.module),
  ) !== undefined;

/** Whether a changed file's key is in `module`'s areas: any file when the report names none. */
export const inModuleOf =
  (moduleOf: ((path: string) => string | undefined) | undefined, module: string | undefined) =>
  (key: string): boolean =>
    module === undefined || moduleOf === undefined || moduleOf(key) === module;

/**
 * Whether `path` is a file of a test area: a module's tests, a test of a kind its test check does
 * not run, or a module whose tests are inline.
 */
export function inTestAreas(
  modules: readonly EffectiveModule[],
  path: string,
  foldCase: boolean,
): boolean {
  const area = areaOf(modules, path, foldCase);
  if (area?.area === 'tests') return true;
  if (kindFiles(modules, [path], foldCase).some(({ files }) => files.length > 0)) return true;
  const module = modules.find(({ module }) => module.name === area?.module)?.module;
  return module !== undefined && 'inline' in module.tests;
}

/**
 * Whether `path` is a helper in no area of its module, which counts as test support: a helper in a
 * code area is code.
 */
export const isLooseHelper = (
  modules: readonly EffectiveModule[],
  path: string,
  foldCase: boolean,
): boolean => inSupportFolder(path) && areaOf(modules, path, foldCase) === undefined;

/** Finds the file of `added`, with its lines, that a test is placed in, from either of `roots`. */
const addedFileFinder = (
  added: ReadonlyMap<string, ReadonlySet<number>>,
  roots: readonly string[],
  foldCase: boolean,
  moduleOf?: (path: string) => string | undefined,
) => {
  const files = new Map([...added].map(([path, at]) => [keyOf(path, foldCase), { path, at }]));
  const keys = new Set(files.keys());
  return (test: PlacedTest) =>
    files.get(placedIn(test, keys, roots, foldCase, inModuleOf(moduleOf, test.module)) ?? '');
};

/**
 * The lines `diff` adds to the file `test` is placed in, from either of `roots`; undefined when it
 * is placed in no file of `diff`.
 */
export function changeAt(
  test: PlacedTest,
  diff: readonly DiffFile[],
  modules: readonly EffectiveModule[],
  roots: readonly string[],
  foldCase: boolean,
): { path: string; at: ReadonlySet<number> } | undefined {
  const moduleOf = (path: string): string | undefined => areaOf(modules, path, foldCase)?.module;
  return addedFileFinder(addedLinesOf(diff), roots, foldCase, moduleOf)(test);
}

const indentOf = (line: string): number => line.length - line.trimStart().length;

/**
 * A line that starts something of its own rather than closing what is above it, or opening the
 * body of it, as C#'s brace on a line of its own does.
 */
const STARTS = /^\s*(?:[^\s{})\]]|\{\s*\S)/;

/**
 * Whether a line of `added` lies in the test `text` declares at `line`: the test ends before the
 * next line indented no deeper that closes nothing.
 */
export function addsToTest(text: string, line: number, added: ReadonlySet<number>): boolean {
  const lines = text.split('\n');
  const indent = indentOf(String(lines[line - 1]));
  const next = lines.findIndex(
    (each, at) => at >= line && STARTS.test(each) && indentOf(each) <= indent,
  );
  const last = next < 0 ? lines.length : next;
  return [...added].some((at) => at >= line && at <= last);
}

/** A Python test's name without pytest's parameter (`test[1-2]`). */
const defNameOf = (name: string): string => name.split('[', 1).join('');

/** A C# method's name without the arguments or the class a display name adds. */
const methodNameOf = (name: string): string =>
  String(name.split('(', 1).join('').split('.').at(-1));

/** The return types of a C# test method. */
const CSHARP_RETURNS = '(?:void|Task|ValueTask)';

/**
 * Tells whether a line declares `name` as Python's `def` does (`defNameOf`), or as a C# method
 * (`methodNameOf`) or a CFML `function` does. What it looks for is worked out once, as a whole run's
 * names are asked of every line. The bound on the return type's generics keeps the search of a long
 * line linear.
 */
const codeDeclarationOf = (name: string): ((line: string) => boolean) => {
  const def = `def ${defNameOf(name)}(`;
  const method = methodNameOf(name);
  const forms: RegExp[] = [];
  if (/^[\p{L}\p{N}_]+$/u.test(method)) {
    forms.push(new RegExp(`\\b${CSHARP_RETURNS}(?:<[^()]{0,200}>)?\\s+${method}\\s*[(<]`, 'u'));
    // A CFML function's name holds no space or bracket: a test's name that does is a sentence, and
    // a helper of its first word declares nothing of it. CFML reads its keywords in any case.
    if (!/[\s(]/.test(name)) forms.push(new RegExp(`\\bfunction\\s+${method}\\s*\\(`, 'iu'));
  }
  return (line) =>
    line.includes(def) || (line.includes(method) && forms.some((form) => form.test(line)));
};

/** A name without the groups a runner may report before it (`group > test`). */
const ownNameOf = (name: string): string => String(name.split(' > ').at(-1));

/**
 * Tells whether a line declares the test `name`: a test call that quotes it, with or without the
 * groups before it, which the line does not hold, or a method of its name.
 */
const declarationOf = (name: string): ((line: string) => boolean) => {
  const own = ownNameOf(name);
  const inCode = codeDeclarationOf(name);
  return (line) =>
    (TEST_OPENING.test(line) && (declares(line, name) || declares(line, own))) || inCode(line);
};

/** The indexes of the lines of `lines` that `declaredBy` takes for a declaration. */
const declaringLines = (
  lines: readonly string[],
  declaredBy: (line: string) => boolean,
): number[] => lines.flatMap((line, at) => (declaredBy(line) ? [at] : []));

/** The class a line of Python or C# declares, as its first capture. */
export const CLASS_DECLARATION = /^\s*(?:\[[^\]]*\]\s*)*(?:\w+\s+)*class\s+([\p{L}\p{N}_]+)/u;

/** A line that opens a call that may group tests. */
const GROUP_CALL = /^\s*(?:describe|suite|test|it)(?:\.\w+)*\(/;

/** A call whose first argument is a string literal, whole and with no hole. */
const NAMED_CALL =
  /^[^(]*\(\s*(?:'(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*"|`(?:[^`\\$]|\\.|\$(?!\{))*`)\s*[,)]/;

/**
 * The line that closes a tagged template's table and opens its call, as `describe.each` may take:
 * the call's own line stands at its indent, so no walk up the indents reaches it.
 */
const TABLE_CALL = /^\s*`\s*\(/;

/** Whether `line` opens a group call whose name the source does not spell out. */
const opensUnreadGroup = (line: string): boolean =>
  TABLE_CALL.test(line) || (GROUP_CALL.test(line) && !NAMED_CALL.test(line));

/**
 * The group `line` opens, if any: the class it declares, else the one of `parts` its call quotes,
 * or an empty name for a call that quotes none of them.
 */
const groupOpenedBy = (line: string, parts: readonly string[]): string | undefined => {
  if (!GROUP_CALL.test(line)) return CLASS_DECLARATION.exec(line)?.[1];
  return parts.find((part) => declares(line, part)) ?? '';
};

/** A classname that is a file's path, as vitest writes it, rather than a dotted name. */
export const PATH_CLASSNAME = /[/\\]/;

/** What parts a dotted classname: .NET writes a nested class after a `+`. */
export const CLASSNAME_SEPARATOR = /[.+]/;

/**
 * For each way a report says what a test stands in (its suites or subtests, its classname's parts,
 * the groups before its name), the groups of it that `lines` open. No classname, and one that is a
 * file's path as vitest writes it, names no group.
 */
const statedGroups = (
  lines: readonly string[],
  { groups = [], classname = '', name }: NamedTest,
): string[][] =>
  [
    groups,
    classname === '' || PATH_CLASSNAME.test(classname) ? [] : classname.split(CLASSNAME_SEPARATOR),
    name.split(' > ').slice(0, -1),
  ].map((source) =>
    source.filter((part) => lines.some((line) => groupOpenedBy(line, [part]) === part)),
  );

/**
 * The indexes, nearest first, of the lines of `lines` from index `from` up that each open something
 * of their own, indented less than the one found before it, the first less than `indent`.
 */
const linesOver = (lines: readonly string[], from: number, indent = Number.POSITIVE_INFINITY) => {
  const over: number[] = [];
  let under = indent;
  for (let at = from; at >= 0; at--) {
    const each = String(lines[at]);
    if (!STARTS.test(each) || indentOf(each) >= under) continue;
    under = indentOf(each);
    over.push(at);
  }
  return over;
};

/** The indexes, nearest first, of the lines that line `index` of `lines` lies under. */
const linesAbove = (lines: readonly string[], index: number): number[] =>
  linesOver(lines, index - 1, indentOf(String(lines[index])));

/** The groups of `parts` and every other opened above line `index` of `lines`, outermost first. */
const openedAbove = (lines: readonly string[], index: number, parts: readonly string[]): string[] =>
  linesAbove(lines, index)
    .flatMap((at) => groupOpenedBy(String(lines[at]), parts) ?? [])
    .reverse();

const timesIn = (list: readonly string[], item: string): number =>
  list.filter((each) => each === item).length;

/**
 * Whether the groups opened above line `index` of `lines` are those a report states: each way of
 * stating them in its order, and no group none of them states.
 */
const standsIn = (
  lines: readonly string[],
  index: number,
  stated: readonly (readonly string[])[],
): boolean => {
  const opened = openedAbove(lines, index, stated.flat());
  return (
    stated.every((source) => {
      let from = 0;
      return source.every((group) => {
        const at = opened.indexOf(group, from);
        from = at + 1;
        return at >= 0;
      });
    }) &&
    opened.every(
      (group) =>
        timesIn(opened, group) <= Math.max(...stated.map((source) => timesIn(source, group))),
    )
  );
};

/**
 * The lines that line `index` of `lines` lies under, as the source writes them. One that ends at an
 * opening parenthesis takes the line after it, which holds a name written there.
 */
const headingOf = (lines: readonly string[], index: number): string =>
  linesAbove(lines, index)
    .map((at) => {
      const line = String(lines[at]).trim();
      return line.endsWith('(') ? `${line}\n${String(lines[at + 1]).trim()}` : line;
    })
    .join('\n');

/**
 * A test a removed line may lie in: `inSight` when the run places it at a line that quotes it,
 * `headings` what each declaration of its name lies under in the file as the run read it.
 */
type SoughtTest = NamedTest & { inSight?: boolean; headings?: readonly string[] };

/** `tests` with what `text`, their file as the run read it, shows of each. */
export const sightedIn = (text: string, tests: readonly ReportedTest[]): SoughtTest[] => {
  const lines = text.split('\n');
  return tests.map((test) => {
    const declaredBy = declarationOf(test.name);
    const inSight = declaredBy(String(lines[Number(test.location?.line) - 1]));
    const headings = declaringLines(lines, declaredBy).map((at) => headingOf(lines, at));
    return { ...test, inSight, headings };
  });
};

/**
 * Whether line `index` of `lines`, which declares a test of the name of `test`, is the declaration
 * of `test`, among the tests the run reports for the file (`reported`). Of two of one path, one may
 * be declared where no line shows its name, so only a test in sight is matched to a line. A file
 * that still declares the name, but nowhere under what this line lies under, declares another test.
 * A file that no longer declares the name at all declares its test out of sight, so the line is a
 * namesake's, removed or renamed. The one reported test a line declared once can make is that
 * line's, however its groups are written. Else the groups decide: a report that states a group the
 * file opens holds even a name
 * declared once to it, and two declarations in the same groups cannot be told apart, nor can one
 * under a group the source does not name. A report that states no such group takes a name declared
 * once, but under a group, when another reported test can come from that line, only for a test in
 * sight.
 */
const isItsDeclaration = (
  lines: readonly string[],
  index: number,
  test: SoughtTest,
  reported: readonly NamedTest[],
): boolean => {
  if (!test.inSight && timesIn(reported.map(testPath), testPath(test)) > 1) return false;
  const { headings } = test;
  if (headings !== undefined && !headings.includes(headingOf(lines, index))) return false;
  const declaring = declaringLines(lines, declarationOf(test.name));
  const made = () => reported.filter((each) => declarationOf(each.name)(String(lines[index])));
  if (headings !== undefined && declaring.length === 1 && made().length === 1) return true;
  const stated = statedGroups(lines, test);
  if (!stated.some((source) => source.length > 0)) {
    return (
      declaring.length < 2 &&
      (test.inSight || openedAbove(lines, index, []).length === 0 || made().length < 2)
    );
  }
  const unread = declaring.some((each) =>
    linesAbove(lines, each).some((at) => opensUnreadGroup(String(lines[at]))),
  );
  const [own, ...namesakes] = declaring.filter((each) => standsIn(lines, each, stated));
  return !unread && own === index && namesakes.length === 0;
};

/**
 * The first of the lines `at` of `text` that lies in none of `tests`: neither it nor a line it lies
 * under, by indentation, declares one of them. A test given by its name alone states only the
 * groups before its name. Without `reported`, the run's tests in the file, only the source tells
 * namesakes apart.
 */
export function lineOutsideTests(
  text: string,
  at: readonly number[],
  tests: readonly (string | SoughtTest)[],
  reported: readonly NamedTest[] = [],
): number | undefined {
  const lines = text.split('\n');
  const named = tests
    .map((test) => (typeof test === 'string' ? { name: test } : test))
    .map((test) => ({ test, declaredBy: declarationOf(test.name) }));
  return at.find(
    (line) =>
      !linesOver(lines, line - 1).some((index) =>
        named.some(
          ({ test, declaredBy }) =>
            declaredBy(String(lines[index])) && isItsDeclaration(lines, index, test, reported),
        ),
      ),
  );
}

/**
 * Whether `run` proves the step red, reading no test's name; the first check that fails names why.
 * The base is green, so a failing test is the step's doing. A sent-back round that only updated
 * older tests, and added none, needs no failing test; one a mutant step sent back needs a test to
 * kill a survivor, unless the tests failing on the code are its own red tests, and may be refused
 * for a line of the first round it removed outside those tests.
 */
export function judgeMapped(
  run: MappedRun,
):
  | { proven: true; shownBy?: readonly string[]; killsNoMutant?: readonly string[] }
  | { proven: false; why: string } {
  const { reports, unreported, diff, modules, root, realRoot, foldCase, namedHint } = run;
  const roots = realRoot === undefined ? [root] : [root, realRoot];
  const refused = (why: string) => ({ proven: false as const, why });
  const hinted = (why: string) => (namedHint === undefined ? why : `${why}: ${namedHint}`);
  const bailedOut = reports.find((report) => report.bailedOut !== undefined)?.bailedOut;
  if (bailedOut !== undefined) return refused(`the run bailed out: ${bailedOut}`);
  const failures = failuresOf(reports);
  // A failed assertion's text is no load error, whatever it quotes: only the report's own mark
  // leaves it out, so a test that threw a load error itself still counts.
  const text = [
    ...reports.map(({ other }) => other),
    ...failures.filter(({ assertion }) => assertion !== true).map(({ detail }) => detail),
  ];
  const unloaded = failures.find(({ unloadedFile }) => unloadedFile === true);
  const error =
    loadError(text.join('\n')) ??
    (unloaded === undefined
      ? unreported[0]
      : `${cut(unloaded.name)} failed with none of its tests reported, and the report does not say why`);
  if (error !== undefined) {
    return refused(`the run has a load, compile, import or collection error: ${error}`);
  }
  const inTests = (path: string): boolean => inTestAreas(modules, path, foldCase);
  const testFiles = new Set(
    diff.flatMap(({ newPath }) =>
      newPath !== undefined && inTests(newPath) ? [keyOf(newPath, foldCase)] : [],
    ),
  );
  if (testFiles.size === 0) {
    return refused(
      'the step changed no file in a test area of the test map, nor in a module whose tests are inline',
    );
  }
  // A suite's own result follows its tests'.
  const failing = failures.filter(({ leaf }) => leaf);
  // A round that only updated older tests has nothing new to make fail: the first round's red
  // tests, still failing without the code, show the behaviour missing. So has one that started on
  // code: it changed nothing, or added tests in test areas, which the code it started on passes.
  const heldKeys = new Set(run.round?.held.map((path) => keyOf(path, foldCase)));
  const addsOnCode = run.round?.addsTest === true && run.round.onCode;
  // A moved test is no added one, yet the code passes it in a new file as it passes an added one.
  const movesOnCode = run.round?.onCode === true && movedOpenings(run.round.diff).size > 0;
  const supports = (path: string): boolean =>
    run.round?.corrects === true && isLooseHelper(modules, path, foldCase);
  const updatesOlderTests =
    run.round !== undefined &&
    (!run.round.addsTest || addsOnCode) &&
    (run.round.diff.length > 0 || run.round.onCode) &&
    run.round.diff.every(({ oldPath, newPath }) => {
      const path = newPath ?? oldPath;
      return (
        path !== undefined &&
        (supports(path) ||
          ((addsOnCode || movesOnCode || heldKeys.has(keyOf(path, foldCase))) && inTests(path)))
      );
    });
  const kills = run.round?.kills;
  if (kills !== undefined) {
    const unexpected = failing.filter((test) => kills.red?.includes(testPath(test)) !== true);
    const newer = unexpected.find((test) => kills.added.includes(testPath(test)));
    const [first] = unexpected;
    const broken = newer ?? first;
    if (broken !== undefined) {
      return refused(
        `${newer === undefined ? 'test' : 'new test'} "${cut(broken.name)}" fails on the round's own code: each test of a round the mutant step sent back passes on it, and a new one fails on a survivor`,
      );
    }
  }
  if (
    failing.length === 0 &&
    !updatesOlderTests &&
    kills === undefined &&
    run.round?.dismissed !== true
  ) {
    return refused(hinted('no test fails, so none shows the behaviour missing'));
  }
  // By file: the report places a test at its declaration, which a row added to a table leaves as
  // it was. A failing test the report does not place may be the step's.
  // A relative place names a file of the module whose report it is in, never another's.
  const moduleOf = (path: string): string | undefined => areaOf(modules, path, foldCase)?.module;
  const inChanged = (test: PlacedTest): boolean =>
    placedIn(test, testFiles, roots, foldCase, inModuleOf(moduleOf, test.module)) !== undefined;
  const [placed] = failing;
  if (
    placed !== undefined &&
    failing.every(({ location }) => location !== undefined) &&
    !failing.some(inChanged)
  ) {
    return refused(
      hinted(
        `no failing test lies in a test file the step changed: test "${cut(placed.name)}" fails in ${cut(shownFile(placed, roots))}`,
      ),
    );
  }
  const skipped = skipsInAddedLines(
    reports,
    addedLinesOf(diff),
    root,
    foldCase,
    realRoot,
    moduleOf,
  );
  if (skipped !== undefined) return refused(skipped);
  // A survivor round's red test does not waive the skips its change adds, which no report places.
  if ((failing.length === 0 || kills !== undefined) && run.round !== undefined) {
    const switchedOff = switchedOffIn(run.round.diff);
    if (switchedOff !== undefined) return refused(switchedOff);
  }
  if (kills?.weakened !== undefined) {
    return refused(
      `a line the first round added is removed at ${cut(kills.weakened)}, outside every test that fails on the round's code or on a survivor, so a red test may be weakened`,
    );
  }
  if (kills !== undefined && failing.length === 0) {
    // After every other check, so this reason says the round is refused for nothing else.
    if (kills.killing.length === 0) return refused(`${NO_KILL}${kills.survivors.join('; ')}`);
    const named = (paths: readonly string[]): string[] => [
      ...new Set(paths.map((path) => kills.names?.get(path) ?? path)),
    ];
    const killsNoMutant = named(kills.added.filter((path) => !kills.killing.includes(path)));
    return {
      proven: true,
      shownBy: named(kills.killing),
      ...(killsNoMutant.length === 0 ? {} : { killsNoMutant }),
    };
  }
  return failing.length === 0 && run.round !== undefined
    ? { proven: true, shownBy: run.round.redTests }
    : { proven: true };
}

/** The lines the files of `diff` add, by new path: a file in two rounds of the step holds both's. */
const addedLinesOf = (diff: readonly DiffFile[]): Map<string, Set<number>> => {
  const added = new Map<string, Set<number>>();
  for (const { newPath, addedAt = [] } of diff) {
    if (newPath !== undefined)
      added.set(newPath, new Set([...(added.get(newPath) ?? []), ...addedAt]));
  }
  return added;
};

/** A skipped test, the added file it lies in as `added` names it, and its line there. */
export interface AddedSkip {
  name: string;
  path: string;
  line: number;
}

/**
 * The first skip the reports place in a line `added` holds: a change's skip sits on a declaration
 * it adds or edits, and one the base had is not the change's. A skip placed on no line is the
 * test-design lens's to find.
 */
export function skipInAddedLines(
  reports: readonly MappedReport[],
  added: ReadonlyMap<string, ReadonlySet<number>>,
  root: string,
  foldCase: boolean,
  realRoot?: string,
  moduleOf?: (path: string) => string | undefined,
): AddedSkip | undefined {
  return testsInAddedLines(reports, added, root, foldCase, realRoot, moduleOf).find(
    ({ result }) => result === 'skipped',
  );
}

/**
 * The tests, whatever their result, that the reports place in a line `added` holds, as
 * `skipInAddedLines` finds a skip: a round that has one added a test or edited its declaration.
 */
function testsInAddedLines(
  reports: readonly MappedReport[],
  added: ReadonlyMap<string, ReadonlySet<number>>,
  root: string,
  foldCase: boolean,
  realRoot?: string,
  moduleOf?: (path: string) => string | undefined,
): (AddedSkip & { result: ReportedTest['result']; test: ReportedTest })[] {
  const roots = realRoot === undefined ? [root] : [root, realRoot];
  const fileOf = addedFileFinder(added, roots, foldCase, moduleOf);
  return reports.flatMap(({ tests, module }) =>
    tests.flatMap((test) => {
      const line = test.location?.line;
      if (!test.leaf || line === undefined) return [];
      const file = fileOf({ ...test, module });
      return file?.at.has(line) === true
        ? [{ name: test.name, path: file.path, line, result: test.result, test }]
        : [];
    }),
  );
}

/** The quotes a test's name is written in where its declaration holds it as a string literal. */
const QUOTES = ["'", '"', '`'];

/**
 * Whether `name` fits a template literal whose text around its holes is `parts`, each hole any
 * text: the first part opens the name, the last closes it, and the others follow in order between.
 */
const fitsHoles = (name: string, parts: readonly string[]): boolean => {
  const head = parts.slice(0, 1).join('');
  const tail = parts.slice(-1).join('');
  if (!name.startsWith(head) || !name.endsWith(tail) || name.length < head.length + tail.length) {
    return false;
  }
  const between = name.slice(head.length, name.length - tail.length);
  let from = 0;
  return parts.slice(1, -1).every((part) => {
    const at = between.indexOf(part, from);
    from = at + part.length;
    return at >= 0;
  });
};

/** A part of a template literal's text after a `${`: what follows the hole's closing brace. */
const afterHole = (part: string, at: number): string =>
  at === 0 ? part : part.slice(part.indexOf('}') + 1);

/** The calls whose first argument is a test's name. */
const TEST_CALLS = ['test(', 'it('];

/** The start of a template literal, after any space. */
const LITERAL_START = /\s*`/y;

/** The text of each template literal that is the first argument of a test call in `text`. */
const nameLiterals = (text: string): string[] =>
  TEST_CALLS.flatMap((call) => {
    const literals: string[] = [];
    for (let at = text.indexOf(call); at >= 0; at = text.indexOf(call, at + 1)) {
      LITERAL_START.lastIndex = at + call.length;
      const start = LITERAL_START.test(text) ? LITERAL_START.lastIndex : -1;
      const end = start < 0 ? -1 : text.indexOf('`', start);
      if (end >= 0 && !/[\w.$]/.test(text.charAt(at - 1))) literals.push(text.slice(start, end));
    }
    return literals;
  });

/** A line that opens a test call, with a modifier such as `.only` or `.skip` or none. */
const TEST_OPENING = /^\s*(?:test|it)(?:\.\w+)?\(/;

/**
 * A line that skips a test or a suite, leaves it to run alone or marks it as to do: by a modifier or
 * an option on the line that opens the call, or an option on a line of its own.
 */
const NARROWED_OPENING =
  /^\s*(?:(?:describe|suite|test|it)(?:\.(?:skip|only|todo)\(|\(.*[{,]\s*(?:skip|todo)\s*:)|\{?\s*(?:skip|todo)\s*:)/;

const countOf = (lines: readonly string[], opening: RegExp): number =>
  lines.filter((line) => opening.test(line)).length;

/** Whether `file`'s change adds more lines that skip or narrow a test or a suite than it removes. */
const narrowsMore = ({ added, removed }: DiffFile): boolean =>
  countOf(added, NARROWED_OPENING) > countOf(removed, NARROWED_OPENING);

/**
 * Whether `file`'s change adds more lines that open a test call than it removes, or more that skip
 * or narrow one: a kind's run names no test and passes on a skipped one, so this tells a test added
 * or switched off in an older file from one edited or renamed there.
 */
export const declaresMoreTests = (file: DiffFile): boolean =>
  countOf(file.added, TEST_OPENING) > countOf(file.removed, TEST_OPENING) || narrowsMore(file);

/**
 * Why a sent-back round's own change switches a test off, read from its lines: node's report gives
 * a skipped test no line, so the report cannot show it. Undefined when no file adds more such lines
 * than it removes.
 */
function switchedOffIn(diff: readonly DiffFile[]): string | undefined {
  const file = diff.find(narrowsMore);
  if (file === undefined) return undefined;
  const { newPath = '', added, addedAt = [] } = file;
  const line = addedAt[added.findIndex((text) => NARROWED_OPENING.test(text))];
  return `a test or a suite is switched off, skipped at ${cut(newPath)}:${line}, a line the step added, so it proves nothing`;
}

/** How many times `text` declares `name`, each quoting and each fitting template literal once. */
export const declarations = (text: string, name: string): number =>
  QUOTES.reduce((sum, quote) => sum + text.split(quote + name + quote).length - 1, 0) +
  nameLiterals(text).filter((literal) => {
    if (!literal.includes('${')) return false;
    const parts = literal.split('${').map(afterHole);
    // A literal of holes and marks alone would fit every name.
    return /[\p{L}\p{N}]/u.test(parts.join('')) && fitsHoles(name, parts);
  }).length;

/**
 * Whether `text` declares `name`: quotes it whole, or opens a test call with a template literal
 * whose holes fit it. A template literal elsewhere, such as an assertion's message, declares nothing.
 */
export const declares = (text: string, name: string): boolean => declarations(text, name) > 0;

/** The leaf tests `reports` place at no line, as node does for every passing test. */
export const unplacedTests = (reports: readonly MappedReport[]): ReportedTest[] =>
  reports.flatMap(({ tests }) =>
    tests.filter(({ leaf, location }) => leaf && location?.line === undefined),
  );

/** A file's text with its lines, split once for all the names asked of it. */
const splitOnce = (text: string) => ({ text, lines: text.split('\n') });

type SplitText = ReturnType<typeof splitOnce>;

/** How many times `files` declare `test` itself, among others of its name. */
const declaredUnder = (
  files: readonly SplitText[],
  test: NamedTest,
  stated: readonly (readonly string[])[],
): number => {
  const declaredBy = declarationOf(test.name);
  return files.reduce((sum, { lines }) => {
    const own = lines.filter((line, index) => declaredBy(line) && standsIn(lines, index, stated));
    return sum + own.length;
  }, 0);
};

/** A C# display name up to its arguments: a class before the method, captured by itself. */
const DISPLAY_NAME = /^(?:[\p{L}\p{N}_+]+\.)+([\p{L}\p{N}_]+)(?=\(|$)/u;

/**
 * The paths of the `unplaced` tests that `atStart`, the files as the round started, declare less
 * often than the run reports them, with what the round's renaming edits `gained`, and what they
 * and a merge midway `lost`, counted in. Tests of one name are counted together; when there are
 * more than declarations, the groups the files open (`opened` holds the lines that open them) say
 * which are new, else all are.
 */
const undeclaredTests = (
  unplaced: readonly ReportedTest[],
  atStart: readonly string[],
  { gained, lost, opened }: { gained: string; lost: string; opened: readonly string[] },
): string[] => {
  const started = atStart.map(splitOnce);
  const [added, dropped] = [splitOnce(gained), splitOnce(lost)];
  const quotedOf = (name: string): ((file: SplitText) => number) => {
    const inCode = codeDeclarationOf(name);
    return ({ text, lines }) => declarations(text, name) + lines.filter(inCode).length;
  };
  const openedOf = (name: string): ((file: SplitText) => number) => {
    const declaredBy = declarationOf(name);
    return ({ lines }) => lines.filter(declaredBy).length;
  };
  // A runner may report a name after its groups, which no file quotes.
  const whole = (name: string): boolean =>
    !name.includes(' > ') || [...started, added].some((file) => quotedOf(name)(file) > 0);
  // A C# runner may report a method after its class, with the arguments of a row: no file quotes
  // that either, the method's name is what the classes declare, and its rows share a declaration.
  const displayOf = (name: string): RegExpExecArray | null => {
    const display = DISPLAY_NAME.exec(name);
    // Only such a name is looked for, since a run reports every unplaced test.
    const quoted =
      display !== null && [...started, added].some(({ text }) => declarations(text, name) > 0);
    return quoted ? null : display;
  };
  const byName = Map.groupBy(
    unplaced,
    ({ name }) => displayOf(name)?.[1] ?? (whole(name) ? name : ownNameOf(name)),
  );
  return [...byName.values()].flatMap((tests) => {
    const [{ name }] = tests as [ReportedTest];
    const count = whole(name) ? quotedOf(name) : openedOf(name);
    // `atStart` holds the edited files already: what their edit adds, less what it drops, gives the
    // declarations as the files hold them after the round.
    const declared = started.reduce(
      (sum, file) => sum + count(file),
      count(added) - count(dropped),
    );
    const claims = new Set(
      tests.map((test, at) => {
        const method = displayOf(test.name)?.[0];
        return method === undefined ? at : testPath({ ...test, name: method });
      }),
    );
    if (claims.size <= declared) return [];
    const all = [...Map.groupBy(tests, testPath)];
    // Groups are read only when there is something to tell apart: namesakes, and a declaration.
    if (all.length === 1 || declared <= 0) return all.map(([path]) => path);
    const short = all.filter(([, namesakes]) => {
      const [test] = namesakes as [ReportedTest];
      return namesakes.length > declaredUnder(started, test, statedGroups(opened, test));
    });
    return (short.length > 0 ? short : all).map(([path]) => path);
  });
};

/**
 * The files whose change drops a line that opens a test call and opens no more: an edit of their
 * tests, a rename included.
 */
const editedTestFiles = (diff: readonly DiffFile[]): DiffFile[] =>
  diff.filter(
    ({ added, removed }) =>
      countOf(removed, TEST_OPENING) > 0 &&
      countOf(added, TEST_OPENING) <= countOf(removed, TEST_OPENING),
  );

/**
 * The opening lines of tests that `diff` moved, unchanged but for their indentation, from a file of
 * `editing` into a file that is none, by the path that gained them. A file gives away no more lines
 * than it has openings fewer, so one it renamed is no move and a new test may take the old name.
 */
function movedOpenings(
  diff: readonly DiffFile[],
  editing: readonly DiffFile[] = editedTestFiles(diff),
): ReadonlyMap<string | undefined, readonly string[]> {
  const openings = (lines: readonly string[]) =>
    lines.filter((line) => TEST_OPENING.test(line)).map((line) => line.trim());
  const sources = editing.map((file) => {
    const lines = openings(file.removed);
    return { file, lines, spare: lines.length - countOf(file.added, TEST_OPENING) };
  });
  const moved = new Map<string | undefined, string[]>();
  // An edited file's added lines are counted already, so it takes what moved into it first.
  for (const file of [...editing, ...diff.filter((each) => !editing.includes(each))]) {
    for (const line of openings(file.added)) {
      const source = sources.find(
        (each) => each.file !== file && each.spare > 0 && each.lines.includes(line),
      );
      if (source === undefined) continue;
      source.spare -= 1;
      source.lines.splice(source.lines.indexOf(line), 1);
      if (!editing.includes(file)) {
        moved.set(file.newPath, [...(moved.get(file.newPath) ?? []), line]);
      }
    }
  }
  return moved;
}

/**
 * The tests a Gauger round's `diff`, run as `reports`, added, each path (`testPath`) once. A file
 * whose change drops a line that opens a test call and opens no more is an edit of its tests, a
 * rename included: a test placed in it, or a name only its added lines declare, is an older test. So
 * is a test the round moved out of such a file (`movedOpenings`). A test in an added line whose name
 * a removed line of that file quotes is an older test whose declaration the round edited. A test
 * placed at no line is an older one when `atStart` declares it (`undeclaredTests`), with the round's
 * edits counted: the files the round changed and the test files of the step's change that the round
 * did not add, as they were at the round's start, and what a merge of the base midway added, less
 * `mergedAway`, the lines it removed from those files. A name built at run time by anything but a
 * template literal is never quoted, so it counts as added.
 */
export function testsAddedBy(
  reports: readonly MappedReport[],
  diff: readonly DiffFile[],
  root: string,
  foldCase: boolean,
  atStart: readonly string[],
  realRoot?: string,
  moduleOf?: (path: string) => string | undefined,
  mergedAway: readonly string[] = [],
): string[] {
  const editing = editedTestFiles(diff);
  const editedPaths = new Set(editing.map(({ newPath }) => newPath));
  const moved = movedOpenings(diff, editing);
  const gainedText = [...editing.flatMap(({ added }) => added), ...[...moved.values()].flat()].join(
    '\n',
  );
  const lostText = [...editing.flatMap(({ removed }) => removed), ...mergedAway].join('\n');
  const undeclared = undeclaredTests(unplacedTests(reports), atStart, {
    gained: gainedText,
    lost: lostText,
    opened: [...atStart.flatMap((text) => text.split('\n')), ...diff.flatMap(({ added }) => added)],
  });
  // The lines whose names a file held already: what it lost, and what moved into it.
  const heldBy = new Map(
    diff.flatMap(({ newPath, removed }) =>
      newPath === undefined
        ? []
        : [[newPath, [...removed, ...(moved.get(newPath) ?? [])]] as const],
    ),
  );
  const placed = testsInAddedLines(
    reports,
    addedLinesOf(diff),
    root,
    foldCase,
    realRoot,
    moduleOf,
  ).flatMap(({ name, path, test }) =>
    editedPaths.has(path) ||
    heldBy.get(path)?.some((line) => QUOTES.some((quote) => line.includes(quote + name + quote)))
      ? []
      : [testPath(test)],
  );
  return [...new Set([...undeclared, ...placed])];
}

/**
 * What a line that declares a test in code (`codeDeclarationOf`) holds: in any case, as CFML reads
 * `function`, since it only picks the lines to ask.
 */
const CODE_DECLARING = new RegExp(`\\bdef |\\b${CSHARP_RETURNS}\\b|\\bfunction\\s`, 'i');

/** Whether `line` may declare a test: a test call, or a declaration in code. */
const mayDeclare = (line: string): boolean => TEST_OPENING.test(line) || CODE_DECLARING.test(line);

/**
 * The tests of `added` that `reports` place at no line and no line `diff` adds declares: a test
 * file nothing changed may hold them.
 */
export const addedByNoLine = (
  reports: readonly MappedReport[],
  diff: readonly DiffFile[],
  added: readonly string[],
): ReportedTest[] => {
  const lines = diff.flatMap((file) => file.added).filter(mayDeclare);
  const paths = new Set(added);
  return unplacedTests(reports).filter(
    (test) => paths.has(testPath(test)) && !lines.some(declarationOf(test.name)),
  );
};

/** What `line` can declare a test by: what stands between two quotes of a kind, or a word. */
const keysIn = (line: string): string[] => [
  ...QUOTES.flatMap((quote) => line.split(quote).slice(1, -1)),
  ...line.split(/[^\p{L}\p{N}_]+/u),
];

/**
 * The paths of those of `tests` that a line of `texts` declares. A name `texts` merely quote is no
 * test of theirs. The lines are looked up by what they name: a run reports every test of the files
 * nothing changed, too many to ask each line about each name.
 */
export const declaredIn = (
  tests: readonly ReportedTest[],
  texts: readonly string[],
): ReadonlySet<string> => {
  const lines = texts.flatMap((text) => text.split('\n')).filter(mayDeclare);
  const named = Map.groupBy(
    lines.flatMap((line) => keysIn(line).map((key) => ({ key, line }))),
    ({ key }) => key,
  );
  // A template literal names no test as it is written, so each name is asked of its line.
  const holed = lines.filter((line) => line.includes('${'));
  const declared = tests.filter(({ name }) => {
    // A declaration holds the name, with or without its groups, or a method's part of it.
    const keys = [name, ownNameOf(name), defNameOf(name), methodNameOf(name)];
    const found = keys.flatMap((key) => named.get(key)?.map(({ line }) => line) ?? []);
    return [...found, ...holed].some(declarationOf(name));
  });
  return new Set(declared.map(testPath));
};

/** Why a skip in `reports` is the red proof's step's (`skipInAddedLines`): undefined when none is. */
export function skipsInAddedLines(
  reports: readonly MappedReport[],
  added: ReadonlyMap<string, ReadonlySet<number>>,
  root: string,
  foldCase: boolean,
  realRoot?: string,
  moduleOf?: (path: string) => string | undefined,
): string | undefined {
  const skip = skipInAddedLines(reports, added, root, foldCase, realRoot, moduleOf);
  return skip === undefined
    ? undefined
    : `test "${cut(skip.name)}" is skipped at ${cut(skip.path)}:${skip.line}, a line the step added, so it proves nothing`;
}
