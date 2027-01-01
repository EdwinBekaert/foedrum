// What the claude session of a review is started with: its command line, its settings and its
// prompt. It runs a pull request's code, so it gets no tool that reaches past its working copy.

import { placeOf } from '../schemas/out-doc.ts';
import { ReviewAnswer, type ReviewDone } from '../schemas/review.ts';
import { z } from '../schemas/zod.ts';
import type { Toolchain } from './attempt-settings.ts';
import type { ClaudeEffort } from './claude/kind.ts';
import { type AttemptSettings, claudePermissions } from './claude/permissions.ts';
import { claudeReviewArgs } from './claude/review.ts';
import { claudeSettings } from './claude/settings.ts';
import { assembleBrewerPrompt, type PromptInput, type RandomBytes } from './prompt.ts';

/** The folder of the session's working copy that holds the files of the branch merged into. */
export const BASE_FOLDER = '.foedrum-base';

export interface ReviewSessionCall {
  model: string;
  effort: ClaudeEffort;
  /** The session's settings file, outside its working copy. */
  settingsFile: string;
  sessionId: string;
  /** The `env` and keys of the agent in use, as models.jsonc sets them. */
  agentSettings?: Readonly<Record<string, unknown>>;
  /** Serve's PATH and HOME, whose toolchain folders the sandbox may read. */
  toolchain?: Toolchain;
  /** The repository's toolchain rules, of which only its commands are taken. */
  tools?: readonly string[];
  /** Folders its commands read beside its working copy, such as the git folder behind it. */
  reads?: readonly string[];
}

/** The git commands that only read. */
const GIT_READS = ['diff', 'log', 'show', 'status'].map((each) => `run(git ${each} *)`);

const MOST_TURNS = 300;

export function reviewSessionRun({
  model,
  effort,
  settingsFile,
  sessionId,
  agentSettings = {},
  toolchain = {},
  tools = [],
  reads = [],
}: ReviewSessionCall): {
  args: string[];
  settings: AttemptSettings;
} {
  const allow = ['read', 'search', 'find', ...GIT_READS];
  const commands = tools.filter((rule) => rule.startsWith('run('));
  const rules = claudePermissions({ allow: [...allow, ...commands], deny: [] });
  const permissions = { sandbox: true, toolchain, agentSettings, reads };
  const answer = JSON.stringify(z.toJSONSchema(ReviewAnswer, { target: 'draft-7' }));
  const args = claudeReviewArgs(
    {
      model,
      effort,
      settingsFile,
      tools: rules.tools,
      maxTurns: MOST_TURNS,
      session: { kind: 'new', id: sessionId },
    },
    answer,
  );
  return { args, settings: claudeSettings(permissions, rules) };
}

/** What the review reads of the pull request: text other people wrote, all of it data. */
export interface ReviewPromptInput {
  issue: string;
  pullRequest: string;
  comments: readonly string[];
  brief: string;
  /** The files to review; every changed file without it. */
  files?: readonly string[];
  followUp?: FollowUp;
  /** The kept house-yeast rules for the files the pull request changes. */
  rules?: readonly PromptInput[];
  /** Problems of earlier reviews that were left, each with why. */
  left?: readonly LeftProblem[];
}

/** What a follow-up review starts from. */
export interface FollowUp {
  /** The commit the last finished review read. */
  since: string;
  /** What earlier reviews recorded, none answered as solved and none left. */
  problems: ReviewDone['problems'];
}

type LeftProblem = ReviewDone['problems'][number] & { why: string };

const followUpInstructions = (since: string): string =>
  [
    '',
    '',
    '## A follow-up',
    '',
    `An earlier review read this pull request up to commit ${since}. Review only what changed since:`,
    `\`git diff ${since} HEAD\`, merges of the base included. Where this says every changed file, it`,
    'means those of that diff. Read any other file only when you need it, and say why in files.',
    '',
    'Each input "a problem of an earlier review" is one that was not solved then. Answer each in',
    'answers, by its number: "solved" or "still there", with the evidence. Put only new problems in',
    'problems.',
  ].join('\n');

const INSTRUCTIONS = [
  '# Review of a pull request',
  '',
  'You review one pull request. Your working directory holds its head, checked out. Its change is',
  `\`git diff base...HEAD\`, where \`base\` is the branch it merges into, and \`${BASE_FOLDER}/\` holds`,
  "that branch's files. You change nothing, and you have no network.",
  '',
  'Check the change against what the issue asks for, item by item. Read every changed file, or only',
  'those the input "the files to review" names when there is one. Run the tests and checks that',
  'show whether the change does what it claims. For each rule the change alters, run the same case',
  'on the branch and on the base.',
  '',
  'Answer with your record, which is what the rule below calls your out doc. A file is read only',
  'when you read it with your tool that reads a file, not with a command, and a command is run',
  'only when you ran it: both are compared with what your session did.',
  '',
  '- items: each item of the issue, and where the change meets it or that it does not',
  '- files: each changed file by the path `git diff --name-only` gives, whether you read it, and',
  '  if not why',
  '- runs: each command, exactly as you ran it, and how it ended',
  '- problems: each with a number, the file, the line, what is wrong, the evidence, your',
  '  confidence, and in checked "run" when you ran its case, with that command in command, exactly',
  '  as you ran it, or "read" when you only read the code',
  '- notDone: what you did not review or run, and why',
  '- rules: for each changed rule the command you ran on the base and on the branch; none when no',
  '  rule changed',
  '',
  '## What is a problem',
  '',
  'Something goes wrong, the issue is not met, or a text is untrue. Leave out what is taste or',
  'style that no rule asks for. Each input of a house-yeast rule is a rule that is kept here:',
  'follow it, and report nothing that a rule already settles. Each input "a problem that was left"',
  'was reported before and left on purpose, for the reason it gives: do not report it again.',
  '',
  "A problem's confidence is a number from 0 to 1 for how sure you are that it is real, however",
  'big it is: 1 is certain, 0 is a guess. It moves nothing.',
].join('\n');

const input = (what: string, text: string): PromptInput => ({
  source: { kind: 'review', what },
  text,
});

const problemText = ({ number, path, line, what, evidence }: ReviewDone['problems'][number]) =>
  `Problem ${number}, ${placeOf({ file: path, line })}: ${what}\nEvidence: ${evidence}`;

export function reviewPrompt(
  {
    issue,
    pullRequest,
    comments,
    brief,
    files,
    followUp,
    rules = [],
    left = [],
  }: ReviewPromptInput,
  random?: RandomBytes,
): string {
  const assembled = assembleBrewerPrompt(
    followUp === undefined ? INSTRUCTIONS : INSTRUCTIONS + followUpInstructions(followUp.since),
    [
      input('the issue', issue),
      input("the pull request's title and body", pullRequest),
      ...comments.map((comment) => input('a comment on the pull request', comment)),
      input('the merge brief', brief),
      ...(files === undefined ? [] : [input('the files to review', files.join('\n'))]),
      ...rules,
      ...(followUp?.problems ?? []).map((problem) =>
        input('a problem of an earlier review', problemText(problem)),
      ),
      ...left.map((problem) =>
        input('a problem that was left', `${problemText(problem)}\nLeft because: ${problem.why}`),
      ),
    ],
    random,
  );
  if (assembled.kind === 'refused') {
    throw new Error('An input of the review holds the nonce of its prompt');
  }
  return assembled.prompt;
}
