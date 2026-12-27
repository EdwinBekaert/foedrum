// What the claude session of a review is started with: its command line, its settings and its
// prompt. It runs a pull request's code, so it gets no tool that reaches past its working copy.

import type { ClaudeEffort } from '../schemas/models.ts';
import type { Toolchain } from './attempt-settings.ts';
import type { AttemptSettings } from './claude/permissions.ts';
import type { RandomBytes } from './prompt.ts';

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
}

export function reviewSessionRun(_call: ReviewSessionCall): {
  args: string[];
  settings: AttemptSettings;
} {
  throw new Error('not implemented');
}

/** What the review reads of the pull request: text other people wrote, all of it data. */
export interface ReviewPromptInput {
  issue: string;
  pullRequest: string;
  comments: readonly string[];
  brief: string;
}

export function reviewPrompt(_input: ReviewPromptInput, _random?: RandomBytes): string {
  throw new Error('not implemented');
}
