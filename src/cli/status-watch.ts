// `foedrum status --watch`: a board of the live batches, redrawn in place about once a
// second on a terminal, read from the Brewery's store as `foedrum status` reads it.

import { followedPullRequests } from '../engine/approved-plan.ts';
import { aliasOf } from '../engine/batch-id.ts';
import { brewedMs } from '../engine/brewed-time.ts';
import type { CheckSlots } from '../engine/check-slots.ts';
import { breweryIssueOf, claimOfOrder } from '../engine/claim-order-of.ts';
import { orderName } from '../engine/claim-orders.ts';
import type { Batch, State } from '../engine/fold.ts';
import { openedPullRequest } from '../engine/pull-request.ts';
import type { Recipes } from '../engine/recipes.ts';
import type { Repositories } from '../engine/shelf.ts';
import { sameRepo } from '../engine/task-tree.ts';
import { laneStatus } from '../engine/worktree-claims.ts';
import { messageOf } from '../platform/errors.ts';
import type { BreweryConfig } from '../schemas/brewery-config.ts';
import { columns } from './columns.ts';
import { elapsed, fit, runningAttempts } from './live-line.ts';
import type { BoardTerminal } from './live-terminal.ts';
import type { CliResult } from './run.ts';
import { behindOrNothing, notRunningLine } from './serve-seen.ts';
import { boardRow, uncappedLine } from './status.ts';

/** What the board needs from the machine. */
export interface WatchShell {
  /** The terminal the board is drawn on; none where `status --watch` is refused. */
  terminal: BoardTerminal | undefined;
  /** The Brewery's store, folded from the events after the last one read: no git, no kept branches. */
  state: () => State;
  /** Aborts on Ctrl+C or a stop. */
  signal: AbortSignal;
  clock: () => Date;
  /** Waits `ms`, or less once `signal` aborts. */
  wait: (ms: number, signal: AbortSignal) => Promise<void>;
  /**
   * The Brewery's cap on check steps, whose waiting checks the rows name, counted at each board for
   * the state it draws, as `foedrum status` counts it.
   */
  slots?: (state: State) => CheckSlots | undefined;
  /** The Brewery's recipes, which say whether a fix round can start at all. */
  recipes?: () => Recipes;
  /** The repositories those recipes are asked with, read once from foedrum.jsonc. */
  repositories?: () => Repositories;
  /** How the lines under a row name a repository, read once from foedrum.jsonc. */
  names?: () => BoardNames | undefined;
  /**
   * When a serve last recorded that it was alive, read afresh at each board as `state` is; the board
   * starts with a line when no serve drives the Brewery. Absent, the board says nothing of it.
   */
  serveSeen?: () => Date | undefined;
  /**
   * The line that says how far Foedrum's own code is behind main, from what serve last fetched or
   * recorded; read once, before the first board. Absent, the board says nothing of it.
   */
  behind?: () => Promise<string | undefined>;
}

/** What the board names a repository by, from foedrum.jsonc. */
export interface BoardNames {
  /** The Brewery's `owner/name`. */
  brewery: string;
  /** Each target repository's alias, by its `owner/name` in lower case. */
  aliases: ReadonlyMap<string, string>;
}

/** The names `config` gives the board: none when it names no Brewery. */
export const boardNames = (config: BreweryConfig): BoardNames | undefined =>
  config.brewery === undefined
    ? undefined
    : {
        brewery: config.brewery,
        aliases: new Map(
          Object.entries(config.repositories).flatMap(([repo, { alias }]) =>
            alias === undefined ? [] : [[repo.toLowerCase(), alias] as const],
          ),
        ),
      };

/** A pull request's repository and number, from its URL. */
const PULL_REQUEST_URL = /^https:\/\/[^/]+\/([^/]+\/[^/]+)\/pull\/(\d+)$/;

const ownerOf = (repo: string): string => repo.slice(0, repo.indexOf('/')).toLowerCase();

/**
 * How the lines under a row say `repo`: a repository of the Brewery's owner by its alias,
 * the batch id's as `foedrum status` reads it, else foedrum.jsonc's, else its name; any other in full.
 */
const repoSaid = (repo: string, names: BoardNames | undefined, alias?: string): string => {
  if (names === undefined || ownerOf(repo) !== ownerOf(names.brewery)) return repo;
  return alias ?? names.aliases.get(repo.toLowerCase()) ?? repo.slice(repo.indexOf('/') + 1);
};

/**
 * What the issue line names: a claimed batch's issue once its Brewery issue is open (the
 * row names it before), a sub-order's parent order and the issue that order claims, if any; nothing
 * for a Brewery order, which the row names.
 */
const issueOf = (state: State, batch: Batch, names: BoardNames | undefined): string | undefined => {
  if (batch.repo !== undefined) {
    return breweryIssueOf(state, batch) === undefined
      ? undefined
      : `${repoSaid(batch.repo, names, aliasOf(batch.id))} #${batch.issue}`;
  }
  const parent = state.subOrders.get(batch.issue)?.order;
  if (parent === undefined) return undefined;
  const claimed = claimOfOrder(state, parent);
  const of = `sub-order of #${parent}`;
  return claimed?.repo === undefined
    ? of
    : `${of} | ${repoSaid(claimed.repo, names, aliasOf(claimed.id))} #${claimed.issue}`;
};

/**
 * A batch's pull requests, in the order they opened: one in the batch's own repository, the
 * Brewery's for a Brewery issue, is `PR #<n>`, one in another `PR <repo> #<n>`.
 */
export const pullRequestsSaid = (state: State, batch: Batch, names?: BoardNames): string[] => {
  const { lane } = batch;
  const opened = openedPullRequest(state, batch.id);
  const urls =
    lane.kind === 'on_tap' ? followedPullRequests(batch) : opened === undefined ? [] : [opened];
  const own = batch.repo ?? names?.brewery;
  return urls.map((url) => {
    const [, repo, number] = PULL_REQUEST_URL.exec(url) ?? [];
    if (repo === undefined || number === undefined) return `PR ${url}`;
    return own !== undefined && sameRepo(repo, own)
      ? `PR #${number}`
      : `PR ${repoSaid(repo, names)} #${number}`;
  });
};

/**
 * The lines under a batch's row that name the issue it builds and its pull requests:
 * `  sub-order of #105 | foedrum #1385`, then `  PR foedrum #1438`, each only when it has
 * something to name; several pull requests are on the one line.
 */
export const issueLine = (state: State, batch: Batch, names?: BoardNames): string[] => {
  const issue = issueOf(state, batch, names);
  const pullRequests = pullRequestsSaid(state, batch, names);
  return [
    ...(issue === undefined ? [] : [`  ${issue}`]),
    ...(pullRequests.length === 0 ? [] : [`  ${pullRequests.join('  ')}`]),
  ];
};

/** How often the board is redrawn. */
const REDRAW_MS = 1000;

const refusal = 'foedrum status --watch needs a terminal; foedrum status prints the batches once';

/** Draws the board until `shell.signal` aborts, exit code 0; refuses, exit code 1, off a terminal. */
export const watchStatus = async (shell: WatchShell): Promise<CliResult> => {
  const { terminal, state, signal, clock, wait } = shell;
  if (terminal === undefined) return { exitCode: 1, stdout: '', stderr: `${refusal}\n` };
  const names = shell.names?.();
  const repositories = shell.repositories?.();
  // Read once: it changes only when serve starts, and a board redrawn each second runs no git.
  const behind = await behindOrNothing(shell.behind);
  // When this board first saw each running attempt run, as `brew` counts `seenAt`.
  let seenAt = new Map<string, number>();
  // The lines of the board of the store as `folded` holds it now, before they are fitted.
  const board = (folded: State): string[] => {
    const now = clock();
    const at = now.getTime();
    const slots = shell.slots?.(folded);
    const batches = [...folded.batches.values()].filter(({ lane }) => laneStatus(lane) === 'live');
    const seen = new Map<string, number>();
    // A batch's row is all short, so the columns stay in view; the rest, such as a Stuck reason,
    // goes on a line under it that a narrow terminal cuts at its end.
    const groups = batches.map((batch) => {
      const brewed = brewedMs(batch, at);
      const age = brewed === undefined ? '-' : elapsed(brewed);
      const attempts = (batch.lane.kind === 'brewing' ? runningAttempts(batch) : []).map(
        ({ label }) => {
          const key = `${batch.id}/${label}`;
          const first = seenAt.get(key) ?? at;
          seen.set(key, first);
          return `  ${label} / ${elapsed(Math.max(0, at - first))}`;
        },
      );
      const row = boardRow(folded, batch, now, slots, shell.recipes, repositories);
      const { cells, message, paused } = row;
      const issue = breweryIssueOf(folded, batch);
      const number = issue === undefined ? orderName(folded, batch) : `#${issue}`;
      const lines = [
        ...issueLine(folded, batch, names),
        ...(message === '' ? [] : [`  ${message}`]),
        ...(paused === undefined ? [] : [`  ${paused}`]),
        ...attempts,
      ];
      const [stateCell, short, total] = cells;
      // A running attempt's line says what the row's few words would, so with it the cell stays
      // empty; a board too tall for the lines keeps them.
      return {
        row: [number, stateCell, short, total, age],
        bare: [number, stateCell, attempts.length === 0 ? short : '', total, age],
        attempts: lines,
      };
    });
    seenAt = seen;
    const rows = columns(
      groups.map(({ row }) => row),
      '',
    );
    const bareRows = columns(
      groups.map(({ bare }) => bare),
      '',
    );
    const header =
      batches.length === 0
        ? 'No live batches.'
        : `${batches.length} live ${batches.length === 1 ? 'batch' : 'batches'}`;
    const above = [
      shell.serveSeen === undefined ? undefined : notRunningLine(shell.serveSeen(), now),
      uncappedLine(slots),
      behind,
    ].filter((line) => line !== undefined);
    const height = terminal.rows();
    // The lines above, the header and the rows leave the last line of the terminal free; the
    // attempts' lines go before any row does, and a row that does not fit is told as a count.
    const room =
      height === undefined ? Number.POSITIVE_INFINITY : Math.max(1, height - 1) - 1 - above.length;
    const withAttempts = groups.flatMap(({ attempts }, i) => [bareRows[i] ?? '', ...attempts]);
    let body = withAttempts;
    if (withAttempts.length > room) {
      body = rows;
      if (rows.length > room) {
        // On a terminal of two rows, only the first line fits.
        const kept = room - 1;
        body = room < 1 ? [] : [...rows.slice(0, kept), `and ${rows.length - kept} more batches`];
      }
    }
    return [...above, header, ...body];
  };
  // The last board of a store that read, which stays on screen while a read fails.
  let last: string[] = [];
  const draw = (): void => {
    let lines: string[];
    try {
      lines = board(state());
      last = lines;
    } catch (error) {
      // A read that fails, such as a store busy while a driver writes, ends no watch: the last
      // board stays, cut where it must be so that it and the line that says so fit in the height
      // less one, and the next board reads again. From a resize it would be uncaught.
      const message = messageOf(error);
      const height = terminal.rows();
      const kept = height === undefined ? last : last.slice(0, Math.max(0, height - 2));
      lines = [...kept, `could not read the store: ${message}; trying again each second`];
    }
    terminal.redraw(lines.map((line) => fit(line, terminal.columns())));
  };
  const stopResize = terminal.onResize(draw);
  try {
    while (!signal.aborted) {
      draw();
      await wait(REDRAW_MS, signal);
    }
  } finally {
    // The last board stays on screen, and the prompt comes back on a line of its own.
    stopResize();
    terminal.finish();
  }
  return { exitCode: 0, stdout: '', stderr: '' };
};
