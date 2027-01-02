// The terminal surface of the command layer: turns `foedrum <command> [args]` into a command from
// the registry, runs its handler and answers with the exit code and the output. main.ts gives it
// the real machine; unit tests give it fakes. The rules are docs/design/humans/commands.md's.

import { parseArgs } from 'node:util';
import type { AttemptRef } from '../engine/attempt-key.ts';
import { barkeeperClass } from '../engine/barkeeper.ts';
import type { EventStore, StoredEvent } from '../engine/event-store.ts';
import type { State } from '../engine/fold.ts';
import type { TargetTracker } from '../engine/intake.ts';
import type { ClaimHost } from '../engine/issue-claims.ts';
import type { Desk } from '../engine/issue-commands.ts';
import type { NipIssue } from '../engine/nipper.ts';
import type { PullRequestReads } from '../engine/pull-request-claims.ts';
import type { Recipes } from '../engine/recipes.ts';
import { answerForms } from '../engine/stuck-text.ts';
import { barkeeperTail } from '../engine/typed-by.ts';
import { findSecrets } from '../formats/secrets.ts';
import type { OrderIssue } from '../github/order-text.ts';
import type { ShowReads } from '../github/show.ts';
import type { TalkDesk } from '../github/talk-desk.ts';
import { messageOf } from '../platform/errors.ts';
import type { BreweryConfig } from '../schemas/brewery-config.ts';
import {
  AS_NAME,
  type BrewCommand,
  type HelperCommand,
  type InitCommand,
  type LauterCommand,
  type MashCommand,
  type OrderTarget,
  RepoCommit,
  type ResumeInput,
} from '../schemas/commands.ts';
import type { OpenFinding, Surface, Usage } from '../schemas/events.ts';
import type { z } from '../schemas/zod.ts';
import type { Standing } from './agent-standing.ts';
import type { BrewerSource } from './brewer-report.ts';
import { columns } from './columns.ts';
import { commands, type RegisteredCommand } from './commands.ts';
import type { DoctorFacts } from './doctor.ts';
import type { BranchReading } from './kept-branches.ts';
import type { LensSource } from './lens-report.ts';
import { printable } from './printable.ts';
import type { ReadLine, ResolvedCommits, RewindCommit } from './rewind-commits.ts';
import type { WaitMark } from './wait-mark.ts';

/** What `rank` reads of GitHub to know the intake's queue. */
export interface QueueReads {
  tracker: TargetTracker;
  /** The login gh uses: an issue assigned to it is the Brewery's own. */
  login: (signal?: AbortSignal) => Promise<string>;
}

/** What the commands need from the machine. */
export interface CliContext {
  /** The Brewery's root: the event store is `.foedrum/index.db` in it. */
  cwd: string;
  gatherDoctorFacts: () => Promise<DoctorFacts>;
  /** `notify --test`: an example message through this machine's notify command. */
  notifyTest?: () => Promise<CliResult>;
  /** Opens the event store at `path` for reading only, or `undefined` when there is none. */
  openStore: (path: string) => EventStore | undefined;
  /**
   * Opens the event store at `path` for a command that changes state, or `undefined` when there
   * is none: a command never creates one.
   */
  openWritableStore: (path: string) => EventStore | undefined;
  /** Loads the Brewery's recipes, which decide where a batch goes next. */
  recipes: () => Recipes;
  /**
   * The brewers in use and each recipe's steps, from the Brewery's files, for `foedrum brewers`;
   * throws doctor's line when the files do not load.
   */
  brewers: () => BrewerSource;
  /**
   * The lenses in use and each recipe's lens steps, from the Brewery's files, for `foedrum lenses`;
   * throws doctor's line when the files do not load.
   */
  lenses: () => LensSource;
  /**
   * Which agents are out over `events` and, with `waiting`, which a person must put right, for
   * `status` and `barkeeper --json`. A context without it says nothing of the agents.
   */
  standing?: (events: readonly StoredEvent[], waiting: boolean) => Promise<Standing>;
  /** Who issues the command: the name its events record. */
  user: () => string;
  /** Where the command comes from: the surface its events record. */
  surface: Surface;
  now: () => Date;
  /** The IANA time zone of the machine, which `pause --by` reads a local time in. */
  zone: () => string;
  /**
   * What git says of the task-tree branches the cleanup keeps (`Claims.unpushed`), for
   * `foedrum status`. Called only when there are any.
   */
  readKeptBranches: (
    state: State,
    unpushed: ReadonlyMap<string, string>,
  ) => Promise<ReadonlyMap<string, BranchReading>>;
  /**
   * The full sha of each commit a rewind names, resolved by git in that repository's clone; the
   * reason when one cannot be. Only `rewind` calls it.
   */
  resolveRewindCommits: (commits: readonly RewindCommit[]) => Promise<ResolvedCommits>;
  /**
   * The commits after `from` up to and including `to` on the first-parent line of `repo`, read with
   * git in its clone; the reason when git cannot tell. Only a `rewind` of the Barkeeper calls it;
   * a context without it takes no commit that is not where an attempt started.
   */
  firstParentLine?: ReadLine;
  /**
   * The commit the base branch of `repo` is at on the remote now, which a command that chooses a
   * recipe for an order of that repository records; undefined while no clone of it is there.
   */
  baseOf?: (repo: string) => Promise<string | undefined>;
  /**
   * Reads the repository's own files that the batch `batchId` works with, at the commit it
   * records, before a command decides for it or `status` reads its recipe's limit; a commit it
   * cannot read is marked so, and the recipes then give nothing for it: it answers why. A context
   * without it reads none.
   */
  pinFiles?: (state: State, batchId: string) => Promise<string | undefined>;
  /**
   * The names of the labels on an order's issue, read through gh's own login; it rejects when they
   * cannot be read. Only a command of the Barkeeper on a batch not yet routed calls it.
   */
  orderLabels?: (order: OrderIssue) => Promise<readonly string[]>;
  /**
   * What GitHub says of an issue with no batch, on the host `config` names, through gh's own login;
   * it rejects when any of it cannot be read. Only the Barkeeper's `recipe <issue> nip` calls it.
   */
  nipIssue?: (config: BreweryConfig & { brewery: string }, order: OrderIssue) => Promise<NipIssue>;
  /**
   * The issues of the repositories on the GitHub host `config` names, read and written through gh's
   * own login. Only `group`, `file`, `label` and `close` call it; a context without it reaches
   * none.
   */
  issueMarks?: (config: BreweryConfig) => Desk | Promise<Desk>;
  /**
   * The numbers among `fix` of the `open` findings of batch `batchId`'s findings stop that are
   * about a test file its Gauger committed, read with git in the clone and the repository's test
   * map. Only an `answer` of a findings stop calls it; a context without it marks none.
   */
  gaugerFixes?: (
    state: State,
    batchId: string,
    open: readonly OpenFinding[],
    fix: readonly number[],
  ) => Promise<number[]>;
  /**
   * The Brewery's `foedrum.jsonc`, checked against its schema; throws with one line when it is
   * missing or does not pass.
   */
  config: () => BreweryConfig;
  /**
   * Whether an attempt, other than a check step's, takes a check slot: a Brett step's mutant runs,
   * as the driver counts them. `foedrum status` counts the running checks with it.
   */
  takesCheckSlot?: (state: State) => (ref: AttemptRef) => boolean;
  /**
   * The `checkConcurrency` the running serve runs with now, `none` when it has no cap, and none
   * while no serve runs; `foedrum status` counts the slots under it and says when foedrum.jsonc
   * names another.
   */
  servedCheckConcurrency?: () => number | 'none' | undefined;
  /**
   * The `concurrency` the running serve records in its holder file, the count it runs with now;
   * none while no serve runs. `foedrum status` names it.
   */
  servedConcurrency?: () => number | undefined;
  /**
   * The Brewery's foedrum.jsonc as text: `read` it and `write` it back whole. Only `concurrency`
   * calls it; a context without it cannot write the file.
   */
  configFile?: { read: () => string; write: (text: string) => void };
  /** How many brewer test runs hold a check slot now; `foedrum status` counts them. */
  testRunsHeld?: () => number;
  /** The batch ids the state branch's archive holds, by folder name; none when absent. */
  archived?: () => ReadonlySet<string>;
  /** The claim refs on the GitHub host `config` names, through gh's own login. */
  claims: (config: BreweryConfig) => ClaimHost;
  /**
   * The reads of the intake's queue on the GitHub host `config` names, through gh's own login: the
   * open issues and the login.
   */
  queue: (config: BreweryConfig) => QueueReads;
  /**
   * The reads of a pull request on the GitHub host `config` names, through gh's own login. Only
   * `pr` calls it; a context without it cannot claim a pull request.
   */
  pullRequests?: (config: BreweryConfig) => PullRequestReads;
  /**
   * The reads of `foedrum show` on the GitHub host `config` names, through gh's own login; a
   * context without it reaches none.
   */
  showReads?: (config: BreweryConfig) => ShowReads;
  /** Runs the Cellar until Ctrl+C; its notices go straight to the terminal. */
  serve: () => Promise<CliResult>;
  /**
   * Brews one issue's batch until it stops, as `as` or the Claude Code session's owner, recording
   * who issued it and from where on an order it makes; its lines go straight to the terminal.
   * `foedrum mash` brews the same way to its question, and `foedrum lauter` brews its batch with
   * the lauter recorded first.
   */
  brew: (
    input: BrewCommand | MashCommand | LauterCommand,
    issued: { by: string; via: Surface },
  ) => Promise<CliResult>;
  /**
   * Draws a board of the live batches until Ctrl+C, for `foedrum status --watch`; it
   * draws straight on the terminal, and refuses where there is none.
   */
  watch: () => Promise<CliResult>;
  /**
   * Opens the Barkeeper's session in this terminal, or in a new window, for `foedrum barkeeper`;
   * a context without it opens none.
   */
  barkeeper?: (newWindow: boolean) => Promise<CliResult>;
  /**
   * Runs the helper of `foedrum helper`: its reply, and what its session took when that is known;
   * a context without it runs none.
   */
  helper?: (input: HelperCommand) => Promise<{ reply: CliResult; usage?: Usage }>;
  /**
   * Opens a discussion about `target` in this terminal, or in a new window, for
   * `foedrum discuss`; a context without it opens none.
   */
  discuss?: (target: OrderTarget, newWindow: boolean) => Promise<CliResult>;
  /**
   * The file that binds this command to a discussion's one ticket, set inside such a session: it
   * runs `foedrum talk` and nothing else.
   */
  talk?: string;
  /**
   * Tickets on the GitHub host `config` names, through gh's own login, for `talk` and `not-now`; a
   * context without it reaches none.
   */
  talkDesk?: (config: BreweryConfig) => TalkDesk;
  /**
   * Checks out `head`, the head of the pull request `url`, read-only in the Barkeeper's session this
   * command runs inside, and answers its folder. Absent outside such a session.
   */
  headCheckout?: (url: string, head: string) => Promise<string>;
  /**
   * Draws a moving mark on standard error for the length of a call, on a terminal only: a command
   * that reads or changes the Brewery's store runs its read and fold in one. A context without it
   * draws none.
   */
  mark?: WaitMark;
  /** The environment, for the Claude Code session that names a driver. */
  env: Readonly<Record<string, string | undefined>>;
  /** What the Barkeeper gave with `--reason`; `runCli` sets it, on its commands alone. */
  barkeeperReason?: string | undefined;
  /** The command follows `foedrum pick`, so it is recorded and not run; `runCli` sets it. */
  picking?: boolean;
  /**
   * Opens a finished attempt's session in its worktree, or takes a running batch over and
   * continues the session of its step, recording who issued it and from where; claude has the
   * terminal.
   */
  resume: (input: ResumeInput, issued: { by: string; via: Surface }) => Promise<CliResult>;
  /**
   * Applies the due effects of `batchId` for a command once its record is made; the
   * lines to say, none when they all went out. `waiting` names, for the command, the effects a line
   * says go up later.
   */
  applyEffects: (batchId: string, waiting: string) => Promise<string[]>;
  /**
   * Whether a driver, `foedrum serve` or a `foedrum brew <n>`, holds the Brewery's work root now;
   * `recipe`, `retry`, `skip` and `answer` say on their last line that nothing runs the batch when
   * none does. Given an `owner`, whether that driver does: `foedrum wind-down` asks for
   * serve's (`cellar`), which an interactive brew does not stand for.
   */
  driverRuns: (owner?: string) => boolean;
  /**
   * The line that says how far Foedrum's own code is behind main, from what serve last fetched or
   * recorded, never asking anyone; none when it is not behind or nothing says.
   */
  behind?: () => Promise<string | undefined>;
  /**
   * The lines that say when each schedule of foedrum.jsonc is next due, read from the Brewery's
   * issues, with `state` saying whether a batch an entry waits on has asked; `foedrum status` shows
   * them above the batches. Absent where the Brewery's issues cannot be reached.
   */
  schedules?: (state: State) => Promise<readonly string[]>;
  /**
   * The problems of the Brewery's own files, as serve's setup finds them but for gh's login, one
   * line each, none when they pass; `recipe` and `order` refuse with them before they record
   * anything.
   */
  setupProblems: () => Promise<string[]>;
  /**
   * Asks for and writes a Brewery's files, creating and cloning its repository outside a clone,
   * offers the intake labels, commits and pushes, then runs doctor; its questions and lines go
   * straight to the terminal, the answers its options give not asked.
   */
  init: (input: InitCommand) => Promise<CliResult>;
  /** The version of the Foedrum that runs, from its own package.json. */
  version: () => string;
}

export interface CliResult {
  /** 0 done, 1 the command failed, 2 the command line is wrong. */
  exitCode: number;
  stdout: string;
  stderr: string;
}

const HELP = new Set(['-h', '--help']);
// A text may start with a dash, as a list does, and parseArgs would read it as short options, one a
// character. So a word with a space in it is hidden from parseArgs, unless it is `--name=value`.
const DASHED_TEXT = /^-(?!-[^\s=]*=).*\s/s;
const HIDDEN = '\0';
const hidden = (word: string): string => (DASHED_TEXT.test(word) ? `${HIDDEN}${word}` : word);
const shown = (word: string): string => (word.startsWith(HIDDEN) ? word.slice(1) : word);
const VERSION = '--version';
const SEE_HELP = 'run foedrum --help for the commands';

/**
 * The copyright line, with the licence, and the source: after `--version`'s version
 * and at the end of `--help`.
 */
const NOTICE = [
  'Copyright (C) 2026 Edwin Bekaert. AGPL-3.0, no warranty.',
  'Source: https://github.com/EdwinBekaert/foedrum',
];

const usageError = (line: string): CliResult => ({ exitCode: 2, stdout: '', stderr: `${line}\n` });

/**
 * The surfaces `--via` may name: the terminal's own and the plugin's, which runs the terminal. It
 * changes only what the events record, never what a command may do.
 */
const VIA: readonly Surface[] = ['plugin', 'terminal'];

/**
 * `foedrum serve`, the Cellar: a program that runs until Ctrl+C, not a command of the
 * command layer that a comment or the plugin could issue, so it is not in the registry.
 */
const SERVE = { name: 'serve', summary: "Run the Cellar: brew the Brewery's batches until Ctrl+C" };

const usage = (): CliResult => {
  const serve = [SERVE.name, SERVE.summary];
  const optionsOf = ({ options = {}, repeated = [] }: RegisteredCommand): string[] =>
    Object.entries(options).map(
      ([option, value]) => `[--${option} <${value}>]${repeated.includes(option) ? '...' : ''}`,
    );
  const rows = commands.map((command) => {
    const { name, summary, positionals, optional = [], rest, after = [], synopsis } = command;
    const { flags = [], restOptional } = command;
    return [
      [
        name,
        ...positionals.map((positional) => `<${positional}>`),
        ...optional.map((positional) => `[<${positional}>]`),
        ...(rest === undefined || synopsis !== undefined
          ? []
          : [restOptional ? `[<${rest}>...]` : `<${rest}>...`]),
        ...after.map((positional) => `<${positional}>`),
        ...(synopsis === undefined
          ? [...optionsOf(command), ...flags.map((flag) => `[--${flag}]`)]
          : [synopsis]),
      ].join(' '),
      summary,
    ];
  });
  // A command whose options are too many for its row lists them below the table.
  const below = commands.flatMap((command) =>
    command.synopsis === undefined
      ? []
      : ['', `${command.name} takes:`, ...optionsOf(command).map((option) => `  ${option}`)],
  );
  // The forms of `answer` are the stop's, which the table's one row cannot show.
  const stops: [string, readonly string[]][] = [
    ['questions', [answerForms.questions(2)]],
    ['findings', answerForms.findings],
    ['proposals', answerForms.proposals],
    ['secret', answerForms.sanitize],
    ['verdict', answerForms.verdict],
  ];
  const answers = stops.flatMap(([stop, forms]) =>
    forms.map((form, at) => `  ${(at === 0 ? stop : '').padEnd(12)}foedrum answer <issue> ${form}`),
  );
  const lines = [
    'Usage: foedrum <command> [arguments]',
    '',
    'Commands:',
    ...columns([serve, ...rows]),
    ...below,
    '',
    'answer takes, by the stop the batch waits at:',
    ...answers,
    '',
    `Every command takes --via <${VIA.join('|')}> and --as <name> but serve: the surface its events record, and who typed it for the user.`,
    '',
    ...NOTICE,
  ];
  return { exitCode: 0, stdout: `${lines.join('\n')}\n`, stderr: '' };
};

// The first problem the schema found, named as on the command line: with the argument it is about,
// or without one when it is about the whole list.
const invalid = (
  prefix: string,
  input: Record<string, string | string[] | true>,
  error: z.ZodError,
): CliResult => {
  const [issue] = error.issues;
  const field = String(issue?.path[0]);
  const given = input[field];
  const value = Array.isArray(given) ? given[Number(issue?.path[1])] : given;
  const shown = value === undefined ? '' : ` ${JSON.stringify(value)}`;
  return usageError(`${prefix}: invalid <${field}>${shown}: ${issue?.message}`);
};

/** Runs `foedrum <argv>`: exit 2 with one line on stderr when the command line is wrong. */
export const runCli = async (argv: readonly string[], context: CliContext): Promise<CliResult> => {
  const { exitCode, stdout, stderr } = await runCommand(argv, context);
  return { exitCode, stdout: printable(stdout), stderr: printable(stderr) };
};

// The words that name a commit: a rewind's, after its issue and step and no option's value, the
// head a verdict is given on, and the change of a fix that is approved.
const commitWords = ([name, ...rest]: readonly string[]): ReadonlySet<string> => {
  if (name !== 'rewind' && name !== 'ready' && name !== 'fix') return new Set();
  const { positionals, values } = parseArgs({
    args: rest,
    options: {
      note: { type: 'string' },
      reason: { type: 'string' },
      head: { type: 'string' },
      approve: { type: 'string' },
    },
    allowPositionals: true,
    strict: false,
  });
  if (name === 'ready') return new Set([`${values.head}`, `--head=${values.head}`]);
  if (name === 'fix') return new Set([`${values.approve}`, `--approve=${values.approve}`]);
  return new Set(positionals.slice(2).filter((word) => RepoCommit.safeParse(word).success));
};

/**
 * Whether a word of the Barkeeper's command looks like a secret, which would reach the log. The
 * hash of a commit the command names is none.
 */
const holdsSecret = (argv: readonly string[]): boolean => {
  const commits = commitWords(argv);
  return argv.some(
    (word) => findSecrets(word, (sha) => commits.has(word) && word.endsWith(sha)).length > 0,
  );
};

const runCommand = async (argv: readonly string[], context: CliContext): Promise<CliResult> => {
  // Each read as the first word only, so one permission rule of the session matches every use.
  const once = argv[0] === 'once';
  const picking = argv[0] === 'pick';
  const words = once || picking ? argv.slice(1) : argv;
  // First of all, so no later message repeats the word.
  if (context.surface === 'barkeeper' && holdsSecret(words)) {
    const line = 'foedrum: a word of this command looks like a secret, so nothing was recorded\n';
    return { exitCode: 1, stdout: '', stderr: line };
  }
  // A discussion is bound to one ticket, and a command outside it is bound to none.
  if (context.talk !== undefined && argv[0] !== 'talk') {
    const line = 'foedrum: a discussion runs foedrum talk and no other command\n';
    return { exitCode: 1, stdout: '', stderr: line };
  }
  if (context.talk === undefined && words[0] === 'talk') {
    const line = 'foedrum talk: only a session of foedrum discuss runs it\n';
    return { exitCode: 1, stdout: '', stderr: line };
  }
  if (once && context.surface !== 'barkeeper') {
    const line = "foedrum once: only the Barkeeper's session types it, on the engineer's word\n";
    return { exitCode: 1, stdout: '', stderr: line };
  }
  if (picking && context.surface !== 'barkeeper') {
    const line = "foedrum pick: only the Barkeeper's session types it, to say what it would do\n";
    return { exitCode: 1, stdout: '', stderr: line };
  }
  if (once && words[0] === 'pick') {
    const line = "foedrum once: a pick is the Barkeeper's own, so type foedrum pick\n";
    return { exitCode: 1, stdout: '', stderr: line };
  }
  const [name, ...rest] = words;
  if (name === undefined) return usageError(`foedrum: no command given; ${SEE_HELP}`);
  if (HELP.has(name)) return usage();
  if (name === VERSION) {
    return { exitCode: 0, stdout: `${[context.version(), ...NOTICE].join('\n')}\n`, stderr: '' };
  }
  if (name.startsWith('-')) {
    return usageError(`foedrum: unknown option ${JSON.stringify(name)}; ${SEE_HELP}`);
  }
  const command = commands.find((candidate) => candidate.name === name);
  if (command === undefined && name !== SERVE.name) {
    return usageError(`foedrum: unknown command ${JSON.stringify(name)}; ${SEE_HELP}`);
  }
  const prefix = `foedrum ${name}`;
  // The options the command takes, each with a value or, a flag, without: a field of its input.
  const known = Object.keys(command?.options ?? {});
  const repeated = command?.repeated ?? [];
  const flags = command?.flags ?? [];
  const typesFor = command !== undefined && !known.includes('as');
  // The Barkeeper says why with each command that changes something.
  const saysWhy = context.surface === 'barkeeper' && barkeeperClass(name) === 'kind';
  // Not strict, so an unknown option is a token this can name instead of parseArgs' message.
  const { tokens } = parseArgs({
    args: rest.map(hidden),
    options: {
      help: { type: 'boolean', short: 'h' },
      ...(command === undefined ? {} : { via: { type: 'string' } as const }),
      ...(typesFor ? { as: { type: 'string' } as const } : {}),
      ...(saysWhy ? { reason: { type: 'string' } as const } : {}),
      ...Object.fromEntries(known.map((option) => [option, { type: 'string' } as const])),
      ...Object.fromEntries(flags.map((flag) => [flag, { type: 'boolean' } as const])),
    },
    allowPositionals: true,
    strict: false,
    tokens: true,
  });
  const options = tokens
    .filter((token) => token.kind === 'option')
    .map((option) => ({
      ...option,
      value: option.value === undefined ? undefined : shown(option.value),
    }));
  // Only as typed: an `h` among the characters of another word asks for nothing.
  if (options.some(({ name, index }) => name === 'help' && HELP.has(String(rest[index])))) {
    return usage();
  }
  // Before any argument is read further, so a refused command reads and writes nothing.
  if (context.surface === 'barkeeper') {
    // Either would record the command as someone else's.
    const posing = options.find((option) => option.name === 'via' || option.name === 'as');
    if (posing !== undefined) {
      return usageError(`${prefix}: the Barkeeper cannot pass --${posing.name}`);
    }
    // `talk` is the one command of a discussion, which the Barkeeper's table refuses.
    const classed = context.talk === undefined ? barkeeperClass(name) : 'memory';
    if (classed === undefined || classed === 'refused') {
      const line = `${prefix}: the Barkeeper cannot run ${name}: no right hands it over\n`;
      return { exitCode: 1, stdout: '', stderr: line };
    }
    // A ticket's command records nothing to compare a stop with, so a pick of it would run it.
    if (picking && (classed !== 'kind' || name === 'ticket' || name === 'milestone')) {
      const line = `foedrum pick: ${name} answers no stop, so it cannot be picked\n`;
      return { exitCode: 1, stdout: '', stderr: line };
    }
  }
  const optionValues: Record<string, string | string[] | true> = {};
  let surface: Surface = once ? 'once' : context.surface;
  let user = context.user;
  let barkeeperReason: string | undefined;
  for (const option of options) {
    if (saysWhy && option.name === 'reason') {
      if (option.value === undefined) return usageError(`${prefix}: --reason needs a value`);
      barkeeperReason = option.value;
      continue;
    }
    // Who typed the command for the user. brew, mash, lauter, takeover and ready declare an `as`
    // of their own, which this leaves as it is.
    if (typesFor && option.name === 'as') {
      const name = option.value;
      if (name === undefined) return usageError(`${prefix}: --as needs a value`);
      if (!AS_NAME.test(name)) {
        return usageError(
          `${prefix}: --as takes one word of letters, digits, -, _ and ., at most 40 characters, not ${JSON.stringify(name)}`,
        );
      }
      user = () => `${context.user()} as ${name}`;
      continue;
    }
    if (command !== undefined && option.name === 'via') {
      if (option.value === undefined) return usageError(`${prefix}: --via needs a value`);
      const via = VIA.find((candidate) => candidate === option.value);
      if (via === undefined) {
        return usageError(
          `${prefix}: --via takes ${VIA.join(' or ')}, not ${JSON.stringify(option.value)}`,
        );
      }
      surface = via;
      continue;
    }
    if (flags.includes(option.name)) {
      if (option.value !== undefined) {
        return usageError(`${prefix}: ${option.rawName} takes no value`);
      }
      optionValues[option.name] = true;
      continue;
    }
    if (!known.includes(option.name)) {
      return usageError(`${prefix}: unknown option "${option.rawName}"`);
    }
    if (option.value === undefined) return usageError(`${prefix}: ${option.rawName} needs a value`);
    if (repeated.includes(option.name)) {
      const values = optionValues[option.name];
      optionValues[option.name] = [...(Array.isArray(values) ? values : []), option.value];
    } else optionValues[option.name] = option.value;
  }
  const values = tokens.flatMap((token) =>
    token.kind === 'positional' ? [shown(token.value)] : [],
  );
  if (command === undefined) {
    const [extra] = values;
    if (extra !== undefined) return usageError(`${prefix}: unexpected argument "${extra}"`);
    return context.serve();
  }
  const { positionals: required, optional = [], rest: restField, after = [] } = command;
  // The optional ones that were given, in order.
  const given = optional.slice(0, Math.max(0, values.length - required.length));
  const positionals = [...required, ...given];
  const extra = values[required.length + optional.length];
  if (extra !== undefined && restField === undefined) {
    return usageError(`${prefix}: unexpected argument "${extra}"`);
  }
  // The last values given go to `after`'s fields; the list takes what is between.
  const listed = values.slice(positionals.length, values.length - after.length);
  // With fields after the list, which of the last values is which cannot be told when too few are
  // given, so it names the whole tail.
  const tail =
    after.length === 0
      ? `<${restField}>`
      : [`<${restField}>...`, ...after.map((field) => `<${field}>`)].join(' ');
  const missing =
    values.length < required.length
      ? `<${required[values.length]}>`
      : restField !== undefined && command.restOptional !== true && listed.length === 0
        ? tail
        : undefined;
  if (missing !== undefined) {
    const hint = command.missingHint?.(values, context) ?? '';
    return usageError(`${prefix}: missing ${missing}${hint}`);
  }
  const input: Record<string, string | string[] | true> = Object.fromEntries(
    positionals.map((field, i) => [field, values[i] ?? '']),
  );
  if (restField !== undefined) input[restField] = listed;
  after.forEach((field, i) => {
    input[field] = values[values.length - after.length + i] ?? '';
  });
  Object.assign(input, optionValues);
  try {
    const issued = {
      ...context,
      surface,
      user,
      barkeeperReason,
      // A pick ran nothing, so there is no effect to apply.
      ...(picking ? { picking, applyEffects: async () => [] } : {}),
    };
    const ran = await command.run({ command: name, ...input }, issued);
    if ('invalid' in ran) return invalid(prefix, input, ran.invalid);
    // What the command says of a change it made would be untrue of a pick.
    const result =
      picking && ran.exitCode === 0
        ? { ...ran, stdout: 'the pick is recorded, nothing ran\n' }
        : ran;
    // The reply to a change of the Barkeeper's ends by saying whose it was.
    const reads = name === 'ticket' && (input.action === 'read' || input.action === 'list');
    const changed = saysWhy && !reads && result.exitCode === 0;
    const by = changed ? barkeeperTail(user(), surface) : undefined;
    if (by === undefined || result.stdout.endsWith(`${by}\n`)) return result;
    return { ...result, stdout: `${result.stdout}${by.trimStart()}\n` };
  } catch (error) {
    // A store that cannot be read, for example: one line, escaped like every other output.
    const message = messageOf(error);
    return { exitCode: 1, stdout: '', stderr: `${prefix}: ${message}\n` };
  }
};
