// The status line of the Barkeeper's session (docs/design/humans/barkeeper.md): from claude's status
// line input alone, with no network call and no tool.

/** What the line shows; a field claude gives no value for is absent. */
export interface StatusLineFields {
  model?: string;
  effort?: string;
  /** Percent of the context window used. */
  contextUsed?: number;
  /** Percent of the latest call's input tokens read from the prompt cache. */
  cacheHit?: number;
  cacheLeftMs?: number;
  /** Percent of the 7-day window used. */
  weekUsed?: number;
  weekLeftMs?: number;
  folder?: string;
  added?: number;
  removed?: number;
  version?: string;
  newerVersion?: string;
}

export const statusLineText = (_fields: StatusLineFields): string => {
  throw new Error('not implemented');
};

/** The lines for `input`, the JSON claude writes to the status line command, as of `now`. */
export const statusLine = (_input: string, _now: Date): string => {
  throw new Error('not implemented');
};
