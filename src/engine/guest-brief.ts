// The brief of a guest tasting: a claimed pull request's batch stops when its recipe ends, as the
// Stuck reason `guest_brief`, and a person answers `post` or `stop`. `post` comments the brief on
// the pull request once, through the effect ledger under `[batch, "guest-brief"]`, after the
// briefs of earlier rounds are hidden as outdated, each an effect of its own; `stop` posts
// nothing. Every fact comes from the ledger and every model text goes through the merge brief's
// frame, since the pull request can be public (docs/design/humans/github.md).

import { passed } from '../checks/gravity.ts';
import { DEFAULT_SYSTEM_RUN, type SystemRun } from '../schemas/brewery-config.ts';
import { type GravityReading, pullRequestOf } from '../schemas/events.ts';
import { labTechOf, OutDocSummary } from '../schemas/out-doc.ts';
import { checkOf } from './check-of.ts';
import { checkReadings } from './check-readings.ts';
import { commentId, effectMarker, markedComment } from './claim-effects.ts';
import { cutForComment } from './comment-revisions.ts';
import { code } from './comment-text.ts';
import type { DriverEffects } from './driver.ts';
import { effectKey } from './effect-key.ts';
import type { EffectTarget } from './effects.ts';
import type { Batch, State } from './fold.ts';
import {
  briefAnswered,
  carriedFindings,
  earlierBriefComments,
  guestBriefHiddenKey,
  guestBriefKey,
  laterBriefPosted,
  type Outcome,
  outcomesOf,
} from './guest-rounds.ts';
import { MOST_FINDINGS_LISTED } from './lens-rounds.ts';
import {
  applyHide,
  type DueHide,
  findHide,
  findingFiles,
  type MergeBriefEffectsOptions,
  type MergeBriefHost,
  NONE_NAMED,
  notRunLines,
  openLines,
  proofSections,
  risksOf,
  type Steps,
  stepsOf,
  succeededOutput,
  type Told,
  toldFrame,
} from './merge-brief-post.ts';
import { withoutClosingKeywords } from './plain-within.ts';
import { answerer, findingText } from './pull-request.ts';
import { claimedPullRequestOf } from './pull-request-claims.ts';
import { type ChangedFile, readFirstLine, sizeOf } from './read-first.ts';
import type { Asked } from './recipes.ts';
import { securityFinding, stepLensesOf, withheldFinding } from './security-findings.ts';
import { askedOf, recipesFor } from './shelf.ts';
import { pastBySkip } from './skip-past.ts';
import { plain, readingText, shortSha } from './status-comment.ts';
import { decider } from './typed-by.ts';

/** The one question a batch whose guest tasting ended asks, which `foedrum answer` answers. */
export const GUEST_BRIEF_QUESTION =
  'The guest tasting is done: post its brief as a comment on the pull request, or stop the batch?';

/** The pull request's comments, title and changed files on the code host, as the Brewery has them. */
export interface GuestBriefHost
  extends Pick<MergeBriefHost, 'find' | 'create' | 'title' | 'hidden' | 'hide'> {
  /** The files the pull request changes, each with the lines it adds and deletes. */
  changedFiles(repo: string, number: number, signal?: AbortSignal): Promise<readonly ChangedFile[]>;
}

export type GuestBriefEffectsOptions = Pick<
  MergeBriefEffectsOptions,
  'recipes' | 'repositories' | 'login' | 'proofUrl'
> & {
  host: GuestBriefHost;
  /**
   * A repository's system run (`foedrum.jsonc`'s `systemRun`), whose `briefLines` is how many lines
   * of the run's log and of the build's output a bump's brief shows; without it, 30.
   */
  systemRun?: (repo: string) => SystemRun | undefined;
  /**
   * Whether step `stepId` of recipe `recipe` is the recipe's system run, as its check says; without
   * it, the step named `run`.
   */
  runsSystem?: (recipe: string, stepId: string, asked?: Asked) => boolean;
};

const READY = '**Ready to merge.** Every check and the system run passed.';

const INTRO =
  'Foedrum tasted this head as a guest. What ran is read from its own record; the findings are a model’s reading of the change, advice only.';

/**
 * The id of the step of the guest-tasting recipe that runs the system of a proven Dependabot bump,
 * where nothing says which step does.
 */
const SYSTEM_RUN_STEP = 'run';

/** The step of the batch's recipe that runs the system of a proven Dependabot bump, when it has one. */
const systemStepOf = (steps: Steps, options: GuestBriefEffectsOptions): string | undefined => {
  const name = steps.batch.recipe?.name;
  const runs =
    options.runsSystem ?? ((_recipe: string, stepId: string) => stepId === SYSTEM_RUN_STEP);
  return name === undefined
    ? undefined
    : steps.ids.find((stepId) => steps.recipe?.has(stepId) === true && runs(name, stepId));
};

/** The most characters of the log of the system run, and of the build's output, a brief shows. */
const MOST_BLOCK = 2_000;

/** How each check ended, a failed one first: 0 failed, 1 passed, 2 skipped. */
const rank = (reading: GravityReading): number => {
  if (reading.result === 'skipped') return 2;
  return passed(reading) ? 1 : 0;
};

/** Each check step's readings as they ended, with the tail a check that did not pass printed. */
const checkLines = (steps: Steps, told: Told, systemStep: string | undefined): string[] =>
  steps.ids.flatMap((stepId) => {
    if (stepId === systemStep) return [];
    const readings = checkReadings(steps.batch, stepId);
    if (readings === undefined) return [];
    const words = [...readings]
      .sort((a, b) => rank(a) - rank(b))
      .map((reading) => {
        if (rank(reading) === 1) return `${plain(checkOf(reading))} passed`;
        const said = plain(readingText(reading));
        const tail = reading.result === 'skipped' ? '' : told(reading.tail, stepId);
        return tail === '' ? said : `${said}, which printed: ${tail}`;
      });
    return [`- ${code(stepId)}: ${words.join('; ')}`];
  });

/** The step that ran the system, which only a proven Dependabot bump's guest tasting has. */
const ranSystem = ({ batch }: Steps, systemStep: string | undefined): string | undefined =>
  systemStep !== undefined && batch.skipped?.has(systemStep) !== true ? systemStep : undefined;

/**
 * Why a bump is not ready to merge: the first check, or the system run, that failed, did not run or
 * was skipped by a person, whom the GitHub login names; undefined when every one passed.
 */
const notReady = (
  steps: Steps,
  told: Told,
  systemStep: string | undefined,
  login: string | undefined,
): string | undefined => {
  for (const stepId of steps.ids) {
    if (steps.recipe?.check(stepId) !== true) continue;
    const readings = checkReadings(steps.batch, stepId);
    if (readings === undefined) {
      const step = stepId === systemStep ? 'the system run' : `the check step ${code(stepId)}`;
      return pastBySkip(steps.batch).some((past) => past.stepId === stepId)
        ? `${step} was skipped by ${decider(told(answerer(login), stepId), steps.batch.skipVia?.get(stepId))}`
        : `${step} did not run`;
    }
    const failed = readings.find((reading) => !passed(reading));
    if (failed !== undefined) return told(readingText(failed), stepId);
  }
  return undefined;
};

/**
 * The last `most` lines of `tail` that are not blank, each as one inert line of a list and all of
 * them within `MOST_BLOCK` characters, the end of the log kept.
 */
const logLines = (tail: string, most: number, told: Told, stepId: string): string[] => {
  const lines = tail
    .split('\n')
    .filter((line) => line.trim() !== '')
    .slice(-most)
    // An `@` right after a letter or digit (`left-pad@1.0.0`) is no mention to GitHub: it stays.
    .map((line) => `- ${told(line, stepId).replace(/(?<=[A-Za-z0-9])&#64;/g, '@')}`);
  const kept: string[] = [];
  let size = 0;
  for (const line of lines.reverse()) {
    size += line.length + 1;
    if (size > MOST_BLOCK) break;
    kept.unshift(line);
  }
  return kept;
};

/** The tail of a reading that ran, as the log its section shows. */
const tailOfReading = (reading: GravityReading | undefined): string =>
  reading === undefined || reading.result === 'skipped' ? '' : reading.tail;

/**
 * The sections of a proven bump's brief about the system: the build's output as its warnings, even
 * when it passed, and the run's log with how the run ended; each is left out when it has nothing.
 */
const systemSections = (steps: Steps, told: Told, most: number, systemStep: string): string[][] => {
  const build = steps.ids
    .flatMap((stepId) =>
      (checkReadings(steps.batch, stepId) ?? []).map((reading) => ({ stepId, reading })),
    )
    .find(({ reading }) => reading.result !== 'skipped' && reading.check === 'build');
  // npm echoes each script it runs as a `> name@version script` header: no warning of the build.
  const output = tailOfReading(build?.reading)
    .split('\n')
    .filter((line) => !line.startsWith('> '))
    .join('\n');
  const warnings = logLines(output, most, told, build?.stepId ?? '');
  const run = checkReadings(steps.batch, systemStep)?.at(-1);
  return [
    ...(warnings.length === 0 ? [] : [['**Build warnings**', ...warnings]]),
    ...(run === undefined
      ? []
      : [
          [
            '**System run**',
            told(passed(run) ? `${checkOf(run)} passed` : readingText(run), systemStep),
            ...logLines(tailOfReading(run), most, told, systemStep),
          ],
        ]),
  ];
};

/** The summary of each Lab tech's report: what the change does, in the Lab tech's words. */
const doesLines = (steps: Steps, told: Told): string[] =>
  steps.ids.flatMap((stepId) => {
    const output = succeededOutput(steps.batch, stepId)?.output;
    const summary = labTechOf(output) === undefined ? undefined : OutDocSummary.safeParse(output);
    return summary?.success === true ? [told(summary.data.summary, stepId)] : [];
  });

/** The order the outcomes are listed in: what still needs work first. */
const OUTCOME_ORDER = { open: 0, argued: 1, fixed: 2 };

/** What became of each earlier finding, the first of them, and a count of the rest. */
const earlierSection = (outcomes: readonly Outcome[], told: Told): string[][] => {
  if (outcomes.length === 0) return [];
  const lines = [...outcomes]
    .sort((a, b) => OUTCOME_ORDER[a.state] - OUTCOME_ORDER[b.state])
    .slice(0, MOST_FINDINGS_LISTED)
    .map(({ finding, stepId, state, reason }) => {
      const why = `${told(findingText(finding), stepId)}: ${told(finding.why, stepId)}`;
      const said = reason === undefined ? 'Not judged at this head.' : told(reason, stepId);
      return `- ${state}: ${why} — ${said}`;
    });
  const more = outcomes.length - lines.length;
  return [['**Earlier findings**', ...lines, ...(more > 0 ? [`- and ${more} more`] : [])]];
};

/** A brief that is due: where it goes, and how its text is written once the code host answered. */
interface DueBrief {
  repo: string;
  number: number;
  render: (title: string, files: readonly ChangedFile[]) => string;
}

/**
 * The text of the brief of `batch` of `repo`, less what only the code host knows: the title and the
 * files. The brief of a proven Dependabot bump opens with its verdict and shows the system.
 */
const renderOf =
  (state: State, batch: Batch, repo: string, head: string, options: GuestBriefEffectsOptions) =>
  (title: string, files: readonly ChangedFile[]): string => {
    const { told, toldClaim } = toldFrame(state, batch, withoutClosingKeywords);
    const { steps, onHead } = stepsOf(state, batch, options.recipes);
    const size = sizeOf(files);
    const does = doesLines(steps, told);
    // The run step has its own section, so it is no line of the checks.
    const systemStep = systemStepOf(steps, options);
    const checks = [
      ...checkLines(steps, told, systemStep),
      ...notRunLines(steps, systemStep, told),
    ];
    const lensesOf = stepLensesOf(batch, options.recipes);
    const withheld = withheldFinding(batch, lensesOf);
    // What the brief does not name, the merge brief would not either.
    let leftOut = false;
    const findings = openLines(steps, told, (stepId, attempt, finding) => {
      const held = withheld(stepId, attempt, finding);
      leftOut ||= held;
      return held;
    });
    // An earlier round brewed the same recipe, so its step has the lenses this round's has.
    const outcomes = outcomesOf(carriedFindings(state, batch), batch).filter(
      ({ finding, stepId }) =>
        finding.introduced || !securityFinding(finding, steps.recipe?.lenses(stepId)),
    );
    const stillOpen = outcomes.flatMap((each) =>
      each.state === 'open' ? [each.finding.file] : [],
    );
    const risks = risksOf(steps, told, lensesOf);
    const ran = ranSystem(steps, systemStep);
    const most = (options.systemRun?.(repo) ?? DEFAULT_SYSTEM_RUN).briefLines;
    const why = ran === undefined ? undefined : notReady(steps, told, ran, options.login);
    const sections = [
      [`### Guest tasting: ${plain(title)} @ ${code(shortSha(head))}`],
      ...(ran === undefined ? [] : [[why === undefined ? READY : `**Not ready.** ${why}.`]]),
      [INTRO],
      ...(does.length === 0 ? [] : [['**What it does**', ...does]]),
      ...(size === undefined
        ? []
        : [[readFirstLine(size, [...findingFiles(onHead), ...stillOpen])]]),
      ...(checks.length === 0 ? [] : [['**Checks**', ...checks]]),
      ...(ran === undefined ? [] : systemSections(steps, told, most, ran)),
      ...proofSections(steps, batch.id, options.proofUrl, toldClaim),
      ...earlierSection(outcomes, told),
      [
        '**Findings**',
        ...(findings.length > 0 ? findings : [leftOut ? NONE_NAMED : 'No finding was recorded.']),
      ],
      ...(risks.lines.length > 0 || risks.leftOut
        ? [['**Risk left**', ...(risks.lines.length > 0 ? risks.lines : [NONE_NAMED])]]
        : []),
    ];
    // Below the length GitHub keeps, with room for the marker a find reads the comment by.
    return cutForComment(sections.map((lines) => lines.join('\n')).join('\n\n'));
  };

/**
 * The effect that comments the brief of each guest batch a person answered `post`, once, unless a
 * later round's brief is posted first. Before it, one effect for each earlier brief hides it as
 * outdated, found when its comment is hidden or gone.
 */
export const guestBriefEffects = (options: GuestBriefEffectsOptions): DriverEffects => {
  const { host } = options;
  // The brief, or the brief to hide, behind each key `due` gave; the driver asks `due` before it
  // applies a key.
  const briefs = new Map<string, DueBrief>();
  const hides = new Map<string, DueHide>();
  const briefFor = (key: string): DueBrief => {
    const due = briefs.get(key);
    if (due === undefined) throw new Error(`No guest brief ${key} is due`);
    return due;
  };
  const target: EffectTarget = {
    find: async (key, signal) => {
      const hide = hides.get(key);
      if (hide !== undefined) return findHide(host, hide, signal);
      const { repo, number } = briefFor(key);
      const found = await host.find(repo, number, effectMarker(key), signal);
      return found === undefined ? undefined : { result: { comment: commentId(found.id) } };
    },
    apply: async (key, signal) => {
      const hide = hides.get(key);
      if (hide !== undefined) return applyHide(host, hide, signal);
      const { repo, number, render } = briefFor(key);
      const title = await host.title(repo, number, signal);
      const files = await host.changedFiles(repo, number, signal);
      const created = await host.create(
        repo,
        number,
        markedComment(render(title, files), key),
        signal,
      );
      return { comment: commentId(created) };
    },
  };
  return {
    due: (state, batchId) => {
      const batch = state.batches.get(batchId);
      const claimed = batch === undefined ? undefined : claimedPullRequestOf(batch);
      if (batch === undefined || claimed === undefined) return [];
      // Only a brief a person answered post, which put the batch on tap from its stop.
      if (!briefAnswered(batch) || laterBriefPosted(state, batch)) return [];
      const key = guestBriefKey(batchId);
      const text = effectKey.encode(key);
      if (state.effects.has(text)) return [];
      const { repo, number } = pullRequestOf(claimed.url);
      const { recipes, repositories, runsSystem } = options;
      const asked = askedOf(state, batchId, repositories);
      const bound = {
        ...options,
        recipes: recipesFor(recipes, state, batchId, repositories),
        ...(runsSystem === undefined
          ? {}
          : { runsSystem: (name: string, stepId: string) => runsSystem(name, stepId, asked) }),
      };
      briefs.set(text, { repo, number, render: renderOf(state, batch, repo, claimed.head, bound) });
      // Before the brief, so the pull request never shows two at once.
      const earlier = earlierBriefComments(state, batch).flatMap((comment) => {
        const hideKey = guestBriefHiddenKey(batchId, comment);
        const hideText = effectKey.encode(hideKey);
        if (state.effects.has(hideText)) return [];
        hides.set(hideText, { repo, comment });
        return [hideKey];
      });
      return [...earlier, key];
    },
    target,
  };
};
