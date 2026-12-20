// The test map, .foedrum/test-map.jsonc: per module of a target repository, where its code, its
// tests and its reports are; places only, never a command (docs/design/checks/test-map.md).

import { SensitivePath } from './brewery-config.ts';
import { KindName, RelativePath } from './primitives.ts';
import { z } from './zod.ts';

/** A path glob relative to the repository, with `/` between folders, as a sensitive path is. */
const Glob = SensitivePath;

/**
 * A report's file or folder pattern: `*` within a folder name, never `**` across folders, and no
 * other wildcard, so a reader matches it at once whatever a batch's map writes.
 */
const ReportPath = Glob.refine(
  (path) => path.length <= 256 && !path.includes('**') && !/[?[\]{}()+@!]/.test(path),
  'Must be a file or a folder pattern of at most 256 characters with "*" as its only wildcard, such as "svc/test/*/TestResults"',
);

/**
 * A manifest glob: one git's `glob` magic lists as the map's readers match it, so with
 * `*`, `**`, `?` and `[…]` only, never a brace or an extended glob, which git reads as text.
 */
const ManifestGlob = Glob.refine(
  (glob) => !/[{}()+@!]/.test(glob),
  'Must be a glob with "*", "**", "?" and "[...]" only, such as "**/*.csproj": git lists the manifests with its glob magic',
);

const Tests = z.union([
  z.strictObject({ paths: z.array(Glob).min(1).describe('Globs of the separate test files') }),
  z.strictObject({
    projects: z
      .array(z.strictObject({ path: ReportPath.describe('The test project folder') }))
      .min(1),
  }),
  z.strictObject({ inline: z.literal(true).describe('The tests live in the code files') }),
]);

/**
 * A kind of tests the module's `test` check does not run, such as integration tests, with the globs
 * of its test files and where its coverage is written: places only, its command is in
 * foedrum.jsonc.
 */
const TestKind = z.strictObject({
  kind: KindName,
  paths: z.array(Glob).min(1).describe('Globs of the test files of the kind'),
  coverage: z
    .strictObject({ format: z.enum(['lcov', 'cobertura']), path: ReportPath })
    .describe("Where the kind's run writes its coverage report"),
});
export type TestKind = z.infer<typeof TestKind>;

export const TestMapModule = z.strictObject({
  name: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]*$/, 'Must be a module name such as "web"'),
  code: z.array(Glob).min(1).describe("Globs of the module's code"),
  tests: Tests,
  testReport: z
    .strictObject({ format: z.enum(['tap', 'junit', 'trx']), path: ReportPath })
    .describe('Where the confirmed check line writes the test report: a file or a folder pattern'),
  coverage: z
    .union([
      z.strictObject({ format: z.enum(['lcov', 'cobertura']), path: ReportPath }),
      z.literal('none'),
    ])
    .describe('Where the coverage report is written, or "none" for a module with no coverage tool'),
  kinds: z
    .array(TestKind)
    .optional()
    .describe('Other kinds of tests of the module that the test check does not run'),
});
export type TestMapModule = z.infer<typeof TestMapModule>;

/** A page entry of the docs part: the doc files, and what they describe. */
const DocsPage = z.strictObject({
  paths: z.array(Glob).min(1).describe('Globs of the doc files'),
  describes: z.array(Glob).min(1).describe('Globs of what the doc files describe'),
});

const DocsPart = z.strictObject({
  decisions: RelativePath.exactOptional().describe('The folder of the decision records'),
  pages: z.array(DocsPage).describe('The README, the design pages and what each describes'),
});

/** Why a docs part is neither form: a plain union's error names no key below `docs`. */
const docsProblem = (input: unknown): string | undefined => {
  if (typeof input !== 'object' || input === null) return undefined;
  return DocsPart.safeParse(input)
    .error?.issues.map(({ path, message }) => `${z.core.toDotPath(['docs', ...path])}: ${message}`)
    .join('; ');
};

const Docs = z.union([z.literal('none'), DocsPart], {
  error: (issue) => docsProblem(issue.input),
});
export type Docs = z.infer<typeof Docs>;

export const TestMap = z.strictObject({
  $schema: z.string().optional().describe('The JSON Schema of this file, for editors'),
  derivedFrom: z
    .strictObject({
      globs: z.array(ManifestGlob).min(1).describe('The manifest globs the map was derived from'),
      paths: z
        .array(RelativePath)
        .describe('The paths the globs matched when it was, as git names them'),
    })
    .describe('What the map was derived from, so a change to the manifests makes it stale'),
  modules: z.array(TestMapModule).min(1),
  docs: Docs.exactOptional().describe(
    'Where the repository keeps its documentation, or "none" when it keeps none',
  ),
});
export type TestMap = z.infer<typeof TestMap>;
