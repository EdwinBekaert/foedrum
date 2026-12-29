// What the brewer of a small fix is told beside its own instructions.

import type { FixRequest } from '../engine/fix-session.ts';

export const fixTask = (_request: Pick<FixRequest, 'brewer' | 'order' | 'refusedWhy'>): string => {
  throw new Error('not implemented');
};
