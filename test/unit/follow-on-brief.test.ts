// The merge brief lists under "Filed" what becomes a follow-on issue once the pull request merges:
// each acceptance item left built in part or missing, and each capability a brewer reported missing
// (#840). The command log is the real one on a store in memory and a fake code host takes the brief.

import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { type CommandLog, createCommandLog } from '../../src/engine/command-log.ts';
import type { Ending } from '../../src/engine/decide.ts';
import { effectKey } from '../../src/engine/effect-key.ts';
import type { EventStore } from '../../src/engine/event-store.ts';
import type { MissingCapability } from '../../src/engine/handover.ts';
import { type MergeBriefHost, mergeBriefEffects } from '../../src/engine/merge-brief-post.ts';
import { pullRequestKey, pushKey } from '../../src/engine/pull-request.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import type { TastingFinding } from '../../src/schemas/out-doc.ts';
import type { PushResult } from '../../src/schemas/store.ts';
import { eventBuilders } from '../helpers/events.ts';
import { fakeRecipe, fakeRecipes } from '../helpers/fake-recipes.ts';
import {
  absent,
  approved,
  blocked,
  done,
  fixed,
  inPart,
  leftAsPreExisting,
} from '../helpers/follow-on-endings.ts';

const url = 'https://github.com/acme/web/pull/12';
const now = new Date('2026-12-19T09:00:00.000Z');
const head = 'a'.repeat(40);
const OPEN = 'open';
const recipes = fakeRecipes({
  lined: fakeRecipe({
    steps: ['implement', 'acceptance', OPEN],
    actions: { [OPEN]: 'openPullRequest' },
    routes: { acceptance: { findings: 'implement' }, [OPEN]: { pull_request: 'implement' } },
    maxRounds: 1,
    pullRequests: [],
  }),
});

describe('the merge brief on what is filed once it merges (#840)', () => {
  let store: EventStore;
  let log: CommandLog;

  beforeEach(() => {
    store = openSqliteEventStore(':memory:');
    log = createCommandLog({ store, recipes });
    accept({ kind: 'order', batchId: 'web-7', order: { issue: 7 } });
    accept({
      kind: 'route',
      batchId: 'web-7',
      recipe: 'lined',
      reason: 'label',
      source: 'label',
    });
  });
  afterEach(() => store.close());

  const accept = (command: Parameters<CommandLog['issue']>[0]): void => {
    const decision = log.issue(command, now);
    assert.equal(decision.kind, 'accepted', JSON.stringify(decision));
  };
  const ledger = (key: Parameters<typeof effectKey.encode>[0], result: unknown): void =>
    accept({
      kind: 'record',
      event: eventBuilders['effect.applied']({ key: effectKey.encode(key), result }),
    });
  const start = (stepId: string, repo = 'acme/web') => {
    const attempts = log.state().batches.get('web-7')?.steps.get(stepId)?.attempts;
    const ref = { batchId: 'web-7', stepId, attempt: Math.max(...(attempts?.keys() ?? [])) };
    const worktree = { repo, path: `/w/${stepId}`, branch: stepId, commit: head };
    accept({
      kind: 'record',
      event: eventBuilders['step.started']({ at: '2026-12-19T08:00:00.000Z', ...ref, worktree }),
    });
    return ref;
  };
  const run = (
    stepId: string,
    ending: Ending,
    missing?: MissingCapability[],
    repo?: string,
  ): void => {
    const ref = start(stepId, repo);
    accept({ kind: 'finish', ...ref, ending, ...(missing === undefined ? {} : { missing }) });
  };
  /** The brief posted once the pull request is open and every check on its head finished. */
  const brief = async (): Promise<string> => {
    const ref = start(OPEN);
    const pushed: PushResult = {
      branch: 'foedrum/web-7/acme.web',
      commit: head,
      from: 'start',
    };
    ledger(pushKey('web-7', 1), pushed);
    ledger(pullRequestKey('web-7'), url);
    accept({ kind: 'finish', ...ref, ending: done() });
    accept({
      kind: 'record',
      event: eventBuilders['pull_request.checks_finished']({
        batchId: 'web-7',
        pullRequest: url,
        head,
        checks: [],
      }),
    });
    let posted = '';
    const host: MergeBriefHost = {
      find: async () => undefined,
      create: async (_repo, _number, body) => {
        posted = body;
        return 101;
      },
      title: async () => 'Add a --yaml flag',
      hidden: async () => 'shown',
      hide: async () => 'hidden',
    };
    const effects = mergeBriefEffects({ host, recipes });
    for (const key of effects.due(log.state(), 'web-7')) {
      await effects.target.apply(effectKey.encode(key));
    }
    assert.match(posted, /\*\*Ready to merge\.\*\*/);
    return posted;
  };
  const filedOf = (body: string): string => body.split('**Filed**\n')[1]?.split('\n\n')[0] ?? '';

  it('lists each unmet item and each missing capability under Filed, to be filed once it merges', async () => {
    run('implement', done(), [
      { capability: 'A repository of its own', file: 'src/order.ts', line: 12 },
    ]);
    const unasked: TastingFinding = {
      file: 'src/extra.ts',
      line: 3,
      severity: 'minor',
      why: 'A verbose option nobody asked for',
      introduced: true,
      confidence: 0.7,
    };
    run('acceptance', approved([inPart, unasked]));
    const filed = filedOf(await brief());
    assert.match(filed, /^- .*src\/status\.ts:40/m);
    assert.match(filed, /^- (?=.*A repository of its own)(?=.*src\/order\.ts:12)/m);
    assert.match(filed, /once this merges/);
    assert.doesNotMatch(filed, /src\/extra\.ts/);
  });

  it('the merge brief names the repository a follow-on is filed on', async () => {
    run('implement', done(), [{ capability: 'A store of orders', file: 'src/a.ts', line: 1 }]);
    run(
      'acceptance',
      approved(),
      [{ capability: 'A queue of briefs', file: 'src/b.ts', line: 2 }],
      'acme/lib',
    );
    const filed = filedOf(await brief());
    assert.match(filed, /^- .*A store of orders, filed on acme\/web once this merges$/m);
    assert.match(filed, /^- .*A queue of briefs, filed on acme\/lib once this merges$/m);
  });

  it('leaves an item a fix round closed out of Filed, and lists the one still unmet', async () => {
    run('implement', done());
    run('acceptance', blocked([absent, inPart]));
    run('implement', done([fixed(absent), fixed(inPart)]));
    run('acceptance', approved([inPart]));
    const filed = filedOf(await brief());
    assert.match(filed, /src\/status\.ts:40/);
    assert.doesNotMatch(filed, /src\/flags\.ts/);
  });

  it('lists an unmet item an approval also marks as there before the change under Filed only', async () => {
    run('implement', done());
    run('acceptance', approved([{ ...absent, introduced: false }]));
    const body = await brief();
    assert.equal(filedOf(body).match(/src\/flags\.ts:7/g)?.length, 1);
    assert.doesNotMatch(body, /filed in the Brewery/);
  });

  it('says of no unmet item a fix round leaves as pre-existing that the Brewery gets it', async () => {
    run('implement', done());
    run('acceptance', blocked([absent]));
    run('implement', done([leftAsPreExisting(absent)]));
    run('acceptance', approved([absent]));
    const body = await brief();
    assert.equal(filedOf(body).match(/src\/flags\.ts:7/g)?.length, 1);
    assert.doesNotMatch(body, /filed in the Brewery/);
  });

  it('lists under Filed an item left as pre-existing that the next review does not repeat', async () => {
    run('implement', done());
    run('acceptance', blocked([absent]));
    run('implement', done([leftAsPreExisting(absent)]));
    run('acceptance', approved());
    const body = await brief();
    assert.equal(filedOf(body).match(/src\/flags\.ts:7/g)?.length, 1);
    assert.doesNotMatch(body, /filed in the Brewery/);
  });

  it('leaves a secret out of Filed and shows a mention as text', async () => {
    const key = ['ghp', 'a1B2'.repeat(9)].join('_');
    run('implement', done(), [
      { capability: 'Ping @bob for a store', file: 'src/a.ts', line: 1 },
      { capability: `A store for ${key}`, file: 'src/b.ts', line: 2 },
    ]);
    run('acceptance', approved());
    const filed = filedOf(await brief());
    assert.match(filed, /for a store/);
    assert.match(filed, /looks like a secret/);
    assert.doesNotMatch(filed, /ghp_|@bob/);
  });

  it('has no Filed section when nothing will be filed: regression test', async () => {
    run('implement', done());
    run('acceptance', approved());
    const body = await brief();
    assert.match(body, /\*\*Findings\*\*/);
    assert.doesNotMatch(body, /\*\*Filed\*\*/);
  });
});
