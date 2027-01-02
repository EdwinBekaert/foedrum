// npm run demo's decisions: where its scratch folder may be, the Brewery it makes there and its
// recipe, the orders on the fake code host, and whether a run ended as it should. The shell is
// scripts/demo.ts; one life of the Cellar, or foedrum brew's or foedrum mash's run, is
// scripts/demo/cellar.ts. What the demo proves: docs/design/testing/end-to-end.md.

import nodePath, { dirname, join, type PlatformPath } from 'node:path';
import type { ServeInputs } from '../../src/cli/serve-config.ts';
import { effectKey } from '../../src/engine/effect-key.ts';
import { PLAN_HEADING } from '../../src/engine/plan-comment.ts';
import type { Event, StuckReason } from '../../src/schemas/events.ts';
import { NIP_ORDER, nipBreweryFiles } from '../../test/helpers/nip-fixture.ts';
import type { ProcessOutcome } from '../process-runner.ts';

/** The Brewery the demo makes, and its one target repository. */
export const BREWERY = 'demo/brewery';
export const TARGET = 'demo/web';
/** The user who may order work, and the code host's login for the Cellar. */
export const USER = 'ann';
export const LOGIN = 'cellar-bot';

/** The demo Brewery's own recipe, which its orders are labelled for. */
export const RECIPE = 'nip-parallel';

/**
 * The Tasters' lens steps of the recipe's parallel group, which run side by side. Every finding of
 * theirs sends the batch back to implement once, so the demo shows a tasting loop.
 */
const LENS_STEPS = [
  {
    id: 'correctness',
    brewer: 'taster',
    model: 'standard',
    effort: 'moderate',
    lens: 'diff/correctness',
  },
  {
    id: 'security',
    brewer: 'taster',
    model: 'standard',
    effort: 'moderate',
    lens: 'diff/security',
  },
  {
    id: 'test-design',
    brewer: 'taster',
    model: 'standard',
    effort: 'moderate',
    lens: 'diff/test-design',
  },
  {
    id: 'design-conformance',
    brewer: 'taster',
    model: 'standard',
    effort: 'moderate',
    lens: 'diff/design-conformance',
  },
] as const;

/**
 * The recipe: Pint's steps from `defaults/recipes/pint.jsonc`, with its taste group swapped for the
 * demo's own four lens steps, whose findings go back to implement once. After the group, an
 * advisory Brett step mutates the change, since a parallel group runs only Tasters.
 */
export const recipeText = (): string =>
  `// Pint's steps, tasted through four lenses side by side (ADR 0168), their findings sent back once (ADR 0354), then mutated by Brett (ADR 0319).\n${JSON.stringify(
    {
      name: RECIPE,
      type: 'brew',
      description: 'Quick fix in one repository, test-first, tasted through four lenses at once',
      guidance: {
        chooseWhen: "The demo's orders, whose fix stays inside the code it changes",
        notWhen: 'A change that can reach a lot, however small: choose deep-brew',
        bestUsed: 'With one clear outcome a test can show',
      },
      steps: [
        {
          id: 'survey',
          brewer: 'maltster-survey',
          model: 'standard',
          effort: 'moderate',
          houseYeast: 'everywhere',
          when: 'recipe.testFirst',
        },
        {
          id: 'survey-check',
          check: 'test',
          of: 'survey',
          when: 'recipe.testFirst',
          onFail: { goto: 'survey', maxRounds: 1 },
        },
        {
          id: 'map',
          brewer: 'maltster-map',
          model: 'light',
          effort: 'moderate',
          houseYeast: 'everywhere',
        },
        {
          id: 'gauge',
          brewer: 'gauger',
          model: 'standard',
          effort: 'moderate',
          when: 'recipe.testFirst',
        },
        {
          id: 'red',
          check: 'test',
          expect: 'fail',
          of: 'gauge',
          when: 'recipe.testFirst',
          onFail: { goto: 'gauge', maxRounds: 1 },
        },
        {
          id: 'taste-tests',
          brewer: 'taster',
          model: 'standard',
          effort: 'moderate',
          lens: 'diff/test-design',
          when: 'recipe.testFirst',
          onFindings: { goto: 'gauge', maxRounds: 2 },
        },
        {
          id: 'implement',
          brewer: 'cellarman',
          model: 'standard',
          effort: 'larger',
          onBlocked: { findings: { goto: 'gauge', maxRounds: 3 } },
        },
        {
          id: 'fine',
          brewer: 'finer-fine',
          model: 'standard',
          effort: 'moderate',
          houseYeast: 'everywhere',
        },
        {
          id: 'blend',
          brewer: 'blender',
          model: 'strong',
          effort: 'moderate',
          houseYeast: 'everywhere',
          onlyWhenSent: true,
        },
        {
          id: 'green',
          check: ['build', 'typecheck', 'lint', 'format', 'test'],
          // As Pint's green.
          deadline: '60m',
          onFail: { goto: 'implement', maxRounds: 2 },
          onConflict: { goto: 'blend', maxRounds: 3 },
        },
        { id: 'docs', brewer: 'scrivener-docs', model: 'standard', effort: 'moderate' },
        {
          id: 'taste',
          parallel: LENS_STEPS,
          onFindings: { goto: 'implement', maxRounds: 1 },
        },
        { id: 'mutants', brewer: 'brett', model: 'standard', effort: 'moderate' },
        {
          action: 'openPullRequest',
          onPullRequestFail: { goto: 'implement', maxRounds: 2 },
          onConflict: { goto: 'blend', maxRounds: 3 },
        },
      ],
    },
    null,
    2,
  )}\n`;

/** The issue the Cellar brews: the Nip fixture's, in the Brewery's repository, labelled for the recipe. */
export const ORDER = { ...NIP_ORDER, author: USER, labels: [`recipe:${RECIPE}`] };

/**
 * The issue `foedrum brew` brews: the same order again, filed unlabelled so the Cellar leaves it,
 * and labelled for the recipe by the demo once the Cellar has stopped.
 */
export const BREW_ORDER = { ...ORDER, number: 2, labels: [] as string[] };

/**
 * The issue `foedrum mash` routes to the Innkeeper: an order of its own, broad enough to plan
 * first, filed unlabelled so the Cellar leaves it; the answer to the Innkeeper's question chooses
 * its recipe, and the engine labels it with it, never a person.
 */
export const MASH_ORDER = {
  ...ORDER,
  number: 3,
  labels: [] as string[],
  title: 'Greet in French and Dutch, and say so in the README',
  body: 'greet takes a language, fr or nl, and greets in it; the README shows how to ask for one.',
};

/**
 * What serve would learn from doctor: no claude is started, so none is looked for, and no brewer
 * runs in Claude Code's sandbox.
 */
export const DIAGNOSIS: ServeInputs['diagnosis'] = {
  tools: [{ name: 'claude', version: undefined, path: 'the demo brewer, never started' }],
  isolation: { level: 'permissions only', why: 'the demo brewer is scripted' },
  problems: [],
};

/** Who the demo commits as, in its own git configuration. */
export const IDENTITY = { name: 'Demo brewer', email: 'brewer@demo.invalid' };

/**
 * The git configuration every git of the demo reads as its global one, with no system one: the
 * demo's identity, no commit signing, and the target repository's URL on GitHub rewritten to the
 * scratch `remote`, so serve's own fetches and pushes reach it. Every other GitHub URL goes to a
 * path next to it that does not exist (git takes the longest matching insteadOf), so a URL serve
 * names some other way fails on the machine instead of reaching github.com.
 */
export const gitConfig = (remote: string): string => {
  // A subsection name is quoted: its backslashes and double quotes are escaped.
  const subsection = (path: string): string =>
    `[url "${path.replaceAll('\\', '\\\\').replaceAll('"', '\\"')}"]`;
  return [
    '[user]',
    `\tname = ${IDENTITY.name}`,
    `\temail = ${IDENTITY.email}`,
    '[commit]',
    '\tgpgsign = false',
    subsection(remote),
    `\tinsteadOf = https://github.com/${TARGET}.git`,
    subsection(join(dirname(remote), 'no-such-remote')),
    '\tinsteadOf = https://github.com/',
    '',
  ].join('\n');
};

/**
 * The environment every git of the demo gets on top of the process's: the demo's configuration in
 * `<scratch>/gitconfig` as its global one, and no system one.
 */
export const gitEnvOf = (
  scratch: string,
): { GIT_CONFIG_GLOBAL: string; GIT_CONFIG_NOSYSTEM: '1' } => ({
  GIT_CONFIG_GLOBAL: join(scratch, 'gitconfig'),
  GIT_CONFIG_NOSYSTEM: '1',
});

/**
 * How a life of the Cellar ends: killed mid-attempt, or once the batch is on tap; or `brew`,
 * foedrum brew's run of the second order instead of the Cellar.
 */
export type Life = 'crash' | 'finish' | 'brew';

/** The line the Cellar prints right before its process is killed. */
export const CRASH_LINE = 'demo: the Gauger committed its test; the Cellar is killed mid-attempt';
/** The start of the line the Cellar prints once the batch is on tap. */
export const ON_TAP_LINE = 'demo: #1 is on tap';
/** The start of foedrum brew's last line once the second order's batch is on tap. */
export const BREW_ON_TAP_LINE = 'foedrum brew: #2 is on tap';
/** The bottle branch of the second order's batch on the target's remote. */
export const BREW_BOTTLE = `foedrum/${BREWERY.replace('/', '.')}/${BREW_ORDER.number}-1/${TARGET.replace('/', '.')}`;
/** The message of the Cellarman's third fix, after the blocking lens's finding. */
export const FIX_MESSAGE = 'Greet a visitor whose name is only spaces as a stranger';
/** The line foedrum mash stops at: the Innkeeper's question of the third order's batch. */
export const QUESTION_LINE = 'foedrum mash: #3 needs input at innkeep:';
/**
 * The start of foedrum brew's last line once the Brewmaster's plan waits for its review: its second,
 * after the coverage lens's finding sent the first back.
 */
export const PLAN_REVIEW_LINE =
  'foedrum brew: #3 is stuck: the plan of plan #2 is ready for your review';

/**
 * The demo's scratch folder: `.foedrum/tmp/demo` in the checkout, or `asked` resolved against
 * `cwd`, which must be inside the checkout's `.foedrum/tmp` (and not that folder itself): the
 * folder is removed at the start of every run. `paths` is the platform's path module, given so
 * a test can read Windows paths on every platform.
 */
export const scratchFolder = (
  root: string,
  asked: string | undefined,
  cwd: string,
  paths: PlatformPath = nodePath,
): string => {
  const tmp = paths.join(root, '.foedrum', 'tmp');
  if (asked === undefined) return paths.join(tmp, 'demo');
  const path = paths.resolve(cwd, asked);
  // On another drive, relative() gives the absolute path itself, with no `..` in front.
  const inside = paths.relative(tmp, path);
  if (
    inside === '' ||
    inside === '..' ||
    inside.startsWith(`..${paths.sep}`) ||
    paths.isAbsolute(inside)
  ) {
    throw new Error(`npm run demo works only in a folder inside ${tmp}, not in ${path}`);
  }
  return path;
};

/**
 * The Brewery's files, by path relative to its checkout: the Nip fixture's, whose brewers and
 * lenses come from Foedrum's defaults, and the demo's recipe.
 */
export const breweryFiles = (): Record<string, string> => ({
  ...nipBreweryFiles({ brewery: BREWERY, target: TARGET, user: USER }),
  [`recipes/${RECIPE}.jsonc`]: recipeText(),
});

/** `.foedrum/local.jsonc`: the work root and the user's clone of the target repository. */
export const localConfig = (workRoot: string, clone: string): string =>
  `${JSON.stringify({ workRoot, clones: { [TARGET]: clone } }, null, 2)}\n`;

/** How a life of the Cellar ends, read from its store. */
export type LifeEnd =
  | { kind: 'on_tap'; pullRequests: readonly string[] }
  | { kind: 'stuck'; reason: string }
  | { kind: 'cancelled' };

/** Why a batch is Stuck, in one line. */
const stuckReason = (reason: StuckReason): string => {
  const why =
    'lastReason' in reason ? reason.lastReason : 'summary' in reason ? reason.summary : '';
  const step = 'stepId' in reason ? ` at step ${reason.stepId}` : '';
  return `${reason.kind}${step}${why === '' ? '' : `: ${why}`}`;
};

/**
 * How the life ends, from the store's events in order, or undefined while the batch still
 * brews: on tap once the status comment's revision that shows it is applied after it, and at once
 * when the batch is Stuck or cancelled, which the demo cannot recover from.
 */
export const lifeEndOf = (events: readonly { event: Event }[]): LifeEnd | undefined => {
  let end: LifeEnd | undefined;
  let tapped: readonly string[] | undefined;
  for (const { event } of events) {
    switch (event.type) {
      case 'batch.on_tap':
        tapped = event.pullRequests;
        break;
      case 'effect.applied':
        if (tapped !== undefined && effectKey.decode(event.key).effect.startsWith('status.')) {
          end = { kind: 'on_tap', pullRequests: tapped };
        }
        break;
      case 'batch.stuck':
        end = { kind: 'stuck', reason: stuckReason(event.reason) };
        break;
      case 'batch.approved':
      case 'batch.resumed':
      case 'batch.rewound':
        end = undefined;
        break;
      case 'batch.cancelled':
        end = { kind: 'cancelled' };
        break;
      // The batch brews on: none of these ends a life.
      case 'order.decomposed':
      case 'batch.ordered':
      case 'batch.recipe_chosen':
      case 'step.scheduled':
      case 'step.skipped':
      case 'step.started':
      case 'step.finished':
      case 'attempt.session':
      case 'attempt.read':
      case 'proof.chosen':
      case 'input.received':
      case 'batch.waiting':
      case 'bottle.opened':
      case 'release.observed':
      case 'system.mapped':
      case 'batch.taken_over':
      case 'pull_request.ended':
      case 'pull_request.base_checked':
      case 'pull_request.base_check_slot':
      case 'pull_request.pair_checked':
      case 'pull_request.checks_pending':
      case 'pull_request.checks_finished':
      case 'pull_request.reviews_read':
      case 'pull_request.checks_rerun':
      case 'pull_request.verdict_given':
      case 'pull_request.review_asked':
      case 'pull_request.review_started':
      case 'pull_request.review_ended':
      case 'pull_request.merge_after_set':
      case 'pull_request.merge_after_cleared':
      case 'pull_request.awaited_read':
      case 'pull_request.problem_decided':
      case 'pull_request.missed':
      case 'order.paused':
      case 'order.continued':
      case 'wind_down.started':
      case 'wind_down.ended':
      case 'order.ranked':
      case 'step.rescheduled':
      case 'batch.failing':
      case 'batch.recovered':
      case 'order.approved':
      case 'order.checked':
      case 'order.kept':
      case 'proof.approved':
      case 'push.allowed':
      case 'sub_order.merged':
      case 'sub_order.dropped':
      case 'right.granted':
      case 'right.revoked':
      case 'command.refused':
      case 'barkeeper.decided':
      case 'barkeeper.picked':
      case 'barkeeper.compared':
      case 'barkeeper.noted':
      case 'hand_step.added':
      case 'hand_step.done':
      case 'helper.ran':
      case 'order.ended':
        break;
      default:
        event satisfies never;
    }
  }
  return end;
};

/** What a run left, as the demo's shell gathered it. */
export interface DemoRun {
  /** The first life of the Cellar, killed mid-attempt. */
  crash: ProcessOutcome;
  /** The second, started again on the same Brewery. */
  restart: ProcessOutcome;
  /** foedrum brew's run of the second order. */
  brew: ProcessOutcome;
  /** foedrum mash's run of the third order, to the Innkeeper's question. */
  mash: ProcessOutcome;
  /** foedrum brew's run of the third order after the answer, to its plan. */
  plan: ProcessOutcome;
  /** The pull requests on the fake code host. */
  pulls: readonly { title: string; head: string; base: string }[];
  /**
   * The subject of the commit at the tip of the second order's bottle branch, or why it could not
   * be read.
   */
  brewTip: { subject: string } | { unread: string };
  /** The comments on each order's issue there, by issue number. */
  comments: ReadonlyMap<number, readonly { author: string; body: string }[]>;
  /** The foedrum commands the walkthrough ran, and how each ended. */
  commands?: readonly { argv: readonly string[]; exitCode: number; stderr: string }[];
}

/** The last lines of a process's output, to say why. */
const tail = (output: string): string => {
  const lines = output.trimEnd().split(/\r?\n/).slice(-10);
  return lines.length === 1 && lines[0] === '' ? '(no output)' : lines.join('\n');
};

/** How a process ended, in a few words. */
const ending = ({ exitCode, killed }: ProcessOutcome): string =>
  killed === undefined ? `exit code ${exitCode}` : `killed: ${killed}`;

/** What went wrong in a run, one line each; none when it ended as it should. */
export const problemsOf = (run: DemoRun): string[] => {
  const { crash, restart, brew, mash, plan, pulls, comments } = run;
  const problems: string[] = [];
  // Killed by the process itself, never by the runner: a deadline means it never crashed.
  if (crash.exitCode === 0 || crash.killed !== undefined || !crash.output.includes(CRASH_LINE)) {
    problems.push(
      `the first Cellar was not killed mid-attempt (${ending(crash)}):\n${tail(crash.output)}`,
    );
  }
  if (restart.exitCode !== 0 || !restart.output.includes(ON_TAP_LINE)) {
    problems.push(
      `the batch is not on tap after the restart (${ending(restart)}):\n${tail(restart.output)}`,
    );
  }
  if (brew.exitCode !== 0 || !brew.output.includes(BREW_ON_TAP_LINE)) {
    problems.push(`foedrum brew did not put #2 on tap (${ending(brew)}):\n${tail(brew.output)}`);
  }
  // foedrum brew's exit codes: 4 when the batch needs input, 3 when it is Stuck.
  if (mash.exitCode !== 4 || !mash.output.includes(QUESTION_LINE)) {
    problems.push(
      `foedrum mash did not stop #3 at its question (${ending(mash)}):
${tail(mash.output)}`,
    );
  }
  if (plan.exitCode !== 3 || !plan.output.includes(PLAN_REVIEW_LINE)) {
    problems.push(
      `foedrum brew did not leave the plan of #3 Stuck for its review (${ending(plan)}):
${tail(plan.output)}`,
    );
  }
  if (pulls.length !== 2) problems.push(`the code host has ${pulls.length} pull requests, not 2`);
  if (!pulls.some(({ head, base }) => head === BREW_BOTTLE && base === 'main')) {
    problems.push(`the code host has no pull request from ${BREW_BOTTLE} into main`);
  }
  const { brewTip } = run;
  if ('unread' in brewTip) {
    // Nothing was read, so nothing is said of the branch's tip.
    const why = brewTip.unread.split(/\r?\n/)[0];
    problems.push(`could not read the bottle branch of #2: ${why}`);
  } else if (brewTip.subject !== FIX_MESSAGE) {
    problems.push(
      `the bottle branch of #2 ends at "${brewTip.subject}", not at the Cellarman's third fix "${FIX_MESSAGE}"`,
    );
  }
  for (const { number } of [ORDER, BREW_ORDER, MASH_ORDER]) {
    const all = comments.get(number) ?? [];
    // The mashed order has a plan comment beside its status comment, told by its heading.
    const plans = all.filter(({ body }) => body.includes(PLAN_HEADING)).length;
    const count = all.length - plans;
    if (count !== 1) problems.push(`order #${number} has ${count} status comments, not 1`);
    const expected = number === MASH_ORDER.number ? 1 : 0;
    if (plans !== expected) {
      problems.push(`order #${number} has ${plans} plan comments, not ${expected}`);
    }
  }
  for (const { argv, exitCode, stderr } of run.commands ?? []) {
    if (exitCode !== 0) {
      problems.push(
        `foedrum ${argv.join(' ')} failed (exit code ${exitCode}): ${stderr.trim() || '(no output)'}`,
      );
    }
  }
  return problems;
};
