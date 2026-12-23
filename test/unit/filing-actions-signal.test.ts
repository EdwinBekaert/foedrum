// The signal of the effects that commit, push and comment a file in the Brewery (#2133): the
// stocktake's report action and the pilot's writeFindings action each give the signal of the attempt
// to every call on the worktree, the push and the code host. Through the effects the driver applies,
// on fakes.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { DriverActions } from '../../src/engine/driver.ts';
import { effectKey } from '../../src/engine/effect-key.ts';
import { applyEffect, type Ledger } from '../../src/engine/effects.ts';
import { fold } from '../../src/engine/fold.ts';
import { pilotActions } from '../../src/engine/pilot-actions.ts';
import {
  type BreweryClone,
  type FilingActionsOptions,
  stocktakeActions,
} from '../../src/engine/stocktake-actions.ts';
import type { Event } from '../../src/schemas/events.ts';
import { eventBuilders } from '../helpers/events.ts';
import { fakeBranchPush } from '../helpers/fake-branch-push.ts';
import { findingsDoc } from '../helpers/pilot-findings.ts';
import { ran } from '../helpers/pilot-panel.ts';

const ref = { batchId: 'b1', stepId: 'file', attempt: 1 };
const brewery = 'acme/brewery';

/** The clone and the code host an action files with. */
interface Fakes {
  clone: BreweryClone;
  marks: FilingActionsOptions['marks'];
}

const stocktake = ({ clone, marks }: Fakes): DriverActions =>
  stocktakeActions({
    audits: clone,
    marks,
    brewery,
    isCommit: () => false,
    plan: () => ({
      recipe: 'stocktake',
      issue: 5,
      repo: 'acme/api',
      commit: 'c'.repeat(40),
      lenses: ['diff/security'],
      findings: [],
    }),
  });

const pilot = ({ clone, marks }: Fakes): DriverActions =>
  pilotActions({ clone, marks, brewery, isTrial: (_state, _ref, stepId) => stepId === 'trial' });

/** Every call the effects of an action make under `signal`, by name, with the signal it was given. */
const callsUnder = async (signal: AbortSignal, actionsOver: (fakes: Fakes) => DriverActions) => {
  const calls: { call: string; given: AbortSignal | undefined }[] = [];
  const seen = async <T>(call: string, given: AbortSignal | undefined, answer: T): Promise<T> => {
    calls.push({ call, given });
    return answer;
  };
  const actions = actionsOver({
    clone: {
      base: 'main',
      push: fakeBranchPush({
        remoteTip: (_branch, given) => seen('remoteTip', given, undefined),
        baseTip: (_base, given) => seen('baseTip', given, 'b'.repeat(40)),
        secretScan: (_from, _to, given) => seen('secretScan', given, []),
        push: (_commit, _branch, given) => seen('push', given, undefined),
      }),
      worktree: {
        open: (_branch, given) => seen('open', given, '/work'),
        write: (_path, _files, given) => seen('write', given, undefined),
        read: (_path, _file, given) => seen('read', given, undefined),
        commit: (_path, _message, given) => seen('commit', given, 'd'.repeat(40)),
      },
    },
    marks: {
      findComment: (_repo, _issue, _marker, given) => seen('findComment', given, undefined),
      comment: (_repo, _issue, _body, given) => seen('comment', given, 1),
    },
  });
  const events: Event[] = [
    eventBuilders['batch.ordered']({ order: { issue: 5 } }),
    ...ran('trial', 1, findingsDoc([{ point: 1, text: 'The cache helps' }])),
    eventBuilders['step.scheduled']({ ...ref }),
    eventBuilders['step.started']({ ...ref }),
  ];
  const ledger: Ledger = {
    find: () => undefined,
    record: (key, result) =>
      events.push(eventBuilders['effect.applied']({ key: effectKey.encode(key), result })),
  };
  for (let round = 0; round < 10; round++) {
    const state = fold(events);
    const next = actions.due(state, ref).find((key) => !state.effects.has(effectKey.encode(key)));
    if (next === undefined) return calls;
    await applyEffect(ledger, next, actions.target, signal);
  }
  return assert.fail('an effect of the action stays due');
};

describe('the signal of the effects that file in the Brewery (#2133)', () => {
  // The push asks for the remote's tip twice: to find a push made before, and to scan from it.
  const filing = [
    'baseTip',
    'comment',
    'commit',
    'findComment',
    'open',
    'push',
    'remoteTip',
    'remoteTip',
    'secretScan',
    'write',
  ];
  for (const [action, actionsOver, expected] of [
    ['stocktake report', stocktake, [...filing, 'read'].sort()],
    ['writeFindings', pilot, filing],
  ] as const) {
    it(`reaches every call the ${action} action makes on the worktree, the push and the code host`, async () => {
      const { signal } = new AbortController();
      const calls = await callsUnder(signal, actionsOver);
      assert.deepEqual(calls.map(({ call }) => call).sort(), expected);
      assert.deepEqual(
        calls.filter(({ given }) => given !== signal).map(({ call }) => call),
        [],
        'calls given another signal, or none',
      );
    });
  }
});
