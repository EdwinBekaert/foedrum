// The rewind line of a stop, and the end of the options in the status comment (ADR 0467): a stop
// that records the repository and the full commit of a pull request's head fills them in, the others
// leave a person to name them, and the comment ends the option list before the line that Foedrum
// cannot tell, so GitHub does not read that line as part of the last option.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { formatStuck } from '../../src/cli/stuck.ts';
import { calledAs } from '../../src/engine/claim-orders.ts';
import { statusCommentOf } from '../helpers/status-comment.ts';
import { blockOf, caseOf, partsOf, stateOf, tip } from '../helpers/stuck-reasons.ts';

const surfaces = [
  {
    name: 'foedrum stuck',
    lines: (name: Parameters<typeof caseOf>[0]) => {
      const { batch } = caseOf(name);
      return blockOf(formatStuck(stateOf(batch)), batch.id);
    },
  },
  {
    name: 'the status comment',
    lines: (name: Parameters<typeof caseOf>[0]) => {
      const { batch } = caseOf(name);
      const called = calledAs(stateOf(batch), batch);
      return statusCommentOf(batch, { order: batch.issue, called }).split('\n');
    },
  },
];

describe('the rewind line of a stop (ADR 0467)', () => {
  for (const surface of surfaces) {
    it(`fills in the repository and the full head of a pull request that failed, on ${surface.name}`, () => {
      const [line] = partsOf(surface.lines('pull_request_failed')).options.filter((each) =>
        each.startsWith('foedrum rewind 41 '),
      );
      assert.ok(line?.startsWith(`foedrum rewind 41 <step> acme/api=${tip} `), line);
    });

    it(`leaves the repository and the commit to a person where the stop records no pull request, on ${surface.name}`, () => {
      for (const name of ['failing', 'attempts_exhausted'] as const) {
        const [line] = partsOf(surface.lines(name)).options.filter((each) =>
          each.startsWith('foedrum rewind 41 '),
        );
        assert.ok(line?.startsWith('foedrum rewind 41 <step> <owner/name>=<commit> '), line);
      }
    });
  }
});

describe('the Next line of the status comment fills in what the options list fills in (ADR 0467)', () => {
  const nextOf = (name: Parameters<typeof caseOf>[0]): string => {
    const line = (surfaces[1]?.lines(name) ?? []).find((each) => each.startsWith('Next:'));
    assert.ok(line !== undefined, `${name} has no Next line`);
    return line;
  };

  it('fills in the repository and the full head of a pull request that failed in its rewind', () => {
    assert.ok(
      nextOf('pull_request_failed').includes(`\`foedrum rewind 41 <step> acme/api=${tip}\` (`),
      nextOf('pull_request_failed'),
    );
  });

  it('writes the reason of its recipe option as "...", as the options list does', () => {
    assert.ok(
      nextOf('pull_request_failed').includes('`foedrum recipe 41 <recipe> "..."` ('),
      nextOf('pull_request_failed'),
    );
  });

  it('leaves the repository and the commit of its rewind to a person where the stop records no pull request: regression test', () => {
    for (const name of ['failing', 'attempts_exhausted'] as const) {
      assert.ok(
        nextOf(name).includes('`foedrum rewind 41 <step> <owner/name>=<commit>` ('),
        nextOf(name),
      );
    }
  });
});

describe('the end of the options in the status comment (ADR 0467)', () => {
  it('ends the option list with a blank line before the line that Foedrum cannot tell', () => {
    for (const { name } of [caseOf('blocked'), caseOf('pull_request_failed')]) {
      const lines = surfaces[1]?.lines(name) ?? [];
      const at = lines.findIndex((line) => line.startsWith('Foedrum cannot tell'));
      assert.ok(at > 0, name);
      assert.equal(lines[at - 1], '', name);
      assert.ok(lines[at - 2]?.startsWith('- `foedrum '), `${name}: ${lines[at - 2]}`);
    }
  });
});
