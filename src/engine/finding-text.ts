// A finding's text as a findings stop records it, and which finding of a round a stop recorded.
// It loads only schemas, so any module can load it without closing a ring.

import { MAX_OPEN_FINDING_TEXT, type OpenFinding } from '../schemas/events.ts';
import type { KeptFinding } from '../schemas/out-doc.ts';

/** A finding's text on one line, cut to what the status comment reads of it. */
export const cutFindingText = (text: string): string =>
  text.replace(/\s+/g, ' ').trim().slice(0, MAX_OPEN_FINDING_TEXT);

/**
 * Whether `round` holds the finding a stop recorded as `stopped`: the same place, lens, severity
 * and why, the file and the why read as the stop cut them.
 */
export const sameFinding = (stopped: OpenFinding, round: KeptFinding): boolean =>
  stopped.file === (round.file === undefined ? undefined : cutFindingText(round.file)) &&
  stopped.line === round.line &&
  stopped.lens === round.lens &&
  stopped.severity === round.severity &&
  stopped.why === cutFindingText(round.why);
