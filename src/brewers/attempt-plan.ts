// The attempt plan's core: the plan the claude runner takes, put together from what the session
// is given (attempt-session.ts), the fixed texts of a later round (attempt-rounds.ts) and the
// inputs, which attempt-plans.ts builds with attempt-inputs.ts, attempt-notes.ts,
// attempt-rounds.ts, attempt-retries.ts and attempt-routes.ts. Pure: attempt-plans.ts reads the
// state, the inputs and the files. The rules are docs/design/recipes/how-a-brewer-runs.md's.

import { buildBrewerEnv, type Env } from '../engine/brewer-env.ts';
import type { BrewerOnStep } from '../engine/recipe-files.ts';
import type { Agent } from '../schemas/models.ts';
import {
  earlierFindingsText,
  type LaterRound,
  laterRoundText,
  type Reviewed,
  togetherText,
  WRITES_AGAIN_TEXT,
} from './attempt-rounds.ts';
import {
  absoluteReadRule,
  attemptPermissions,
  attemptSystemPrompt,
  commits,
  effortOf,
  goOn,
  modelOf,
  outDocContract,
  promptFileOf,
  type Resumed,
  toolsOf,
} from './attempt-session.ts';
import type { ClaudeAttemptPlan } from './claude-runner.ts';
import { assembleBrewerPrompt, type PromptInput, type RandomBytes } from './prompt.ts';

// Temporary: the importers move to the modules in the next commit.
export {
  type InputRead,
  inputsOf,
  keptOutDocOf,
  type PlannedInput,
  planLensInputs,
  type TestChangedInput,
  type TestLineInput,
} from './attempt-inputs.ts';
export {
  answerNoteOf,
  answersOf,
  decisionsOf,
  readNote,
  rewindNoteOf,
  startsAgainOf,
} from './attempt-notes.ts';
export { handBackInputOf, retryInputOf, scanRetryOf } from './attempt-retries.ts';
export {
  changeInput,
  changeStart,
  commitsOfLog,
  type EarlierRound,
  earlierFindingsInput,
  earlierRoundsOf,
  earlierRoundsOfSteps,
  type LaterRound,
  type LeftOutCommit,
  LOG_COMMIT_MARK,
  leftOutInput,
  MAX_CHANGE_INPUT_BYTES,
  MAX_EARLIER_FINDINGS_BYTES,
  type RegressionTests,
  type Reviewed,
  roundBefore,
} from './attempt-rounds.ts';
export {
  failedCheckRouteOf,
  findingsRouteOf,
  type GroupedTaster,
  type GroupOf,
  type GroupStepFindings,
  groupOfStep,
  joinedRouteOf,
  keptMergeInput,
  mergeBranchOf,
  metByRoute,
  noCommitAnswersOf,
  type PlannedRoute,
  routeInput,
  routeOf,
  startsAfterCommittedRound,
} from './attempt-routes.ts';
export {
  type AttemptSystemPrompt,
  absoluteReadRule,
  attemptLimits,
  attemptPermissions,
  attemptSystemPrompt,
  effortOf,
  gitRulesOf,
  goOn,
  modelOf,
  outDocContract,
  outDocCopyOf,
  promptFileOf,
  type Resumed,
  settingsFileOf,
  systemPromptFileOf,
  toolsOf,
} from './attempt-session.ts';
export { MAX_ROUTE_INPUT_BYTES } from './input-text.ts';

/** What one attempt's plan is made from. */
export interface PlanFacts {
  brewer: BrewerOnStep;
  /** The brewer file's body. */
  instructions: string;
  /** The attempt's worktree. */
  worktree: string;
  /** The brewer's inputs with their text, in its order. */
  inputs: readonly PromptInput[];
  /** The agent the brewer's step runs on: its login settings and its levels and efforts. */
  models: Agent;
  /** The repository's toolchain rules (`foedrum.jsonc`). */
  repoTools: readonly string[];
  /** Whether the isolation level relies on Claude Code's sandbox. */
  sandbox: boolean;
  settingsFile: string;
  /** The id of the new session, which the driver chose and recorded. */
  sessionId: string;
  /**
   * Why it resumes that session, if it does: after a failure, or after a human answered its
   * questions. Its prompt is then a short one, since the session holds the instructions and the
   * inputs, with only the answers as an input.
   */
  resumes?: Resumed;
  /**
   * After a turn overrun or a limit stop: the copy of the out doc the run before left, which the
   * runner puts back in a worktree that lost it.
   */
  outDocFrom?: string;
  /** For a later round of a lens step that reviews a diff, what it is told. */
  laterRound?: LaterRound;
  /**
   * When its inputs hold the earlier rounds' findings, which the fixed text explains: of a step
   * that reviews a change, or a plan.
   */
  earlierFindings?: Reviewed;
  /**
   * When a Cellarman writes the code again after a Gauger round, and its inputs hold the commits
   * that round left out, which the fixed text explains.
   */
  writesAgain?: true;
  /** On a step of several lenses together, its lenses in its order, which the fixed text names. */
  together?: readonly string[];
  env: { base: Env; forced: Env; platform: NodeJS.Platform };
  random?: RandomBytes;
  /** An interactive step's: the recipe's first message to its session. */
  interactive?: { prompt: string };
}

/** The plan of one attempt; throws when its prompt cannot be assembled. */
export function planAttempt(facts: PlanFacts): ClaudeAttemptPlan {
  const { brewer, worktree, models, env, sessionId, resumes, outDocFrom } = facts;
  const granted = attemptPermissions(brewer, facts.repoTools, facts.sandbox, env.base, models);
  // An interactive session reads its prompt from its file beside the settings, and no other file
  // outside the worktree.
  const promptFile = facts.interactive && promptFileOf(facts.settingsFile);
  const permissions =
    promptFile === undefined
      ? granted
      : { ...granted, allow: [...granted.allow, absoluteReadRule(promptFile)] };
  const { allow } = permissions;
  const contract = outDocContract(brewer.output.doc, commits(brewer));
  // The engine's text for a later round, for every lens alike, never one lens's file.
  const round = [
    ...(facts.together === undefined ? [] : [togetherText(facts.together)]),
    ...(facts.laterRound === undefined ? [] : [laterRoundText(facts.laterRound)]),
    ...(facts.earlierFindings === undefined ? [] : [earlierFindingsText(facts.earlierFindings)]),
    ...(facts.writesAgain === undefined ? [] : [WRITES_AGAIN_TEXT]),
  ];
  // The Brewery's first message to an interactive step's session follows the brewer's own.
  const recipePrompt = facts.interactive === undefined ? [] : [facts.interactive.prompt.trimEnd()];
  const instructions =
    resumes === undefined
      ? [facts.instructions.trimEnd(), ...recipePrompt, ...round, contract].join('\n\n')
      : goOn(
          brewer.output.doc,
          resumes,
          facts.inputs.find(({ source }) => source.kind === 'comment')?.name,
        );
  const assembled = assembleBrewerPrompt(instructions, facts.inputs, facts.random);
  if (assembled.kind === 'refused') {
    const { name, source } = assembled.input;
    throw new Error(
      `the input "${name ?? ''}" (${source}) holds the prompt's nonce, a likely injection`,
    );
  }
  const { maxTurns } = brewer;
  return {
    cwd: worktree,
    env: buildBrewerEnv({ ...env, brewer: brewer.env }),
    prompt: assembled.prompt,
    call: {
      model: modelOf(models, brewer),
      effort: effortOf(models, brewer),
      ...(maxTurns === undefined ? {} : { maxTurns }),
      tools: toolsOf(allow),
      session: { kind: resumes === undefined ? 'new' : 'resume', id: sessionId },
    },
    permissions,
    settingsFile: facts.settingsFile,
    // A resumed session has them recorded until it is compacted; then claude reads the file again.
    systemPrompt: attemptSystemPrompt(brewer, allow, facts.settingsFile),
    ...(outDocFrom === undefined ? {} : { outDocFrom }),
    ...(promptFile === undefined
      ? {}
      : {
          interactive: {
            file: promptFile,
            firstMessage: `Read ${promptFile}: it is your task in this session.`,
          },
        }),
  };
}
