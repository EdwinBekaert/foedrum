// The text of the issue a person's entry opens as (ADR 1266): it says it is for a person and why,
// and names no recipe and no ADR id, which only a brewed sub-order has. Pure: the body is built from
// the batch and the plan's entry.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { fold } from '../../src/engine/fold.ts';
import { bodyOf } from '../../src/engine/plan-issues.ts';
import type { PlannedSubOrder } from '../../src/schemas/plan.ts';
import { findingsStopEvents } from '../helpers/findings-stop.ts';

const entry = (touches: string[]): PlannedSubOrder => ({
  id: 'page',
  title: 'Name the five Tasters',
  repo: 'acme/api',
  size: { lines: 3, mechanism: 'one page of rules' },
  doneWhen: 'the page names five Tasters',
  touches: touches.map((path) => ({ path })),
  dependencies: [],
  recipe: 'tdd',
  why: 'a test can pin it',
  ready: true,
});

const batch = fold(findingsStopEvents()).batches.get('b1');
assert.ok(batch !== undefined);

describe("the body of a person's issue (ADR 1266)", () => {
  it('says it is for a person and why no batch brews it, with what it changes and when it is done', () => {
    const body = bodyOf(batch, 100, 'plan', entry(['.claude/rules/demo.md']), 0);
    assert.match(body, /Entry `page` of #100, from the plan of batch `b1`, for a person/);
    assert.match(body, /Changes in acme\/api: one page of rules, about 3 lines/);
    assert.match(body, /Done when: the page names five Tasters/);
    assert.match(body, /Why a person: no brewer may change a file under `\.claude\/`/);
  });

  it('names no recipe and no ADR id', () => {
    const body = bodyOf(batch, 100, 'plan', entry(['.claude/rules/demo.md']), 0);
    assert.doesNotMatch(body, /Recipe|recipe:|tdd|ADR id/);
  });

  it('is the brewed sub-order’s body for an entry that touches a path beside .claude/: regression test', () => {
    const body = bodyOf(batch, 100, 'plan', entry(['.claude-plugin/plugin.json']), 0);
    assert.match(body, /Sub-order `page` of #100/);
    assert.match(body, /Recipe `tdd`: a test can pin it/);
    assert.match(body, /ADR id `0100a`/);
    assert.doesNotMatch(body, /for a person/);
  });
});
