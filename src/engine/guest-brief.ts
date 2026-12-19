// The brief of a guest tasting: a claimed pull request's batch stops when its recipe ends, as the
// Stuck reason `guest_brief`, and a person answers `post` or `stop`. `post` comments the brief on
// the pull request once, through the effect ledger under `[batch, "guest-brief"]`; `stop` posts
// nothing. Every fact comes from the ledger and every model text goes through the merge brief's
// frame, since the pull request can be public (docs/design/humans/github.md).

import type { SystemRun } from '../schemas/brewery-config.ts';
import { type GravityReading, pullRequestOf } from '../schemas/events.ts';
import { labTechOf, OutDocSummary } from '../schemas/out-doc.ts';
import { checkReadings } from './check-readings.ts';
import { commentId, effectMarker, markedComment } from './claim-effects.ts';
import { cutForComment } from './comment-revisions.ts';
import { code } from './comment-text.ts';
import type { DriverEffects } from './driver.ts';
import { effectKey } from './effect-key.ts';
import type { EffectTarget } from './effects.ts';
import type { Batch, State } from './fold.ts';
import {
  findingFiles,
  type MergeBriefEffectsOptions,
  type MergeBriefHost,
  notRunLines,
  openLines,
  proofSections,
  riskLines,
  type Steps,
  stepsOf,
  succeededOutput,
  type Told,
  toldFrame,
} from './merge-brief-post.ts';
import { withoutClosingKeywords } from './plain-within.ts';
import { claimedPullRequestOf } from './pull-request-claims.ts';
import { type ChangedFile, readFirstLine, sizeOf } from './read-first.ts';
import { checkOf, plain, readingText, shortSha } from './status-comment.ts';

/** The one question a batch whose guest tasting ended asks, which `foedrum answer` answers. */
export const GUEST_BRIEF_QUESTION =
  'The guest tasting is done: post its brief as a comment on the pull request, or stop the batch?';

/** The pull request's comments, title and changed files on the code host, as the Brewery has them. */
export interface GuestBriefHost extends Pick<MergeBriefHost, 'find' | 'create' | 'title'> {
  /** The files the pull request changes, each with the lines it adds and deletes. */
  changedFiles(repo: string, number: number, signal?: AbortSignal): Promise<readonly ChangedFile[]>;
}

export type GuestBriefEffectsOptions = Pick<MergeBriefEffectsOptions, 'recipes' | 'proofUrl'> & {
  host: GuestBriefHost;
  /**
   * A repository's system run (`foedrum.jsonc`'s `systemRun`), whose `briefLines` is how many lines
   * of the run's log and of the build's output a bump's brief shows; without it, 30.
   */
  systemRun?: (repo: string) => SystemRun | undefined;
};

const INTRO =
  'Foedrum tasted this head as a guest. What ran is read from its own record; the findings are a model’s reading of the change, advice only.';

/** How each check ended, a failed one first: 0 failed, 1 passed, 2 skipped. */
const rank = (reading: GravityReading): number => {
  if (reading.result === 'skipped') return 2;
  return reading.result === 'exited' && reading.exitCode === 0 ? 1 : 0;
};

/** Each check step's readings as they ended, with the tail a check that did not pass printed. */
const checkLines = (steps: Steps, told: Told): string[] =>
  steps.ids.flatMap((stepId) => {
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

/** The summary of each Lab tech's report: what the change does, in the Lab tech's words. */
const doesLines = (steps: Steps, told: Told): string[] =>
  steps.ids.flatMap((stepId) => {
    const output = succeededOutput(steps.batch, stepId)?.output;
    const summary = labTechOf(output) === undefined ? undefined : OutDocSummary.safeParse(output);
    return summary?.success === true ? [told(summary.data.summary, stepId)] : [];
  });

/** A brief that is due: where it goes, and how its text is written once the code host answered. */
interface DueBrief {
  repo: string;
  number: number;
  render: (title: string, files: readonly ChangedFile[]) => string;
}

/** The text of the brief of `batch`, less what only the code host knows: the title and the files. */
const renderOf =
  (state: State, batch: Batch, head: string, options: GuestBriefEffectsOptions) =>
  (title: string, files: readonly ChangedFile[]): string => {
    const { told, toldClaim } = toldFrame(state, batch, withoutClosingKeywords);
    const { steps, onHead } = stepsOf(state, batch, options.recipes);
    const size = sizeOf(files);
    const does = doesLines(steps, told);
    const checks = [...checkLines(steps, told), ...notRunLines(steps, undefined, told)];
    const findings = openLines(steps, told);
    const risks = riskLines(steps, told);
    const sections = [
      [`### Guest tasting: ${plain(title)} @ ${code(shortSha(head))}`],
      [INTRO],
      ...(does.length === 0 ? [] : [['**What it does**', ...does]]),
      ...(size === undefined ? [] : [[readFirstLine(size, findingFiles(onHead))]]),
      ...(checks.length === 0 ? [] : [['**Checks**', ...checks]]),
      ...proofSections(steps, batch.id, options.proofUrl, toldClaim),
      ['**Findings**', ...(findings.length === 0 ? ['No finding was recorded.'] : findings)],
      ...(risks.length === 0 ? [] : [['**Risk left**', ...risks]]),
    ];
    // Below the length GitHub keeps, with room for the marker a find reads the comment by.
    return cutForComment(sections.map((lines) => lines.join('\n')).join('\n\n'));
  };

/** The effect that comments the brief of each guest batch a person answered `post`, once. */
export const guestBriefEffects = (options: GuestBriefEffectsOptions): DriverEffects => {
  const { host } = options;
  // The brief behind the key `due` gave; the driver asks `due` before it applies a key.
  const briefs = new Map<string, DueBrief>();
  const briefFor = (key: string): DueBrief => {
    const due = briefs.get(key);
    if (due === undefined) throw new Error(`No guest brief ${key} is due`);
    return due;
  };
  const target: EffectTarget = {
    find: async (key, signal) => {
      const { repo, number } = briefFor(key);
      const found = await host.find(repo, number, effectMarker(key), signal);
      return found === undefined ? undefined : { result: { comment: commentId(found.id) } };
    },
    apply: async (key, signal) => {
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
      const stop = batch.stops?.at(-1);
      if (
        batch.lane.kind !== 'on_tap' ||
        stop?.reason.kind !== 'guest_brief' ||
        stop.resolution?.command !== 'answer'
      ) {
        return [];
      }
      const key = { batchId, effect: 'guest-brief' };
      const text = effectKey.encode(key);
      if (state.effects.has(text)) return [];
      briefs.set(text, {
        ...pullRequestOf(claimed.url),
        render: renderOf(state, batch, claimed.head, options),
      });
      return [key];
    },
    target,
  };
};
