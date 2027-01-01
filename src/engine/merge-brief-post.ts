// The merge brief on a ready pull request: one comment through the ledger per ready record,
// `[batch, "brief.<n>"]`, every fact from the ledger and every model text filtered; and each brief
// a later one outdates, hidden as `[batch, "brief.<n>.hidden"]` (docs/design/humans/github.md).

import type { IsCommit } from '../formats/secrets.ts';
import { type MutantRecord, pullRequestOf, reviewName, SEND_BACK_IDS } from '../schemas/events.ts';
import {
  type KeptFinding,
  labTechOf,
  lensFirst,
  placeOf,
  surveyOf,
  tastingOf,
} from '../schemas/out-doc.ts';
import { MergeBrief, type MergeBriefHidden } from '../schemas/status-comment.ts';
import { PushResult } from '../schemas/store.ts';
import { checkOf } from './check-of.ts';
import { checkReadings } from './check-readings.ts';
import { commentId, type MarkedComment, markedComment } from './claim-effects.ts';
import { cutForComment } from './comment-revisions.ts';
import { code } from './comment-text.ts';
import type { DriverEffects } from './driver.ts';
import { effectKey } from './effect-key.ts';
import type { EffectTarget } from './effects.ts';
import { FIX_STEP } from './fix-session.ts';
import { pushedFixes } from './fixes.ts';
import {
  type Attempt,
  attemptRecipeOf,
  type Batch,
  baseChecksOn,
  joinedAfter,
  joinedOfRound,
  latestAttempt,
  onFindings,
  placeOnPath,
  type State,
  type Step,
} from './fold.ts';
import { ignoredIn } from './follow-on-issues.ts';
import {
  answeredFindings,
  MOST_FINDINGS_LISTED,
  markedFindings,
  roundFindings,
  settledLater,
  standingNotes,
} from './lens-rounds.ts';
import { lookLine } from './look-before-merging.ts';
import { standingWaits } from './merge-after.ts';
import {
  briefKey,
  currentBrief,
  hiddenKey,
  latestBrief,
  outdatedBriefs,
  type ReadyRecord,
  readyOf,
} from './merge-brief.ts';
import { dismissedSurvivorsOf } from './mutant-rounds.ts';
import { leftByRepo } from './mutants-cap.ts';
import { unreportedLine, unreportedOf } from './named-tests.ts';
import { withoutSecrets } from './out-doc-text.ts';
import { preExistingOf } from './pre-existing-issues.ts';
import { proofLines } from './proof.ts';
import {
  answerer,
  findingText,
  knownCommits,
  latestPush,
  leftOpenLines,
  recordedPushes,
  testFirstOffText,
  unlinked,
} from './pull-request.ts';
import { pairsOf } from './pull-request-pairs.ts';
import { ranIn } from './ran-in.ts';
import { readFirstLine } from './read-first.ts';
import { counted } from './receipt.ts';
import type { Asked, Recipe, Recipes } from './recipes.ts';
import { verdictOn } from './review-verdict.ts';
import {
  dispositionKey,
  type StepLenses,
  securityDispositions,
  securityRisk,
  stepLensesOf,
  withheldFinding,
  withheldOfStep,
} from './security-findings.ts';
import { askedOf, type Repositories, recipesFor } from './shelf.ts';
import { endedText, leftOpenBy, pastBySkip, skipNamed } from './skip-past.ts';
import { capped, link, plain, readingText, shortSha } from './status-comment.ts';
import { briefFileLines, filesHeading } from './step-file-lines.ts';
import {
  dismissedTexts,
  leftOutOf,
  notCoveredOf,
  survivorsOf,
  survivorText,
  unjudgedTexts,
} from './survivors.ts';
import { decider } from './typed-by.ts';

/** The pull request's comments and title on the code host, as the Brewery's own identity has them. */
export interface MergeBriefHost {
  /** The Brewery's own comment on the pull request whose body ends with `end`: its id and body. */
  find(
    repo: string,
    number: number,
    end: string,
    signal?: AbortSignal,
  ): Promise<{ id: number; body: string } | undefined>;
  /** Comments on the pull request; the new comment's id. */
  create(repo: string, number: number, body: MarkedComment, signal?: AbortSignal): Promise<number>;
  /** The pull request's title. */
  title(repo: string, number: number, signal?: AbortSignal): Promise<string>;
  /** Whether the Brewery's own comment is hidden; `gone` when it is not there or not its own. */
  hidden(repo: string, comment: number, signal?: AbortSignal): Promise<'hidden' | 'shown' | 'gone'>;
  /** Hides the Brewery's own comment as outdated; `gone` when it is not there or not its own. */
  hide(repo: string, comment: number, signal?: AbortSignal): Promise<'hidden' | 'gone'>;
}

export interface MergeBriefEffectsOptions {
  host: MergeBriefHost;
  recipes: Recipes;
  repositories?: Repositories | undefined;
  /** The red proof step of the recipe `recipe`, when it has one. */
  redProof?: (recipe: string, asked?: Asked) => string | undefined;
  /** The GitHub login gh uses, which the brief names for who answered; none says "a person". */
  login?: string;
  /** The proof branch on the code host, whose files the Lab tech's proof links; none links none. */
  proofUrl?: string;
  /** The code host of its repositories' files; default github.com. */
  githubUrl?: string;
  /**
   * Set while the Barkeeper decides what is ready, by how a command names a pull request: a brief
   * then says it waits for a verdict, with the commands that give one.
   */
  awaitsVerdict?: (url: string) => string;
}

/** How much of a model's text is read for secrets: what `plain` shows, and room past it. */
const scanned = 1_000;
/** How many findings of one step, and dispositions in all, the brief lists. */
const mostFindings = MOST_FINDINGS_LISTED;
const mostDispositions = 30;
/** The first `mostDispositions` of `lines`, and a count of the rest. */
const cappedInAll = (lines: string[]): string[] => {
  const more = lines.length - mostDispositions;
  return more > 0 ? [...lines.slice(0, mostDispositions), `- and ${more} more`] : lines;
};

/** A text a brewer wrote at `stepId` as one inert line. */
export type Told = (text: string, stepId: string) => string;

/**
 * The output of the latest attempt of `stepId` when it finished and succeeded, with the mutants
 * the engine judged when it was Brett's.
 */
export const succeededOutput = (
  batch: Batch,
  stepId: string,
): { attempt: number; output: unknown; mutants: readonly MutantRecord[] } | undefined => {
  const step = batch.steps.get(stepId);
  const latest = step && latestAttempt(step);
  return latest?.phase === 'finished' && latest.outcome.kind === 'succeeded'
    ? { attempt: latest.attempt, output: latest.outcome.output, mutants: latest.mutants ?? [] }
    : undefined;
};

/** The attempts a pull request's failure sent back, in the order they started. */
const fixRounds = (batch: Batch): { step: Step; attempt: Attempt; at: number }[] =>
  [...batch.steps.values()]
    .flatMap((step) =>
      [...step.attempts.values()]
        .filter(({ route }) => route?.why === 'pull_request')
        .map((attempt) => ({
          step,
          attempt,
          at: placeOnPath(batch, step.id, attempt.attempt),
        })),
    )
    .sort((a, b) => a.at - b.at);

/**
 * What changed since the pull request opened: each fix round, its failed head and its push, and
 * after the push of each round, or of the opening, the small fixes pushed on it.
 */
const changedLines = (state: State, batch: Batch, told: Told): string[] => {
  const pushes = recordedPushes(state, batch.id);
  const small = pushedFixes(state, batch.id).map(({ end, brewer, order }) => {
    const what = `by ${told(brewer, FIX_STEP)}: ${told(order, FIX_STEP)}`;
    return {
      round: end.round,
      line: `- A small fix, ${what}: it pushed ${code(shortSha(end.commit))}.`,
    };
  });
  const smallOn = (on: number) => small.flatMap(({ round, line }) => (round === on ? [line] : []));
  const rounds = fixRounds(batch).map(({ step, attempt, at }, i) => {
    const round = i + 2;
    const route = attempt.route?.why === 'pull_request' ? attempt.route : undefined;
    const failed = route?.head ?? '';
    const pushed = PushResult.safeParse(pushes[round - 1]);
    const after = pushed.success
      ? `it pushed ${code(shortSha(pushed.data.commit))}`
      : 'it pushed nothing yet';
    // A review round names the reviews that asked for changes, and those it took on too.
    if (route?.cause === 'review') {
      const ids = route.reviews ?? [];
      const all = [...ids, ...joinedOfRound(step, attempt.attempt), ...joinedAfter(batch, at)];
      const named = all.some((id) => id > SEND_BACK_IDS)
        ? all.map(reviewName).join(', ')
        : `${all.length === 1 ? 'review' : 'reviews'} ${all.join(', ')}`;
      return `- Round ${round}: ${named} asked for changes on ${code(shortSha(failed))}, and ${after}.`;
    }
    // A merged-tree failure names its base check, which names its branch.
    const check =
      route?.tip === undefined
        ? undefined
        : batch.baseChecks?.find(({ head, tip }) => head === route.head && tip === route.tip);
    const where =
      check === undefined
        ? code(shortSha(failed))
        : `the merged tree of ${code(shortSha(failed))} with ${code(check.branch)} at ${code(shortSha(check.tip))}`;
    return `- Round ${round}: the checks failed on ${where}, and ${after}.`;
  });
  const lines = [...smallOn(1), ...rounds.flatMap((line, i) => [line, ...smallOn(i + 2)])];
  return lines.length === 0 ? ['- Nothing.'] : cappedInAll(lines);
};

/**
 * The checks of the ready record in one line, each of which passed since the pull request is
 * ready: GitHub shows them with their links.
 */
const checkLine = ({ checks, more = 0 }: ReadyRecord, head: string): string => {
  const count = checks.length + more;
  if (count === 0) return '- No check ran on this head.';
  return count === 1 ? `- 1 check passed on ${head}.` : `- All ${count} checks passed on ${head}.`;
};

/** How the pull request merges with its base, by its latest base check of `head`. */
const baseLine = (batch: Batch, url: string, head: string): string => {
  const latest = baseChecksOn(batch, url, head).at(-1);
  if (latest === undefined) return '- Not checked against its base since it was pushed.';
  const at = `${code(latest.branch)} at ${code(shortSha(latest.tip))}`;
  if (latest.unchecked !== undefined) {
    return `- Not checked on the merged tree with ${at}: ${plain(latest.unchecked)}.`;
  }
  // A check an older log wrote names no head: it may be of a head before a fix round.
  if (latest.head === undefined) {
    return `- The latest check against its base, which names no head, merged cleanly with ${at}.`;
  }
  return `- Merged cleanly with ${at}.`;
};

/**
 * How the head merges with the other open pull requests of its repository: each it conflicts
 * with, else that it merges cleanly with all once every one was checked; else nothing.
 */
const pairLines = (state: State, batch: Batch): string[] => {
  const { conflicts, clean } = pairsOf(state, batch);
  if (clean) return ['- Merges cleanly with the other open pull requests.'];
  // A file's name comes from whoever committed it.
  return conflicts.map(
    ({ other, conflicts: files }) =>
      `- Conflicts with the open pull request ${link(other)} in ${files.map(plain).join(', ')}.`,
  );
};

/** What a section of a brief says when it leaves out all it has. */
export const NONE_NAMED = 'None is named here.';

/** The facts of one batch's steps the brief reads, in its recipe's order. */
export interface Steps {
  batch: Batch;
  recipe: Recipe | undefined;
  ids: readonly string[];
}

/**
 * Whether `stepId` is a step of the batch's current recipe: not a step of an earlier recipe it
 * brewed (a mashed batch's innkeep), nor one named as a group here, which a recipe has no step of.
 */
const ofRecipe = (recipe: Recipe | undefined, stepId: string): boolean =>
  recipe?.has(stepId) !== false && recipe?.children(stepId) === undefined;

/** `batch` with only the attempts `keep` takes, and a step left with none left out. */
const keeping = (batch: Batch, keep: (stepId: string, attempt: number) => boolean): Batch => {
  const steps = new Map<string, Step>();
  for (const step of batch.steps.values()) {
    const attempts = new Map([...step.attempts].filter(([attempt]) => keep(step.id, attempt)));
    if (attempts.size > 0) steps.set(step.id, { ...step, attempts });
  }
  return { ...batch, steps };
};

/**
 * `batch` with only the attempts scheduled under its current recipe (`attemptRecipeOf`): an
 * earlier recipe's step of the same id is another step.
 */
const ofCurrentRecipe = (state: State, batch: Batch): Batch => {
  const name = batch.recipe?.name;
  return keeping(
    batch,
    (stepId, attempt) => attemptRecipeOf(state, { batchId: batch.id, stepId, attempt }) === name,
  );
};

/**
 * Why the batch skipped `stepId`: the reason it recorded, else the `when` that was false for the step
 * or its group, and the approved plan's reason, model text of its plan step, when it turned
 * test-first off.
 */
const skippedBy = (
  { batch, recipe }: Steps,
  stepId: string,
): { note?: string; when?: string; off?: { reason: string; stepId: string } } | undefined => {
  const group = recipe?.group(stepId);
  const skipped = batch.skipped?.has(stepId) === true;
  const groupSkipped = group !== undefined && batch.skipped?.has(group) === true;
  if (!skipped && !groupSkipped) return undefined;
  const note = batch.skipNotes?.get(stepId);
  if (note !== undefined) return { note };
  const when = recipe?.skip(batch, skipped ? stepId : (group ?? stepId));
  if (when === undefined) return {};
  const { testFirstOff, plan } = batch;
  return testFirstOff === undefined || plan === undefined
    ? { when }
    : { when, off: { reason: testFirstOff, stepId: plan.stepId } };
};

const notRunText = (
  { note, when, off }: NonNullable<ReturnType<typeof skippedBy>>,
  told: Told,
): string => {
  if (note !== undefined) return `not run: ${plain(note)}`;
  if (off !== undefined) return `not run: ${testFirstOffText(told(off.reason, off.stepId))}`;
  return when === undefined ? 'not run' : `not run: its when "${plain(when)}" was false`;
};

/** The red proof's row: its readings, not run and why, or that the recipe has none. */
const redProofLine = (steps: Steps, proof: string | undefined, told: Told): string => {
  if (proof === undefined) return '- Red proof: none in the recipe.';
  const skipped = skippedBy(steps, proof);
  if (skipped !== undefined) return `- Red proof ${code(proof)}: ${notRunText(skipped, told)}.`;
  const step = steps.batch.steps.get(proof);
  const latest = step && latestAttempt(step);
  if (latest?.phase === 'finished' && latest.wentOn) {
    return `- Red proof ${code(proof)}: refused, since no new test fails on a surviving mutant, and the batch went on.`;
  }
  const readings = checkReadings(steps.batch, proof);
  if (readings === undefined) return `- Red proof ${code(proof)}: not run.`;
  const read = readings.map((reading) => plain(readingText(reading))).join('; ');
  return `- Red proof ${code(proof)}: ${read}, as the new tests should before the change.`;
};

/** Each other check step's latest success: the checks it read, and the ones it skipped. */
const checkStepLines = (steps: Steps, proof: string | undefined): string[] =>
  steps.ids.flatMap((stepId) => {
    if (stepId === proof) return [];
    const readings = checkReadings(steps.batch, stepId);
    if (readings === undefined) return [];
    const read = readings.filter(({ result }) => result !== 'skipped').map(checkOf);
    const skipped = readings.filter(({ result }) => result === 'skipped').map(checkOf);
    const passed =
      read.length === 0
        ? `- ${code(stepId)} ran no check.`
        : `- ${code(stepId)} passed: ${plain(read.join(', '))}.`;
    return [
      skipped.length === 0
        ? passed
        : `${passed} Not run: ${plain(skipped.join(', '))}, which the repository does not have.`,
    ];
  });

/**
 * Each step that did not run, with the `when` that was false, each the batch passed over as its
 * earlier run stands, and each whose latest attempt did not
 * succeed that a person's skip went past; a step blocked by findings is the Findings section's.
 */
export const notRunLines = (steps: Steps, proof: string | undefined, told: Told): string[] =>
  steps.ids.flatMap((stepId) => {
    if (stepId === proof || steps.recipe?.action(stepId) !== undefined) return [];
    const skipped = skippedBy(steps, stepId);
    if (skipped !== undefined) return [`- ${code(stepId)}: ${notRunText(skipped, told)}.`];
    const step = steps.batch.steps.get(stepId);
    const latest = step && latestAttempt(step);
    if (latest === undefined) return [`- ${code(stepId)}: not run.`];
    if (latest.phase === 'finished' && latest.outcome.kind === 'succeeded') {
      const stands = steps.batch.stands?.get(stepId);
      return stands === undefined ? [] : [`- ${code(stepId)}: not run again: ${plain(stands)}.`];
    }
    if (latest.phase === 'finished' && onFindings(latest.outcome)) return [];
    const past = skipNamed(steps.batch.skipVia?.get(stepId));
    return [
      `- ${code(stepId)}: did not pass: its attempt ${latest.attempt} ${endedText(latest)}, and ${past} went past it.`,
    ];
  });

/** The Taster's steps of the batch, in its recipe's order: a verdict, or blocked by findings. */
const tastingSteps = ({ batch, ids }: Steps): string[] =>
  ids.filter((stepId) =>
    [...(batch.steps.get(stepId)?.attempts.values() ?? [])].some(
      (attempt) =>
        attempt.phase === 'finished' &&
        (onFindings(attempt.outcome) ||
          (attempt.outcome.kind === 'succeeded' &&
            tastingOf(attempt.outcome.output) !== undefined)),
    ),
  );

/**
 * The last tasting step in the recipe's order, or each child of its parallel group of Tasters: the
 * steps whose risk left the brief shows. Brett, beside the last Taster, leaves none.
 */
const lastTasters = (steps: Steps): string[] => {
  const tasters = tastingSteps(steps);
  const last = tasters.at(-1);
  if (last === undefined) return [];
  const group = steps.recipe?.group(last);
  const beside = group === undefined ? undefined : steps.recipe?.reviews(group);
  if (group === undefined || beside !== undefined) return [beside?.taster ?? last];
  return tasters.filter((id) => steps.recipe?.group(id) === group);
};

/**
 * Where the last Taster tasted, and the fix rounds since, from the log alone: of a group, the child
 * that tasted latest on the path, since a round back runs only some of them again.
 */
export const tastedLine = (steps: Steps, ready: ReadyRecord): string => {
  const onPath = (stepId: string): number => {
    const step = steps.batch.steps.get(stepId);
    const latest = step && latestAttempt(step);
    return latest === undefined ? -1 : placeOnPath(steps.batch, stepId, latest.attempt);
  };
  const last = lastTasters(steps).reduce<string | undefined>(
    (latest, stepId) => (latest === undefined || onPath(stepId) > onPath(latest) ? stepId : latest),
    undefined,
  );
  const step = last === undefined ? undefined : steps.batch.steps.get(last);
  const attempt = step && latestAttempt(step);
  if (last === undefined || attempt === undefined) return '- No Taster tasted this change.';
  const commit = step && ranIn(step, attempt)?.worktree.commit;
  if (commit === undefined) return '- Tasted at a commit the log does not record.';
  if (commit === ready.head) return `- Tasted at ${code(shortSha(commit))}, this head.`;
  const at = placeOnPath(steps.batch, last, attempt.attempt);
  const since = fixRounds(steps.batch).filter((round) => round.at > at).length;
  return `- Tasted at ${code(shortSha(commit))}; ${since} fix round${since === 1 ? '' : 's'} since.`;
};

/** What ends the line of a finding the merge sends to the leftovers issue. */
const FILED_LATER = ', filed in the leftovers issue once this merges';

/**
 * What the step each findings route went back to did with each finding, round by round in the
 * order they ran, each after the lens of the finding at its place, the first not already taken, as
 * a later round's input pairs them.
 */
const dispositionLines = (steps: Steps, told: Told, secret: ReadonlySet<string>): string[] => {
  const lines = tastingSteps(steps).flatMap((stepId) => {
    const { rounds, filed: marked } = markedFindings(steps.batch, stepId);
    const ignored = ignoredIn(steps.batch, stepId, rounds);
    return rounds.flatMap((round, nth) => {
      const answered = answeredFindings(round);
      return round.dispositions.flatMap((found) => {
        const finding = answered.find(({ disposition }) => disposition === found)?.finding;
        // A security finding left as pre-existing is named nowhere outside the Brewery.
        if (found.disposition === 'pre-existing' && secret.has(dispositionKey(found))) return [];
        const lens = finding === undefined ? '' : lensFirst(finding);
        const why = found.why === undefined ? '' : `: ${told(found.why, stepId)}`;
        // A pre-existing finding goes to the leftovers issue once the pull request merges, one
        // with no finding at its place or one a person ignored nowhere, one a later round settled
        // by that round, and an unmet item is listed under Filed.
        const filed =
          found.disposition === 'pre-existing' &&
          finding !== undefined &&
          finding.unmet === undefined &&
          !ignored(nth, finding) &&
          !settledLater(rounds, nth, finding, marked)
            ? FILED_LATER
            : '';
        return [
          `- ${code(stepId)}: ${lens}${found.disposition} at ${told(placeOf(found), stepId)}${why}${filed}`,
        ];
      });
    });
  });
  return cappedInAll(lines);
};

/**
 * The findings of each Taster's step whose latest attempt succeeded: advisory, left open, except
 * one an approving Taster marked as there before the change, which is filed in the leftovers issue
 * once the pull request merges, as are those an earlier approving round marked that no later round
 * raised again. An earlier approval's other notes that still stand (`standingNotes`) are left open
 * too. None that `withheld` takes is named.
 */
export const openLines = (
  steps: Steps,
  told: Told,
  withheld: (stepId: string, attempt: number, finding: KeptFinding) => boolean,
): string[] =>
  steps.ids.flatMap((stepId) => {
    const succeeded = succeededOutput(steps.batch, stepId);
    const { rounds, latest, marks, filed } = markedFindings(steps.batch, stepId);
    const ignored = ignoredIn(steps.batch, stepId, rounds);
    // A marked finding past the step's cap: nothing files it, so it is only counted.
    const unfiled = (nth: number, at: number) =>
      marks[nth]?.[at] === true && filed[nth]?.[at] !== true;
    const findings =
      succeeded === undefined
        ? []
        : (tastingOf(succeeded.output)?.findings ?? []).flatMap((finding, at) =>
            unfiled(latest, at) ||
            ignored(latest, finding) ||
            withheld(stepId, succeeded.attempt, finding)
              ? []
              : [{ finding, filed: marks[latest]?.[at] === true }],
          );
    const notes = standingNotes(rounds);
    const earlier = rounds.flatMap((round, nth) =>
      nth === latest
        ? []
        : roundFindings(round.ran).flatMap((finding, at) => {
            const marked = filed[nth]?.[at] === true;
            return (marked || notes[nth]?.[at] === true) &&
              !ignored(nth, finding) &&
              !withheld(stepId, round.attempt, finding)
              ? [{ finding, filed: marked }]
              : [];
          }),
    );
    const listed = [...findings, ...earlier];
    const lost = marks.flatMap((round, nth) => round.filter((_, at) => unfiled(nth, at))).length;
    // A step files no more than the list holds, so every filed finding is shown, and none is
    // among those the count's note calls not filed.
    let room = mostFindings - listed.filter(({ filed }) => filed).length;
    const shown = listed.filter(({ filed }) => filed || room-- > 0);
    const more = listed.length - shown.length + lost;
    const note = lost > 0 ? ', those marked as there before the change are not filed' : '';
    return [
      ...capped(stepId, shown, mostFindings, ({ finding, filed }) => {
        const text = `${told(findingText(finding), stepId)}: ${told(finding.why, stepId)}`;
        return filed ? `pre-existing: ${text}${FILED_LATER}` : `open: ${text}`;
      }),
      ...(more > 0 ? [`- ${code(stepId)}: and ${more} more${note}`] : []),
    ];
  });

/**
 * Each blocking step, a Taster's or Brett's, blocked by its findings that a person's skip went past, and each
 * finding its round recorded, which the skip accepted.
 */
const skippedOpenLines = (
  steps: Steps,
  told: Told,
  withheld: (stepId: string, finding: KeptFinding) => boolean,
): string[] => {
  // A step blocked by its findings that a person answered with ignore was not skipped.
  const skipped = new Map(pastBySkip(steps.batch).map((past) => [past.stepId, past]));
  return steps.ids.flatMap((stepId) => {
    const past = skipped.get(stepId);
    if (past?.attempt?.phase !== 'finished' || !onFindings(past.attempt.outcome)) return [];
    return [
      `- ${code(stepId)}: ${leftOpenBy(past.via)}: its attempt ${past.attempt.attempt} was blocked by its findings`,
      ...leftOpenLines(past, told, mostFindings, withheld),
    ];
  });
};

/**
 * The findings ignored in answers to findings stops, with who ignored each, a person as the login
 * names them: the first of each step, and a count of the rest.
 */
const ignoredLines = (
  ignored: NonNullable<Steps['batch']['ignored']>,
  told: Told,
  login: string | undefined,
): string[] => {
  return [...new Set(ignored.map(({ stepId }) => stepId))].flatMap((stepId) =>
    capped(
      stepId,
      ignored.filter((each) => each.stepId === stepId),
      mostFindings,
      ({ finding, via }) =>
        `ignored by ${decider(told(answerer(login), stepId), via)}: ${told(findingText(finding), stepId)}: ${told(finding.why, stepId)}`,
    ),
  );
};

/**
 * The file of each finding every finished attempt of a Taster's step recorded, once per round, as
 * a later round's input reads them.
 */
export const findingFiles = (steps: Steps): (string | undefined)[] =>
  tastingSteps(steps).flatMap((stepId) =>
    [...(steps.batch.steps.get(stepId)?.attempts.values() ?? [])].flatMap((attempt) =>
      attempt.phase === 'finished' ? roundFindings(attempt).map(({ file }) => file) : [],
    ),
  );

/**
 * The last Taster's risk left, each item after its step, and whether one is left out: those of the
 * security lens are named in the Brewery only.
 */
export const risksOf = (
  steps: Steps,
  told: Told,
  lensesOf: StepLenses,
): { lines: string[]; leftOut: boolean } => {
  const risks = lastTasters(steps).flatMap((stepId) => {
    const succeeded = succeededOutput(steps.batch, stepId);
    if (succeeded === undefined) return [];
    const lenses = lensesOf(stepId, succeeded.attempt);
    return (tastingOf(succeeded.output)?.riskLeft ?? []).map((risk) => ({ stepId, risk, lenses }));
  });
  const named = risks.filter(({ risk, lenses }) => !securityRisk(risk, lenses));
  return {
    lines: named.map(({ stepId, risk }) => `- ${code(stepId)}: ${told(risk, stepId)}`),
    leftOut: named.length < risks.length,
  };
};

/**
 * Each confirmed survivor of a Brett step whose latest attempt succeeded: a gap in the change's
 * tests that the merge leaves, and after them each mutant no test covers, each mutant left
 * unjudged, each mutant a round dismissed as equivalent and the test files Brett named that no run
 * used.
 */
const survivorLines = (steps: Steps, told: Told): string[] =>
  steps.ids.flatMap((stepId) => {
    const succeeded = succeededOutput(steps.batch, stepId);
    const mutants = succeeded?.mutants;
    const line = (word: string) => (mutant: MutantRecord) =>
      `- ${code(stepId)}: ${word}: ${survivorText(mutant, (text) => told(text, stepId))}`;
    // Only a step with mutants says it: the sentence is the engine's, written after its runs.
    const leftOut = mutants?.length ? leftOutOf(succeeded?.output) : undefined;
    return [
      ...survivorsOf(mutants).map(line('survived')),
      ...notCoveredOf(mutants).map(line('not covered')),
      ...unjudgedTexts(mutants, (text) => told(text, stepId)).map(
        (text) => `- ${code(stepId)}: ${text}`,
      ),
      ...dismissedTexts(
        mutants,
        (text) => told(text, stepId),
        dismissedSurvivorsOf(steps.batch, stepId),
      ).map((text) => `- ${code(stepId)}: ${text}`),
      ...(leftOut === undefined ? [] : [`- ${code(stepId)}: ${told(leftOut, stepId)}`]),
    ];
  });

/** The tests the Gauger named that the latest run's reports hold under no name. */
const unreportedLines = ({ batch }: Steps, told: Told): string[] => {
  const found = unreportedOf(batch, batch.recipe?.name);
  if (found === undefined) return [];
  const { stepId, unreported } = found;
  return [`- ${code(stepId)}: ${unreportedLine(unreported, (name) => told(name, stepId))}`];
};

/**
 * How a brief writes a text a brewer or a stranger wrote: `told` reads only what can be shown, on one
 * line, so no secret, keyword, mention or markup is left; `toldClaim` shows a claim the engine left
 * out as its own fixed mark, as it is, and any other text `told`. `unlink` takes out what GitHub
 * would act on before `plain` writes the rest as text: a brief that shows a mention as text takes
 * out the closing keywords alone.
 */
export const toldFrame = (
  state: State,
  batch: Batch,
  unlink: (text: string) => string = unlinked,
): { told: Told; toldClaim: (text: string, stepId: string) => string } => {
  const isCommit: IsCommit = knownCommits(state, batch.id);
  const told: Told = (text, stepId) =>
    plain(
      unlink(withoutSecrets(text.replace(/\s+/g, ' ').trim().slice(0, scanned), stepId, isCommit)),
    );
  const toldClaim = (text: string, stepId: string): string => {
    const shown = text.replace(/\s+/g, ' ').trim().slice(0, scanned);
    const kept = withoutSecrets(shown, stepId, isCommit);
    return kept === shown ? told(text, stepId) : kept;
  };
  return { told, toldClaim };
};

/**
 * The steps a brief reads: those of the current recipe's attempts, and those of the whole batch.
 * A brief is about this head, so what a step's latest attempt says reads only the current recipe's
 * attempts, also of a step id an earlier recipe shares. A recipe choice keeps the task tree, so the
 * commits of every run the batch brewed are on this head: the rounds that fixed them and the map a
 * survey committed read the whole batch.
 */
export const stepsOf = (
  state: State,
  batch: Batch,
  recipes: Recipes,
): { steps: Steps; onHead: Steps } => {
  const name = batch.recipe?.name;
  const recipe = name === undefined ? undefined : recipes.find(name);
  const current = ofCurrentRecipe(state, batch);
  const ran = [...current.steps.keys()].filter((stepId) => ofRecipe(recipe, stepId));
  const steps: Steps = {
    batch: current,
    recipe,
    ids: [...new Set([...(recipe?.steps ?? []), ...ran])],
  };
  const onHead: Steps = {
    batch,
    recipe,
    ids: [...new Set([...steps.ids, ...(batch.path ?? []).map(({ stepId }) => stepId)])],
  };
  return { steps, onHead };
};

/** A Lab tech's report, once its files are on the proof branch: its claims and where to see them. */
export const proofSections = (
  steps: Steps,
  batchId: string,
  proofUrl: string | undefined,
  toldClaim: (text: string, stepId: string) => string,
): string[][] =>
  proofUrl === undefined
    ? []
    : steps.ids.flatMap((stepId) => {
        const report = labTechOf(succeededOutput(steps.batch, stepId)?.output);
        const where = { proofUrl, batchId, stepId };
        return report === undefined
          ? []
          : [proofLines(report, where, (text) => toldClaim(text, stepId))];
      });

/** What of `batch` goes to each repository's leftovers issue once its pull requests merge. */
const filedLines = (state: State, batch: Batch, recipes: Recipes, told: Told): string[] => {
  const lines = leftByRepo(state, batch, recipes).flatMap(({ repo, remarks, survivors }) => {
    const where = `filed in the leftovers issue of ${repo} once this merges`;
    const mutants = [...survivors.values()].flat().length;
    return [
      ...remarks.map((remark) => {
        const { stepId, what, words } = remark;
        return `- ${code(stepId)}: ${told(`${what} at ${placeOf(remark)}: ${words}`, stepId)}, ${where}`;
      }),
      ...(mutants === 0 ? [] : [`- ${counted(mutants, 'mutant')} no test catches, ${where}`]),
    ];
  });
  return cappedInAll(lines);
};

/**
 * What a brief says of its pull request once every check passed: ready to merge, or, while the
 * Barkeeper decides that, waiting for a verdict on the head, with the commands that open the
 * Barkeeper and with which a person gives the verdict.
 */
const standingLines = (
  batch: Batch,
  { pullRequest, head }: ReadyRecord,
  target: string | undefined,
): string => {
  const passed = `Every check on ${code(shortSha(head))} finished and passed, and nothing else is open on it.`;
  const waits = 'Foedrum does not merge it: it waits for whoever merges this pull request.';
  if (target === undefined) return `**Ready to merge.** ${passed} ${waits}`;
  if (verdictOn(batch, pullRequest, head) !== undefined) {
    return `**Checks passed, with a verdict.** ${passed} The verdict has a comment of its own. ${waits}`;
  }
  const command = `foedrum ready ${target} --head ${head} --reviewed "<what you reviewed>"`;
  return `**Checks passed, waits for the Barkeeper's review.** ${passed} It stays a draft until this head has a verdict: \`foedrum barkeeper\` opens the Barkeeper, and a person gives the verdict with \`${command}\`.`;
};

/** The brief after its title line, for `ready`, the record that makes `batch` ready. */
const briefRest = (
  state: State,
  batch: Batch,
  ready: ReadyRecord,
  recipes: Recipes,
  redProof: (recipe: string) => string | undefined,
  login: string | undefined,
  proofUrl: string | undefined,
  target: string | undefined,
  githubUrl: string | undefined,
): string => {
  const { told, toldClaim } = toldFrame(state, batch);
  const { steps, onHead } = stepsOf(state, batch, recipes);
  const name = batch.recipe?.name;
  const proof = name === undefined ? undefined : redProof(name);
  const head = code(shortSha(ready.head));
  const pushed = latestPush(state, batch.id);
  const look = pushed === undefined ? undefined : lookLine(pushed);
  const read =
    pushed?.size === undefined ? undefined : readFirstLine(pushed.size, findingFiles(onHead));
  const lensesOf = stepLensesOf(batch, recipes);
  // Of a security finding that was there before the change, only that an issue opens for it.
  const security = preExistingOf(batch, lensesOf).some((found) => found.security);
  const unnamed = withheldOfStep(batch, lensesOf);
  const ignored = steps.batch.ignored ?? [];
  const named = ignored.filter(({ stepId, finding }) => !unnamed(stepId, finding));
  const findings = [
    ...dispositionLines(onHead, told, securityDispositions(batch, lensesOf)),
    ...openLines(steps, told, withheldFinding(batch, lensesOf)),
    ...skippedOpenLines(steps, told, unnamed),
    ...ignoredLines(named, told, login),
  ];
  const left = risksOf(steps, told, lensesOf);
  const risks = [...left.lines, ...survivorLines(steps, told), ...unreportedLines(steps, told)];
  const proofs = proofSections(steps, batch.id, proofUrl, toldClaim);
  const filed = [
    ...filedLines(state, batch, recipes, told),
    ...(security ? ['- An issue opens in the Brewery once this merges'] : []),
  ];
  const ranWith = briefFileLines(batch, githubUrl);
  const sections = [
    [`Foedrum · batch ${code(batch.id)} · ${link(ready.pullRequest)}`],
    [standingLines(batch, ready, target)],
    ...(look === undefined ? [] : [[look]]),
    ...(read === undefined ? [] : [[read]]),
    ['**What changed since it opened**', ...changedLines(state, batch, told)],
    [
      `**Evidence on ${head}**`,
      checkLine(ready, head),
      baseLine(batch, ready.pullRequest, ready.head),
      ...pairLines(state, batch),
      redProofLine(steps, proof, told),
      ...checkStepLines(steps, proof),
      ...notRunLines(steps, proof, told),
      tastedLine(steps, ready),
      ...surveyLines(onHead, told),
    ],
    ...proofs,
    [
      '**Findings**',
      ...(findings.length > 0
        ? findings
        : [security || named.length < ignored.length ? NONE_NAMED : 'No finding was recorded.']),
    ],
    ...(filed.length === 0 ? [] : [['**Filed**', ...filed]]),
    [
      '**Risk left**',
      ...(risks.length > 0 ? risks : [left.leftOut ? NONE_NAMED : 'None recorded.']),
    ],
    ...(ranWith.length === 0 ? [] : [[filesHeading, ...ranWith]]),
  ];
  // Below the length a comment may be with room for the title (`plain` keeps it to 200
  // characters, five times as long escaped), which is left out, so a brief found by its marker
  // can be told by the rest.
  return cutForComment(sections.map((lines) => lines.join('\n')).join('\n\n'));
};

/**
 * Why the pull request changes the test map: one line for each repository a survey proposed a map
 * of, new or refreshed, from its first proposal on the batch's path of every recipe it brewed,
 * since a survey its check sent back reads its own proposal as stale, with the stale paths the
 * Maltster named, which are model text, told as every other.
 */
const surveyLines = ({ batch, ids }: Steps, told: Told): string[] => {
  const proposals = (batch.path ?? []).flatMap(({ stepId, attempt: n }) => {
    const attempt = ids.includes(stepId) ? batch.steps.get(stepId)?.attempts.get(n) : undefined;
    if (attempt?.phase !== 'finished' || attempt.outcome.kind !== 'succeeded') return [];
    const survey = surveyOf(attempt.outcome.output);
    const step = batch.steps.get(stepId);
    const repo = step && ranIn(step, attempt)?.worktree.repo;
    return survey === undefined || repo === undefined ? [] : [{ survey, repo, stepId }];
  });
  // GitHub names are case-insensitive.
  const repos = [...new Set(proposals.map(({ repo }) => repo.toLowerCase()))];
  return repos.flatMap((key) => {
    const ofRepo = proposals.filter(({ repo }) => repo.toLowerCase() === key);
    const first =
      ofRepo.find(({ survey }) => survey.map === 'new' || survey.map === 'stale') ?? ofRepo[0];
    if (first === undefined) return [];
    const { survey, repo, stepId } = first;
    switch (survey.map) {
      case 'new':
        return [`- The test map of ${repo} is new: the Maltster proposed it.`];
      case 'stale': {
        const stale = survey.stale.map((path) => told(path, stepId));
        const paths = stale.length === 0 ? '' : ` (${stale.join(', ')})`;
        return [`- The test map of ${repo} was stale${paths}: the Maltster refreshed it.`];
      }
      case 'fresh':
      case 'brewery':
        return [];
      default: {
        const unhandled: never = survey.map;
        throw new Error(`Unhandled survey map ${JSON.stringify(unhandled)}`);
      }
    }
  });
};

/** The brief's title line: the pull request's title, which anyone who can edit it wrote. */
const titleLine = (title: string, head: string): string =>
  `### Merge? ${plain(title)} @ ${code(shortSha(head))}`;

/**
 * The hidden line before a brief's marker that names the record it was posted for: what tells a
 * brief a killed driver posted from another record's under the same key. No model text can write
 * it, since `plain` writes each `<` as `&lt;`.
 */
const recordLine = ({ pullRequest, head, digest }: ReadyRecord): string =>
  `<!-- foedrum:brief ${new URL(pullRequest).href} ${head} ${digest} -->`;

/** A brief of `ready` under `key`: `text`, its record's line, then its marker; no text gives its end. */
const briefOf = (text: string, key: string, ready: ReadyRecord): MarkedComment =>
  markedComment(`${text}\n\n${recordLine(ready)}`, key, '\n');

/** A brief that is due: where it goes, what follows its title, and the record it is for. */
interface DueBrief {
  repo: string;
  number: number;
  rest: string;
  ready: ReadyRecord;
}

/** A brief's ledger result, checked: the id comes from the code host, and the ledger keeps it. */
const resultOf = (
  comment: number,
  { pullRequest, head, digest }: ReadyRecord,
  awaits: boolean,
): MergeBrief =>
  MergeBrief.parse({
    comment: commentId(comment),
    pullRequest,
    head,
    digest,
    ...(awaits ? { awaitsVerdict: true } : {}),
  });

/** The repository and number of the pull request at `url`, when it is one. */
const whereOf = (url: string): { repo: string; number: number } | undefined => {
  try {
    return pullRequestOf(url);
  } catch {
    return undefined;
  }
};

/** A brief to hide that is due: where its comment is. */
export interface DueHide {
  repo: string;
  comment: number;
}

/** What the ledger records of a brief the code host answered about as not shown. */
const hiddenResult = (comment: number, answer: 'hidden' | 'gone'): MergeBriefHidden =>
  answer === 'hidden' ? { comment, hidden: 'outdated' } : { comment, gone: true };

/** A hide is found made when the comment of its brief is hidden or gone. */
export const findHide = async (
  host: Pick<MergeBriefHost, 'hidden'>,
  { repo, comment }: DueHide,
  signal?: AbortSignal,
) => {
  const answer = await host.hidden(repo, comment, signal);
  return answer === 'shown' ? undefined : { result: hiddenResult(comment, answer) };
};

/** Hides the comment of a brief, and gives what the ledger records of it. */
export const applyHide = async (
  host: Pick<MergeBriefHost, 'hide'>,
  { repo, comment }: DueHide,
  signal?: AbortSignal,
): Promise<MergeBriefHidden> => hiddenResult(comment, await host.hide(repo, comment, signal));

/**
 * The merge brief of each ready pull request, for the driver: due when `readyOf` gives a record
 * the latest brief was not posted for, or whose brief was hidden, or whose brief was posted before
 * the Barkeeper's part in it changed, found among the Brewery's own comments by its record's line
 * and its marker, else posted. And each outdated brief, hidden as outdated before the next brief
 * is posted: found when its comment is hidden or gone.
 */
export const mergeBriefEffects = (options: MergeBriefEffectsOptions): DriverEffects => {
  const { host, recipes, redProof = () => undefined, login, proofUrl, awaitsVerdict } = options;
  const awaits = awaitsVerdict !== undefined;
  // The brief, or the brief to hide, behind each key `due` gave; the driver asks `due` before it
  // applies a key.
  const briefs = new Map<string, DueBrief>();
  const hides = new Map<string, DueHide>();
  const briefFor = (key: string): DueBrief => {
    const due = briefs.get(key);
    if (due === undefined) throw new Error(`No merge brief ${key} is due`);
    return due;
  };
  const target: EffectTarget = {
    find: async (key, signal) => {
      const hide = hides.get(key);
      if (hide !== undefined) return findHide(host, hide, signal);
      const { repo, number, ready } = briefFor(key);
      // By the record alone: another record's brief a killed driver posted under this key stays,
      // and a base that moved since changes the text, not the record.
      const found = await host.find(repo, number, briefOf('', key, ready), signal);
      return found === undefined ? undefined : { result: resultOf(found.id, ready, awaits) };
    },
    apply: async (key, signal) => {
      const hide = hides.get(key);
      if (hide !== undefined) return applyHide(host, hide, signal);
      const { repo, number, rest, ready } = briefFor(key);
      const title = await host.title(repo, number, signal);
      const text = `${titleLine(title, ready.head)}\n\n${rest}`;
      const comment = await host.create(repo, number, briefOf(text, key, ready), signal);
      return resultOf(comment, ready, awaits);
    },
  };
  return {
    due: (state, batchId) => {
      const batch = state.batches.get(batchId);
      if (batch === undefined) return [];
      // The outdated briefs first, so the pull request never shows two at once.
      const outdated = outdatedBriefs(state, batch).flatMap(({ n, brief }) => {
        const where = whereOf(brief.pullRequest);
        if (where === undefined) return [];
        const key = hiddenKey(batchId, n);
        hides.set(effectKey.encode(key), { repo: where.repo, comment: brief.comment });
        return [key];
      });
      const bound = recipesFor(recipes, state, batchId, options.repositories);
      const ready = readyOf(state, batch, bound);
      // None while it waits for another: a brief says the pull request is there to merge.
      if (ready === undefined || standingWaits(batch, ready.pullRequest).length > 0) {
        return outdated;
      }
      const current = currentBrief(state, batchId, ready);
      if (current !== undefined && (current.awaitsVerdict === true) === awaits) return outdated;
      const where = whereOf(ready.pullRequest);
      if (where === undefined) return outdated;
      const key = briefKey(batchId, latestBrief(state, batchId).next);
      const asked = askedOf(state, batchId, options.repositories);
      const proofStep = (recipe: string) => redProof(recipe, asked);
      const target = awaitsVerdict?.(ready.pullRequest);
      const { githubUrl } = options;
      const rest = briefRest(
        state,
        batch,
        ready,
        bound,
        proofStep,
        login,
        proofUrl,
        target,
        githubUrl,
      );
      briefs.set(effectKey.encode(key), { ...where, rest, ready });
      return [...outdated, key];
    },
    target,
  };
};
