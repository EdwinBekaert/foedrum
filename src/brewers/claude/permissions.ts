// claude's own permission rules, built from a brewer's rules in Foedrum's words, and the check of the
// settings file the runner passes as `claude --settings`, in claude's words. claude drops a file that
// fails its own validation silently, deny rules included, so only the keys the runner uses exist
// here, strictly. The rules are docs/design/recipes/how-a-brewer-runs.md's.

import { AgentSettings } from '../../schemas/attempt-settings.ts';
import {
  mayStartGitSubcommand,
  parseRule,
  type RuleWord,
  reachesAnyGitCommand,
  reachesGh,
  toolsOf,
} from '../../schemas/primitives.ts';
import { z } from '../../schemas/zod.ts';
import type { AgentPermissions, AgentRights } from '../agent.ts';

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
  const tools = toolsOf(allow);
  const startingTools = (subcommand: string) => {
    const starting = toolsOf(allow.filter((rule) => mayStartGitSubcommand(rule, subcommand)));
    return SHELL_TOOLS.filter((tool) => starting.includes(tool));
  };
  const pathspecFileDenies = PATHSPEC_FILE_SUBCOMMANDS.flatMap((subcommand) =>
    startingTools(subcommand).map((tool) => `${tool}(*${subcommand} *--pathspec-f*)`),
  );
  const messageFileDenies = startingTools('commit').flatMap((tool) =>
    COMMIT_MESSAGE_FILE_DENIES.map((pattern) => `${tool}(${pattern})`),
  );
  return [
    'AskUserQuestion',
    ...SHELL_TOOLS.filter((tool) => tools.includes(tool)).map((tool) => `${tool}(git push *)`),
    ...pathspecFileDenies,
    ...messageFileDenies,
  ];
};

// claude checks file permissions against Read(path) and Edit(path) rules only: Edit rules cover
// every tool that edits files, and Read rules, best-effort, Grep and Glob. It never consults a path
// rule for Write, MultiEdit, NotebookEdit or Glob.
const consultedFor: Readonly<Record<string, 'Read' | 'Edit'>> = {
  Read: 'Read',
  Grep: 'Read',
  Glob: 'Read',
  Edit: 'Edit',
  Write: 'Edit',
  MultiEdit: 'Edit',
  NotebookEdit: 'Edit',
};
const unconsultedPathTools = new Set(['Write', 'MultiEdit', 'NotebookEdit', 'Glob']);

/** A brewer's worktree, claude's working directory, as a path rule's pattern. */
const WORKTREE = './**';

/** The rule to write for a bare file-tool rule: its tool's rule scoped to the worktree. */
const scopedRule = (rule: string): string => {
  const { tool, specifier } = parseRule(rule);
  const consulted = Object.hasOwn(consultedFor, tool) ? consultedFor[tool] : undefined;
  return consulted === undefined || specifier !== undefined ? rule : `${consulted}(${WORKTREE})`;
};

/** claude's tool for each word of a rule. */
export const TOOL_OF: Readonly<Record<RuleWord, string>> = {
  read: 'Read',
  search: 'Grep',
  find: 'Glob',
  edit: 'Edit',
  write: 'Write',
  run: 'Bash',
  powershell: 'PowerShell',
  'web-search': 'WebSearch',
  'web-fetch': 'WebFetch',
  helpers: 'Task',
};

/** A rule in claude's words. A name with no word stays as written, for the check to judge. */
const inClaudeWords = (rule: string): string => {
  const { tool } = parseRule(rule);
  return Object.hasOwn(TOOL_OF, tool)
    ? `${TOOL_OF[tool as RuleWord]}${rule.slice(tool.length)}`
    : rule;
};

/**
 * claude's rules for an attempt with `rights`: each word as claude's tool, each bare file tool
 * scoped to the worktree, the rules every attempt denies, and the tools its session has, which are
 * those `rights` names.
 */
export const claudePermissions = ({ allow, deny }: AgentRights): AgentPermissions => {
  const allowed = allow.map(inClaudeWords);
  return {
    allow: [...new Set(allowed.map(scopedRule))],
    deny: [...new Set([...deny.map(inClaudeWords), ...alwaysDenied(allowed)])],
    tools: toolsOf(allowed),
  };
};

/** A rule of the settings file: a tool name, optionally with a specifier, on one line. */
const Rule = z
  .string()
  .regex(/^[A-Za-z][\w-]*(?:\([^\r\n]+\))?$/, 'Must be a tool name, optionally with "(specifier)"');

/** Why claude would never consult a path rule, naming the rule to write instead. */
const unconsultedPathRule = (rule: string, ctx: z.RefinementCtx): void => {
  const { tool, specifier } = parseRule(rule);
  if (specifier === undefined || !unconsultedPathTools.has(tool)) return;
  ctx.addIssue({
    code: 'custom',
    message: `Claude Code never consults a ${tool} path rule such as "${rule}": write "${consultedFor[tool]}(${specifier})"`,
  });
};

const DeniedRule = Rule.superRefine(unconsultedPathRule);

/**
 * An allow rule of the settings file. Never one that reaches git with no fixed subcommand: claude
 * matches a deny rule against the command as written, so `git -C . push` gets past
 * `Bash(git push *)`. Never a bare file tool, which allows it anywhere on disk.
 */
const AllowedRule = Rule.refine(
  (rule) => parseRule(rule).tool !== 'AskUserQuestion',
  'AskUserQuestion is always denied',
)
  .refine(
    (rule) => !reachesAnyGitCommand(rule),
    'Must not allow git with no fixed subcommand, such as "Bash(git *)": a push with options before it gets past every deny rule',
  )
  .refine(
    (rule) => !reachesGh(rule),
    'Must not allow gh, or a rule that may start it, such as "Bash(gh *)": only the engine talks to GitHub, with the maintainer\'s gh login',
  )
  .superRefine(unconsultedPathRule)
  .superRefine((rule, ctx) => {
    const scoped = scopedRule(rule);
    if (scoped === rule) return;
    ctx.addIssue({
      code: 'custom',
      message: `A bare "${rule}" allows it anywhere on disk: write "${scoped}" for the worktree`,
    });
  });

export const AttemptSettings = z
  .strictObject({
    ...AgentSettings.shape,
    permissions: z.strictObject({
      allow: z.array(AllowedRule),
      deny: z.array(DeniedRule),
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
    // Any other value, `hold` and `refuse` included, keeps a message from the session.
    crossSessionInbound: z.literal('accept').optional(),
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
