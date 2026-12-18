// The by-line of `foedrum status` and the command replies, shared with serve's screen: only the name
// a command was typed for with `--as`, never the user and never the surface. Pure: no process starts.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { byName, pauseLine, statusRow } from '../../src/cli/status.ts';
import { type Batch, emptyState, type State } from '../../src/engine/fold.ts';

describe('byName', () => {
  it('says the name after as, with the by it ends', () => {
    assert.equal(byName('ada as foedrum-consultant'), ' by foedrum-consultant');
  });

  it('says nothing for the user alone, since a Brewery has one', () => {
    assert.equal(byName('ada'), '');
  });
});

describe('pauseLine', () => {
  it('names the user of a pause typed without --as, and no surface', () => {
    assert.equal(pauseLine({ by: 'ada', via: 'terminal', why: 'lunch' }), 'by ada: lunch');
  });

  it('names the agent only for a pause typed with --as: no person and no surface', () => {
    const line = pauseLine({ by: 'ada as foedrum-consultant', via: 'plugin', why: 'lunch' });
    assert.equal(line, 'by foedrum-consultant: lunch');
  });
});

describe('the done text of a report closed by its verdict, in foedrum status', () => {
  const closedBy = (by: string): [State, Batch] => {
    const batch: Batch = {
      id: 'api-100',
      issue: 100,
      repo: 'acme/api',
      recipe: { name: 'report', reason: 'label', source: 'label' },
      lane: { kind: 'on_tap', pullRequests: [] },
      steps: new Map(),
      rewinds: [],
      closed: { verdict: 'not_a_bug', evidence: ['it was fixed'], by, via: 'terminal' },
    };
    return [{ ...emptyState, batches: new Map([[batch.id, batch]]) }, batch];
  };

  it('names the agent only when it was answered with --as', () => {
    const [state, batch] = closedBy('ann as foedrum-consultant');
    assert.deepEqual(statusRow(state, batch).slice(2), [
      'done',
      'closed the report with the verdict not_a_bug by foedrum-consultant',
    ]);
  });

  it('names no one when it was answered without --as', () => {
    const [state, batch] = closedBy('ann');
    assert.deepEqual(statusRow(state, batch).slice(2), [
      'done',
      'closed the report with the verdict not_a_bug',
    ]);
  });
});
