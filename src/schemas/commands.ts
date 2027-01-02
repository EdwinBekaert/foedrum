// The commands of the command layer: one schema each, the input its handler takes, whichever
// surface it came from. The registry says which are read-only; the others change state, and parse
// untrusted input into the engine's human commands (docs/design/humans/commands.md).

import { MOST_BLOCKERS, PullRequestUrl, Repo } from './events.ts';
import { PathSafeId, RepositoryAlias } from './ids.ts';
import { Effort } from './models.ts';
import { Duration } from './primitives.ts';
import { NonEmpty } from './step-outcome.ts';
import { CommitSha } from './store.ts';
import { z } from './zod.ts';

export const DoctorCommand = z.strictObject({ command: z.literal('doctor') });
export type DoctorCommand = z.infer<typeof DoctorCommand>;

export const NotifyCommand = z.strictObject({
  command: z.literal('notify'),
  test: z.boolean().optional(),
});
export type NotifyCommand = z.infer<typeof NotifyCommand>;

/**
 * `foedrum init`: a Brewery's files, and outside a clone its repository, from a few questions.
 * Each option is the answer to one question as it would be typed, the repeated ones keyed
 * `<repository or file>=<answer>`; init reads them as it reads a typed answer.
 */
export const InitCommand = z.strictObject({
  command: z.literal('init'),
  create: z.string().optional(),
  folder: z.string().optional(),
  brewery: z.string().optional(),
  existing: z.string().optional(),
  visibility: z.string().optional(),
  targets: z.string().optional(),
  alias: z.array(z.string()).optional(),
  'use-checks': z.array(z.string()).optional(),
  check: z.array(z.string()).optional(),
  change: z.array(z.string()).optional(),
  label: z.array(z.string()).optional(),
  push: z.string().optional(),
  shim: z.string().optional(),
  repoint: z.string().optional(),
  /** `--no-input`: refuse a question no option answers instead of asking it. */
  'no-input': z.literal(true).optional(),
});
export type InitCommand = z.infer<typeof InitCommand>;

/** An issue `foedrum order` names: of the target repository with `alias`, or of the Brewery. */
export interface OrderTarget {
  alias?: string;
  issue: number;
}

/** An order as a person wrote it: `<alias>#<n>` or `#<n>`. */
export const givenName = ({
  alias,
  issue,
}: {
  alias?: string | undefined;
  issue: number;
}): string => `${alias ?? ''}#${issue}`;

// `<alias>#<n>`, `#<n>` or `<n>`; `undefined` when it is none of them. `#` starts a comment in
// bash and PowerShell, so a Brewery issue may go without it.
export const splitIssue = (text: string): OrderTarget | undefined => {
  const parts = /^(?:([^#]*)#)?([1-9][0-9]*)$/.exec(text);
  const [, alias, digits = ''] = parts ?? [];
  const issue = Number(digits);
  if (parts === null || !Number.isSafeInteger(issue)) return undefined;
  if (alias === undefined || alias === '') return { issue };
  return RepositoryAlias.safeParse(alias).success ? { alias, issue } : undefined;
};

/** `<alias>#<n>`: an issue of the repository with that alias; `#<n>` or `<n>`: a Brewery issue. */
const IssueTarget = z
  .string()
  .refine(
    (text) => splitIssue(text) !== undefined,
    'Must be <alias>#<n> of a target repository, or #<n> of the Brewery',
  )
  .transform((text) => splitIssue(text) as OrderTarget);

export const StatusCommand = z.strictObject({
  command: z.literal('status'),
  /** An order as `order` takes it: its batches and its sub-orders', and their tokens. */
  order: IssueTarget.optional(),
  /** `--watch`: draw a board of the live batches until Ctrl+C. */
  watch: z.literal(true).optional(),
  /** `--all`: every batch, the finished ones too; the board lists only the open ones without it. */
  all: z.literal(true).optional(),
});
export type StatusCommand = z.infer<typeof StatusCommand>;

export const ShowCommand = z.strictObject({
  command: z.literal('show'),
  /** An issue or pull request as `order` takes it; without one, the pull requests that wait. */
  number: IssueTarget.optional(),
  /** `--diff`: the pull request's diff too. */
  diff: z.literal(true).optional(),
});
export type ShowCommand = z.infer<typeof ShowCommand>;

export const StuckCommand = z.strictObject({
  command: z.literal('stuck'),
  /** `--history`: every past stop by kind, where only the number of kinds shows without it. */
  history: z.literal(true).optional(),
});
export type StuckCommand = z.infer<typeof StuckCommand>;

/** A day of the engineer's calendar. */
const Day = z.iso.date('Must be a day as YYYY-MM-DD');

/** `foedrum brewers`: each brewer's attempts, outcomes, Stuck batches and tokens. */
export const BrewersCommand = z
  .strictObject({
    command: z.literal('brewers'),
    /** `--since` and `--until`: only the attempts that started on these days or between them. */
    since: Day.optional(),
    until: Day.optional(),
  })
  .refine(({ since, until }) => since === undefined || until === undefined || since <= until, {
    path: ['since'],
    error: ({ input }) => {
      const { since, until } = input as { since: string; until: string };
      return `${since} is after --until ${until}, so the period holds no day`;
    },
  });
export type BrewersCommand = z.infer<typeof BrewersCommand>;

export const LensesCommand = z.strictObject({ command: z.literal('lenses') });
export type LensesCommand = z.infer<typeof LensesCommand>;

/**
 * An issue as `order` takes it, which every command on a batch takes for the issue's latest. A
 * batch id is read too, so that the command refuses it with the number to use: a batch id has a
 * hyphen and no `#`, so `#<n>`, `<n>` and `<alias>#<n>` are never one.
 */
const asIssue = (text: string): boolean => /^[0-9]*$|#/.test(text);
export const BatchOrIssue = z
  .string()
  .refine(
    (text) => (asIssue(text) ? splitIssue(text) !== undefined : PathSafeId.safeParse(text).success),
    'Must be <alias>#<n> of a target repository, or #<n> of the Brewery',
  )
  .transform((text): string | OrderTarget =>
    asIssue(text) ? (splitIssue(text) as OrderTarget) : text,
  );
export type BatchOrIssue = z.output<typeof BatchOrIssue>;

/** `foedrum handover <issue>`: what a batch's brewers handed over. */
export const HandoverCommand = z.strictObject({
  command: z.literal('handover'),
  issue: BatchOrIssue,
});
export type HandoverCommand = z.infer<typeof HandoverCommand>;

export const DecisionsCommand = z.strictObject({ command: z.literal('decisions') });
export type DecisionsCommand = z.infer<typeof DecisionsCommand>;

export const PicksCommand = z.strictObject({ command: z.literal('picks') });
export type PicksCommand = z.infer<typeof PicksCommand>;

/** `foedrum note`: a note of the Barkeeper to keep, or without a text the newest it kept. */
export const NoteCommand = z.strictObject({
  command: z.literal('note'),
  text: NonEmpty.optional(),
});
export type NoteCommand = z.infer<typeof NoteCommand>;

/**
 * `foedrum todo [add <text> | done <number>]`: the hand steps that wait on the engineer. The handler
 * checks the text, so a refusal never repeats a secret.
 */
export const TodoCommand = z.strictObject({
  command: z.literal('todo'),
  action: z.enum(['add', 'done']).optional(),
  value: z.string().optional(),
  issue: IssueTarget.optional(),
});
export type TodoCommand = z.infer<typeof TodoCommand>;

/** `foedrum helper <question>`: a session of its own that reads and answers it. */
export const HelperCommand = z.strictObject({
  command: z.literal('helper'),
  question: NonEmpty,
  in: z.array(NonEmpty).optional(),
  with: z.array(NonEmpty).optional(),
});
export type HelperCommand = z.infer<typeof HelperCommand>;

export const DiscussCommand = z.strictObject({
  command: z.literal('discuss'),
  issue: IssueTarget,
  'new-window': z.literal(true).optional(),
});
export type DiscussCommand = z.infer<typeof DiscussCommand>;

export const NotNowCommand = z.strictObject({
  command: z.literal('not-now'),
  issue: IssueTarget.optional(),
});
export type NotNowCommand = z.infer<typeof NotNowCommand>;

/** `foedrum talk <action> [<text>]`: no action takes a ticket, which the discussion is bound to. */
export const TalkCommand = z.discriminatedUnion('action', [
  z.strictObject({ command: z.literal('talk'), action: z.literal('read') }),
  z.strictObject({ command: z.literal('talk'), action: z.literal('comment'), text: NonEmpty }),
  z.strictObject({
    command: z.literal('talk'),
    action: z.literal('rewrite'),
    text: NonEmpty,
    title: NonEmpty.optional(),
  }),
  z.strictObject({ command: z.literal('talk'), action: z.literal('done') }),
]);
export type TalkCommand = z.infer<typeof TalkCommand>;

/** A whole number from 1, as it is typed; `says` what is wrong with anything else. */
const wholeNumber = (says: string) =>
  z
    .string()
    .regex(/^[1-9]\d{0,8}$/, says)
    .transform(Number);

/** A part of a long ticket, or the lines a change is said to take. */
const Whole = wholeNumber('Must be a whole number from 1');

/** The title of an issue or the name of a milestone, as long as GitHub takes one. */
const GitHubTitle = NonEmpty.max(256);

/** `foedrum ticket <action>`: any ticket of the Brewery's repositories. */
export const TicketCommand = z.discriminatedUnion('action', [
  z.strictObject({
    command: z.literal('ticket'),
    action: z.literal('read'),
    issue: IssueTarget,
    part: Whole.optional(),
  }),
  z.strictObject({
    command: z.literal('ticket'),
    action: z.literal('list'),
    milestone: GitHubTitle,
    part: Whole.optional(),
  }),
  z.strictObject({
    command: z.literal('ticket'),
    action: z.literal('rewrite'),
    issue: IssueTarget,
    value: NonEmpty,
    title: NonEmpty.optional(),
  }),
  z.strictObject({
    command: z.literal('ticket'),
    action: z.literal('size'),
    issue: IssueTarget,
    value: Whole,
  }),
  z.strictObject({
    command: z.literal('ticket'),
    action: z.literal('milestone'),
    issue: IssueTarget,
    value: GitHubTitle,
  }),
]);
export type TicketCommand = z.infer<typeof TicketCommand>;

/** `foedrum milestone close <name>`. */
export const MilestoneCommand = z.strictObject({
  command: z.literal('milestone'),
  action: z.literal('close'),
  name: GitHubTitle,
});
export type MilestoneCommand = z.infer<typeof MilestoneCommand>;

export const ReplayCommand = z.strictObject({ command: z.literal('replay'), issue: BatchOrIssue });
export type ReplayCommand = z.infer<typeof ReplayCommand>;

/** `foedrum resume <issue> [<step>[#<n>]]`; resume reads the step and its attempt. */
export const ResumeCommand = z.strictObject({
  command: z.literal('resume'),
  issue: BatchOrIssue,
  step: NonEmpty.optional(),
});
export type ResumeCommand = z.infer<typeof ResumeCommand>;

/** What resume opens: `foedrum resume`'s command once its issue is a batch id. */
export interface ResumeInput {
  batch: string;
  step?: string | undefined;
}

export const RetryCommand = z.strictObject({ command: z.literal('retry'), issue: BatchOrIssue });
export type RetryCommand = z.infer<typeof RetryCommand>;

export const SkipCommand = z.strictObject({ command: z.literal('skip'), issue: BatchOrIssue });
export type SkipCommand = z.infer<typeof SkipCommand>;

/** `foedrum approve <issue>`: sign off the plan a batch Stuck for its review waits with. */
export const ApproveCommand = z.strictObject({
  command: z.literal('approve'),
  issue: BatchOrIssue,
  /** `--blocked-by <issue>`, once for each issue the plan's sub-orders wait for. */
  'blocked-by': z.array(IssueTarget).max(MOST_BLOCKERS).optional(),
});
export type ApproveCommand = z.infer<typeof ApproveCommand>;

/** `#<n>` or `<n>`: a Brewery issue, never a target repository's. */
const BreweryIssue = z
  .string()
  .refine(
    (text) => splitIssue(text) !== undefined && splitIssue(text)?.alias === undefined,
    'Must be #<n> or <n> of the Brewery',
  )
  .transform((text) => (splitIssue(text) as OrderTarget).issue);

/**
 * `foedrum merged <issue>... <pull-request>`: the sub-orders whose work merged in a pull request
 * none of their batches opened.
 */
export const MergedCommand = z.strictObject({
  command: z.literal('merged'),
  issue: z.array(BreweryIssue).min(1),
  'pull-request': PullRequestUrl,
});
export type MergedCommand = z.infer<typeof MergedCommand>;

/** `foedrum drop <issue>... <reason>`: the sub-orders a person decided are not built. */
export const DropCommand = z.strictObject({
  command: z.literal('drop'),
  issue: z.array(BreweryIssue).min(1),
  reason: NonEmpty,
});
export type DropCommand = z.infer<typeof DropCommand>;

export const CancelCommand = z.strictObject({ command: z.literal('cancel'), issue: BatchOrIssue });
export type CancelCommand = z.infer<typeof CancelCommand>;

/**
 * One answer per question the batch asked, in the order it asked them; or `allow` and the words of
 * its reason, which the answer to a refused push checks itself; or `fix` and `ignore` with the
 * numbers of the open findings of a findings stop, which the engine checks.
 * `note`: what the person adds to any of these answers.
 */
export const AnswerCommand = z.strictObject({
  command: z.literal('answer'),
  issue: BatchOrIssue,
  answers: z
    .array(z.string())
    .min(1)
    .superRefine((answers, context) => {
      answers.forEach((answer, at) => {
        if ((at === 0 || answers[0] !== 'allow') && !NonEmpty.safeParse(answer).success) {
          context.addIssue({ code: 'custom', path: [at], message: 'Must not be empty' });
        }
      });
    }),
  note: NonEmpty.optional(),
});
export type AnswerCommand = z.infer<typeof AnswerCommand>;

// A commit as typed: 7 to 40 lowercase hex characters, resolved to its full sha in the repository's
// clone before the rewind is recorded, since events keep the full sha only.
const TYPED_COMMIT = /^[0-9a-f]{7,40}$/;

// `owner/name=<commit>` split at its last `=`; `undefined` when either part is not one.
const splitRepoCommit = (text: string): [string, string] | undefined => {
  const at = text.lastIndexOf('=');
  const repo = Repo.safeParse(text.slice(0, at));
  const commit = text.slice(at + 1);
  return at > 0 && repo.success && TYPED_COMMIT.test(commit) ? [repo.data, commit] : undefined;
};

/** `owner/name=<commit>`: the commit a rewind resets a repository to. */
export const RepoCommit = z
  .string()
  .refine(
    (text) => splitRepoCommit(text) !== undefined,
    'Must be owner/name=<commit of at least 7 hex characters>',
  )
  .transform((text) => splitRepoCommit(text) as [string, string]);

export const RewindCommand = z.strictObject({
  command: z.literal('rewind'),
  issue: BatchOrIssue,
  step: PathSafeId,
  commits: z
    .array(RepoCommit)
    .min(1)
    .refine(
      (commits) => new Set(commits.map(([repo]) => repo.toLowerCase())).size === commits.length,
      {
        message: 'Must name each repository once',
        // A commit that did not parse stays the text typed, which names no repository.
        when: ({ issues }) => issues.length === 0,
      },
    ),
  // What the person wants from the step, for its next attempt.
  note: NonEmpty.optional(),
});
export type RewindCommand = z.infer<typeof RewindCommand>;

export const OrderCommand = z.strictObject({ command: z.literal('order'), issue: IssueTarget });
export type OrderCommand = z.infer<typeof OrderCommand>;

/**
 * `foedrum pr <alias>#<n> [--head <sha>]`: claim an open pull request, only at `head` when given.
 * A full sha only: a short one could be made to match a head pushed after the person looked.
 */
export const PrCommand = z.strictObject({
  command: z.literal('pr'),
  'pull-request': IssueTarget,
  head: z
    .string()
    .transform((sha) => sha.toLowerCase())
    .pipe(CommitSha)
    .optional(),
});
export type PrCommand = z.infer<typeof PrCommand>;

export const RecipeCommand = z.strictObject({
  command: z.literal('recipe'),
  target: BatchOrIssue,
  recipe: PathSafeId,
  reason: NonEmpty,
});
export type RecipeCommand = z.infer<typeof RecipeCommand>;

/** `first`, or a place of the intake's queue counted from 1. */
const RankPlaceArgument = z.union([
  z.literal('first'),
  z
    .string()
    .regex(/^[1-9][0-9]{0,5}$/, 'Must be first, or a place in the queue counted from 1')
    .transform(Number),
]);

/**
 * `foedrum rank <order> [<n> | first] [--why <reason>]`: an order as `pause` takes it, and where
 * to put it in the intake's queue; with no place, it prints the order's.
 */
export const RankCommand = z
  .strictObject({
    command: z.literal('rank'),
    order: IssueTarget,
    place: RankPlaceArgument.optional(),
    why: NonEmpty.optional(),
  })
  .refine(({ place, why }) => why === undefined || place !== undefined, {
    message: 'Give --why with a place: <n> or first',
    path: ['why'],
  });
export type RankCommand = z.infer<typeof RankCommand>;

/**
 * `foedrum takeover <issue> [--as <name>]`: the batch, and the driver it hands it to, the
 * Cellar's included.
 */
export const TakeoverCommand = z.strictObject({
  command: z.literal('takeover'),
  issue: BatchOrIssue,
  as: PathSafeId.optional(),
});
export type TakeoverCommand = z.infer<typeof TakeoverCommand>;

/** The Cellar's driver owner, which no other driver may take. */
export const CELLAR_OWNER = 'cellar';

/** A driver's name for `--as`: one path segment that is not the Cellar's. */
const DriverName = PathSafeId.refine(
  (name) => name !== CELLAR_OWNER,
  "Must not be cellar, the Cellar's own",
);

/**
 * `foedrum brew <issue> [--as <name>]`: the issue as `order` takes it, and the name of its driver,
 * one path segment that is not the Cellar's.
 */
export const BrewCommand = z.strictObject({
  command: z.literal('brew'),
  issue: IssueTarget,
  as: DriverName.optional(),
  /** `--take`: take the batch over from the driver that holds it. */
  take: z.literal(true).optional(),
  /** `--new-window`: run `foedrum brew <issue> --take` in a new terminal window. */
  'new-window': z.literal(true).optional(),
});
export type BrewCommand = z.infer<typeof BrewCommand>;

/**
 * `foedrum mash <issue> [--as <name>] [--take]`: a Brewery issue, a claimed issue's
 * order included, routed to the recipe defaultRecipe names and brewed as `brew` does until its
 * question.
 */
export const MashCommand = z.strictObject({
  command: z.literal('mash'),
  issue: IssueTarget.refine(
    ({ alias }) => alias === undefined,
    'Must be #<n> of the Brewery: a claimed issue is mashed by its Brewery issue',
  ),
  as: DriverName.optional(),
  take: z.literal(true).optional(),
  /** `--override`: ask the Innkeeper again for an issue whose batch has a recipe. */
  override: z.literal(true).optional(),
});
export type MashCommand = z.infer<typeof MashCommand>;

/**
 * `foedrum lauter <issue> [--as <name>]`: the plan the batch waits with, corrected in a session
 * that brew's driver opens.
 */
export const LauterCommand = z.strictObject({
  command: z.literal('lauter'),
  issue: BatchOrIssue,
  as: DriverName.optional(),
});
export type LauterCommand = z.infer<typeof LauterCommand>;

/** A local time `HH:MM` on a 24-hour clock, such as `17:30`. */
export const LocalTime = z.string().regex(/^([01][0-9]|2[0-3]):([0-5][0-9])$/);

/** What `pause --by` takes, as its refusal says it. */
export const STOP_TIME_HELP =
  'Must be a local time HH:MM, such as 17:30, or a duration, such as 20m';

/** `--by`: a local time today (tomorrow once past), or a duration from now. */
export const StopTime = z
  .string()
  .refine(
    (text) => LocalTime.safeParse(text).success || Duration.safeParse(text).success,
    STOP_TIME_HELP,
  );

const oneOrAll = ({ order, all }: { order?: OrderTarget | undefined; all?: true | undefined }) =>
  (order === undefined) !== (all === undefined);
const ONE_OR_ALL = 'Name one order (<alias>#<n> or #<n>), or --all, and not both';

/**
 * `foedrum pause [<order> | --all] [--by <time>] [--why <reason>]`: an order as `order` takes an
 * issue, or the whole Brewery and its intake.
 */
export const PauseCommand = z
  .strictObject({
    command: z.literal('pause'),
    order: IssueTarget.optional(),
    all: z.literal(true).optional(),
    by: StopTime.optional(),
    why: NonEmpty.optional(),
  })
  .refine(oneOrAll, { message: ONE_OR_ALL, path: ['order'] });
export type PauseCommand = z.infer<typeof PauseCommand>;

/** `foedrum continue [<order> | --all]`: lifts an order's pause, or every one. */
export const ContinueCommand = z
  .strictObject({
    command: z.literal('continue'),
    order: IssueTarget.optional(),
    all: z.literal(true).optional(),
  })
  .refine(oneOrAll, { message: ONE_OR_ALL, path: ['order'] });
export type ContinueCommand = z.infer<typeof ContinueCommand>;

/**
 * `foedrum grant [<kind>...]`: hands the Barkeeper the right of each kind, or without one lists
 * every kind. A name that is no kind is the handler's to refuse, with why.
 */
export const GrantCommand = z.strictObject({
  command: z.literal('grant'),
  kind: z.array(z.string()),
});
export type GrantCommand = z.infer<typeof GrantCommand>;

/** `foedrum revoke <kind>...`: takes the right of each kind back from the Barkeeper. */
export const RevokeCommand = z.strictObject({
  command: z.literal('revoke'),
  kind: z.array(z.string()),
});
export type RevokeCommand = z.infer<typeof RevokeCommand>;

/** `foedrum group <title> <issues>...`: one ticket from several issues of one repository. */
export const GroupCommand = z.strictObject({
  command: z.literal('group'),
  title: GitHubTitle,
  issues: z.array(IssueTarget),
});
export type GroupCommand = z.infer<typeof GroupCommand>;

/** A pull request as `ready`, `review` and `file --missed-in` take it: `<alias>#<n>` or its URL. */
const NamedPullRequest = z
  .string()
  .refine(
    (text) => splitIssue(text) !== undefined || PullRequestUrl.safeParse(text).success,
    'Must be <alias>#<n> or the URL of a pull request',
  );

/**
 * `foedrum file <title> <body> [--repo <alias>] [--missed-in <pull-request>]`: an issue of that
 * repository, else the Brewery.
 */
export const FileCommand = z.strictObject({
  command: z.literal('file'),
  title: GitHubTitle,
  body: NonEmpty,
  repo: RepositoryAlias.optional(),
  'missed-in': NamedPullRequest.optional(),
});
export type FileCommand = z.infer<typeof FileCommand>;

/** `foedrum label <issue> <labels>...`: adds the labels to the issue. */
export const LabelCommand = z.strictObject({
  command: z.literal('label'),
  issue: IssueTarget,
  // As long as GitHub takes a label's name.
  labels: z.array(NonEmpty.max(50)),
});
export type LabelCommand = z.infer<typeof LabelCommand>;

/** `foedrum close <issue>`: closes the issue. */
export const CloseCommand = z.strictObject({ command: z.literal('close'), issue: IssueTarget });
export type CloseCommand = z.infer<typeof CloseCommand>;

/** A problem of a review, by the number `foedrum review --show` gives it. */
const ProblemNumber = wholeNumber('Give each problem by its number');

/**
 * `foedrum send-back <pull-request> <note>`: sends a pull request the Brewery opened, `<alias>#<n>`,
 * back to its brewers with the note.
 */
export const SendBackCommand = z
  .strictObject({
    command: z.literal('send-back'),
    'pull-request': IssueTarget,
    note: NonEmpty,
    // `--points` takes the number after it; the words after that are the rest of its list.
    points: z.array(ProblemNumber).optional(),
    numbers: z.array(ProblemNumber),
  })
  .refine(
    ({ points, numbers }) => points !== undefined || numbers.length === 0,
    'Give the numbers of problems after --points',
  )
  // With the note forgotten, a number of the list would be read as it.
  .refine(
    ({ points, note }) => points === undefined || !/^\d+$/.test(note),
    'The note is only a number: give the note before --points',
  );
export type SendBackCommand = z.infer<typeof SendBackCommand>;

/**
 * `foedrum fix <pull-request> <brewer> <what>` orders a small fix; `--approve <commit>` or
 * `--refuse <why>` answers its change, and `--show` prints it.
 */
export const FixCommand = z
  .strictObject({
    command: z.literal('fix'),
    'pull-request': NamedPullRequest,
    brewer: z.string().optional(),
    what: z.string().optional(),
    approve: CommitSha.optional(),
    refuse: z.string().optional(),
    show: z.literal(true).optional(),
  })
  .refine(({ brewer, what, approve, refuse, show }) => {
    const ordered = brewer !== undefined || what !== undefined;
    const asked = [ordered, approve !== undefined, refuse !== undefined, show === true];
    return (brewer === undefined) === (what === undefined) && asked.filter(Boolean).length === 1;
  }, 'Give <brewer> <what>, --approve <commit>, --refuse <why> or --show, one of them');
export type FixCommand = z.infer<typeof FixCommand>;

/**
 * The name `--as` may give: one word, so the `by` it extends, or the verdict's message it heads,
 * stays one line.
 */
export const AS_NAME = /^[A-Za-z0-9._-]{1,40}$/;

/**
 * `foedrum ready <pull-request> --head <sha> --reviewed <what> [--left-out <what and why>]
 * [--as <name>]`: the verdict that the head of a pull request is ready to merge.
 */
export const ReadyCommand = z.strictObject({
  command: z.literal('ready'),
  'pull-request': NamedPullRequest,
  head: z.string({ error: 'Give --head <sha>, the head you reviewed' }),
  reviewed: z.string({ error: 'Give --reviewed <what> you reviewed' }),
  'left-out': z.string().optional(),
  // It heads the message on the pull request, so it can name no one and act on nothing.
  as: z.string().regex(AS_NAME, '--as takes one word of letters, digits, -, _ and .').optional(),
});
export type ReadyCommand = z.infer<typeof ReadyCommand>;

const ReviewedPath = z
  .string()
  .regex(
    /^(?!\/|[A-Za-z]:)(?!(?:.*[\\/])?\.\.(?:[\\/]|$)).+$/,
    'A file is named by its path in the repository, never one outside it',
  );

/**
 * `foedrum review <pull-request> [--files <paths>...] [--follow-up] [--show]`: a review of its
 * present head, or with `--follow-up` of what changed since the last recorded one, at the `effort`
 * named for it alone.
 */
export const ReviewCommand = z
  .strictObject({
    command: z.literal('review'),
    'pull-request': NamedPullRequest,
    // `--files` takes the path after it; the words after that are the rest of its list.
    files: z.array(ReviewedPath).optional(),
    paths: z.array(ReviewedPath),
    effort: Effort.optional(),
    'follow-up': z.literal(true).optional(),
    show: z.literal(true).optional(),
  })
  .refine(
    ({ paths, files }) => files !== undefined || paths.length === 0,
    'Name files with --files <paths>..., and leave --files out for every changed file',
  )
  .refine(
    (command) => command.files === undefined || command['follow-up'] === undefined,
    '--follow-up and --files do not go together: a follow-up reviews what changed',
  );
export type ReviewCommand = z.infer<typeof ReviewCommand>;

/** `foedrum checkout <pull-request>`: a read-only checkout of its head, in the Barkeeper's session. */
export const CheckoutCommand = z.strictObject({
  command: z.literal('checkout'),
  'pull-request': NamedPullRequest,
});
export type CheckoutCommand = z.infer<typeof CheckoutCommand>;

/**
 * `foedrum point <pull-request> <number>... (--fix | --leave <why>) [--always]`: the outcome of
 * problems its reviews recorded; with `--always` also a lesson for later changes.
 */
export const PointCommand = z.strictObject({
  command: z.literal('point'),
  'pull-request': NamedPullRequest,
  numbers: z.array(ProblemNumber),
  fix: z.literal(true).optional(),
  leave: z.string().optional(),
  always: z.literal(true).optional(),
});
export type PointCommand = z.infer<typeof PointCommand>;

/**
 * `foedrum merge-after <pull-request> <other> [--clear]`: the first is not ready until the other is
 * merged.
 */
export const MergeAfterCommand = z.strictObject({
  command: z.literal('merge-after'),
  'pull-request': NamedPullRequest,
  other: NamedPullRequest,
  clear: z.literal(true).optional(),
});
export type MergeAfterCommand = z.infer<typeof MergeAfterCommand>;

/** `foedrum barkeeper`: the Barkeeper's session; with `--json` the Brewery's overview. */
export const BarkeeperCommand = z.strictObject({
  command: z.literal('barkeeper'),
  json: z.literal(true).optional(),
  'new-window': z.literal(true).optional(),
});
export type BarkeeperCommand = z.infer<typeof BarkeeperCommand>;

/**
 * `foedrum wind-down`: serve takes no new order and starts no Ordered batch, the batches that brew
 * go on, and serve stops once none brews.
 */
export const WindDownCommand = z.strictObject({ command: z.literal('wind-down') });
export type WindDownCommand = z.infer<typeof WindDownCommand>;

/** A count of `foedrum concurrency`: a whole number from 1 to 20, as foedrum.jsonc takes `key`. */
const Count = (key: string) =>
  z
    .string()
    .regex(
      /^(?:[1-9]|1[0-9]|20)$/,
      `Must be a whole number from 1 to 20, the ${key} of foedrum.jsonc`,
    )
    .transform(Number);

/**
 * `foedrum concurrency <count> [--checks <count>] [--open-orders <count>] [--reviews <count>]`: sets
 * `concurrency` (and `checkConcurrency`, `openOrders` and `reviewConcurrency`) in the Brewery's
 * foedrum.jsonc, which serve follows at its next tick.
 */
export const ConcurrencyCommand = z.strictObject({
  command: z.literal('concurrency'),
  count: Count('concurrency'),
  checks: Count('checkConcurrency').optional(),
  'open-orders': Count('openOrders').optional(),
  reviews: Count('reviewConcurrency').optional(),
});
export type ConcurrencyCommand = z.infer<typeof ConcurrencyCommand>;

/**
 * `foedrum stop <order> [--why <reason>]`: the order's brewing batches go Stuck at once.
 * No `--all`: `pause --all --by` stops everything that runs.
 */
export const StopCommand = z.strictObject({
  command: z.literal('stop'),
  order: IssueTarget,
  why: NonEmpty.optional(),
});
export type StopCommand = z.infer<typeof StopCommand>;
