// The PreToolUse hook of the Barkeeper's session, which lets its shell run `foedrum` and nothing
// else.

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

export const barkeeperHook = (_io: HookIo): Promise<HookAnswer> => {
  throw new Error('not implemented');
};
