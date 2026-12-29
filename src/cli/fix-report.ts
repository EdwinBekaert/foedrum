// What `foedrum fix <pull-request> --show` prints: the latest fix of the pull request.

import { type Fix, fixesOf } from '../engine/fixes.ts';
import type { State } from '../engine/fold.ts';
import { flatLine } from '../formats/input-text.ts';

const standing = ({ end, change, approved, started }: Fix, given: string): string => {
  if (end?.kind === 'pushed') return `pushed ${end.commit}`;
  if (end !== undefined) return `not pushed: ${flatLine(end.why)}`;
  if (approved) return 'approved: foedrum serve pushes it';
  if (change !== undefined) {
    return `its change waits for foedrum fix ${given} --approve ${change.commit} or --refuse <why>`;
  }
  return started ? 'its brewer runs' : 'waits for foedrum serve';
};

export const fixShown = (state: State, batchId: string, url: string, given: string): string => {
  const fix = fixesOf(state, batchId).findLast((each) => each.pullRequest === url);
  if (fix === undefined) return `no fix of ${given} was ordered\n`;
  const lines = [
    `${given}: a fix by ${fix.brewer}: ${standing(fix, given)}`,
    `order: ${flatLine(fix.order)}`,
    ...(fix.refused === undefined
      ? []
      : [`the first change was refused: ${flatLine(fix.refused)}`]),
    ...(fix.change === undefined ? [] : [`commit ${fix.change.commit}`, fix.change.patch]),
  ];
  return `${lines.join('\n')}\n`;
};
