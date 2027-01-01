// `foedrum brew`, `foedrum mash` and `foedrum lauter`: the interactive driver of one batch, under an
// owner of its own, on the wiring it shares with `foedrum serve` (driver-wiring.ts). It ticks until
// the batch is on tap, cancelled or Stuck, and its exit code says which, so the plugin's session
// can ask the engineer and brew again. The rules are docs/design/humans/brew.md's.

import { type AttemptRef, attemptKey } from '../engine/attempt-key.ts';
import { defaultLeaseMs as leaseMs, releaseBatch, takeOver } from '../engine/batch-leases.ts';
import { brewedMs } from '../engine/brewed-time.ts';
import { closeStillDue } from '../engine/brewery-closes.ts';
import { askedWithAnswer } from '../engine/broken-project.ts';
import { breweryIssueOf, claimOrderOf } from '../engine/claim-order-of.ts';
import {
  calledAs,
  claimStandingOf,
  latestBatch,
  liveOrderOf,
  namedWork,
  saidAs,
} from '../engine/claim-orders.ts';
import { createCommandLog } from '../engine/command-log.ts';
import { hasCommitted, orderRefusal } from '../engine/decide.ts';
import type { DriverNotice } from '../engine/driver.ts';
import { DriverRunningError } from '../engine/driver-lock.ts';
import type { BatchLease } from '../engine/event-store.ts';
import {
  type Batch,
  foldedBatch,
  orderOfBatch,
  pauseOf,
  type State,
  unendedPullRequests,
} from '../engine/fold.ts';
import { DEFAULT_REASON, type PullRequestEnded, recordEndsOf } from '../engine/intake.ts';
import { slotWaitText, waitsForOpenSlot } from '../engine/limits.ts';
import { MASH_OVERRIDE_REASON } from '../engine/mash-in.ts';
import { planCommentOf } from '../engine/plan-comment.ts';
import { recipeLabels } from '../engine/recipe-labels.ts';
import type { Asked } from '../engine/recipes.ts';
import { askedOf, askedOfOrder, recipesFor } from '../engine/shelf.ts';
import { archivedIds } from '../engine/state-branch-git.ts';
import { statusCommentOf } from '../engine/status-comment.ts';
import type { AttemptProgress } from '../engine/supervisor.ts';
import { githubOrderLabels, type OrderIssue } from '../github/order-text.ts';
import { githubTargetTracker } from '../github/tracker.ts';
import { messageOf } from '../platform/errors.ts';
import type { OrderTarget } from '../schemas/commands.ts';
import type { Surface } from '../schemas/events.ts';
import { type OrderClaim, orderIssue } from './commands.ts';
import { closeOpened, type Opened, tick, wireDriver } from './driver-wiring.ts';
import {
  brewedLead,
  createLiveLine,
  doingWords,
  elapsed,
  type Running,
  runningAttempts,
} from './live-line.ts';
import { oneLine, printable } from './printable.ts';
import { waitSayer } from './project-loader.ts';
import { formatNotice, INTERVAL_MS, type ServeShell } from './serve.ts';
import { defaultRefusal, offered, type ServeSetup } from './serve-config.ts';
import { describeLane } from './status.ts';

/** What `foedrum brew` brews, as whom, and who asked. */
export interface BrewRequest {
  target: OrderTarget;
  /** The driver's owner: its lock's and its leases'. */
  owner: string;
  /** Who runs it, recorded on an order it makes and on a takeover. */
  by: string;
  via: Surface;
  /** `--take`: take the batch over from the driver that holds it, instead of refusing it. */
  take?: true;
  /** `foedrum mash`: route the batch to the Brewery's default recipe and drive it to its question. */
  mash?: true;
  /** `foedrum mash --override`: ask the Innkeeper again for a batch with a recipe. */
  override?: true;
  /** `foedrum lauter <issue>`: the batch whose plan a session corrects, taking it over. */
  lauter?: string;
  /**
   * Why it opens no interactive step's session, when it does not: it runs inside an agent's
   * session (`claude-code`), or its stdin is no terminal. Its driver then parks such a step's
   * attempt.
   */
  noSessions?: 'claude-code' | 'no-terminal';
}

/** The command a request runs as, which its lines name. */
const commandOf = (request: BrewRequest): string => {
  if (request.mash === true) return 'mash';
  return request.lauter !== undefined ? 'lauter' : 'brew';
};

/** How `foedrum brew` ends; 2, a wrong command line, is the terminal's. */
export const BREW_EXIT = {
  onTap: 0,
  failed: 1,
  stuck: 3,
  needsInput: 4,
  refused: 5,
  cancelled: 6,
} as const;

/** The lines of a batch that needs input: each question numbered as `foedrum answer` takes it. */
const questionLines = (state: State, stepId: string, batch: Batch): string[] => {
  const { lane } = batch;
  if (lane.kind !== 'stuck' || lane.reason.kind !== 'needs_input') return [];
  const { questions } = lane.reason;
  return [
    `${saidAs(state, batch)} needs input at ${stepId}:`,
    ...questions.flatMap(({ q, options, recommended, whyBlocking }, n) => [
      `  ${n + 1}. ${q} (${options.join(', ')}; recommended: ${recommended})`,
      `     why it blocks: ${whyBlocking}`,
    ]),
    `answer them in order with foedrum answer ${calledAs(state, batch)} ${questions.map((_, n) => `<answer ${n + 1}>`).join(' ')}, then brew again`,
  ];
};

/**
 * Why `foedrum mash` cannot route the issue's batch to the Brewery's default recipe, or undefined:
 * the batch already started a recipe, unless `--override` asks again, the Brewery has no recipe of
 * that name, it does not ask which recipe brews an order, or it has fewer than two to offer.
 */
const mashRefusal = (
  setup: ServeSetup,
  latest: Batch | undefined,
  override: boolean,
  named: string,
  called: string,
  asked: Asked,
): string | undefined => {
  if (latest?.recipe !== undefined && !override) {
    return `${named} already brews the recipe ${latest.recipe.name}; foedrum mash ${called} --override asks the Innkeeper again, or foedrum recipe ${called} <recipe> <reason> brews it with another`;
  }
  const name = setup.defaultRecipe;
  const asking = setup.recipes.find(name, asked);
  if (asking === undefined) return `the Brewery has no recipe ${name}`;
  if (!asking.choosesRecipe(asking.firstStep)) {
    return `the recipe ${name} does not ask which recipe brews an order: name one that does as defaultRecipe in foedrum.jsonc`;
  }
  const choices = offered(setup, name, asking.firstStep, asked);
  // A question needs two options.
  if (choices.length >= 2) return undefined;
  const [only] = choices;
  return only === undefined
    ? `the Brewery has no recipe to offer but ${name}`
    : `the Brewery has one recipe to offer, ${only.name}: label ${named} recipe:${only.name} to brew it`;
};

/**
 * The sub-orders of `order`'s approved plan that a new plan would leave with no order:
 * those its latest breakdown keeps, which are never the cancelled ones, whose batch has not ended,
 * or is on tap with a pull request with no recorded end. One with no batch yet has no work to leave.
 */
const unfinishedSubOrders = (state: State, order: OrderIssue): number[] => {
  const planned = order.repo === undefined ? state.orders.get(order.issue)?.subOrders : undefined;
  return (planned ?? []).filter((issue) => {
    const subOrder = state.subOrders.get(issue);
    if (subOrder === undefined) return false;
    const id = subOrder.batchIds.at(-1);
    const batch = id === undefined ? undefined : state.batches.get(id);
    if (batch === undefined) return false;
    const { kind } = batch.lane;
    return (kind !== 'on_tap' && kind !== 'cancelled') || unendedPullRequests(batch).length > 0;
  });
};

/**
 * Who drives a batch another driver holds, until when, and `wayOn`, what a person can do about it.
 * It never says that driver stopped, which Foedrum cannot tell.
 */
export const drivenBy = (state: State, lease: BatchLease, wayOn: string): string =>
  `${saidAs(state, foldedBatch(state, lease.batchId))} is driven by ${lease.owner} until ${lease.expiresAt.toISOString()}, when its lease ends by itself; ${wayOn}`;

/** What brewing an on-tap batch did once its pull requests ended and its effects applied. */
const endedLine = (
  said: string,
  batch: Batch,
  urls: readonly string[],
  order: number | undefined,
): string => {
  const merged = urls.every((url) => batch.pullRequestEnds?.[url] === 'merged');
  const ended = merged
    ? `${said} merged: ${urls.join(' ')}`
    : `${said} ended: ${urls.join(' ')} not all merged`;
  const issue =
    order === undefined ? [] : [`Brewery issue #${order} ${merged ? 'closed' : 'stays open'}`];
  const unassign = merged ? '' : ', unassign it to make it available';
  const claim =
    batch.repo === undefined ? [] : [`claim on ${batch.repo}#${batch.issue} released${unassign}`];
  const what = [...issue, ...claim].join(', ');
  return what === '' ? ended : `${ended}; ${what}`;
};

/** How often `foedrum brew` says which steps still run, when nothing else changed. */
const PROGRESS_MS = 30_000;
/**
 * How long a stopped brew waits for its open lauter session: claude has been seen to take over a
 * minute to exit once its terminal closed, and the attempt's lease outlasts the wait
 * (docs/design/humans/brew.md).
 */
const LAUTER_WAIT_MS = 2 * 60_000;

/** The attempts of `batch` that started, named `<step> #<n>`, whether they run now or ended. */
const startedLabels = (batch: Batch): string[] =>
  [...batch.steps.values()].flatMap(({ id, attempts }) =>
    [...attempts.values()]
      .filter(({ phase }) => phase !== 'scheduled')
      .map(({ attempt }) => `${id} #${attempt}`),
  );

/** Brews the batch of `request.target` until it stops; the exit code is a `BREW_EXIT`. */
export const runBrew = async (
  setup: ServeSetup,
  shell: ServeShell,
  request: BrewRequest,
): Promise<number> => {
  const { out, signal, clock, wait, intervalMs = INTERVAL_MS, terminal } = shell;
  const { target, owner, by, via } = request;
  // The live line, drawn only with a terminal, from this command's first second: the number it was
  // asked to brew until the batch says its own, and the time its attempts brewed.
  let lead = brewedLead(`${target.alias ?? ''}#${target.issue}`, () => 0);
  /** The live line leads `batch` by its number and the time its attempts brewed in `state`. */
  const leadBy = (state: () => State, batch: Batch): void => {
    lead = brewedLead(
      saidAs(state(), batch),
      (at) => brewedMs(foldedBatch(state(), batch.id), at) ?? 0,
    );
  };
  let brewingNow: () => Running[] = () => [];
  let progressOf: (ref: AttemptRef) => AttemptProgress | undefined = () => undefined;
  const drawing = createLiveLine({
    terminal,
    signal,
    clock,
    wait,
    batches: () => [{ lead, running: brewingNow(), progressOf }],
  });
  // Notices and questions may carry text a model wrote: never a control character on the
  // terminal, and never a line break, which would forge a line the session acts on.
  // A lasting line goes over the live line: it clears it, prints, and draws it again.
  const say = (line: string): void => {
    drawing.over(() => out(oneLine(printable(`foedrum ${commandOf(request)}: ${line}`))));
  };
  const refuse = (reason: string): number => {
    say(reason);
    return BREW_EXIT.refused;
  };
  // The issue's repository: a target issue's by its alias, which needs an intake.
  const { alias, issue } = target;
  const repository =
    alias === undefined
      ? undefined
      : setup.intake.repositories.find((each) => each.alias === alias);
  if (alias !== undefined && repository === undefined) {
    return refuse(`foedrum.jsonc names no repository with the alias ${alias} and an intake`);
  }
  let order: OrderIssue = repository === undefined ? { issue } : { issue, repo: repository.repo };
  // As it was given: its number, or the target issue until that is alive.
  const named = `${alias ?? ''}#${issue}`;
  // The lock first: a second brew under this owner is refused before it touches anything.
  let lock: Opened['lock'];
  try {
    lock = shell.lock(setup.workRoot, { brewery: setup.brewery, owner });
  } catch (error) {
    // A second terminal under the same owner may run beside the first under a name of its own.
    const beside =
      error instanceof DriverRunningError
        ? ', or give --as <name> to run another driver beside it'
        : '';
    return refuse(`${messageOf(error)}${beside}`);
  }
  const opened: Opened = { lock };
  let batchId: string | undefined;
  // Another driver's lease of the batch, once this driver lost it or never got it.
  let holder: BatchLease | undefined;
  const report = (notice: DriverNotice): void => {
    if (notice.kind === 'batch_lost' && notice.batchId === batchId) holder = notice.holder;
    say(formatNotice(notice));
  };
  const { lively } = drawing;
  try {
    drawing.start();
    const { store, driver, reads, claims, baseOf, projects } = await lively('starting', () =>
      wireDriver(setup, shell, opened, {
        takes: (id) => id === batchId,
        // None of the batches this owner left earlier: they lapse within a lease.
        drivesOn: () => false,
        // A tick under way when the stop comes starts nothing more.
        holds: () => !signal.aborted,
        // An interactive step's session opens on a terminal outside Claude Code.
        sessions: request.noSessions === undefined,
        say,
        report,
        doing: (what) => drawing.doing(doingWords(what)),
      }),
    );
    progressOf = (ref) => driver.progress(ref);
    // At once: claude may exit on the same hang-up before a tick under way ends.
    signal.addEventListener('abort', () => driver.stopLauter(), { once: true });
    // The driver cleans an ended batch's worktrees beside the tick; a brew ends with its batch, so
    // it waits for the cleanup under the live line.
    const ticked = (): Promise<void> =>
      lively(undefined, async () => {
        await tick(driver, report);
        await driver.cleaning();
      });
    const { recipes, repositories, brewery } = setup;
    const log = createCommandLog({ store, recipes, repositories, brewery });
    const heldElsewhere = (id: string): BatchLease | undefined =>
      store.batchLeases(clock()).find((lease) => lease.batchId === id && lease.owner !== owner);

    // A claimed issue is brewed and mashed by its Brewery issue, its order, and by that number
    // alone once it is alive.
    const work = namedWork(log.state(), target, () => repository?.repo, commandOf(request));
    if ('refused' in work) return refuse(work.refused);
    order = work.order;
    const { batch: last } = work;
    // How a line offers it now: its number, or its target issue until the number is alive.
    const called = (state: State): string => {
      if (repository === undefined) return String(issue);
      const alive = liveOrderOf(state, { issue, repo: repository.repo });
      return alive === undefined ? named : String(alive);
    };
    // A batch that ended cannot be taken over: its lease ends, and brew tries again.
    const wayOn = (state: State, held: Batch): string =>
      held.lane.kind === 'on_tap' || held.lane.kind === 'cancelled'
        ? `foedrum brew ${called(state)} tries again then`
        : `foedrum ${request.mash === true ? 'mash' : 'brew'} ${called(state)}${request.override === true ? ' --override' : ''} --take takes it over now`;
    const orderAgainLine = (state: State, batch: Batch): string => {
      const { lane } = describeLane(batch, called(state));
      return `${named} is ${lane}; foedrum order ${called(state)} orders it again`;
    };
    // A target issue that ended and whose Brewery issue a person deleted is claimed anew.
    const knew = last === undefined ? {} : claimOrderOf(log.state(), last.id);
    const deleted =
      alias !== undefined &&
      (last?.lane.kind === 'on_tap' || last?.lane.kind === 'cancelled') &&
      (knew.issue !== undefined || knew.earlier !== undefined);
    const latest = deleted ? undefined : last;
    // Brewing an on-tap batch records the ends of its pull requests and applies what follows, for a
    // person with no Cellar; a mash or a lauter of one keeps its own refusal.
    // A Brewery issue's batch has no claim to hold, but its open pull request refuses a new order
    // all the same.
    const openLine = (state: State, batch: Batch): string => {
      // Only its decomposition orders a sub-order, so closing it opens no order to a person.
      const close = state.subOrders.has(batch.issue)
        ? ''
        : 'close it first to order it again, and ';
      return `${named} is on tap with its pull request still open: ${unendedPullRequests(batch).join(' ')}; ${close}foedrum brew ${called(state)} reads it again once it ended`;
    };
    const heldLine = (state: State, batch: Batch): string =>
      `${named} is on tap and holds its claim until its pull requests end: ${unendedPullRequests(batch).join(' ')}; foedrum brew ${called(state)} reads them again`;
    const standing =
      latest?.repo === undefined ? undefined : claimStandingOf(log.state(), latest, latest.repo);
    const ending =
      commandOf(request) === 'brew' &&
      latest !== undefined &&
      (unendedPullRequests(latest).length > 0 ||
        standing === 'releasing' ||
        closeStillDue(
          log.state(),
          latest,
          recipesFor(recipes, log.state(), latest.id, repositories),
        ))
        ? latest
        : undefined;
    // A re-mash plans the order again, which would leave its plan's unfinished sub-orders with no
    // order.
    const override = request.override === true;
    if (override) {
      const unfinished = unfinishedSubOrders(log.state(), order);
      if (unfinished.length > 0) {
        const listed = unfinished.map((issue) => `#${issue}`).join(' ');
        return refuse(
          `${named}'s approved plan opened sub-orders ${listed}; a new plan would leave them with no order: brew them, or foedrum recipe <sub-order> <recipe> <reason> changes one`,
        );
      }
    }
    // A lauter names a batch, whose lane its refusal names.
    if (request.lauter !== undefined && latest === undefined) {
      return refuse(`${named} has no batch to correct a plan of`);
    }
    if (
      request.lauter === undefined &&
      ending === undefined &&
      latest !== undefined &&
      (latest.lane.kind === 'on_tap' || latest.lane.kind === 'cancelled')
    ) {
      if (latest.lane.kind === 'on_tap' && standing === 'held') {
        return refuse(heldLine(log.state(), latest));
      }
      if (standing === 'releasing') {
        const { lane } = describeLane(latest, called(log.state()));
        return refuse(
          `${named} is ${lane}; its release is still due, and foedrum brew ${called(log.state())} finishes it`,
        );
      }
      // What an order would say, when it would be refused, in place of offering it.
      const refused = orderRefusal(log.state(), order);
      // A re-mash orders an ended issue again, as foedrum recipe does.
      if (refused !== undefined || !override) {
        return refuse(refused ?? orderAgainLine(log.state(), latest));
      }
    }
    // A paused order would wait with nothing to do: it is continued first.
    // A sub-order's batch waits for its order's pause, which is the one to continue.
    const pausedLine = (state: State, batch: Batch | undefined): string => {
      if (state.pauses.all !== undefined) {
        return 'the Brewery is paused; foedrum continue --all lets it brew';
      }
      const held = batch === undefined ? undefined : orderOfBatch(state, batch);
      // A claimed batch's order is its target issue, which its number names.
      if (held === undefined || held.repo !== undefined || held.issue === issue) {
        return `${named} is paused; foedrum continue ${called(state)} lets it brew`;
      }
      return `${named} is a sub-order of #${held.issue}, which is paused; foedrum continue ${held.issue} lets it brew`;
    };
    if (
      log.state().pauses.all !== undefined ||
      (latest !== undefined && pauseOf(log.state(), latest) !== undefined)
    ) {
      return refuse(pausedLine(log.state(), latest));
    }
    // A continued order waits for a slot of the open-order limit: its driver starts nothing of it
    // until one frees, so brew would only wait with no word.
    const { openOrders } = setup.intake;
    if (latest !== undefined && waitsForOpenSlot(log.state(), latest, openOrders)) {
      return refuse(`${named} waits for a slot: ${slotWaitText(openOrders)}`);
    }
    // The batch it drives on: none when a re-mash orders an ended issue again.
    const live =
      override && (latest?.lane.kind === 'on_tap' || latest?.lane.kind === 'cancelled')
        ? undefined
        : latest;
    // Killing a running attempt stays a person's explicit stop, before any takeover.
    if (override && live?.lane.kind === 'brewing') {
      const number = called(log.state());
      return refuse(
        `${named} is brewing; foedrum stop ${number} first, then foedrum mash ${number} --override`,
      );
    }
    const leased = live === undefined ? undefined : heldElsewhere(live.id);
    if (live !== undefined && leased !== undefined && request.take !== true) {
      return refuse(drivenBy(log.state(), leased, wayOn(log.state(), live)));
    }
    // The person's lauter first, so a refused one takes nothing over; its session opens below as
    // every interactive step's does.
    // It names its batch, never the issue's later one, whose lane the refusal names.
    if (request.lauter !== undefined && latest !== undefined) {
      const decision = log.issue({ kind: 'lauter', batchId: request.lauter, by, via }, clock());
      if (decision.kind === 'refused') return refuse(decision.reason);
      say(
        `${saidAs(log.state(), foldedBatch(log.state(), request.lauter))} goes to a session on its plan`,
      );
    }
    // A label on a claimed pull request's Brewery issue is copied from a pull request someone else
    // opened, so brew routes none of them: serve does, to the recipe that reviews it.
    if (
      request.mash !== true &&
      latest?.claimedPullRequest !== undefined &&
      latest.lane.kind === 'ordered'
    ) {
      return refuse(
        `${named} is a claimed pull request, which only ${setup.pullRequestRecipe} may brew; serve routes it there, or choose it with foedrum recipe ${called(log.state())} ${setup.pullRequestRecipe} "<reason>"`,
      );
    }
    // An issue with no batch, or an Ordered one, is routed by its one recipe label, or with none to
    // the Brewery's default recipe; a claimed batch by its Brewery issue's, and it waits
    // for that issue until the ledger records it, never reading the target issue's.
    const labelled = latest === undefined ? undefined : breweryIssueOf(log.state(), latest);
    const waitsForOrder =
      request.mash !== true && order.repo !== undefined && labelled === undefined;
    let recipe: string | undefined;
    // Whether the batch is routed to the Brewery's default recipe, for want of a label.
    let byDefault = false;
    const orderAsked = askedOfOrder(log.state(), latest, order.repo, repositories);
    // An order not chosen yet is asked at the commit its choice will record, whose files count when
    // its repository's do. A base that cannot be read is said by the choice, which reads it again.
    const { repo: askedRepo } = orderAsked;
    const commit =
      askedRepo === undefined ||
      orderAsked.commit !== undefined ||
      recipes.projectFiles?.(askedRepo) !== true
        ? undefined
        : await lively('routing', () => baseOf(askedRepo, signal)).catch(() => undefined);
    const at: Asked = commit === undefined ? orderAsked : { ...orderAsked, commit };
    // A batch with commits keeps the versions it built them on.
    const asked =
      live !== undefined && hasCommitted(live) ? at : askedWithAnswer(log.state(), recipes, at);
    if (request.mash === true) {
      const refused = mashRefusal(setup, live, override, named, called(log.state()), asked);
      if (refused !== undefined) return refuse(refused);
    } else if (!waitsForOrder && (latest === undefined || latest.lane.kind === 'ordered')) {
      const labels = githubOrderLabels(reads, setup.brewery);
      const on = await lively('routing', () =>
        labels(labelled === undefined ? order : { issue: labelled }, signal),
      );
      const names = recipeLabels(on);
      // No label: the Brewery's default recipe brews it, once it can.
      if (names.length === 0) {
        const why = defaultRefusal(setup, asked);
        if (why !== undefined) {
          return refuse(
            `${named} has no recipe:<name> label, and ${why}; label it with the recipe to brew it with, or choose one with foedrum recipe ${called(log.state())} <recipe> "<reason>"`,
          );
        }
        byDefault = true;
      }
      if (names.length > 1) {
        const all = names.map((name) => `recipe:${name}`).join(' and ');
        return refuse(`${named} carries ${all}; give it one recipe label`);
      }
      recipe = names.length === 0 ? setup.defaultRecipe : names[0];
      // Checked before anything is ordered or claimed, as the intake leaves it unrouted.
      // A default that is turned off never gets here: the setup refuses it. Asked before the recipe
      // is looked up, so a version that is not there is said with the ones there are.
      const off = recipe && recipes.turnedOff?.(recipe, asked);
      if (off) return refuse(`${named} carries recipe:${recipe}, and ${off}`);
      if (recipe !== undefined && recipes.find(recipe, asked) === undefined) {
        return refuse(`${named} carries recipe:${recipe}, which names no recipe of this Brewery`);
      }
    }
    // --take, once nothing else refuses the brew: the batch is this driver's at once, and the one
    // that held it stops. A lease that lapsed meanwhile leaves nothing to take over.
    if (leased !== undefined) {
      const handover = { batchId: leased.batchId, owner, by, via, now: clock(), leaseMs };
      const decision = takeOver(log, handover);
      const [handed] = decision.kind === 'accepted' ? decision.events : [];
      if (handed?.type === 'batch.taken_over') {
        say(
          `took ${saidAs(log.state(), foldedBatch(log.state(), leased.batchId))} over from ${handed.from}`,
        );
      } else if (heldElsewhere(leased.batchId) !== undefined && decision.kind === 'refused') {
        return refuse(decision.reason);
      }
    }
    if (live === undefined) {
      const claim: OrderClaim | undefined =
        repository === undefined
          ? undefined
          : { repo: repository.repo, alias: repository.alias, brewery: setup.brewery };
      const command = await lively(`claiming ${named}`, () =>
        orderIssue(log.state, order, claim, {
          claims: () => claims,
          now: clock(),
          issued: (id) => ({ batchId: id, by, via }),
          archived: archivedIds(setup.stateWorktree),
        }),
      );
      if ('refused' in command) return refuse(command.refused);
      const decision = log.issue(command, clock());
      if (decision.kind === 'refused') return refuse(decision.reason);
      say(`ordered ${named}`);
    }
    const batch =
      live === undefined
        ? latestBatch(log.state().batches.values(), order.issue, order.repo)
        : log.state().batches.get(live.id);
    if (batch === undefined) throw new Error(`${named} has no batch after its order`);
    batchId = batch.id;
    brewingNow = () => runningAttempts(foldedBatch(driver.state(), batch.id));
    leadBy(() => driver.state(), batch);
    if (ending !== undefined) {
      const ends = {
        tracker: githubTargetTracker(reads),
        record: (event: PullRequestEnded) => log.issue({ kind: 'record', event }, clock()),
        clock,
        // Nothing was released: the person hears why, and brews again.
        failed: (_what: string, error: unknown) => {
          throw error;
        },
      };
      await lively('reading its pull requests', () =>
        recordEndsOf(ending, unendedPullRequests(ending), ends, signal),
      );
      const read = foldedBatch(log.state(), batch.id);
      if (unendedPullRequests(read).length > 0) {
        if (read.repo !== undefined) return refuse(heldLine(log.state(), read));
        return refuse(openLine(log.state(), read));
      }
    }
    if (waitsForOrder && batch.lane.kind === 'ordered') {
      // One tick applies the claim's effects, the Brewery issue among them; one with no recipe
      // label is brewed by the Brewery's default recipe.
      await ticked();
      // A batch that may wait for a person is not Stuck: it keeps no lease while it is unrouted;
      // routed to the default below, the next tick leases it again.
      store.withTransaction((tx) => releaseBatch(tx, batch.id, owner));
      const opened = breweryIssueOf(driver.state(), batch);
      // A tick that did not open it (a failed or a put-off effect) said why first.
      if (opened === undefined) {
        say(`${named} waits for its Brewery issue, which is not open yet; brew ${named} again`);
        return BREW_EXIT.failed;
      }
      // The one recipe label of the target issue was copied onto the fresh Brewery issue when it
      // opened, and routes the batch.
      const labelsOf = githubOrderLabels(reads, setup.brewery);
      const copied = await lively('reading its labels', () =>
        labelsOf({ issue: opened }, signal).then(recipeLabels),
      );
      if (copied.length === 1) {
        recipe = copied[0];
      } else {
        // Otherwise the Brewery's default recipe brews it.
        const why = defaultRefusal(setup, askedOf(driver.state(), batch.id, repositories));
        // Two recipe labels on the target issue copy none, and a person who put them there would
        // wait for one: the line says so, one conditional read on this line alone, and is left
        // out when that read fails. With the default routed below, the line names foedrum recipe.
        const carried = await lively('reading its labels', () =>
          labelsOf(order, signal).then(recipeLabels, () => []),
        );
        if (carried.length > 0) {
          const all = carried.map((name) => `recipe:${name}`).join(' and ');
          const choose =
            why === undefined
              ? `foedrum recipe ${opened} <recipe> "<reason>" chooses another recipe`
              : `label #${opened}`;
          say(`${named} carries ${all}, and none is copied to its Brewery issue; ${choose}`);
        }
        if (why !== undefined) {
          // The bare number, which every shell passes as it is (cmd.exe keeps quotes).
          return refuse(
            `${named} waits for a recipe:<name> label on its Brewery issue #${opened}, and ${why}; label it and brew ${opened}, or choose one with foedrum recipe ${opened} <recipe> "<reason>"`,
          );
        }
        recipe = setup.defaultRecipe;
        byDefault = true;
      }
    }
    /** What a choice of the batch's recipe records of its repository's base. */
    const baseNow = async (of: string): Promise<{ base?: string }> => {
      const { repo } = askedOf(log.state(), of, repositories);
      return repo === undefined ? {} : { base: await baseOf(repo, signal) };
    };
    // A re-mash restarts a batch that has a recipe on the default recipe's first step, a Stuck one
    // resumed, as foedrum recipe does.
    if (request.mash === true && (batch.recipe === undefined || override)) {
      const asking = {
        kind: 'recipe',
        batchId,
        recipe: setup.defaultRecipe,
        reason: override ? MASH_OVERRIDE_REASON : 'the engineer ran foedrum mash',
        by,
        via,
        ...(await baseNow(batchId)),
      } as const;
      const decision = log.issue(asking, clock());
      if (decision.kind === 'refused') return refuse(decision.reason);
      say(`routed ${saidAs(log.state(), batch)} to the recipe ${setup.defaultRecipe}`);
    }
    if (recipe !== undefined && batch.lane.kind === 'ordered') {
      // The default is the router's choice, which labels nothing.
      const route = byDefault
        ? ({ kind: 'route', batchId, recipe, reason: DEFAULT_REASON, source: 'router' } as const)
        : ({
            kind: 'route',
            batchId,
            recipe,
            reason: `the label recipe:${recipe}`,
            source: 'label',
          } as const);
      const decision = log.issue({ ...route, ...(await baseNow(batchId)) }, clock());
      if (decision.kind === 'refused') return refuse(decision.reason);
      // A route that asked about the broken files of its repository chose no recipe.
      if (decision.events.some(({ type }) => type === 'batch.recipe_chosen')) {
        say(`routed ${saidAs(log.state(), batch)} to the recipe ${recipe}`);
      }
    }
    // What opens the session a batch waits for, as this brew can or cannot.
    const sessionLine = (why: BrewRequest['noSessions'], state: State): string => {
      const brew = `foedrum brew ${called(state)}`;
      if (why === undefined) return `run ${brew} again to reopen the session`;
      // Keyed by the reason, so a new one does not compile without its line.
      const lines: Record<typeof why, string> = {
        'no-terminal': `stdin is not a terminal, and claude needs one: run ${brew} in a terminal`,
        'claude-code': `run ${brew} in a terminal to open its session`,
      };
      return lines[why];
    };
    // A batch that waits for a session when a brew that opens one starts: the person runs it now,
    // once; within the run the batch never retries by itself. Read after a re-mash's choice, which
    // resumes a Stuck batch on the default recipe.
    const { lane: found } = foldedBatch(log.state(), batchId);
    if (
      request.noSessions === undefined &&
      found.kind === 'stuck' &&
      found.reason.kind === 'waiting_for_session'
    ) {
      const decision = log.issue({ kind: 'retry', batchId, by, via }, clock());
      if (decision.kind === 'refused') return refuse(decision.reason);
      say(
        `${saidAs(log.state(), batch)} waits for a session at ${found.reason.stepId}; opening it`,
      );
    }
    say(
      ending === undefined
        ? `brewing ${saidAs(log.state(), batch)} as ${owner}`
        : `applying what the end of ${saidAs(log.state(), batch)} leaves due as ${owner}`,
    );

    /** Until the next tick. */
    const pause = (): Promise<void> => drawing.pause(intervalMs);

    /**
     * After a takeover from this driver that resumes a step, the ends of the runs it stopped there,
     * recorded at the step boundary before brew lets its driver go, within a lease: the new holder
     * waits for their leases before it continues the session. A closed driver records
     * no end, and its runs' leases would hold the step for a whole lease.
     */
    const endStoppedRuns = async (id: string, holder: BatchLease): Promise<void> => {
      const takeover = driver.state().batches.get(id)?.takeover;
      if (takeover?.from !== owner || takeover.resumes === undefined) return;
      // A takeover whose owner let the batch go since resumes nothing now.
      if (holder.owner !== takeover.to) return;
      const until = clock().getTime() + leaseMs;
      const running = () =>
        store
          .currentLeases(clock())
          .some(
            (lease) => lease.owner === owner && attemptKey.decode(lease.attemptKey)?.batchId === id,
          );
      while (running() && clock().getTime() < until && !signal.aborted) {
        await pause();
        await ticked();
      }
    };

    let shown = '';
    // When the last line was said, and the attempts a line need not name as started: those that
    // started before this run began, which it saw none of.
    let saidAt = clock().getTime();
    const lined = new Set(startedLabels(foldedBatch(log.state(), batchId)));
    let linked = false;
    // The Stuck lane brew last ticked once more after: a person may move the batch on in that tick,
    // and it may stick again before brew reads another lane.
    let settled: string | undefined;
    const sayWaits = waitSayer(say);
    for (;;) {
      // A batch whose files cannot be read waits: they are read again before each tick.
      await projects.readOf(driver.state(), batchId, signal);
      await ticked();
      const other = holder ?? heldElsewhere(batchId);
      if (other !== undefined) {
        await endStoppedRuns(batchId, other);
        const held = foldedBatch(driver.state(), batchId);
        return refuse(drivenBy(driver.state(), other, wayOn(driver.state(), held)));
      }
      const now = foldedBatch(driver.state(), batchId);
      const { lane, detail } = describeLane(now, calledAs(driver.state(), now));
      const said = saidAs(driver.state(), now);
      sayWaits(batchId, said, projects.unread(driver.state(), batchId));
      // An attempt that started and ended since the last pass is named, though the lane no longer
      // says it ran: a group's Tasters all started, on a terminal or not.
      const running = runningAttempts(now);
      const started = startedLabels(now);
      const lapsed = started.filter(
        (label) => !lined.has(label) && !running.some((each) => each.label === label),
      );
      for (const label of started) lined.add(label);
      if (lapsed.length > 0) {
        say(`${said} brewing: ${lapsed.map((label) => `${label} started`).join(', ')}`);
      }
      // The status comment, on the batch's Brewery issue, once its first revision is recorded.
      const comment = linked ? undefined : statusCommentOf(driver.state(), batchId);
      const shownOn = breweryIssueOf(driver.state(), now);
      const commentUrl = (id: number): string =>
        `https://${setup.github.hostname}/${setup.brewery}/issues/${shownOn}#issuecomment-${id}`;
      if (comment !== undefined && shownOn !== undefined) {
        linked = true;
        say(`status comment: ${commentUrl(comment)}`);
      }
      // Let go: every effect of the ended batch is applied. A stopped driver takes no batch, so one
      // it does not hold then may have every effect still due.
      const released = !signal.aborted && !driver.held().includes(batchId);
      switch (now.lane.kind) {
        case 'on_tap': {
          if (!released) break;
          const { pullRequests } = now.lane;
          if (pullRequests.length > 0 && ending !== undefined) {
            say(endedLine(said, now, pullRequests, shownOn));
            return BREW_EXIT.onTap;
          }
          if (pullRequests.length > 0) {
            // Only a read of their ends closes the order's issue, and the last line stays the
            // pull requests'.
            if (shownOn !== undefined) {
              const claim = now.repo === undefined ? '' : ' and releases its claim';
              say(
                `once they merge, foedrum brew ${shownOn} or foedrum serve closes Brewery issue #${shownOn}${claim}`,
              );
            }
            say(`${said} is on tap: ${pullRequests.join(' ')}`);
            return BREW_EXIT.onTap;
          }
          // With none, what it left instead: a plan's comment.
          const plan = planCommentOf(driver.state(), batchId);
          const shown =
            plan === undefined || shownOn === undefined ? '' : `; the plan: ${commentUrl(plan)}`;
          say(`${said} is on tap: no pull request${shown}`);
          return BREW_EXIT.onTap;
        }
        case 'cancelled':
          if (!released) break;
          // Its release, which this brew came to finish, and the exit that says cancelled.
          if (ending !== undefined) {
            const issue = shownOn === undefined ? '' : `Brewery issue #${shownOn} closed, `;
            say(
              `claim on ${now.repo}#${now.issue} released; ${issue}intake label removed: put it back to start over`,
            );
          }
          say(`${said} was ${lane} ${detail}`);
          return BREW_EXIT.cancelled;
        case 'stuck': {
          const { reason, options } = now.lane;
          if (reason.kind === 'needs_input') {
            for (const line of questionLines(driver.state(), reason.stepId, now)) say(line);
            return BREW_EXIT.needsInput;
          }
          // The tick that sticks a batch may have decided its revision before: a plan's names no
          // plan comment yet, and a Stuck an action's end records comes after its pass asked what
          // is due. One tick more applies it, and this switch reads what that tick left, so a
          // person's retry meanwhile goes on brewing. Questions come only
          // from an attempt's end, which the tick records before it asks.
          const stuck = JSON.stringify(now.lane);
          if (settled !== stuck) {
            settled = stuck;
            continue;
          }
          // A plan to review names its comment, as a plan on tap does.
          const plan =
            reason.kind === 'plan_review' ? planCommentOf(driver.state(), batchId) : undefined;
          const shown =
            plan === undefined || shownOn === undefined ? '' : `; the plan: ${commentUrl(plan)}`;
          say(`${said} is stuck: ${detail}; options: ${options.join(', ')}${shown}`);
          if (reason.kind === 'waiting_for_session') {
            say(sessionLine(request.noSessions, driver.state()));
          }
          return BREW_EXIT.stuck;
        }
        case 'brewing':
          // A pause that came while it brews: once nothing of the batch runs, nothing will
          // until a person continues it.
          if (pauseOf(driver.state(), now) !== undefined && runningAttempts(now).length === 0) {
            return refuse(pausedLine(driver.state(), now));
          }
          break;
        case 'ordered':
        case 'conditioning':
          break;
        default: {
          const unknown: never = now.lane;
          throw new Error(`Unknown lane ${JSON.stringify(unknown)}`);
        }
      }
      const line = `${said} ${lane}${detail === '' ? '' : `: ${detail}`}`;
      const at = clock().getTime();
      leadBy(() => driver.state(), now);
      drawing.noticed(running, at);
      if (line !== shown) {
        shown = line;
        saidAt = at;
        // On tap, the last line says it once its effects are applied.
        if (now.lane.kind !== 'on_tap') say(line);
      } else if (terminal === undefined && running.length > 0 && at - saidAt >= PROGRESS_MS) {
        // A step can run for many minutes in silence: say it still runs.
        saidAt = at;
        const runs = running.map(
          (attempt) =>
            `${attempt.label} running for ${elapsed(at - drawing.firstSeen(attempt, at))}`,
        );
        say(`${said} ${lane}: ${runs.join(', ')}`);
      }
      if (signal.aborted) break;
      await pause();
      if (signal.aborted) break;
    }
    say(`stopped; ${shown}`);
    return BREW_EXIT.failed;
  } catch (error) {
    // A call the stop itself ended, such as gh reading the login at the start, is a stop.
    if (signal.aborted && error === signal.reason) {
      say('stopped');
      return BREW_EXIT.failed;
    }
    say(messageOf(error));
    return BREW_EXIT.failed;
  } finally {
    // The live line goes before any exit, so the last lines on screen are the lasting ones.
    await drawing.stop();
    // A tick that threw leaves no cleanup running past the lock; what it left is the next start's.
    await opened.driver?.cleaning(true);
    try {
      // A stop ends brew, not the person's lauter session: its corrected plan is recorded before
      // the driver closes.
      if (signal.aborted) {
        const over = new AbortController();
        await opened.driver?.endLauter(() => wait(LAUTER_WAIT_MS, over.signal));
        // Ends the deadline's timer when the session ended first.
        over.abort();
      }
    } finally {
      // Closing the driver stops its runs and lets the lock go; a Stuck batch keeps its lease.
      try {
        closeOpened(opened);
      } finally {
        shell.awake?.release();
      }
    }
  }
};
