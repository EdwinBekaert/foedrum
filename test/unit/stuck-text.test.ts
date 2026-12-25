// What a person reads of a Stuck batch in full, in `foedrum stuck` and in the Brewery
// issue's status comment: for every reason the engine records, in this order, what happened and why
// in one sentence, what the person decides, each option the stop offers with what it does and its
// line with the arguments Foedrum knows filled in, and that Foedrum cannot tell which option is
// right, with what to read. The recommendation rules are tested in stuck-text-recommend*.test.ts.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { formatStuck } from '../../src/cli/stuck.ts';
import { calledAs } from '../../src/engine/claim-orders.ts';
import { renderStatus } from '../../src/engine/status-comment.ts';
import type { StuckOption } from '../../src/schemas/events.ts';
import { findingsStopReason } from '../helpers/findings-stop.ts';
import {
  blockOf,
  caseOf,
  partsOf,
  type StuckCase,
  type StuckParts,
  stateOf,
  stuckBatch,
  stuckCases,
} from '../helpers/stuck-reasons.ts';

/** How a surface gives the text of a stop, and the number it names the batch by. */
interface Surface {
  name: string;
  read: (each: StuckCase) => { parts: StuckParts; called: string };
  /** Who a stop by a person names: the recorded user name in the terminal, the gh login in the comment. */
  who: string;
  /** The recorded user name, which the status comment never writes. */
  neverNames?: string;
}

const surfaces: Surface[] = [
  {
    name: 'foedrum stuck',
    read: ({ batch }) => {
      const state = stateOf(batch);
      return {
        parts: partsOf(blockOf(formatStuck(state), batch.id)),
        called: calledAs(state, batch),
      };
    },
    who: 'ann',
  },
  {
    name: 'the status comment',
    read: ({ batch }) => {
      const called = calledAs(stateOf(batch), batch);
      // The comment of the Brewery issue `batch.issue`, which names its work by `called`.
      const text = renderStatus(batch, undefined, {
        order: batch.issue,
        called,
        login: 'octocat',
      });
      return { parts: partsOf(text.split('\n')), called };
    },
    who: 'octocat',
    neverNames: 'ann',
  },
];

/** What the five commands that get a batch moving do, in the words the status comment gives them. */
const DOES: Readonly<Record<string, string>> = {
  retry: 'give the step another attempt',
  skip: 'go on after the step',
  recipe: 'brew with another recipe, from the first step',
  rewind: 'take the batch back to a step',
  cancel: 'end the batch',
};
/** What `retry` and `recipe` do for a batch no recipe was chosen for. */
const ROUTING_DOES: Readonly<Record<string, string>> = {
  retry: 'route it again, by a new deadline',
  recipe: 'brew it with this recipe, from the first step',
};

/**
 * What the lines of a plan's review, a changed order, a refused push and the answers say they do,
 * by the stop and the command's verb (and its first argument, for an answer).
 */
const SAYS: Readonly<Record<string, string>> = {
  'routing:cancel': 'end the batch',
  'plan_review:approve': 'sign off the plan',
  'plan_review:lauter': 'correct the plan in a session',
  'plan_review:retry': 'plan it again',
  'plan_review:recipe': 'another recipe',
  'plan_review:cancel': 'end the batch',
  'order_changed:answer continue': 'as it is now',
  'order_changed:answer stop': 'end the batch',
  'order_changed:cancel': 'end the batch',
  'sanitize:answer continue': 'edited',
  'sanitize:answer keep': 'no secret',
  'sanitize:answer stop': 'end the batch',
  'sanitize:cancel': 'end the batch',
  'push_refused:answer allow': 'let the push of this commit go',
  'push_refused:answer stop': 'end the batch',
  'push_refused:cancel': 'end the batch',
  'guest_brief:answer post': 'comment the brief on the pull request',
  'guest_brief:answer stop': 'end the batch',
  'guest_brief:cancel': 'end the batch',
  'needs_input:answer "<answer': 'answer the question',
};

/** What the line of `command` must say it does, in a stop of `each`. */
const doesWanted = (each: StuckCase, command: string): string | undefined => {
  const [, verb = '', , argument = ''] = command.split(' ');
  const key = `${each.name}:${verb}${verb === 'answer' ? ` ${argument}` : ''}`;
  return SAYS[key] ?? (each.name === 'routing' ? ROUTING_DOES : DOES)[verb];
};

/** The lines a case's stop offers, each as the command a person types. */
const commandsOf = (each: StuckCase, called: string): string[] => {
  const n = called;
  switch (each.name) {
    case 'needs_input':
      return [
        `foedrum answer ${n} "<answer 1>" "<answer 2>" [--note "<text>"]`,
        `foedrum retry ${n}`,
        `foedrum skip ${n}`,
        `foedrum recipe ${n} <recipe> "..."`,
        `foedrum rewind ${n} <step>`,
        `foedrum cancel ${n}`,
      ];
    case 'routing':
      return [`foedrum retry ${n}`, `foedrum recipe ${n} <recipe> "..."`, `foedrum cancel ${n}`];
    case 'plan_review':
      return [
        `foedrum approve ${n}`,
        `foedrum lauter ${n}`,
        `foedrum retry ${n}`,
        `foedrum recipe ${n} <recipe> "..."`,
        `foedrum cancel ${n}`,
      ];
    case 'order_changed':
      return [`foedrum answer ${n} continue`, `foedrum answer ${n} stop`, `foedrum cancel ${n}`];
    case 'sanitize':
      return [
        `foedrum answer ${n} continue`,
        `foedrum answer ${n} keep`,
        `foedrum answer ${n} stop`,
        `foedrum cancel ${n}`,
      ];
    case 'push_refused':
      return [`foedrum answer ${n} allow "..."`, `foedrum answer ${n} stop`, `foedrum cancel ${n}`];
    case 'guest_brief':
      return [`foedrum answer ${n} post`, `foedrum answer ${n} stop`, `foedrum cancel ${n}`];
    default:
      return [
        `foedrum retry ${n}`,
        `foedrum skip ${n}`,
        `foedrum recipe ${n} <recipe> "..."`,
        `foedrum rewind ${n} <step>`,
        `foedrum cancel ${n}`,
      ];
  }
};

/** The line among `lines` that is the command `command`, whose own argument ends where it does. */
const lineOf = (lines: readonly string[], command: string): string | undefined =>
  lines.find((line) => line.startsWith(command) && !/^[\w#<-]/.test(line.slice(command.length)));

/** What a line says after its command: what the option does. */
const doesOf = (line: string, command: string): string =>
  line
    .slice(command.length)
    .replace(/^[\s:()-]+/, '')
    .replace(/\)$/, '');

for (const surface of surfaces) {
  describe(`${surface.name}: the text of a stop (ADR 0467)`, () => {
    for (const each of stuckCases) {
      describe(each.name, () => {
        it('says what happened, what you decide, each option and that Foedrum cannot tell, in this order', () => {
          const { parts } = surface.read(each);
          const { happened, decide, firstOption, cannotTell } = parts.at;
          assert.ok(happened >= 0, 'what happened: is missing');
          assert.ok(decide > happened, 'you decide: does not follow what happened');
          assert.ok(firstOption > decide, 'the options do not follow what you decide');
          assert.ok(parts.at.cannotTell > firstOption, 'what Foedrum cannot tell ends the text');
          assert.ok(cannotTell >= 0);
        });

        it('says in one sentence what happened, with its step and why', () => {
          const { happened } = surface.read(each).parts;
          assert.ok(happened !== undefined && happened.length > 0, 'what happened: says nothing');
          for (const fact of each.facts) {
            assert.ok(happened.includes(fact), `${JSON.stringify(happened)} lacks ${fact}`);
          }
          assert.ok(!happened.includes('\n'));
        });

        it('says what the person decides in words of its own, not the sentence of what happened', () => {
          const { happened, decide } = surface.read(each).parts;
          assert.ok(decide !== undefined && decide.length >= 12, `you decide: ${decide}`);
          assert.notEqual(decide, happened);
        });

        it('offers each option of the stop and no other, each by its command with the batch number filled in', () => {
          const { parts, called } = surface.read(each);
          const wanted = commandsOf(each, called);
          const found = wanted.map((command) => lineOf(parts.options, command));
          assert.deepStrictEqual(
            wanted.filter((_, i) => found[i] === undefined),
            [],
            `missing from:\n${parts.options.join('\n')}`,
          );
          assert.equal(parts.options.length, wanted.length, parts.options.join('\n'));
        });

        it('says of each option what it does', () => {
          const { parts, called } = surface.read(each);
          for (const command of commandsOf(each, called)) {
            const line = lineOf(parts.options, command) ?? '';
            const does = doesOf(line, command);
            assert.ok(does.length >= 8, `${command} says nothing of what it does: ${line}`);
            const known = doesWanted(each, command);
            assert.ok(known !== undefined, `no words are set for what ${command} does`);
            assert.ok(does.includes(known), `${command} does not say "${known}": ${line}`);
          }
        });

        it('says that Foedrum cannot tell which option is right, and what to read', () => {
          const { cannotTell } = surface.read(each).parts;
          assert.ok(cannotTell !== undefined, 'no line says Foedrum cannot tell');
          assert.ok(cannotTell.startsWith('Foedrum cannot tell which option'), cannotTell);
          assert.ok(cannotTell.includes(each.reads), `${cannotTell} does not name ${each.reads}`);
        });
      });
    }

    it('says the retry of exhausted attempts runs the step again on the same code', () => {
      const { parts, called } = surface.read(caseOf('attempts_exhausted'));
      const line = lineOf(parts.options, `foedrum retry ${called}`) ?? '';
      assert.ok(line.includes('same code'), line);
    });

    it('says of a routing stop that retry only routes again while recipe starts the batch', () => {
      const { parts, called } = surface.read(caseOf('routing'));
      const retry = lineOf(parts.options, `foedrum retry ${called}`) ?? '';
      const recipe = lineOf(parts.options, `foedrum recipe ${called}`) ?? '';
      assert.ok(retry.includes('route it again'), retry);
      assert.ok(recipe.includes('brew it with this recipe'), recipe);
    });

    const never = surface.neverNames;
    if (never === undefined) {
      it('names no person and no surface for a step stopped by the user alone', () => {
        const { happened } = surface.read(caseOf('stopped')).parts;
        assert.equal(happened, 'stopped at implement: lunch');
      });

      it('names only the agent for a step stopped with --as, never the person or the surface', () => {
        const batch = stuckBatch(
          {
            kind: 'stopped',
            stepId: 'implement',
            by: 'ann as foedrum-consultant',
            via: 'terminal',
            why: 'lunch',
          },
          ['retry', 'skip', 'recipe', 'rewind', 'cancel'],
        );
        const { happened } = surface.read({ name: 'stopped', batch, facts: [], reads: '' }).parts;
        assert.equal(happened, 'stopped at implement by foedrum-consultant: lunch');
      });
    } else {
      it('names the gh login of who stopped the step, never the recorded user name (ADR 0497)', () => {
        const { happened = '' } = surface.read(caseOf('stopped')).parts;
        assert.ok(happened.includes(`by ${surface.who} `), happened);
        assert.ok(!happened.includes(never), happened);
      });
    }

    it('says of a stall that no line came from the brewer, and names no turn count (ADR 0457)', () => {
      const { happened = '' } = surface.read(caseOf('stalled')).parts;
      assert.match(happened, /\bno line\b/);
      assert.doesNotMatch(happened, /\bturns?\b/);
    });

    it('says that continue brews the order as it is now, and that stop ends the batch, when the order changed', () => {
      const { parts, called } = surface.read(caseOf('order_changed'));
      const carry = lineOf(parts.options, `foedrum answer ${called} continue`) ?? '';
      const stop = lineOf(parts.options, `foedrum answer ${called} stop`) ?? '';
      assert.ok(carry.includes('as it is now'), carry);
      assert.ok(stop.includes('end the batch'), stop);
    });

    describe('a findings stop that ran out of rounds and offers answer', () => {
      const findings = stuckBatch(findingsStopReason(), [
        'answer',
        'retry',
        'skip',
        'recipe',
        'rewind',
        'cancel',
      ]);
      const each: StuckCase = {
        name: 'blocked',
        batch: findings,
        facts: ['taste', 'findings'],
        reads: 'findings',
      };

      it('offers the answer that takes each open finding by its number, and says to read the findings', () => {
        const { parts, called } = surface.read(each);
        const command = `foedrum answer ${called} fix <numbers> ignore <numbers>`;
        const line = lineOf(parts.options, command);
        assert.ok(line !== undefined, parts.options.join('\n'));
        assert.ok(doesOf(line, command).includes('finding'), line);
        assert.ok(parts.cannotTell?.includes('findings'), parts.cannotTell);
        assert.equal(parts.options.length, 6, parts.options.join('\n'));
      });
    });
  });
}

describe('foedrum stuck: the head and the options of the Stuck batches it lists (ADR 0467)', () => {
  it('lists the text of each batch under its own head, in the order they were ordered', () => {
    const first = caseOf('needs_input').batch;
    const second = { ...caseOf('routing').batch, id: '25-1', issue: 25 };
    const text = formatStuck(stateOf(first, second));
    const [one, two] = [blockOf(text, '41-1'), blockOf(text, '25-1')];
    assert.ok(text.indexOf('41-1') < text.indexOf('25-1'), text);
    assert.ok(partsOf(one).happened?.includes('plan'), one.join('\n'));
    assert.ok(partsOf(two).happened?.includes('2026-11-27 20:04 UTC'), two.join('\n'));
    assert.ok(lineOf(partsOf(one).options, 'foedrum answer 41') !== undefined);
    assert.ok(lineOf(partsOf(two).options, 'foedrum answer 25') === undefined);
    assert.ok(lineOf(partsOf(two).options, 'foedrum retry 25') !== undefined);
  });

  it('keeps the head to the state, never the one-line form that points to this text: regression test', () => {
    const { batch } = caseOf('blocked');
    const [head = ''] = blockOf(formatStuck(stateOf(batch)), batch.id);
    assert.ok(head.startsWith('41-1  #41  waiting for you: look at a failure'), head);
    assert.ok(!head.includes('(foedrum stuck)'), head);
  });

  it('names the options a stop offers whatever they are, so a stop with only retry offers only retry', () => {
    const only: StuckOption[] = ['retry'];
    const batch = stuckBatch(reasonOf('blocked'), only);
    const parts = partsOf(blockOf(formatStuck(stateOf(batch)), batch.id));
    assert.deepStrictEqual(
      parts.options.map((line) => line.split(' ').slice(0, 3).join(' ')),
      ['foedrum retry 41'],
    );
  });
});

/** The reason of the case `name`. */
function reasonOf(name: StuckCase['name']) {
  const { lane } = caseOf(name).batch;
  if (lane.kind !== 'stuck') throw new Error('not stuck');
  return lane.reason;
}
