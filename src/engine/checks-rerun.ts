// The rerun of the failed checks of an open pull request's head, asked once through the ledger
// (ADR 0432): `pull_request.checks_rerun` says the batch's brewer judged them not this change's, or
// that they never ran the tests (ADR 0530), and the effect `[batch, "rerun.<head>"]` has the code
// host run the failed Actions jobs of each of their runs again; the head's later reruns, which come
// after a rerun for checks that never ran the tests, are `[batch, "rerun.<head>.<n>"]`, a judged one
// included. The checks recorded after that are the rerun's.

import { pullRequestOf } from '../schemas/events.ts';
import type { DriverEffects } from './driver.ts';
import { effectKey } from './effect-key.ts';
import { checkPassed } from './pr-checks.ts';
import { runsOf } from './pull-request-fix.ts';

/** The code host side of a rerun: the failed jobs of a GitHub Actions run, run again. */
export interface ChecksRerunHost {
  rerunFailedJobs(repo: string, run: number, signal?: AbortSignal): Promise<void>;
}

export interface ChecksRerunEffectsOptions {
  host: ChecksRerunHost;
}

/** A rerun that is due: where the runs are, and which. */
interface DueRerun {
  repo: string;
  runs: readonly number[];
}

/**
 * The rerun of each head whose failed checks the batch asked to run again, for the driver: due until
 * the ledger holds it, while the latest record is still that head's finished one. The code host
 * keeps no mark of it, so a rerun a killed driver asked for is asked once more: the checks it
 * started are recorded as running (`ran`), which ends the effect's being due.
 */
export const checksRerunEffects = (options: ChecksRerunEffectsOptions): DriverEffects => {
  const { host } = options;
  // The rerun behind each key `due` gave; the driver asks `due` before it applies a key.
  const reruns = new Map<string, DueRerun>();
  return {
    due: (state, batchId) => {
      const batch = state.batches.get(batchId);
      return Object.entries(batch?.pullRequestRerun ?? {}).flatMap(([url, rerun]) => {
        const { head, ran, reruns: count } = rerun;
        const key = { batchId, effect: count === 1 ? `rerun.${head}` : `rerun.${head}.${count}` };
        const record = batch?.pullRequestChecks?.[url];
        if (ran || state.effects.has(effectKey.encode(key))) return [];
        if (record?.kind !== 'finished' || record.head !== head) return [];
        const runs = runsOf(record.checks.filter(({ conclusion }) => !checkPassed(conclusion)));
        reruns.set(effectKey.encode(key), { repo: pullRequestOf(url).repo, runs });
        return [key];
      });
    },
    target: {
      find: async () => undefined,
      apply: async (key, signal) => {
        const due = reruns.get(key);
        if (due === undefined) throw new Error(`No rerun ${key} is due`);
        for (const run of due.runs) await host.rerunFailedJobs(due.repo, run, signal);
        return due.runs;
      },
    },
  };
};
