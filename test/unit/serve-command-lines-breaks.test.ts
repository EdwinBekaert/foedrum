// What a command line does with a note that holds a control character or a Unicode line break
// (#1680): serve prints the line through `printable`, and the log ends a line at U+2028 and U+2029
// too. Pure: no store, no process.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { printable } from '../../src/cli/printable.ts';
import { commandLines } from '../../src/cli/serve-lines.ts';
import { fold } from '../../src/engine/fold.ts';
import { eventBuilders, recipeChosenBy } from '../helpers/events.ts';

const at = '2026-10-17T12:00:00.000Z';

const state = fold([
  eventBuilders['batch.ordered']({ batchId: '12-1', order: { issue: 12 }, routeBy: at }),
  recipeChosenBy.label({ batchId: '12-1', recipe: 'stout', reason: 'label' }),
]);

/** The line a rewind with `note` is printed as. */
const printed = (note: string): string => {
  const lines = commandLines(state, [
    eventBuilders['batch.rewound']({ batchId: '12-1', toStepId: 'gauge', note }),
  ]);
  assert.equal(lines.length, 1, lines.join('\n'));
  return printable(lines[0] ?? '');
};

describe("a command line's note", () => {
  it('comes out with an escape character shown as an escape', () => {
    assert.equal(
      printed(`clear${String.fromCharCode(0x1b)}[2J`),
      '#12  stout  rewound to gauge: "clear\\u001b[2J"',
    );
  });

  it('stays on one line when it holds U+2028 or U+2029', () => {
    const lineSeparator = String.fromCharCode(0x2028);
    const paragraphSeparator = String.fromCharCode(0x2029);
    const line = printed(`first${lineSeparator}second${paragraphSeparator}third`);
    for (const char of [lineSeparator, paragraphSeparator, '\r', '\n']) {
      assert.ok(!line.includes(char), JSON.stringify(line));
    }
    assert.equal(line, '#12  stout  rewound to gauge: "first second third"');
  });
});

describe("a command line's by (#1908)", () => {
  it('ends with by and the name a command typed with --as gives, and neither the user nor the surface', () => {
    const lines = commandLines(state, [
      eventBuilders['batch.rewound']({
        batchId: '12-1',
        toStepId: 'green',
        by: 'ada as foedrum-consultant',
        via: 'plugin',
      }),
    ]);
    assert.deepStrictEqual(lines, ['#12  stout  rewound to green by foedrum-consultant']);
  });

  it('ends with no name when the command was typed without --as', () => {
    const lines = commandLines(state, [
      eventBuilders['batch.rewound']({ batchId: '12-1', toStepId: 'green', by: 'ada' }),
      eventBuilders['order.continued']({ by: 'ada', via: 'terminal' }),
    ]);
    assert.deepStrictEqual(lines, ['#12  stout  rewound to green', 'continued all']);
  });
});
