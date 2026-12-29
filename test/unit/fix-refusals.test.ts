// What keeps the change of a small fix from being pushed, where the tests of the whole command do
// not reach, and what `foedrum fix --show` says of each way a fix can stand.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { fixShown } from '../../src/cli/fix-report.ts';
import { createCommandLog } from '../../src/engine/command-log.ts';
import { effectKey } from '../../src/engine/effect-key.ts';
import { fixChangeRefusal, testsOnlyRefusal } from '../../src/engine/fix-change.ts';
import { fixKey } from '../../src/engine/fixes.ts';
import { fold } from '../../src/engine/fold.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import type { Event } from '../../src/schemas/events.ts';
import { append } from '../helpers/barkeeper.ts';
import { sendBackRecipes } from '../helpers/barkeeper-issues.ts';
import { eventBuilders } from '../helpers/events.ts';
import { firstHead, fixPullRequest, openedOnTap } from '../helpers/open-pull-request.ts';

const COMMIT = '1f'.repeat(20);
const MAP = JSON.stringify({
  modules: [
    {
      name: 'app',
      code: ['src/**'],
      tests: { paths: ['test/**'] },
      testReport: { format: 'tap', path: 'report.tap' },
      coverage: 'none',
      kinds: [{ kind: 'e2e', paths: ['e2e/**'], coverage: { format: 'lcov', path: 'e2e.info' } }],
    },
  ],
});

describe('what a small fix may change', () => {
  it('refuses a binary file, which holds no lines to count', () => {
    assert.match(fixChangeRefusal([{ path: 'logo.png' }], 50) ?? '', /binary files \(logo\.png\)/);
  });

  it("refuses a repository's own recipe", () => {
    const refused = fixChangeRefusal([{ path: '.foedrum/recipes/nip.jsonc', lines: 1 }], 50);

    assert.match(refused ?? '', /text a model reads \(\.foedrum\/recipes\/nip\.jsonc\)/);
  });

  it('keeps a change at the limit and refuses one line more', () => {
    const changed = [
      { path: 'src/a.js', lines: 2 },
      { path: 'src/b.js', lines: 1 },
    ];

    assert.equal(fixChangeRefusal(changed, 3), undefined);
    assert.match(fixChangeRefusal(changed, 2) ?? '', /changes 3 lines/);
  });

  it("counts a file of a test kind as one of the gauger's tests", () => {
    assert.equal(testsOnlyRefusal([{ path: 'e2e/order.spec.js', lines: 3 }], MAP), undefined);
  });

  it('keeps nothing of the gauger where no test map is there or reads', () => {
    for (const map of [undefined, '{ not a map', '{ "modules": [] }']) {
      assert.match(testsOnlyRefusal([{ path: 'test/a.js', lines: 1 }], map) ?? '', /no test map/);
    }
  });
});

describe('a small fix of a batch that is not on tap', () => {
  const refusal = (event: Event): string => {
    const store = openSqliteEventStore(':memory:');
    append(store, [...openedOnTap(), event]);
    const decision = createCommandLog({ store, recipes: sendBackRecipes() }).issue(
      {
        kind: 'fix',
        batchId: 'b1',
        pullRequest: fixPullRequest,
        asks: { kind: 'order', head: firstHead, brewer: 'nipper', order: 'one sentence' },
        by: 'ada',
        via: 'terminal',
      },
      new Date('2026-10-15T10:00:00.000Z'),
    );
    store.close();
    return decision.kind === 'refused' ? decision.reason : assert.fail(decision.kind);
  };
  const stuck = (reason: Extract<Event, { type: 'batch.stuck' }>['reason']): Event =>
    eventBuilders['batch.stuck']({ reason });

  it('says who stopped a stopped batch', () => {
    const reason = {
      kind: 'stopped' as const,
      stepId: 'plan',
      by: 'bea',
      via: 'terminal' as const,
    };

    assert.match(refusal(stuck(reason)), /is Stuck.*bea stopped it/);
  });

  it('points at foedrum stuck for any other stop', () => {
    const reason = { kind: 'routing' as const, deadlineAt: '2026-10-16T10:00:00.000Z' };

    assert.match(refusal(stuck(reason)), /is Stuck.*see foedrum stuck/);
  });

  it('names the lane of a batch that is elsewhere', () => {
    assert.match(refusal(eventBuilders['batch.cancelled']({})), /is cancelled: a small fix waits/);
  });
});

describe('foedrum fix --show', () => {
  const at = (what: string | undefined, result: unknown): Event =>
    eventBuilders['effect.applied']({
      key: effectKey.encode(fixKey('b1', 1, what)),
      result,
    });
  const order = at(undefined, {
    pullRequest: fixPullRequest,
    head: firstHead,
    brewer: 'nipper',
    order: 'one sentence',
  });
  const change = at('change.1', { commit: COMMIT, patch: '+The flag.' });
  const shown = (...events: Event[]): string =>
    fixShown(fold([...openedOnTap(), ...events]), 'b1', fixPullRequest, 'api#1');

  it('says when no fix of the pull request was ordered', () => {
    assert.equal(shown(), 'no fix of api#1 was ordered\n');
  });

  it('says a fix waits for serve, then that its brewer runs', () => {
    assert.match(shown(order), /a fix by nipper: waits for foedrum serve\norder: one sentence\n$/);
    assert.match(shown(order, at('try.1', {})), /a fix by nipper: its brewer runs/);
  });

  it('prints the change that waits, and says once it is approved', () => {
    const waiting = shown(order, change);
    assert.match(waiting, new RegExp(`--approve ${COMMIT} or --refuse <why>`));
    assert.match(waiting, /\+The flag\./);
    assert.match(
      shown(order, change, at('answer.1', { commit: COMMIT })),
      /approved: foedrum serve pushes it/,
    );
  });

  it('keeps the reason of a refusal in view while the second try waits', () => {
    const refused = at('answer.1', { commit: COMMIT, why: 'the wrong flag' });

    assert.match(shown(order, change, refused), /the first change was refused: the wrong flag/);
  });

  it('names the commit that was pushed, or why nothing was', () => {
    const pushed = at('end', { kind: 'pushed', repo: 'acme/api', round: 1, commit: COMMIT });
    const unpushed = at('end', { kind: 'unpushed', why: 'the brewer changed nothing' });

    assert.match(shown(order, pushed), new RegExp(`a fix by nipper: pushed ${COMMIT}`));
    assert.match(shown(order, unpushed), /not pushed: the brewer changed nothing/);
  });
});
