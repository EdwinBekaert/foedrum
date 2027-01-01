// The marker of the comments a discussion posts (docs/design/humans/barkeeper.md). Apart from
// talk.ts, which loads the plan's modules: they load nipper.ts, which reads the marker. Pure.

import { ISSUE_LEDGER } from '../schemas/store.ts';
import { effectMarker } from './claim-effects.ts';
import { effectKey } from './effect-key.ts';

/** The key in the marker of every comment a discussion posts: it is the Barkeeper's. */
export const talkKey = (): string =>
  effectKey.encode({ batchId: ISSUE_LEDGER, effect: 'talk.comment' });

/** Whether a comment's `body` ends as a discussion ends its comments. */
export const isTalkComment = (body: string): boolean =>
  body.trimEnd().endsWith(effectMarker(talkKey()));
