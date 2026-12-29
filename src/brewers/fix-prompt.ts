// What the brewer of a small fix is told beside its own instructions.

import type { FixRequest } from '../engine/fix-session.ts';

// The one brewer whose small fix is tests alone.
const GAUGER = [
  'The worktree holds the code already. Add or update tests only, change no other file, and make',
  'them pass on that code. When a test of yours shows a real mistake in the code, commit nothing',
  'for it: end blocked with "blockerKind": "findings" and name the mistake in the summary.',
];

export const fixTask = ({
  brewer,
  order,
  refusedWhy,
}: Pick<FixRequest, 'brewer' | 'order' | 'refusedWhy'>): string =>
  [
    '## This run is a small fix',
    '',
    'Your worktree holds the head of an open pull request. No input your instructions name in',
    'braces is given here: the order is the text below. Where your instructions ask for more than',
    'this section, this section wins.',
    '',
    'Change only what the order asks, and nothing else. Change no text a model reads: a brewer',
    'file, a lens, a recipe or a house-yeast rule. Run the changed tests before you end. Commit',
    'what you changed; it is not pushed until a person or the Barkeeper approved the commit.',
    ...(brewer === 'gauger' ? ['', ...GAUGER] : []),
    '',
    '### The order',
    '',
    order,
    ...(refusedWhy === undefined
      ? []
      : ['', '### Why the change of the first try was refused', '', refusedWhy]),
  ].join('\n');
