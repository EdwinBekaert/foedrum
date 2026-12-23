// The edges of unmet items and missing capabilities in the leftovers issue (#840): which repository
// each is listed in, which of several rounds' items stand, the caps, and what a later prompt reads.
// The command log is the real one on a store in memory, the code host is the Brewery's marks on a
// fake GitHub API, and no process starts.

import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { type CommandLog, createCommandLog } from '../../src/engine/command-log.ts';
import type { Ending } from '../../src/engine/decide.ts';
import { effectKey } from '../../src/engine/effect-key.ts';
import type { EventStore } from '../../src/engine/event-store.ts';
import { type MissingCapability, withoutHandover } from '../../src/engine/handover.ts';
import { type MutantsCapHost, mutantsCapEffects } from '../../src/engine/mutants-cap.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import type { Disposition, TastingFinding } from '../../src/schemas/out-doc.ts';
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
import { itemsOf } from '../helpers/leftovers.ts';
import { mutantsHost } from '../helpers/mutants-host.ts';

const web = 'https://github.com/acme/web/pull/31';
const secondWeb = 'https://github.com/acme/web/pull/32';
const now = new Date('2026-12-19T09:00:00.000Z');
const lined = (pullRequests: string[]) =>
  fakeRecipe({
    steps: ['implement', 'acceptance'],
    routes: { acceptance: { findings: 'implement' } },
    maxRounds: 1,
    pullRequests,
  });
const recipes = fakeRecipes({ lined: lined([web]), paired: lined([web, secondWeb]) });

const capability = (name: string): MissingCapability => ({
  capability: name,
  file: 'src/order.ts',
  line: 12,
});

/** The fix round's answer that `finding` is no defect. */
const dismissed = ({ file, line }: TastingFinding): Disposition => ({
  ...(file === undefined ? {} : { file }),
  ...(line === undefined ? {} : { line }),
  disposition: 'dismissed',
  why: 'A record says so',
});

describe('the edges of unmet items and missing capabilities in the leftovers issue (#840)', () => {
  let store: EventStore;
  let log: CommandLog;

  beforeEach(() => {
    store = openSqliteEventStore(':memory:');
    log = createCommandLog({ store, recipes });
    order({ issue: 12 });
  });
  afterEach(() => store.close());

  const accept = (command: Parameters<CommandLog['issue']>[0]): void => {
    const decision = log.issue(command, now);
    assert.equal(decision.kind, 'accepted', JSON.stringify(decision));
  };
  const order = (
    ordered: { issue: number; repo?: string },
    batchId = '12-1',
    recipe = 'lined',
  ): void => {
    accept({ kind: 'order', batchId, order: ordered });
    accept({ kind: 'route', batchId, recipe, reason: 'label', source: 'label' });
  };
  /** The scheduled attempt of `stepId`, started in a worktree of `repo` (none for '') and ended. */
  const run = (
    stepId: string,
    ending: Ending,
    {
      repo = 'acme/web',
      missing,
      batchId = '12-1',
    }: { repo?: string; missing?: MissingCapability[]; batchId?: string } = {},
  ): void => {
    const attempts = log.state().batches.get(batchId)?.steps.get(stepId)?.attempts;
    const ref = { batchId, stepId, attempt: Math.max(...(attempts?.keys() ?? [])) };
    const worktree = { repo, path: `/w/${stepId}`, branch: stepId, commit: 'c'.repeat(40) };
    accept({
      kind: 'record',
      event: eventBuilders['step.started']({
        at: '2026-12-19T08:00:00.000Z',
        ...ref,
        ...(repo === '' ? {} : { worktree }),
      }),
    });
    accept({ kind: 'finish', ...ref, ending, ...(missing === undefined ? {} : { missing }) });
  };
  const merge = (batchId = '12-1', pullRequest = web): void =>
    accept({
      kind: 'record',
      event: eventBuilders['pull_request.ended']({ batchId, pullRequest, state: 'merged' }),
    });
  const leftoversOn = (host: MutantsCapHost) =>
    mutantsCapEffects({ host, recipes, subOrderLines: 1500 });
  /** The issues open after the effects of `batchId` are applied one by one. */
  const opened = async (
    batchId = '12-1',
    github = mutantsHost(),
    host: MutantsCapHost = github.host,
  ): Promise<{ repo: string; body: string }[]> => {
    const effects = leftoversOn(host);
    for (const key of effects.due(log.state(), batchId)) {
      await effects.target.apply(effectKey.encode(key));
    }
    return Object.entries(github.api.issues).flatMap(([repo, issues]) =>
      issues.map(({ body = '' }) => ({ repo, body })),
    );
  };
  /** The body of the one issue open after the effects of `batchId`. */
  const filedBody = async (batchId = '12-1'): Promise<string> => {
    const [issue, ...more] = await opened(batchId);
    assert.ok(issue !== undefined && more.length === 0, 'one leftovers issue');
    return issue.body;
  };
  const filedItems = async (): Promise<string[]> => itemsOf(await filedBody());

  it('lists a capability in the issue of each repository it is missing in, naming only that repository', async () => {
    const same = [capability('A store of orders')];
    run('implement', done([], 'Built the web half'), { missing: same });
    run(
      'acceptance',
      { kind: 'failed', retryable: true, reason: 'it failed' },
      { repo: 'acme/lib', missing: same },
    );
    run('acceptance', approved());
    merge();
    const issues = await opened();
    assert.deepEqual(
      issues.map(({ repo }) => repo),
      ['acme/web', 'acme/lib'],
    );
    const [inWeb = '', inLib = ''] = issues.map(({ body }) => body);
    assert.match(inWeb, /acme\/web#31\b/);
    assert.match(inWeb, /A store of orders/);
    assert.match(inLib, /A store of orders/);
    assert.doesNotMatch(inLib, /acme\/web/);
  });

  it('lists nothing of what an attempt without a worktree said', async () => {
    run('implement', done());
    run('acceptance', approved([absent]), { repo: '', missing: [capability('A store')] });
    merge();
    assert.deepEqual(await opened(), []);
  });

  it('keeps an item left as pre-existing unless a later round raised it again', async () => {
    const placeless = (why: string): TastingFinding => {
      const { file: _, line: _line, ...rest } = absent;
      return { ...rest, why };
    };
    // Longer than a blocked round records, so the two rounds hold it at different lengths.
    const long = `The item "a long one" is not built ${'and so on '.repeat(150)}`;
    const carried = placeless('The item "a design page" is not built');
    const raised = [inPart, carried, placeless(long)];
    run('implement', done());
    run('acceptance', blocked(raised));
    run('implement', done(raised.map(leftAsPreExisting)));
    run(
      'acceptance',
      approved([
        { ...inPart, why: 'The same item, in other words' },
        placeless(long),
        placeless('The item "a decision record" is not built'),
      ]),
    );
    merge();
    const items = await filedItems();
    const text = items.join('\n');
    assert.equal(items.length, 4, text);
    assert.match(text, /in other words/);
    assert.doesNotMatch(text, /share the ordering code/);
    assert.match(text, /a design page/);
    assert.match(text, /a decision record/);
    assert.equal(text.match(/a long one/g)?.length, 1);
  });

  it("keeps two lenses' unmet items at the same file and line as two items", async () => {
    const byAcceptance = { ...inPart, lens: 'diff/acceptance' };
    const byScope = {
      ...inPart,
      lens: 'diff/scope',
      why: 'The item "keep to the order" is built in part',
    };
    const raised = [byAcceptance, byScope];
    run('implement', done());
    run('acceptance', blocked(raised));
    run('implement', done(raised.map(leftAsPreExisting)));
    run('acceptance', approved([byScope]));
    merge();
    const items = await filedItems();
    assert.equal(items.length, 2);
    assert.match(items.join('\n'), /share the ordering code/);
    assert.match(items.join('\n'), /keep to the order/);
  });

  it('lists none for an item the last review raised and the fix round dismissed', async () => {
    run('implement', done());
    run('acceptance', blocked([absent, inPart]));
    run('implement', done([dismissed(absent)]));
    run('acceptance', { kind: 'failed', retryable: false, reason: 'the run broke' });
    accept({ kind: 'skip', batchId: '12-1', by: 'ann', via: 'terminal' });
    merge();
    const items = await filedItems();
    assert.equal(items.length, 1);
    assert.match(items[0] ?? '', /share the ordering code/);
  });

  it('lists none for an item the last review raised and the fix round marked fixed', async () => {
    run('implement', done());
    run('acceptance', blocked([absent, inPart]));
    run('implement', done([fixed(absent)]));
    run('acceptance', { kind: 'failed', retryable: false, reason: 'the run broke' });
    accept({ kind: 'skip', batchId: '12-1', by: 'ann', via: 'terminal' });
    merge();
    const items = await filedItems();
    assert.equal(items.length, 1);
    assert.match(items[0] ?? '', /share the ordering code/);
  });

  it('matches a placeless item whose reason has several lines between a blocked round and an approval', async () => {
    const { file: _, line: _line, ...rest } = absent;
    const carried = { ...rest, why: 'The item "a design page"\nis not built' };
    run('implement', done());
    run('acceptance', blocked([carried]));
    run('implement', done([leftAsPreExisting(carried)]));
    run('acceptance', approved([carried]));
    merge();
    const items = await filedItems();
    assert.equal(items.length, 1);
    assert.match(items[0] ?? '', /a design page/);
  });

  it('lists a capability reported under two spellings of its repository once', async () => {
    const same = [capability('A store of orders')];
    run('implement', done(), { missing: same });
    run('acceptance', approved(), { repo: 'Acme/Web', missing: same });
    merge();
    assert.equal((await filedItems()).length, 1);
  });

  it('lists at most ten of the capabilities of one batch', async () => {
    const three = (from: number) => [0, 1, 2].map((at) => capability(`Capability ${from + at}`));
    run('implement', done(), { missing: three(1) });
    run('acceptance', blocked([]), { missing: three(4) });
    run('implement', done(), { missing: three(7) });
    run('acceptance', approved(), { missing: three(10) });
    merge();
    assert.equal((await filedItems()).length, 10);
  });

  it('the leftovers issue opens only after its label is made, and opens none when making it fails', async () => {
    run('implement', done());
    run('acceptance', approved([absent]));
    merge();
    const github = mutantsHost();
    const withLabel = (createLabel: () => Promise<void>) =>
      opened('12-1', github, { ...github.host, createLabel });
    await assert.rejects(
      withLabel(async () => {
        throw new Error('may not make a label');
      }),
      /may not make a label/,
    );
    assert.deepEqual(github.issues(), []);
    let openWhenLabelMade: number | undefined;
    await withLabel(async () => {
      await setImmediate();
      openWhenLabelMade = github.issues().length;
    });
    assert.equal(openWhenLabelMade, 0);
    assert.equal(github.issues().length, 1);
  });

  it('names every merged pull request of the repository', async () => {
    order({ issue: 13 }, '13-1', 'paired');
    run('implement', done(), { batchId: '13-1' });
    run('acceptance', approved([absent]), { batchId: '13-1' });
    merge('13-1');
    merge('13-1', secondWeb);
    const body = await filedBody('13-1');
    assert.match(body, /acme\/web#31\b/);
    assert.match(body, /acme\/web#32\b/);
  });

  it('names the batch and its pull request for a claimed batch, and no Brewery issue', async () => {
    order({ issue: 5, repo: 'acme/web' }, 'web-5');
    run('implement', done(), { batchId: 'web-5', missing: [capability('A store')] });
    run('acceptance', approved(), { batchId: 'web-5' });
    merge('web-5');
    // The issue the order was claimed from, whose milestone a new leftovers issue reads.
    const claimed = { number: 5, labels: [], author: 'bob', body: 'The order.' };
    const issues = await opened('web-5', mutantsHost({ issues: [claimed] }));
    const [source, issue, ...more] = issues.map(({ body }) => body);
    assert.equal(source, claimed.body);
    assert.equal(more.length, 0, 'one leftovers issue');
    const body = issue ?? '';
    assert.match(body, /`web-5`/);
    assert.match(body, /acme\/web#31\b/);
    assert.doesNotMatch(body, /alice\/brewery/);
  });

  it('has nothing due for a batch the log does not hold, and refuses a key not due', async () => {
    const effects = leftoversOn({
      ...mutantsHost().host,
      findIssue: async () => assert.fail('nothing is due'),
      openIssue: async () => assert.fail('nothing is due'),
      createLabel: async () => assert.fail('nothing is due'),
      milestone: async () => assert.fail('nothing is due'),
    });
    assert.deepEqual(effects.due(log.state(), '99-1'), []);
    await assert.rejects(effects.target.find('["12-1","mutants.acme/web"]'), /is due/);
  });
});

describe('a later prompt and the missing list (#840)', () => {
  it('reads an out doc without its missing list', () => {
    const doc = `---\n${JSON.stringify({ status: 'done', missing: [capability('A store')] })}\n---\nBody\n`;
    assert.equal(withoutHandover(doc), '---\n{"status":"done"}\n---\nBody\n');
  });
});
