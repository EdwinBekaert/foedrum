// The PreToolUse hook of the Barkeeper's session, which lets its shell run `foedrum` and nothing
// else (docs/design/humans/barkeeper.md).

import { messageOf } from '../platform/errors.ts';
import { z } from '../schemas/zod.ts';

export interface HookIo {
  /** The tool call claude writes on the hook's stdin. */
  input: () => Promise<string>;
  /** Resolves once `ms` passed: the hook's own time limit. */
  wait: (ms: number) => Promise<void>;
}

/** How the hook ends: exit 2 refuses the call, exit 0 with no output leaves it to the rules. */
export interface HookAnswer {
  exitCode: number;
  stdout: string;
  stderr: string;
}

/** The hook's own time limit, under the one the settings give claude for it. */
const LIMIT_MS = 10_000;

// A list of what may stand in a command, so a form nobody thought of is refused: the word after
// `foedrum` is letters and hyphens after one space; then words of plain characters, of single
// quotes, which the shell leaves alone, and of double quotes without `$` or a backtick. No line
// break anywhere, and no `=` at a word's start, which zsh expands to a program's path. A single
// quote is written `'\''`, between two single-quoted parts and nowhere else.
// Each alternative starts with its own character, so a failed match does not backtrack far.
const FOEDRUM_COMMAND =
  /^foedrum [A-Za-z-]+(?: +(?!=)(?:[A-Za-z0-9_.,:/=@%+#-]|'[^'\n\r]*'(?:\\''[^'\n\r]*')*|"(?:[^"\\$`\n\r]|\\[^$`\n\r])*")+)* *$/;

const REFUSED =
  "The Barkeeper's shell runs one plain foedrum command and nothing else: foedrum, one space, the command, then its words, with no joining, piping, redirecting, expansion or second line. Put a text in single quotes.";

// The rule that asks for `foedrum ticket rewrite` reads the words as typed, so the action stands
// where it looks: next, after one space, bare.
const OTHER_SPELLING = /^foedrum ticket(?! [a-z]+(?: |$))/;

const ACTION_NEXT =
  'foedrum ticket takes its action next, after one space and as a plain word, such as foedrum ticket read 12.';

// The same for the rule that asks for `foedrum todo done`; without an action it lists.
const OTHER_TODO = /^foedrum todo(?! *$)(?! [a-z]+(?: |$))/;

const TODO_ACTION_NEXT =
  'foedrum todo takes its action next, after one space and as a plain word, such as foedrum todo done 2.';

// Claude Code cannot parse a longer command and asks for it even where a rule allows it; what auto
// mode does then is not documented, so no such command gets that far.
const MAX_COMMAND = 10_000;

const TOO_LONG =
  "The Barkeeper's shell runs no command over 10,000 characters: shorten it, such as its reason or note, but never cut a ticket's text to fit.";

const ToolCall = z.object({ tool_input: z.object({ command: z.string() }) });

const refuse = (why: string): HookAnswer => ({ exitCode: 2, stdout: '', stderr: `${why}\n` });

export const barkeeperHook = async ({ input, wait }: HookIo): Promise<HookAnswer> => {
  // A hook that fails lets the call go on unless it says otherwise, so every failure refuses.
  try {
    const call = await Promise.race([
      input(),
      wait(LIMIT_MS).then(() => {
        throw new Error(`it took over ${LIMIT_MS / 1000} s`);
      }),
    ]);
    const { command } = ToolCall.parse(JSON.parse(call)).tool_input;
    if (!FOEDRUM_COMMAND.test(command)) return refuse(REFUSED);
    if (OTHER_SPELLING.test(command)) return refuse(ACTION_NEXT);
    if (OTHER_TODO.test(command)) return refuse(TODO_ACTION_NEXT);
    if (command.length > MAX_COMMAND) return refuse(TOO_LONG);
    // Never an allow: the settings' allow and ask rules still decide.
    return { exitCode: 0, stdout: '', stderr: '' };
  } catch (error) {
    return refuse(`The Barkeeper's hook refuses the call, since it failed: ${messageOf(error)}`);
  }
};
