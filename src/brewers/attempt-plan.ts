// The attempt plan's core: the plan the brewer runner takes, put together from what the session
// is given (attempt-session.ts), the fixed texts of a later round (attempt-rounds.ts) and the
// inputs, which attempt-input-list.ts builds with attempt-inputs.ts, attempt-notes.ts,
// attempt-rounds.ts, attempt-retries.ts and attempt-routes.ts. Pure: attempt-plans.ts and the
// modules it wires read the state, the inputs and the files. The rules are
// docs/design/recipes/how-a-brewer-runs.md's.

import { dirname } from 'node:path';
import { buildBrewerEnv, type Env } from '../engine/brewer-env.ts';
import type { BrewerOnStep } from '../engine/recipe-files.ts';
import type { Surface } from '../schemas/events.ts';
import type { Agent } from '../schemas/models.ts';
import type { AttemptPlan } from './agent.ts';
import { programFor, programOf, toolNamesOf } from './agents.ts';
import {
  earlierFindingsText,
  type LaterRound,
  laterRoundText,
  type Reviewed,
  TAKEN_OVER_TEXT,
  togetherText,
  WRITES_AGAIN_TEXT,
} from './attempt-rounds.ts';
import {
  attemptPermissions,
  attemptSystemPrompt,
  commits,
  effortOf,
  goOn,
  modelOf,
  outDocContract,
  promptFileOf,
  type Resumed,
} from './attempt-session.ts';
import { claudeAgent } from './claude/agent.ts';
import { assembleBrewerPrompt, type PromptInput, type RandomBytes } from './prompt.ts';

/** The engine's fixed text for a brewer of a sub-order whose inputs hold what is around its plan entry. */
const aroundTheEntry = (inputs: readonly PromptInput[]): string[] => {
  const has = (kind: PromptInput['source']['kind']) =>
    inputs.some(({ source }) => source.kind === kind);
  const lines = [
    ...(has('plan-rest')
      ? [
          '- {restOfPlan} holds the other sub-orders of the plan, as background and never scope: read what your part takes from them and hands on to them. Each is built by a batch of its own: do not build it, and do not report it as missing.',
        ]
      : []),
    ...(has('plan-notes')
      ? [
          '- {planNotes} holds the notes the review of the plan left on your part, as background and never scope: use what helps you build or judge your part well. A note is no check of its own, and you owe it no answer.',
        ]
      : []),
  ];
  return lines.length === 0
    ? []
    : [
        [
          '## Around your part of the plan',
          '',
          'Your part of the approved plan is {planEntry}. With the order it is all you build, or judge a change against.',
          '',
          ...lines,
        ].join('\n'),
      ];
};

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
  /**
   * The repository's testChanged line the brewer is told to run, `{base}` and `{merged}` replaced:
   * its shell is allowed exactly that line.
   */
  testChanged?: string;
  /**
   * The id of the session, which the driver chose or the agent gave, and which is recorded; empty
   * for a new session of an agent that picks its own.
   */
  sessionId: string;
  /**
   * Why it resumes that session, if it does: after a failure, or after its questions were
   * answered. Its prompt is then a short one, since the session holds the instructions and the
   * inputs, with only the answers as an input.
   */
  resumes?: Resumed;
  /** Where the latest answers to its step's questions came from, which says who gave them. */
  answeredVia?: Surface | undefined;
  /**
   * After a turn overrun or a limit stop: the copy of the out doc the run before left, which the
   * runner puts back in a worktree that lost it.
   */
  outDocFrom?: string;
  /** For a later round of a lens step that reviews a diff, what it is told. */
  laterRound?: LaterRound;
  /**
   * When its inputs hold the earlier rounds' findings, which the fixed text explains: of a step
   * that reviews a change, or a plan, or of an audit.
   */
  earlierFindings?: Reviewed | 'audit';
  /**
   * When a Cellarman writes the code again after a Gauger round, and its inputs hold the commits
   * that round left out, which the fixed text explains.
   */
  writesAgain?: true;
  /** For a new session in the worktree of an earlier one, which the fixed text explains. */
  takenOver?: true;
  /** On a step of several lenses together, its lenses in its order, which the fixed text names. */
  together?: readonly string[];
  env: { base: Env; forced: Env; platform: NodeJS.Platform };
  random?: RandomBytes;
  /** An interactive step's: the recipe's first message to its session. */
  interactive?: { prompt: string };
  /** Set for a step of a held batch. */
  held?: true;
}

/** The plan of one attempt; throws when its prompt cannot be assembled. */
export function planAttempt(facts: PlanFacts): AttemptPlan {
  const { brewer, worktree, models, env, sessionId, resumes, outDocFrom } = facts;
  const granted = {
    ...attemptPermissions(
      brewer,
      facts.repoTools,
      facts.sandbox,
      env.base,
      models,
      facts.testChanged,
    ),
    ...(facts.held === undefined ? {} : { held: facts.held }),
  };
  // An interactive session reads its prompt through the one folder that holds it: the read block
  // refuses a file outside the worktree whatever the allow rules say, but not an added folder.
  const promptFile = facts.interactive && promptFileOf(facts.settingsFile);
  const permissions =
    promptFile === undefined
      ? granted
      : { ...granted, additionalDirectories: [dirname(promptFile)] };
  const { allow } = permissions;
  const contract = outDocContract(brewer.output.doc, commits(brewer));
  // The engine's text for a later round, for every lens alike, never one lens's file.
  const round = [
    ...(facts.together === undefined ? [] : [togetherText(facts.together)]),
    ...(facts.laterRound === undefined ? [] : [laterRoundText(facts.laterRound)]),
    ...(facts.earlierFindings === undefined ? [] : [earlierFindingsText(facts.earlierFindings)]),
    ...(facts.writesAgain === undefined ? [] : [WRITES_AGAIN_TEXT]),
    ...(facts.takenOver === undefined ? [] : [TAKEN_OVER_TEXT]),
  ];
  // The Brewery's first message to an interactive step's session follows the brewer's own.
  const recipePrompt = facts.interactive === undefined ? [] : [facts.interactive.prompt.trimEnd()];
  const instructions =
    resumes === undefined
      ? [
          facts.instructions.trimEnd(),
          ...recipePrompt,
          ...aroundTheEntry(facts.inputs),
          ...round,
          contract,
        ].join('\n\n')
      : goOn(
          brewer.output.doc,
          resumes,
          facts.inputs.find(({ source }) => source.kind === 'comment')?.name,
          facts.answeredVia,
        );
  const agent = programFor(models.kind, { agent: claudeAgent, programOf });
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
    inputSizes: facts.inputs.map(({ name, source, text }) => ({
      name: name ?? source.kind,
      chars: text.length,
    })),
    call: {
      model: modelOf(models, brewer),
      effort: effortOf(models, brewer),
      ...(maxTurns === undefined ? {} : { maxTurns }),
      tools: agent.permissions(permissions).tools,
      session: { kind: resumes === undefined ? 'new' : 'resume', id: sessionId },
    },
    kind: models.kind,
    permissions,
    settingsFile: facts.settingsFile,
    // A resumed session has them recorded until it is compacted; then claude reads the file again.
    systemPrompt: attemptSystemPrompt(brewer, allow, facts.settingsFile, toolNamesOf(agent)),
    ...(outDocFrom === undefined ? {} : { outDocFrom }),
    ...(facts.takenOver === undefined ? {} : { takenOver: facts.takenOver }),
    ...(promptFile === undefined
      ? {}
      : {
          interactive: {
            file: promptFile,
            // A refused out doc's session holds its task already: its file says what to fix.
            firstMessage:
              resumes === 'refused'
                ? `Read ${promptFile}: ${brewer.output.doc} was refused, and it says why.`
                : `Read ${promptFile}: it is your task in this session.`,
          },
        }),
  };
}
