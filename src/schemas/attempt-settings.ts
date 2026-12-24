// The settings file the brewer runner writes for each attempt and passes as `claude --settings`.
// claude drops a file that fails its own validation silently, deny rules
// included, so only the keys the runner uses exist here, strictly.

import { isRunnerSetName } from '../engine/brewer-env.ts';
import { isRunnerEnvName } from './brewer.ts';
import {
  BrewerAllowedTool,
  BrewerDeniedTool,
  consultedFor,
  mayStartGitSubcommand,
  parseRule,
} from './primitives.ts';
import { z } from './zod.ts';

/** The shells whose `git push` every attempt denies. */
const SHELL_TOOLS = ['Bash', 'PowerShell'] as const;

/** The git subcommands a committing brewer is granted that take `--pathspec-from-file`. */
const PATHSPEC_FILE_SUBCOMMANDS = ['add', 'rm', 'commit', 'restore'] as const;

/** The short options of `git commit` that take no value, so a cluster may put `-F` or `-t` after one. */
const COMMIT_FLAG_LETTERS = ['a', 'e', 'i', 'n', 'o', 'p', 'q', 's', 'v', 'z'] as const;

/**
 * The patterns, after the shell's `(`, that deny the options of `git commit` that read a file the
 * brewer names: `-F`/`--file` for the message and `-t`/`--template` for a template.
 * `--fi` is a prefix of `--fixup` too, so it is denied with the `=` or the space that follows it,
 * and so is `--fil`, which `--filter` in a message starts too; `--te` likewise, with `--tem` and
 * longer denied as they stand. `-F` and `-t` need the space before them, or they would match
 * `--trailer` and `X-Forwarded-For`, and a cluster (`-aF`, `-at`) is denied after each flag letter,
 * with the dash right before it: a star between them would run into the message and deny
 * `-m "Read the sourceFile once"`. A cluster of more flags is not denied.
 */
const COMMIT_MESSAGE_FILE_DENIES = [
  '*commit* -F*',
  ...COMMIT_FLAG_LETTERS.map((letter) => `*commit *-${letter}F*`),
  '*commit *--fi=*',
  '*commit *--fi *',
  '*commit *--fil=*',
  '*commit *--fil *',
  '*commit *--file*',
  '*commit* -t*',
  ...COMMIT_FLAG_LETTERS.map((letter) => `*commit* -${letter}t*`),
  '*commit *--te=*',
  '*commit *--te *',
  '*commit *--tem*',
];

/**
 * The deny rules every attempt has, given the rules it allows: in each shell where a rule may start
 * `git add`, `git rm`, `git commit` or `git restore` (in any spelling of the rule), its
 * `--pathspec-from-file`, which reads a file the brewer names, in any spelling git reads:
 * `--pathspec-f` is ambiguous with `--pathspec-file-nul`, so `--pathspec-fr` is its shortest. And in
 * each shell that may start `git commit`, its `--file` and `--template`. The deny starts with a
 * star, since claude matches it against the command as written and the allow rule's program word
 * may carry a folder or an extension (`/usr/bin/git`, `git.exe`).
 */
export const alwaysDenied = (allow: readonly string[]): string[] => {
  const tools = new Set(allow.map((rule) => parseRule(rule).tool));
  const startingTools = (subcommand: string) => {
    const starting = new Set(
      allow
        .filter((rule) => mayStartGitSubcommand(rule, subcommand))
        .map((rule) => parseRule(rule).tool),
    );
    return SHELL_TOOLS.filter((tool) => starting.has(tool));
  };
  const pathspecFileDenies = PATHSPEC_FILE_SUBCOMMANDS.flatMap((subcommand) =>
    startingTools(subcommand).map((tool) => `${tool}(*${subcommand} *--pathspec-f*)`),
  );
  const messageFileDenies = startingTools('commit').flatMap((tool) =>
    COMMIT_MESSAGE_FILE_DENIES.map((pattern) => `${tool}(${pattern})`),
  );
  return [
    'AskUserQuestion',
    ...SHELL_TOOLS.filter((tool) => tools.has(tool)).map((tool) => `${tool}(git push *)`),
    ...pathspecFileDenies,
    ...messageFileDenies,
  ];
};

/** A brewer's worktree, claude's working directory, as a path rule's pattern. */
const WORKTREE = './**';

/** The rule to write for a bare file-tool rule: its tool's rule scoped to the worktree. */
export const scopedRule = (rule: string): string => {
  const { tool, specifier } = parseRule(rule);
  const consulted = Object.hasOwn(consultedFor, tool) ? consultedFor[tool] : undefined;
  return consulted === undefined || specifier !== undefined ? rule : `${consulted}(${WORKTREE})`;
};

/** An attempt's allow rule: never a bare file tool, which allows it anywhere on disk. */
const ScopedAllowedTool = BrewerAllowedTool.superRefine((rule, ctx) => {
  const scoped = scopedRule(rule);
  if (scoped === rule) return;
  ctx.addIssue({
    code: 'custom',
    message: `A bare "${rule}" allows it anywhere on disk: write "${scoped}" for the worktree`,
  });
});

/**
 * The login an agent adds to an attempt's settings, as the Brewery wrote it. Its `env`
 * names no variable the runner forces or sets on a brewer or a push could carry, which claude would apply
 * over the brewer's minimal environment; the `ANTHROPIC_*` login variables pass, the model does not.
 */
export const AgentSettings = z.strictObject({
  apiKeyHelper: z.string().min(1).optional(),
  env: z
    .record(z.string(), z.string())
    .superRefine((env, context) => {
      for (const name of Object.keys(env)) {
        const login = /^anthropic_/i.test(name) && !/^anthropic_model$/i.test(name);
        if (login) continue;
        if (isRunnerSetName(name)) {
          context.addIssue({
            code: 'custom',
            path: [name],
            message: 'Reserved: the brewer runner sets this variable',
          });
        } else if (isRunnerEnvName(name)) {
          context.addIssue({
            code: 'custom',
            path: [name],
            message: 'Reserved: the brewer runner sets this variable, or it is a GitHub token',
          });
        }
      }
    })
    .optional(),
});
export type AgentSettings = z.infer<typeof AgentSettings>;

/** The `env` an agent's settings set; throws when they are not an agent's settings. */
export const agentEnv = (
  settings: Readonly<Record<string, unknown>> | undefined,
): Record<string, string> => AgentSettings.parse(settings ?? {}).env ?? {};

// An address with no user, password, path, query or fragment. Judged as written: a parser drops
// or rewrites parts of an address, and claude's environment holds the text as it is.
const ORIGIN_ONLY = /^https?:\/\/[^/\\?#@]+\/?$/i;

/**
 * The names of an agent's `env` that may put a login in claude's environment, which its commands
 * inherit. A name Foedrum does not know may hold a key, so only a default model and an address
 * that is only an origin are left out.
 */
export const loginNames = (settings: Readonly<Record<string, unknown>> | undefined): string[] =>
  Object.entries(agentEnv(settings)).flatMap(([name, value]) =>
    /^ANTHROPIC_DEFAULT_[A-Z0-9_]+_MODEL$/.test(name) ||
    (name === 'ANTHROPIC_BASE_URL' && ORIGIN_ONLY.test(value) && URL.canParse(value))
      ? []
      : [name],
  );

export const AttemptSettings = z
  .strictObject({
    ...AgentSettings.shape,
    permissions: z.strictObject({
      allow: z.array(ScopedAllowedTool),
      deny: z.array(BrewerDeniedTool),
      // Sandboxed commands lose the home directory and the other user roots. Needs Claude Code
      // v2.1.257.
      blockReadsOutsideWorkingDirectories: z.literal(true).optional(),
      // An interactive session's one folder beyond its worktree: the folder that holds its prompt,
      // an absolute path (a Windows one too, where there is no sandbox: a drive letter, or a
      // root with no drive, which is how `path.join('/root', …)` reads there).
      additionalDirectories: z
        .array(z.string().regex(/^(?:[\\/]|[A-Za-z]:[\\/])/, 'Must be an absolute path'))
        .refine((folders) => folders.length <= 1, 'At most one folder')
        .optional(),
    }),
    // Only where the isolation level relies on Claude Code's sandbox: it must run, or nothing does,
    // and the allow rules decide for sandboxed commands too. It names no login place: the sandbox
    // keeps the person's logins from a brewer's commands; it hides only the variables the agent's
    // `env` sets, which a sandboxed command would inherit, by name.
    sandbox: z
      .strictObject({
        enabled: z.literal(true),
        failIfUnavailable: z.literal(true),
        allowUnsandboxedCommands: z.literal(false),
        autoAllowBashIfSandboxed: z.literal(false),
        credentials: z
          .strictObject({
            files: z.tuple([]),
            envVars: z.array(z.strictObject({ name: z.string(), mode: z.literal('deny') })).min(1),
          })
          .optional(),
        // The toolchain's folders under the home, re-opened to reads under the block,
        // with the npm configuration files inside them denied.
        filesystem: z
          .strictObject({
            allowRead: z.array(z.string().startsWith('/')).min(1),
            denyRead: z.array(z.string().startsWith('/')),
          })
          .optional(),
      })
      .optional(),
    // A brewer's commits and pull requests carry no attribution, and its session no URL.
    // Not `attribution: false`: it needs Claude Code v2.1.281, and older ones skip the file.
    attribution: z
      .strictObject({
        commit: z.literal(''),
        pr: z.literal(''),
        sessionUrl: z.literal(false),
      })
      .optional(),
  })
  .refine(
    ({ permissions: { allow, deny } }) => alwaysDenied(allow).every((rule) => deny.includes(rule)),
    'Must deny AskUserQuestion, git push in every shell it allows, --pathspec-from-file of git add, rm, commit and restore, and --file and --template of git commit, in every shell that may start them',
  )
  .refine(
    ({ permissions, sandbox }) =>
      sandbox === undefined || permissions.blockReadsOutsideWorkingDirectories === true,
    'A sandbox must come with permissions.blockReadsOutsideWorkingDirectories',
  );
export type AttemptSettings = z.infer<typeof AttemptSettings>;
