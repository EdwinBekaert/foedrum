// Evaluating the text of a mixed change: a batch whose change holds a lens file and also code
// stops before its pull request and asks whether to evaluate the lens text, and whether the order
// waits for the result. Other text a model reads is not asked about, since that recipe cannot
// measure it. On `evaluate` the lens text goes off the batch's branch and into an issue of the
// recipe evaluationRecipe names, which is claimed before any other waiting issue.

import { isMeasured, isOfTextChange } from '../checks/text-measure.ts';
import type { Question } from '../schemas/step-outcome.ts';
import { fenceAround, longestBacktickRun } from './code-fence.ts';
import type { CommandLog } from './command-log.ts';
import { withoutSecrets } from './out-doc-text.ts';
import { EVALUATION_RECIPE } from './roles.ts';
import { oneLine } from './stuck-text.ts';
import { type BreweryIssue, type SubIssues, sameIssue } from './sub-issues.ts';

/** One text file of the batch's change: as the base has it, and as the batch changed it. */
export interface TextChange {
  path: string;
  /** The text at the base; undefined for a file the batch added. */
  old: string | undefined;
  new: string;
}

/** The issue that asks for the evaluation of a change to text. */
export interface Evaluation {
  title: string;
  body: string;
  labels: string[];
}

/** An answer to a question the stop asked, as the batch's step records it. */
export interface StopAnswer {
  q: string;
  answer: string;
}

/** What the openPullRequest action does about a change, given what a person answered so far. */
export type EvaluateStep =
  /** Nothing to ask, or the person said `no`: the pull request goes on. */
  | { kind: 'proceed' }
  /** A lens beside code nobody answered for: the batch stops with these two questions. */
  | { kind: 'ask'; questions: Question[] }
  /** The person said `evaluate`: the lens files go to an issue of their own. */
  | { kind: 'evaluate'; wait: boolean; textFiles: string[] };

/** What the action hands to the Brewery when the answer is `evaluate`. */
export interface EvaluationRequest {
  batchId: string;
  /** The changed lens files, as git writes them. */
  textFiles: readonly string[];
  /** Whether the person said the order waits for the result. */
  wait: boolean;
}

/** Puts `textFiles` back on the batch's branch as the batch wrote them. */
export type KeepText = (textFiles: readonly string[], signal?: AbortSignal) => Promise<void>;

/** What the openPullRequest action needs of the Brewery to evaluate the text of a mixed change. */
export interface EvaluationHost {
  /** Takes the text off the batch's branch and opens the evaluation issue; its number. */
  run(request: EvaluationRequest, signal?: AbortSignal): Promise<{ issue: number }>;
  /**
   * Whether the order of batch `batchId` still waits for the evaluation issue `issue`. When the
   * evaluation ended without a merge it waits no more, and the answer brings the batch's own text
   * back.
   */
  open(batchId: string, issue: number, signal?: AbortSignal): Promise<boolean | KeepText>;
}

/** What `evaluateText` acts on. Every call stops when `signal` aborts. */
export interface EvaluateDeps {
  issues: SubIssues;
  /** Commits the files back as the base has them (a file the base lacks is removed). */
  restore(paths: readonly string[], signal?: AbortSignal): Promise<void>;
  /** The log the rank "finish first" of the evaluation issue is written to, as a person's rank is. */
  log: Pick<CommandLog, 'issue'>;
  now: () => Date;
}

/** What `evaluateText` is asked to do for one batch. */
export interface EvaluateInput {
  /** The Brewery issue of the order the batch brews. */
  original: number;
  /** The text the evaluation issue's body ends with, by which a repeat finds that issue. */
  marker: string;
  /** When the batch was ordered, before which no issue carries the marker; absent when unrecorded. */
  orderedAt?: string | undefined;
  changes: readonly TextChange[];
  /** Whether the original is marked as blocked by the evaluation issue. */
  wait: boolean;
  /** The repository the text came from, `owner/name`, which the issue's body names. */
  repo?: string;
  /** The recipe the issue is brewed with; split-batch by default. */
  recipe?: string | undefined;
}

/** The most files a question names, and the longest name of one: the question stays one bounded line. */
const MOST_NAMED = 5;
const MAX_NAME = 200;
const TITLE_MAX = 256;
/** What an issue body may hold is 65,536 characters; the marker the caller adds comes after. */
const BODY_MAX = 60_000;
/** The least of each text, old and new, that a cut file shows; with less the file is only named. */
const MIN_SHOWN = 400;
const CUT = '*The text is cut: it is too long for an issue. The batch’s commits keep all of it.*';

const clean = (text: string): string => withoutSecrets(text, '', () => false);

const listed = (files: readonly string[]): string => {
  const shown = files
    .slice(0, MOST_NAMED)
    .map((file) => oneLine(file).slice(0, MAX_NAME))
    .join(', ');
  const more = files.length - MOST_NAMED;
  return clean(`${shown}${more > 0 ? ` and ${more} more` : ''}`);
};

const named = (files: readonly string[]): string => `${files.length} files: ${listed(files)}`;

/** The first question's text before and after the name of the recipe. */
const aroundRecipe = (
  textFiles: readonly string[],
  needing: readonly string[],
): [string, string] => [
  `Evaluate the text a model reads in this change (${named(textFiles)})? Foedrum takes it off this branch and hands it to its own issue of the recipe `,
  `, which measures it and makes it better.${needing.length > 0 ? ` It needs the code of this change in ${listed(needing)}, so that issue could not merge before this order.` : ''}`,
];

// With `needing` files, no evaluation is recommended and the order never waits for one: an issue
// for text that needs this change's code could merge only after this order.
const questionsOf = (
  textFiles: readonly string[],
  needing: readonly string[],
  recipe: string,
): [Question, Question] => {
  const needs = needing.length > 0;
  return [
    {
      q: aroundRecipe(textFiles, needing).join(recipe),
      options: ['evaluate', 'no'],
      recommended: needs ? 'no' : 'evaluate',
      whyBlocking: `The change holds text a model reads and also code: the recipe ${recipe} measures such text and this recipe does not.`,
    },
    {
      q: 'Should this order wait until that issue is closed, so it goes on from the improved text?',
      options: ['yes', 'no'],
      recommended: needs ? 'no' : 'yes',
      whyBlocking:
        'Foedrum marks this order as blocked by the new issue when it waits, and goes on at once when it does not.',
    },
  ];
};

/**
 * What the action does for a change of `changed` files, of which `needing` are text that needs the
 * code of the same change, and the `answers` the person gave to the questions of the same files, or
 * none.
 */
export const evaluateStep = (
  changed: readonly string[],
  answers: readonly StopAnswer[] | undefined,
  needing: readonly string[] = [],
  recipe = EVALUATION_RECIPE,
): EvaluateStep => {
  const textFiles = changed.filter(isMeasured);
  // A planted sample is no code: it goes with the text it measures.
  if (textFiles.length === 0 || changed.every(isOfTextChange)) {
    return { kind: 'proceed' };
  }
  // Only a file that would be handed over can keep its issue from merging first.
  const needed = needing.filter(isMeasured);
  const questions = questionsOf(textFiles, needed, recipe);
  const [, wait] = questions;
  const answered = (matches: (q: string) => boolean) =>
    answers?.findLast(({ q }) => matches(q))?.answer;
  // An answer counts whatever recipe its question named: evaluationRecipe may have changed since.
  const [before, after] = aroundRecipe(textFiles, needed);
  const choice = answered((q) => q.startsWith(before) && q.endsWith(after));
  const waits = answered((q) => q === wait.q);
  if (choice === 'no') return { kind: 'proceed' };
  if (choice === 'evaluate' && (waits === 'yes' || waits === 'no')) {
    return { kind: 'evaluate', wait: waits === 'yes', textFiles };
  }
  return { kind: 'ask', questions };
};

/** `text` in a block of its own that no fence inside it can end. */
const fenced = (text: string): string => {
  const fence = fenceAround(text);
  return `${fence}\n${text}\n${fence}`;
};

/** A path as inline code, whatever backticks it holds. */
const spanOf = (path: string): string => {
  const mark = '`'.repeat(longestBacktickRun(path) + 1);
  return `${mark} ${path} ${mark}`;
};

const headingOf = ({ path, old }: TextChange): string =>
  `## ${spanOf(clean(oneLine(path)))}${old === undefined ? ' (new file)' : ''}`;

/**
 * The old and the new text of `change` within `room` characters, each cut to a quarter of it when
 * long; none when even that is too little to show.
 */
const textOf = ({ old, new: now }: TextChange, room: number): { text: string; cut: boolean } => {
  const blocks = (before: string | undefined, after: string): string =>
    [
      ...(before === undefined ? [] : ['Old text:', fenced(before)]),
      'New text:',
      fenced(after),
    ].join('\n\n');
  const [before, after] = [old === undefined ? undefined : clean(old), clean(now)];
  const whole = blocks(before, after);
  if (whole.length <= room) return { text: whole, cut: false };
  const quarter = Math.floor(room / 4);
  // The fences grow with a run of backticks in the text, so the cut text may still not fit.
  const cut = quarter < MIN_SHOWN ? '' : blocks(before?.slice(0, quarter), after.slice(0, quarter));
  return { text: cut.length <= room ? cut : '', cut: true };
};

/** The issue that asks to change each file into its new text, evaluate it and make it better. */
export const evaluationOf = (
  changes: readonly TextChange[],
  original: number,
  repo?: string,
  recipe = EVALUATION_RECIPE,
): Evaluation => {
  const [only] = changes;
  const title = clean(
    changes.length === 1 && only !== undefined
      ? `Evaluate the text of ${oneLine(only.path).slice(0, MAX_NAME)}`
      : `Evaluate ${changes.length} changes to text a model reads`,
  ).slice(0, TITLE_MAX);
  const from = repo === undefined ? '' : ` The files are in the repository ${spanOf(repo)}.`;
  const intro = `The batch of order #${original} changed text a model reads and also code. Foedrum took the text off its branch: change each file below from its old text into its new text, evaluate it and make it better.${from}`;
  // Every file is named while its heading fits; what is left is shared out by the files after it.
  let used = intro.length + 200;
  const shown: { change: TextChange; heading: string }[] = [];
  for (const change of changes) {
    const heading = headingOf(change);
    if (used + heading.length + 2 > BODY_MAX) break;
    used += heading.length + 2;
    shown.push({ change, heading });
  }
  let room = BODY_MAX - used;
  let anyCut = false;
  const sections = shown.map(({ change, heading }, at) => {
    const { text, cut } = textOf(change, Math.floor(room / (shown.length - at)));
    room -= text.length + 2;
    anyCut ||= cut;
    return text === '' ? heading : `${heading}\n\n${text}`;
  });
  const hidden = changes.length - shown.length;
  const body = [
    intro,
    ...sections,
    ...(hidden > 0 ? [`…and ${hidden} more files, which do not fit in an issue.`] : []),
    ...(anyCut ? [CUT] : []),
  ].join('\n\n');
  return { title, body, labels: [`recipe:${recipe}`] };
};

/**
 * Opens the evaluation issue (once, found again by its marker), puts the files back as the base
 * has them, ranks the issue "finish first" in the log, and with `wait` marks the original as
 * blocked by it.
 */
export const evaluateText = async (
  deps: EvaluateDeps,
  input: EvaluateInput,
  signal?: AbortSignal,
): Promise<{ issue: BreweryIssue }> => {
  const { issues, restore, log, now } = deps;
  const { original, marker, orderedAt, changes, wait, repo, recipe } = input;
  const found = await issues.findIssue(marker, signal, orderedAt);
  const { title, body, labels } = evaluationOf(changes, original, repo, recipe);
  const issue = found ?? (await issues.openIssue(title, `${body}\n\n${marker}`, labels, signal));
  // A rank the log refuses (the intake claimed the issue already) leaves the rest to do.
  log.issue(
    {
      kind: 'rank',
      order: { issue: issue.number },
      place: { kind: 'first' },
      by: 'foedrum',
      via: 'terminal',
      why: `the text of order #${original} to evaluate`,
    },
    now(),
  );
  await restore(
    changes.map(({ path }) => path),
    signal,
  );
  if (wait) {
    const holds = async () =>
      (await issues.blockedBy(original, signal)).some((found) =>
        sameIssue(found, undefined, issue.number),
      );
    if (!(await holds())) {
      try {
        await issues.addBlockedBy(original, issue.id, signal);
      } catch (error) {
        // A repeat of the add is refused, and the list shows the block.
        if (!(await holds())) throw error;
      }
    }
  }
  return { issue };
};

/** Whether the original still waits: the evaluation issue is among its blockers and open. */
export const evaluationHolds = (
  blockers: readonly { number: number; state: 'open' | 'closed' }[],
  evaluation: number,
): boolean => blockers.some(({ number, state }) => number === evaluation && state === 'open');
