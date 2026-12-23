// Once a batch's pull requests merged, each acceptance item left built in part or missing, and each
// capability a brewer reported missing, becomes a follow-on issue on the target repository (#840).
// The command log is the real one on a store in memory, the code host is in memory, and no process
// starts.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { type CommandLog, createCommandLog } from '../../src/engine/command-log.ts';
import type { Ending } from '../../src/engine/decide.ts';
import {
  type Driver,
  type DriverEffects,
  type DriverNotice,
  openDriver,
} from '../../src/engine/driver.ts';
import { effectKey } from '../../src/engine/effect-key.ts';
import { combineEffects } from '../../src/engine/effects.ts';
import type { EventStore } from '../../src/engine/event-store.ts';
import {
  type FollowOnHost,
  filedFollowOns,
  followOnIssueEffects,
} from '../../src/engine/follow-on-issues.ts';
import type { MissingCapability } from '../../src/engine/handover.ts';
import { orderEffects } from '../../src/engine/issue-claims.ts';
import {
  type PreExistingHost,
  preExistingIssueEffects,
} from '../../src/engine/pre-existing-issues.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import { type StatusComments, statusEffects } from '../../src/engine/status-comment.ts';
import type { TastingFinding } from '../../src/schemas/out-doc.ts';
import { defaultLimits } from '../helpers/brewing.ts';
import { decomposedCommand } from '../helpers/decomposed.ts';
import { eventBuilders } from '../helpers/events.ts';
import type { FakeApiIssue } from '../helpers/fake-github-api.ts';
import { fakeLock } from '../helpers/fake-lock.ts';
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
import { mutantsHost } from '../helpers/mutants-host.ts';

const brewery = 'alice/brewery';
const target = 'acme/web';
const web = 'https://github.com/acme/web/pull/31';
const lib = 'https://github.com/acme/lib/pull/8';
/** The target's pull request, its repository in another case than the worktree names it. */
const cased = 'https://github.com/Acme/Web/pull/31';
const now = new Date('2026-12-19T09:00:00.000Z');
/** When a batch is ordered: before every later command and every pass, which are at `now`. */
const orderedAt = new Date('2026-12-19T07:00:00.000Z');
const recipes = fakeRecipes({
  lined: fakeRecipe({
    steps: ['implement', 'acceptance'],
    routes: { acceptance: { findings: 'implement' } },
    maxRounds: 2,
    pullRequests: [web],
  }),
  pair: fakeRecipe({
    steps: ['implement', 'acceptance', 'audit'],
    routes: { acceptance: { findings: 'implement' }, audit: { findings: 'implement' } },
    maxRounds: 1,
    pullRequests: [web],
  }),
  strict: fakeRecipe({
    steps: ['implement', 'acceptance', 'tidy'],
    routes: { acceptance: { findings: 'implement' } },
    maxRounds: 0,
    pullRequests: [web],
  }),
  // The target's pull request is listed second, so the first one does not name the target.
  both: fakeRecipe({ steps: ['implement', 'acceptance'], pullRequests: [lib, web] }),
  none: fakeRecipe({ steps: ['implement', 'acceptance'], pullRequests: [] }),
  cased: fakeRecipe({ steps: ['implement', 'acceptance'], pullRequests: [cased] }),
});

/** What the acceptance lens reports as built though nothing asked for it: no item is unmet. */
const unasked: TastingFinding = {
  file: 'src/extra.ts',
  line: 3,
  severity: 'minor',
  why: 'A --verbose option nobody asked for',
  introduced: true,
  confidence: 0.7,
};
const capability: MissingCapability = {
  capability: 'A repository of its own for a Brewery order',
  file: 'src/order.ts',
  line: 12,
};

interface Opened {
  repo: string;
  number: number;
  title: string;
  body: string;
  labels: readonly string[];
}

/**
 * The issues of the repositories in memory, numbered from 40; the open that `lost` names lands and
 * then throws, as an answer lost on the way back.
 */
const repositoriesInMemory = (lost = 0) => {
  const issues: Opened[] = [];
  let opens = 0;
  const host: FollowOnHost = {
    findIssue: async (repo, marker) =>
      issues.find((issue) => issue.repo === repo && issue.body.includes(marker))?.number,
    openIssue: async (repo, title, body, labels) => {
      const number = 40 + issues.length;
      issues.push({ repo, number, title, body, labels });
      if (++opens === lost) throw new Error('killed before the answer came');
      return number;
    },
    createLabel: async () => {},
    milestone: async () => undefined,
  };
  return { host, issues };
};

/** The Brewery's issues in memory, numbered from 70, by the titles opened. */
const breweryInMemory = () => {
  const titles: string[] = [];
  const host: PreExistingHost = {
    findIssue: async () => undefined,
    openIssue: async (title) => {
      titles.push(title);
      return { number: 69 + titles.length, id: 6999 + titles.length };
    },
    createLabel: async () => {},
  };
  return { host, titles };
};

/** Status comments kept in memory, and their latest body. */
const commentsInMemory = () => {
  const bodies = new Map<number, string>();
  const comments: StatusComments = {
    find: async (_repo, _issue, marker) => {
      const found = [...bodies].find(([, body]) => body.endsWith(marker));
      return found === undefined ? undefined : { id: found[0], body: found[1] };
    },
    read: async (_repo, id) => bodies.get(id),
    create: async (_repo, _issue, body) => {
      bodies.set(bodies.size + 1, body);
      return bodies.size;
    },
    edit: async (_repo, id, body) => {
      bodies.set(id, body);
      return 'edited';
    },
  };
  return { comments, latest: () => [...bodies.values()].at(-1) ?? '' };
};

describe('followOnIssueEffects (#840)', () => {
  let store: EventStore;
  let log: CommandLog;
  let notices: DriverNotice[];
  const drivers: Driver[] = [];

  beforeEach(() => {
    store = openSqliteEventStore(':memory:');
    log = createCommandLog({ store, recipes });
    notices = [];
  });
  afterEach(() => {
    for (const driver of drivers.splice(0)) driver.close();
    store.close();
  });

  const drive = async (effects: DriverEffects): Promise<Driver> => {
    const driver = await openDriver({
      store,
      runner: { start: () => assert.fail('no attempt starts'), progress: () => undefined },
      recipes,
      clock: () => now,
      lock: () => fakeLock('cellar'),
      takes: () => true,
      stateBranch: { flush: async () => ({ kind: 'unchanged' }) },
      limits: () => defaultLimits,
      effects,
      report: (notice) => notices.push(notice),
    });
    drivers.push(driver);
    return driver;
  };
  const statusOf = (comments: StatusComments) =>
    statusEffects({ brewery, comments, recipes, clock: () => now });
  const open = (host: FollowOnHost, comments?: StatusComments): Promise<Driver> => {
    const followOns = followOnIssueEffects({ host, brewery });
    return drive(
      comments === undefined ? followOns : combineEffects(followOns, statusOf(comments)),
    );
  };

  const accept = (command: Parameters<CommandLog['issue']>[0]): void => {
    const decision = log.issue(
      command,
      'kind' in command && command.kind === 'order' ? orderedAt : now,
    );
    assert.equal(decision.kind, 'accepted', JSON.stringify(decision));
  };
  /** The scheduled attempt of `stepId`, started in a worktree of the target and ended. */
  const run = (
    stepId: string,
    ending: Ending,
    {
      missing,
      batchId = '12-1',
      repo = target,
    }: { missing?: MissingCapability[]; batchId?: string; repo?: string } = {},
  ): void => {
    const attempts = log.state().batches.get(batchId)?.steps.get(stepId)?.attempts;
    const attempt = Math.max(...(attempts?.keys() ?? []));
    assert.equal(attempts?.get(attempt)?.phase, 'scheduled', `${stepId} is scheduled`);
    const ref = { batchId, stepId, attempt };
    const worktree = {
      repo,
      path: `/w/${stepId}`,
      branch: stepId,
      commit: 'c'.repeat(40),
    };
    accept({
      kind: 'record',
      event: eventBuilders['step.started']({ at: '2026-12-19T08:00:00.000Z', ...ref, worktree }),
    });
    accept({ kind: 'finish', ...ref, ending, ...(missing === undefined ? {} : { missing }) });
  };
  const ordered = (recipe: string, batchId = '12-1', issue = 12): void => {
    accept({ kind: 'order', batchId, order: { issue } });
    accept({ kind: 'route', batchId, recipe, reason: 'label', source: 'label' });
  };
  const ended = (state: 'merged' | 'closed', batchId = '12-1', pullRequest = web): void =>
    accept({
      kind: 'record',
      event: eventBuilders['pull_request.ended']({ batchId, pullRequest, state }),
    });
  /** Batch `batchId` on tap after the acceptance Taster approved at once with `findings`. */
  const approvedOnce = (findings: TastingFinding[], batchId = '12-1', issue = 12): void => {
    ordered('lined', batchId, issue);
    run('implement', done(), { batchId });
    run('acceptance', approved(findings), { batchId });
    assert.equal(log.state().batches.get(batchId)?.lane.kind, 'on_tap');
  };
  /** The issues open after one pass over the batches as they stand. */
  const opened = async (): Promise<Opened[]> => {
    const host = repositoriesInMemory();
    const driver = await open(host.host);
    await driver.tick();
    return host.issues;
  };
  const bodies = (issues: readonly Opened[]): string => issues.map(({ body }) => body).join('\n');
  /** Whether the status comment showed the end of batch 12-1, as the store folds it now. */
  const shown = (): boolean | undefined =>
    createCommandLog({ store, recipes }).state().batches.get('12-1')?.endShown;

  it('opens a follow-on on the target repository for an item an approval left built in part, once merged', async () => {
    approvedOnce([inPart]);
    const host = repositoriesInMemory();
    const driver = await open(host.host);
    await driver.tick();
    assert.equal(host.issues.length, 0, 'none while the pull request is open');
    ended('merged');
    await driver.tick();
    await driver.tick();
    assert.equal(host.issues.length, 1);
    const [issue] = host.issues;
    assert.equal(issue?.repo, target);
    const body = issue?.body ?? '';
    assert.match(body, /^## Today$[\s\S]*^## What to build$/m);
    assert.match(body.split('## What to build')[1] ?? '', /share the ordering code with the pr/);
    assert.match(body, /Added the --json flag to status/);
    assert.match(body, /src\/status\.ts:40/);
    assert.match(body, /acme\/web#31|github\.com\/acme\/web\/pull\/31/);
    assert.match(body, /12-1/);
    // A bare #12 would link to issue 12 of the target repository, not to the Brewery's.
    assert.doesNotMatch(body, /(?<![\w/.-])#12\b/);
    assert.deepStrictEqual(
      issue?.labels.filter((label) => !label.startsWith('foedrum:')),
      [],
      'no brew label',
    );
    assert.deepStrictEqual(notices, []);
  });

  it('a follow-on issue opens with the foedrum:follow-on label', async () => {
    approvedOnce([inPart]);
    ended('merged');
    const issues = await opened();
    assert.deepStrictEqual(
      issues.map(({ labels }) => labels),
      [['foedrum:follow-on']],
    );
  });

  it('the follow-on label is made on the target repository before the issue opens', async () => {
    approvedOnce([inPart]);
    ended('merged');
    const { host } = repositoriesInMemory();
    const calls: string[] = [];
    const driver = await open({
      ...host,
      createLabel: async (repo, label) => {
        calls.push(`label ${label} on ${repo}`);
      },
      openIssue: async (...args) => {
        calls.push(`issue on ${args[0]}`);
        return host.openIssue(...args);
      },
    });
    await driver.tick();
    assert.deepStrictEqual(calls, ['label foedrum:follow-on on acme/web', 'issue on acme/web']);
  });

  it('gives the search for a follow-on the time the batch was ordered', async () => {
    approvedOnce([inPart]);
    ended('merged');
    const searched: (string | undefined)[] = [];
    const driver = await open({
      ...repositoriesInMemory().host,
      findIssue: async (_repo, _marker, _signal, orderedAt) => {
        searched.push(orderedAt);
        return undefined;
      },
    });
    await driver.tick();
    assert.deepStrictEqual(searched, [orderedAt.toISOString()]);
  });

  it('opens a follow-on for a capability a brewer reported missing, with its file and line', async () => {
    ordered('lined');
    run('implement', done(), { missing: [capability] });
    run('acceptance', approved());
    ended('merged');
    const issues = await opened();
    assert.equal(issues.length, 1);
    const [issue] = issues;
    assert.equal(issue?.repo, target);
    const body = issue?.body ?? '';
    assert.match(body, /^## Today$[\s\S]*^## What to build$/m);
    assert.match(body.split('## What to build')[1] ?? '', /A repository of its own/);
    assert.match(body, /Added the --json flag to status/);
    assert.match(body, /src\/order\.ts:12/);
    assert.match(body, /acme\/web#31|github\.com\/acme\/web\/pull\/31/);
    assert.match(body, /12-1/);
    assert.deepStrictEqual(
      issue?.labels.filter((label) => !label.startsWith('foedrum:')),
      [],
      'no brew label',
    );
  });

  it('opens none for an acceptance finding that judges no item unmet, beside an item that is', async () => {
    approvedOnce([unasked, absent]);
    ended('merged');
    const issues = await opened();
    assert.equal(issues.length, 1);
    assert.match(bodies(issues), /add a --yaml flag/);
    assert.doesNotMatch(bodies(issues), /--verbose/);
  });

  it('opens none for an item a fix round closed, and one for the item the next round still judges unmet', async () => {
    ordered('lined');
    run('implement', done());
    run('acceptance', blocked([absent, inPart]));
    run('implement', done([fixed(absent), fixed(inPart)], 'Added the --yaml flag'));
    run('acceptance', approved([inPart]));
    ended('merged');
    const issues = await opened();
    assert.equal(issues.length, 1);
    assert.match(bodies(issues), /share the ordering code/);
    assert.doesNotMatch(bodies(issues), /add a --yaml flag/);
  });

  it('opens one follow-on for an item two approving rounds both judge unmet', async () => {
    ordered('pair');
    run('implement', done());
    run('acceptance', approved([inPart]));
    run('audit', blocked([unasked]));
    run('implement', done());
    run('acceptance', approved([inPart]));
    run('audit', approved());
    ended('merged');
    const issues = await opened();
    assert.equal(issues.length, 1);
    assert.match(bodies(issues), /share the ordering code/);
  });

  it('opens a follow-on for an unmet item a person skipped past with no fix round', async () => {
    ordered('strict');
    run('implement', done());
    run('acceptance', blocked([absent]));
    assert.equal(log.state().batches.get('12-1')?.lane.kind, 'stuck');
    accept({ kind: 'skip', batchId: '12-1', by: 'ann', via: 'terminal' });
    run('tidy', done());
    ended('merged');
    const issues = await opened();
    assert.equal(issues.length, 1);
    assert.match(bodies(issues), /add a --yaml flag/);
  });

  it('opens a follow-on for an item still unmet when the fix rounds are used up and a person skips on', async () => {
    ordered('pair');
    run('implement', done());
    run('acceptance', blocked([absent]));
    run('implement', done([fixed(absent)]));
    run('acceptance', blocked([absent]));
    assert.equal(log.state().batches.get('12-1')?.lane.kind, 'stuck');
    accept({ kind: 'skip', batchId: '12-1', by: 'ann', via: 'terminal' });
    run('audit', approved());
    ended('merged');
    const issues = await opened();
    assert.equal(issues.length, 1);
    assert.match(bodies(issues), /add a --yaml flag/);
  });

  /** What both filing paths open, over two passes. */
  const filedByBoth = async () => {
    const onTarget = repositoriesInMemory();
    const inBrewery = breweryInMemory();
    const driver = await drive(
      combineEffects(
        preExistingIssueEffects({ host: inBrewery.host, brewery }),
        followOnIssueEffects({ host: onTarget.host, brewery }),
      ),
    );
    await driver.tick();
    await driver.tick();
    return { onTarget: onTarget.issues, inBrewery: inBrewery.titles };
  };

  it('files an unmet item an approval also marks as there before the change once, on the target', async () => {
    approvedOnce([{ ...absent, introduced: false }]);
    ended('merged');
    const { onTarget, inBrewery } = await filedByBoth();
    assert.deepStrictEqual(
      onTarget.map(({ repo }) => repo),
      [target],
    );
    assert.match(bodies(onTarget), /add a --yaml flag/);
    assert.deepStrictEqual(inBrewery, []);
  });

  it('files an unmet item a fix round leaves as pre-existing once, on the target', async () => {
    ordered('lined');
    run('implement', done());
    run('acceptance', blocked([absent]));
    run('implement', done([leftAsPreExisting(absent)]));
    run('acceptance', approved([absent]));
    ended('merged');
    const { onTarget, inBrewery } = await filedByBoth();
    assert.deepStrictEqual(
      onTarget.map(({ repo }) => repo),
      [target],
    );
    assert.match(bodies(onTarget), /add a --yaml flag/);
    assert.deepStrictEqual(inBrewery, []);
  });

  it('files an item left as pre-existing that the next review does not repeat, on the target', async () => {
    ordered('lined');
    run('implement', done());
    run('acceptance', blocked([absent]));
    run('implement', done([leftAsPreExisting(absent)]));
    run('acceptance', approved());
    ended('merged');
    const { onTarget, inBrewery } = await filedByBoth();
    assert.deepStrictEqual(
      onTarget.map(({ repo }) => repo),
      [target],
    );
    assert.match(bodies(onTarget), /add a --yaml flag/);
    assert.deepStrictEqual(inBrewery, []);
  });

  it('opens one follow-on each for two unmet items at the same place', async () => {
    const whole = { severity: 'major', introduced: true, confidence: 0.9, unmet: 'missing' };
    approvedOnce([
      { ...whole, why: 'No decision record' } as TastingFinding,
      { ...whole, why: 'No design page' } as TastingFinding,
    ]);
    ended('merged');
    const host = repositoriesInMemory();
    const driver = await open(host.host);
    await driver.tick();
    await driver.tick();
    assert.equal(host.issues.length, 2);
    assert.match(bodies(host.issues), /No decision record/);
    assert.match(bodies(host.issues), /No design page/);
  });

  it('opens both follow-ons when one attempt leaves an item unmet and reports a capability', async () => {
    ordered('lined');
    run('implement', done());
    run('acceptance', approved([inPart]), { missing: [capability] });
    ended('merged');
    const issues = await opened();
    assert.equal(issues.length, 2);
    assert.match(bodies(issues), /share the ordering code/);
    assert.match(bodies(issues), /A repository of its own/);
  });

  it("quotes a step's latest summary as what the batch built, not an earlier one", async () => {
    ordered('lined');
    run('implement', done([], 'Built the first cut'));
    run('acceptance', blocked([absent]));
    run('implement', done([fixed(absent)], 'Reworked the flags'));
    run('acceptance', approved([inPart]));
    ended('merged');
    const [issue] = await opened();
    assert.match(issue?.body ?? '', /^- `implement`: Reworked the flags$/m);
    assert.doesNotMatch(issue?.body ?? '', /Built the first cut/);
  });

  it("lists no Taster's review summary as work the batch built", async () => {
    approvedOnce([inPart]);
    ended('merged');
    const [issue] = await opened();
    assert.match(issue?.body ?? '', /^- `implement`: Added the --json flag to status$/m);
    assert.doesNotMatch(issue?.body ?? '', /Tasted|^- `acceptance`:/m);
  });

  it('names a pull request whose URL differs in case from the repository of the work', async () => {
    ordered('cased');
    run('implement', done());
    run('acceptance', approved([inPart]));
    ended('merged', '12-1', cased);
    const [issue] = await opened();
    assert.equal(issue?.repo, target);
    assert.match(issue?.body ?? '', /which merged as Acme\/Web#31\./);
  });

  it('says an unmet item was judged and a missing capability was reported', async () => {
    ordered('lined');
    run('implement', done(), { missing: [capability] });
    run('acceptance', approved([inPart]));
    ended('merged');
    const issues = await opened();
    assert.equal(issues.length, 2);
    assert.match(bodies(issues), /built in part, as `acceptance` judged it in its attempt 1\./);
    assert.match(
      bodies(issues),
      /missing capability, as `implement` reported it in its attempt 1\./,
    );
  });

  it("files two Taster steps' unmet items at the same attempt and position under a key each, holding its step", async () => {
    ordered('pair');
    run('implement', done());
    run('acceptance', approved([{ ...inPart, lens: 'diff/acceptance' }]));
    run('audit', approved([{ ...absent, lens: 'diff/scope' }]));
    ended('merged');
    const issues = await opened();
    assert.equal(issues.length, 2);
    assert.match(bodies(issues), /share the ordering code/);
    assert.match(bodies(issues), /add a --yaml flag/);
    const filed = filedFollowOns(createCommandLog({ store, recipes }).state(), '12-1');
    const [first = '', second = ''] = filed.map(({ key }) => key.effect);
    assert.notEqual(first, second);
    assert.match(first, /\.acceptance\./);
    assert.match(second, /\.audit\./);
  });

  it('opens at most ten follow-ons for the unmet items of one step', async () => {
    approvedOnce(Array.from({ length: 12 }, (_, at) => ({ ...inPart, line: at + 1 })));
    ended('merged');
    const host = repositoriesInMemory();
    const driver = await open(host.host);
    await driver.tick();
    await driver.tick();
    assert.equal(host.issues.length, 10);
  });

  it('opens the follow-ons of ten unmet items of one step in the order the review raised them', async () => {
    const lines = Array.from({ length: 10 }, (_, at) => at + 1);
    approvedOnce(lines.map((line) => ({ ...inPart, line })));
    ended('merged');
    const issues = await opened();
    assert.deepStrictEqual(
      issues.map(({ body }) => Number(/src\/status\.ts:(\d+)/.exec(body)?.[1])),
      lines,
    );
  });

  it('does not file an item a middle round raised and a later round closed', async () => {
    ordered('lined');
    run('implement', done());
    run('acceptance', blocked([absent]));
    run('implement', done([leftAsPreExisting(absent)]));
    run('acceptance', blocked([absent]));
    run('implement', done([fixed(absent)]));
    run('acceptance', approved([inPart]));
    ended('merged');
    const issues = await opened();
    assert.equal(issues.length, 1);
    assert.match(bodies(issues), /share the ordering code/);
    assert.doesNotMatch(bodies(issues), /add a --yaml flag/);
  });

  it('matches a long placeless reason with line breaks between a blocked round and an approval', async () => {
    const { file: _, line: _line, ...rest } = absent;
    // Longer than the part two rounds are matched by, with breaks that each flatten to one space.
    const why = `The item "a design page"\n\nis not built ${'and so on\n\n'.repeat(40)}`;
    const carried: TastingFinding = { ...rest, why };
    ordered('lined');
    run('implement', done());
    run('acceptance', blocked([carried]));
    run('implement', done([leftAsPreExisting(carried)]));
    run('acceptance', approved([carried]));
    ended('merged');
    const issues = await opened();
    assert.equal(issues.length, 1);
    assert.match(bodies(issues), /a design page/);
  });

  it("files a follow-on for a repository named in another case than the target's", async () => {
    ordered('lined');
    run('implement', done(), { repo: 'Acme/Web' });
    run('acceptance', approved([inPart]));
    ended('merged');
    const [issue, ...more] = await opened();
    assert.equal(more.length, 0);
    assert.match(issue?.body ?? '', /^- `implement`: Added the --json flag to status$/m);
  });

  it("lists the work built when the item's attempt names its repository with capitals", async () => {
    ordered('lined');
    run('implement', done());
    run('acceptance', approved([inPart]), { repo: 'Acme/Web' });
    ended('merged');
    const [issue] = await opened();
    assert.match(issue?.body ?? '', /^- `implement`: Added the --json flag to status$/m);
  });

  it('opens one follow-on for a capability several attempts and steps report, and one for another', async () => {
    const other = { ...capability, capability: 'A group of Tasters with a findings route' };
    ordered('lined');
    run('implement', done(), { missing: [capability, other] });
    run('acceptance', blocked([absent]), { missing: [capability] });
    run('implement', done([fixed(absent)]), { missing: [capability] });
    run('acceptance', approved());
    ended('merged');
    const issues = await opened();
    assert.equal(issues.length, 2);
    assert.match(bodies(issues), /A repository of its own/);
    assert.match(bodies(issues), /A group of Tasters with a findings route/);
  });

  it('two attempts of one step that report different capabilities file two follow-ons', async () => {
    const other = { ...capability, capability: 'A group of Tasters with a findings route' };
    ordered('lined');
    run('implement', done(), { missing: [capability] });
    run('acceptance', blocked([absent]));
    run('implement', done([fixed(absent)]), { missing: [other] });
    run('acceptance', approved());
    ended('merged');
    const issues = await opened();
    assert.equal(issues.length, 2);
    assert.match(bodies(issues), /A repository of its own/);
    assert.match(bodies(issues), /A group of Tasters with a findings route/);
  });

  it('a step summary longer than 500 characters is cut at 500 in the issue body', async () => {
    const summary = 'Added one more part of the report and '.repeat(40).trim();
    ordered('lined');
    run('implement', done([], summary));
    run('acceptance', approved([inPart]));
    ended('merged');
    const [issue] = await opened();
    const line = /^- `implement`: (.*)$/m.exec(issue?.body ?? '')?.[1];
    assert.equal(line, `${summary.slice(0, 499)}…`);
  });

  it('opens a follow-on for a capability reported by an attempt that failed and was retried', async () => {
    ordered('lined');
    run(
      'implement',
      { kind: 'failed', retryable: true, reason: 'tests fail' },
      { missing: [capability] },
    );
    run('implement', done());
    run('acceptance', approved());
    ended('merged');
    const issues = await opened();
    assert.equal(issues.length, 1);
    assert.match(bodies(issues), /A repository of its own/);
  });

  it('opens none for a batch whose pull request closed without merging, beside a merged one', async () => {
    approvedOnce([absent]);
    approvedOnce([inPart], '13-1', 13);
    ended('closed');
    ended('merged', '13-1');
    const issues = await opened();
    assert.equal(issues.length, 1);
    assert.match(bodies(issues), /share the ordering code/);
  });

  it('waits for every pull request of the batch before it opens a follow-on', async () => {
    ordered('both');
    run('implement', done());
    run('acceptance', approved([absent]));
    ended('merged');
    const host = repositoriesInMemory();
    const driver = await open(host.host);
    await driver.tick();
    assert.equal(host.issues.length, 0, 'one pull request is still open');
    ended('merged', '12-1', lib);
    await driver.tick();
    assert.deepStrictEqual(
      host.issues.map(({ repo }) => repo),
      [target],
    );
  });

  it('opens none for a batch on tap with no pull request, beside a merged one', async () => {
    ordered('none', '13-1', 13);
    run('implement', done(), { batchId: '13-1' });
    run('acceptance', approved([absent]), { batchId: '13-1' });
    approvedOnce([inPart]);
    ended('merged');
    const issues = await opened();
    assert.equal(issues.length, 1);
    assert.match(bodies(issues), /share the ordering code/);
  });

  it('opens none for a batch whose status comment showed its end before this record', async () => {
    approvedOnce([absent]);
    ended('merged');
    const { comments, latest } = commentsInMemory();
    const status = await drive(statusOf(comments));
    await status.tick();
    assert.equal(shown(), true, 'the end is shown');
    assert.match(latest(), /batch `12-1`/);
    // Its lease is let go, so the next driver reads the batch.
    for (const driver of drivers.splice(0)) driver.close();
    const host = repositoriesInMemory();
    const driver = await open(host.host);
    await driver.tick();
    assert.equal(host.issues.length, 0);
    assert.deepStrictEqual(notices, []);
  });

  it('finds a follow-on whose answer was lost and opens it no second time', async () => {
    approvedOnce([absent]);
    ended('merged');
    const host = repositoriesInMemory(1);
    const driver = await open(host.host);
    await driver.tick();
    await driver.tick();
    await driver.tick();
    assert.equal(host.issues.length, 1);
    assert.equal(notices.length, 1, 'only the lost answer failed');
  });

  it("leaves a secret out of a follow-on and shows a model's mentions and markup as text", async () => {
    const key = ['ghp', 'a1B2'.repeat(9)].join('_');
    ordered('lined');
    run('implement', done([], `Ping @carol: the key ${key} is set`), {
      missing: [
        { capability: 'Ping @bob about <b>that</b>', file: 'src/a.ts', line: 1 },
        { capability: `A store for ${key}`, file: `src/${key}.ts`, line: 2 },
      ],
    });
    run(
      'acceptance',
      approved([
        { ...absent, why: 'Ping @alice about <b>this</b>' },
        { ...inPart, why: `The key ${key} is unused` },
      ]),
    );
    ended('merged');
    const issues = await opened();
    assert.equal(issues.length, 4);
    const text = issues.map(({ title, body }) => `${title}\n${body}`).join('\n');
    assert.doesNotMatch(text, /ghp_/);
    assert.match(text, /looks like a secret/);
    assert.doesNotMatch(bodies(issues), /@(alice|bob|carol)|<b>/);
    assert.match(bodies(issues), /Ping &#64;alice about &lt;b&gt;this/);
    assert.match(bodies(issues), /Ping &#64;bob about &lt;b&gt;that/);
  });

  it('says in its title that a capability is missing, and titles an unmet item by its reason', async () => {
    ordered('lined');
    run('implement', done(), { missing: [capability] });
    run('acceptance', approved([inPart]));
    ended('merged');
    const titles = (await opened()).map(({ title }) => title);
    assert.equal(titles.length, 2);
    assert.ok(
      titles.includes('Follow-on: missing A repository of its own for a Brewery order'),
      titles.join('\n'),
    );
    assert.ok(
      titles.some((title) => title.startsWith('Follow-on: The item ')),
      titles.join('\n'),
    );
  });

  it("keeps a follow-on's title on one line within GitHub's 256 characters", async () => {
    ordered('lined');
    run('implement', done(), {
      missing: [{ capability: 'one-two '.repeat(37).trim(), file: 'src/a.ts', line: 1 }],
    });
    run('acceptance', approved([{ ...absent, why: `First line\n${'one-two '.repeat(60)}` }]));
    ended('merged');
    const issues = await opened();
    assert.equal(issues.length, 2);
    for (const { title } of issues) {
      assert.ok(title.length > 0 && title.length <= 256, `${title.length} characters`);
      assert.doesNotMatch(title, /[\r\n]/);
    }
  });

  it('lists the follow-ons under Filed beside the Brewery issues, naming their repository', async () => {
    const old: TastingFinding = {
      file: 'src/old.ts',
      line: 9,
      severity: 'minor',
      why: 'The retry loop sleeps without a jitter',
      introduced: false,
      confidence: 0.5,
    };
    ordered('lined');
    run('implement', done(), { missing: [capability] });
    run('acceptance', approved([old, inPart]));
    ended('merged');
    const host = repositoriesInMemory();
    const { comments, latest } = commentsInMemory();
    const driver = await drive(
      combineEffects(
        preExistingIssueEffects({ host: breweryInMemory().host, brewery }),
        followOnIssueEffects({ host: host.host, brewery }),
        statusOf(comments),
      ),
    );
    await driver.tick();
    await driver.tick();
    const text = latest();
    assert.equal(text.match(/\*\*Filed\*\*/g)?.length, 1);
    const filed = text.split('**Filed**\n')[1]?.split('\n\n')[0] ?? '';
    assert.match(filed, /^- #70: .*src\/old\.ts:9/m);
    assert.match(filed, /^- .*acme\/web#4[01]\b.*src\/status\.ts:40/m);
    assert.match(filed, /^- .*acme\/web#4[01]\b.*src\/order\.ts:12/m);
    assert.equal(filed.split('\n').length, 3);
    assert.equal(shown(), true);
  });

  /** The lines under Filed once the follow-on of one approved unmet item said `why` is opened. */
  const filedUnder = async (why: string): Promise<string[]> => {
    approvedOnce([{ ...absent, why }]);
    ended('merged');
    const { comments, latest } = commentsInMemory();
    const driver = await open(repositoriesInMemory().host, comments);
    await driver.tick();
    await driver.tick();
    return latest().split('**Filed**\n')[1]?.split('\n\n')[0]?.split('\n') ?? [];
  };

  it("shows a follow-on's long text of several lines under Filed on one line, escaped and cut", async () => {
    const tail = 'and so on '.repeat(30);
    const lines = await filedUnder(
      `The item "**a** <b>flag</b>" is not built,\nas @alice said:\n${tail}`,
    );
    const shownHead =
      'not built (src/flags.ts:7): The item "\\*\\*a\\*\\* &lt;b&gt;flag&lt;/b&gt;" is not built, as &#64;alice said: ';
    // 200 characters, the last of them the mark of the cut.
    assert.deepStrictEqual(lines, [`- acme/web#40: ${`${shownHead}${tail}`.slice(0, 199)}…`]);
  });

  it("leaves a secret out of a follow-on's line under Filed", async () => {
    const key = ['ghp', 'a1B2'.repeat(9)].join('_');
    const lines = await filedUnder(`The key ${key} is unused`);
    assert.equal(lines.length, 1);
    assert.match(lines[0] ?? '', /^- acme\/web#40: .*looks like a secret/);
    assert.doesNotMatch(lines[0] ?? '', /ghp/);
  });

  it('keeps the status comment open until the follow-on it lists is opened', async () => {
    approvedOnce([absent]);
    ended('merged');
    const host = repositoriesInMemory();
    let down = true;
    const failing: FollowOnHost = {
      ...host.host,
      openIssue: async (...args) => {
        if (down) throw new Error('GitHub is down');
        return host.host.openIssue(...args);
      },
    };
    const { comments, latest } = commentsInMemory();
    const driver = await open(failing, comments);
    await driver.tick();
    assert.equal(host.issues.length, 0);
    assert.notEqual(shown(), true, 'the end is not shown without the link');
    down = false;
    await driver.tick();
    assert.equal(host.issues.length, 1);
    assert.match(latest(), /\*\*Filed\*\*\n- .*acme\/web#40\b/);
    assert.equal(shown(), true);
  });

  const m1 = { number: 2, title: 'M1' };
  /** Issue 12 of the target, which a claimed order came from. */
  const targetIssue = (more: Partial<FakeApiIssue> = {}): FakeApiIssue => ({
    number: 12,
    labels: [],
    author: 'bob',
    title: 'An order',
    body: 'The order.',
    ...more,
  });
  /** A batch that claimed issue 12 of `repo`, routed. */
  const claimed = (repo = target): void => {
    accept({ kind: 'order', batchId: '12-1', order: { issue: 12, repo } });
    accept({
      kind: 'route',
      batchId: '12-1',
      recipe: 'lined',
      reason: 'label',
      source: 'label',
    });
  };
  /** The claimed batch on tap with an item built in part, and merged. */
  const claimedAndMerged = (repo = target): void => {
    claimed(repo);
    run('implement', done());
    run('acceptance', approved([inPart]));
    ended('merged');
  };
  /**
   * One pass over the Brewery's marks on a fake GitHub API whose target holds `issues`, and the
   * follow-ons then open in a repository.
   */
  const filedOnGitHub = async (issues: FakeApiIssue[]) => {
    const github = mutantsHost({ issues });
    const driver = await open(github.host);
    await driver.tick();
    const followOns = (repo = target): FakeApiIssue[] =>
      (github.api.issues[repo] ?? []).filter(({ labels }) => labels.includes('foedrum:follow-on'));
    return { ...github, followOns };
  };
  const milestonesOf = (issues: readonly FakeApiIssue[]) =>
    issues.map(({ milestone }) => milestone);

  it('opens a follow-on issue with the milestone of the issue its order came from', async () => {
    claimedAndMerged();
    const { followOns } = await filedOnGitHub([targetIssue({ milestone: m1 })]);
    assert.deepStrictEqual(milestonesOf(followOns()), [m1]);
    assert.deepStrictEqual(notices, []);
  });

  it("opens an issue without a milestone when the order's issue has none", async () => {
    claimedAndMerged();
    const other = targetIssue({ number: 3, milestone: m1 });
    const { api, followOns } = await filedOnGitHub([targetIssue(), other]);
    assert.ok(api.requests.includes(`GET /repos/${target}/issues/12`), api.requests.join('\n'));
    assert.deepStrictEqual(milestonesOf(followOns()), [undefined]);
  });

  it("takes the milestone of the order's issue when the order names its repository in another case", async () => {
    claimedAndMerged('Acme/Web');
    const { followOns } = await filedOnGitHub([targetIssue({ milestone: m1 })]);
    assert.deepStrictEqual(milestonesOf(followOns()), [m1]);
  });

  it("gives a sub-order's follow-on the milestone of the target issue its order was split from", async () => {
    accept({ kind: 'order', batchId: 'web-12', order: { issue: 12, repo: target } });
    accept({
      kind: 'record',
      event: eventBuilders['effect.applied']({
        key: effectKey.encode({ batchId: 'web-12', effect: orderEffects.open }),
        result: 70,
      }),
    });
    accept(decomposedCommand('web-12', [71], target));
    approvedOnce([inPart], '71-1', 71);
    ended('merged', '71-1');
    const { followOns } = await filedOnGitHub([targetIssue({ milestone: m1 })]);
    assert.deepStrictEqual(milestonesOf(followOns()), [m1]);
  });

  it("gives a follow-on in another repository no milestone of the order's issue", async () => {
    claimed();
    run('implement', done());
    run('acceptance', approved(), { repo: 'acme/lib', missing: [capability] });
    ended('merged');
    const { followOns } = await filedOnGitHub([targetIssue({ milestone: m1 })]);
    assert.deepStrictEqual(milestonesOf(followOns('acme/lib')), [undefined]);
  });

  it("takes no milestone from the target's issue for a batch of a Brewery issue", async () => {
    approvedOnce([inPart]);
    ended('merged');
    const { followOns } = await filedOnGitHub([targetIssue({ milestone: m1 })]);
    assert.deepStrictEqual(milestonesOf(followOns()), [undefined]);
  });

  it("opens no follow-on while the order's issue cannot be read", async () => {
    claimedAndMerged();
    const host = repositoriesInMemory();
    const driver = await open({
      ...host.host,
      milestone: async () => {
        throw new Error('GitHub answered 502');
      },
    });
    await driver.tick();
    assert.deepStrictEqual(host.issues, []);
    assert.deepStrictEqual(
      notices.map(({ kind }) => kind),
      ['effect_failed'],
    );
  });

  it("reads the milestone of the order's issue under the signal of the follow-on's effect", async () => {
    claimedAndMerged();
    const asked: Parameters<FollowOnHost['milestone']>[] = [];
    const effects = followOnIssueEffects({
      brewery,
      host: {
        ...repositoriesInMemory().host,
        milestone: async (...args) => {
          asked.push(args);
          return undefined;
        },
      },
    });
    const [key] = effects.due(log.state(), '12-1');
    assert.ok(key !== undefined, 'no follow-on is due');
    const { signal } = new AbortController();
    await effects.target.apply(effectKey.encode(key), signal);
    assert.deepStrictEqual(
      asked.map(([repo, issue]) => [repo, issue]),
      [[target, 12]],
    );
    assert.equal(asked[0]?.[2], signal);
  });
});

describe('the milestone of an issue opened on a target in the design pages (#2133)', () => {
  const page = (name: string): string =>
    readFileSync(new URL(`../../docs/design/recipes/${name}`, import.meta.url), 'utf8');

  it("says a follow-on takes the milestone of its order's target issue, and when it takes none", () => {
    const rule = page('follow-on-issues.md')
      .split('\n')
      .find((line) => line.startsWith('It takes the milestone of '));
    assert.match(
      rule ?? '',
      /^It takes the milestone of the target issue the batch's order came from,/,
    );
    assert.match(rule ?? '', /, a sub-order's from the issue its order was split from,/);
    assert.match(
      rule ?? '',
      /, and none when that issue has none, was deleted or is in another repository, or the order came from no target issue\b/,
    );
  });

  it('says a new mutants issue takes a milestone as a follow-on does, and an open one keeps its own', () => {
    assert.match(
      page('tasting.md'),
      /^A new one takes a milestone as a \[follow-on issue\]\(follow-on-issues\.md#the-issue\) does, and an open one keeps its own\b/m,
    );
  });
});

describe('the acceptance lens (#840)', () => {
  it('asks for `unmet` on each finding of an item built in part or missing', () => {
    const lens = readFileSync(
      new URL('../../defaults/lenses/diff/acceptance.md', import.meta.url),
      'utf8',
    );
    assert.match(lens, /`"?unmet"?`/);
    assert.match(lens, /"part"/);
    assert.match(lens, /"missing"/);
  });
});
