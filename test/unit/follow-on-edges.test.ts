// The edges of follow-on issues (#840): which repository each opens in and may name, which of
// several rounds' items stand, the caps, and what a later prompt reads. The command log is the real
// one on a store in memory, and no process starts.

import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { type CommandLog, createCommandLog } from '../../src/engine/command-log.ts';
import type { Ending } from '../../src/engine/decide.ts';
import { effectKey } from '../../src/engine/effect-key.ts';
import type { EventStore } from '../../src/engine/event-store.ts';
import { filedFollowOns, followOnIssueEffects } from '../../src/engine/follow-on-issues.ts';
import { type MissingCapability, withoutHandover } from '../../src/engine/handover.ts';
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

describe('the edges of follow-on issues (#840)', () => {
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
  /** The issues the effects open for `batchId`, applied one by one. */
  const opened = async (
    batchId = '12-1',
    createLabel = async (): Promise<void> => {},
    issues: { repo: string; body: string }[] = [],
  ): Promise<{ repo: string; body: string }[]> => {
    const effects = followOnIssueEffects({
      brewery: 'alice/brewery',
      host: {
        findIssue: async () => undefined,
        createLabel,
        milestone: async () => undefined,
        openIssue: async (repo, _title, body) => issues.push({ repo, body }),
      },
    });
    for (const key of effects.due(log.state(), batchId)) {
      await effects.target.apply(effectKey.encode(key));
    }
    return issues;
  };

  it('opens one capability per repository it is missing in, naming only that repository', async () => {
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
    assert.match(inWeb, /which merged as acme\/web#31\./);
    assert.match(inWeb, /Built the web half/);
    assert.match(inLib, /whose pull requests merged\./);
    assert.match(inLib, /No step said what it built\./);
    assert.doesNotMatch(inLib, /acme\/web|Built the web half/);
  });

  it('opens nothing for what an attempt without a worktree said', async () => {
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
    const text = (await opened()).map(({ body }) => body.split('## What to build')[1]).join('\n');
    assert.equal(text.match(/- \[ \]/g)?.length, 4);
    assert.match(text, /in other words/);
    assert.doesNotMatch(text, /share the ordering code/);
    assert.match(text, /a design page/);
    assert.match(text, /a decision record/);
    assert.equal(text.match(/a long one/g)?.length, 1);
  });

  it("keeps two lenses' unmet items at the same file and line as two follow-ons", async () => {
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
    const text = (await opened()).map(({ body }) => body.split('## What to build')[1]).join('\n');
    assert.equal(text.match(/- \[ \]/g)?.length, 2);
    assert.match(text, /share the ordering code/);
    assert.match(text, /keep to the order/);
  });

  it("keeps a step's summary of what it built whole up to 500 characters", async () => {
    const summary = `${'Added one more part of the report and '.repeat(12)}then the last part of it`;
    run('implement', done([], summary));
    run('acceptance', approved([absent]));
    merge();
    const [issue] = await opened();
    assert.ok(issue?.body.includes(summary), issue?.body);
  });

  it('opens none for an item the last review raised and the fix round dismissed', async () => {
    run('implement', done());
    run('acceptance', blocked([absent, inPart]));
    run('implement', done([dismissed(absent)]));
    run('acceptance', { kind: 'failed', retryable: false, reason: 'the run broke' });
    accept({ kind: 'skip', batchId: '12-1', by: 'ann', via: 'terminal' });
    merge();
    const issues = await opened();
    assert.equal(issues.length, 1);
    assert.match(issues[0]?.body ?? '', /share the ordering code/);
  });

  it('opens none for an item the last review raised and the fix round marked fixed', async () => {
    run('implement', done());
    run('acceptance', blocked([absent, inPart]));
    run('implement', done([fixed(absent)]));
    run('acceptance', { kind: 'failed', retryable: false, reason: 'the run broke' });
    accept({ kind: 'skip', batchId: '12-1', by: 'ann', via: 'terminal' });
    merge();
    const issues = await opened();
    assert.equal(issues.length, 1);
    assert.match(issues[0]?.body ?? '', /share the ordering code/);
  });

  it('matches a placeless item whose reason has several lines between a blocked round and an approval', async () => {
    const { file: _, line: _line, ...rest } = absent;
    const carried = { ...rest, why: 'The item "a design page"\nis not built' };
    run('implement', done());
    run('acceptance', blocked([carried]));
    run('implement', done([leftAsPreExisting(carried)]));
    run('acceptance', approved([carried]));
    merge();
    const issues = await opened();
    assert.equal(issues.length, 1);
    assert.match(issues[0]?.body ?? '', /a design page/);
  });

  it('opens one follow-on for a capability reported under two spellings of its repository', async () => {
    const same = [capability('A store of orders')];
    run('implement', done(), { missing: same });
    run('acceptance', approved(), { repo: 'Acme/Web', missing: same });
    merge();
    assert.deepEqual(
      (await opened()).map(({ repo }) => repo),
      ['acme/web'],
    );
  });

  it('opens at most ten follow-ons for the capabilities of one batch', async () => {
    const three = (from: number) => [0, 1, 2].map((at) => capability(`Capability ${from + at}`));
    run('implement', done(), { missing: three(1) });
    run('acceptance', blocked([]), { missing: three(4) });
    run('implement', done(), { missing: three(7) });
    run('acceptance', approved(), { missing: three(10) });
    merge();
    assert.equal((await opened()).length, 10);
  });

  it('a follow-on names the Brewery issue its batch came from', async () => {
    run('implement', done());
    run('acceptance', approved([absent]));
    merge();
    const [issue] = await opened();
    assert.match(
      issue?.body ?? '',
      /^Batch `12-1` of alice\/brewery#12, which merged as acme\/web#31\.$/m,
    );
  });

  it('a follow-on names the attempt that judged its item, not attempt 1', async () => {
    run('implement', done());
    run('acceptance', blocked([inPart]));
    run('implement', done([fixed(inPart)]));
    run('acceptance', approved([absent]));
    merge();
    const [issue] = await opened();
    assert.match(issue?.body ?? '', /as `acceptance` judged it in its attempt 2\.$/m);
  });

  it('a follow-on issue opens only after its label is made, and opens none when making it fails', async () => {
    run('implement', done());
    run('acceptance', approved([absent]));
    merge();
    const issues: { repo: string; body: string }[] = [];
    await assert.rejects(
      opened(
        '12-1',
        async () => {
          throw new Error('may not make a label');
        },
        issues,
      ),
      /may not make a label/,
    );
    assert.deepEqual(issues, []);
    let openWhenLabelMade: number | undefined;
    await opened(
      '12-1',
      async () => {
        await setImmediate();
        openWhenLabelMade = issues.length;
      },
      issues,
    );
    assert.equal(openWhenLabelMade, 0);
    assert.equal(issues.length, 1);
  });

  it('names every merged pull request of the repository', async () => {
    order({ issue: 13 }, '13-1', 'paired');
    run('implement', done(), { batchId: '13-1' });
    run('acceptance', approved([absent]), { batchId: '13-1' });
    merge('13-1');
    merge('13-1', secondWeb);
    const [issue] = await opened('13-1');
    assert.match(issue?.body ?? '', /which merged as acme\/web#31, acme\/web#32\.$/m);
  });

  it('names no Brewery issue for a claimed batch that has none', async () => {
    order({ issue: 5, repo: 'acme/web' }, 'web-5');
    run('implement', done(), { batchId: 'web-5', missing: [capability('A store')] });
    run('acceptance', approved(), { batchId: 'web-5' });
    merge('web-5');
    const [issue] = await opened('web-5');
    assert.match(issue?.body ?? '', /^Batch `web-5`, which merged as acme\/web#31\.$/m);
    assert.doesNotMatch(issue?.body ?? '', /alice\/brewery/);
  });

  it('has nothing due or filed for a batch the log does not hold, and refuses a key not due', async () => {
    const effects = followOnIssueEffects({
      brewery: 'alice/brewery',
      host: {
        findIssue: async () => assert.fail('nothing is due'),
        openIssue: async () => assert.fail('nothing is due'),
        createLabel: async () => assert.fail('nothing is due'),
        milestone: async () => assert.fail('nothing is due'),
      },
    });
    assert.deepEqual(effects.due(log.state(), '99-1'), []);
    assert.deepEqual(filedFollowOns(log.state(), '99-1'), []);
    await assert.rejects(effects.target.find('["12-1","follow-on.x.1.1"]'), /is due/);
  });
});

describe('a later prompt and the missing list (#840)', () => {
  it('reads an out doc without its missing list', () => {
    const doc = `---\n${JSON.stringify({ status: 'done', missing: [capability('A store')] })}\n---\nBody\n`;
    assert.equal(withoutHandover(doc), '---\n{"status":"done"}\n---\nBody\n');
  });
});
