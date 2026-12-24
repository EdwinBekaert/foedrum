// The edges of a batch's section in a leftovers issue and of what names a security finding outside
// the Brewery. The command log is the real one on a store in memory, the code host is the Brewery's
// marks on a fake GitHub API, and no process starts.

import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { type CommandLog, createCommandLog } from '../../src/engine/command-log.ts';
import type { Ending } from '../../src/engine/decide.ts';
import { effectKey } from '../../src/engine/effect-key.ts';
import type { EventStore } from '../../src/engine/event-store.ts';
import { fold } from '../../src/engine/fold.ts';
import type { MissingCapability } from '../../src/engine/handover.ts';
import { type Remark, sectionFor } from '../../src/engine/leftovers.ts';
import { type MergeBriefHost, mergeBriefEffects } from '../../src/engine/merge-brief-post.ts';
import { mutantsCapEffects } from '../../src/engine/mutants-cap.ts';
import { issueWriter, preExistingIssueEffects } from '../../src/engine/pre-existing-issues.ts';
import {
  pullRequestKey,
  pullRequestText,
  pushKey,
  stepReports,
} from '../../src/engine/pull-request.ts';
import { stepLensesOf } from '../../src/engine/security-findings.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import type { MutantRecord } from '../../src/schemas/events.ts';
import type { TastingFinding } from '../../src/schemas/out-doc.ts';
import type { PushResult } from '../../src/schemas/store.ts';
import { eventBuilders } from '../helpers/events.ts';
import { fakeRecipe, fakeRecipes } from '../helpers/fake-recipes.ts';
import {
  approved,
  blocked,
  done,
  fixed,
  inPart,
  leftAsPreExisting,
} from '../helpers/follow-on-endings.ts';
import { breweryInMemory, itemsOf } from '../helpers/leftovers.ts';
import { lived } from '../helpers/mutants-cap-endings.ts';
import { mutantsHost } from '../helpers/mutants-host.ts';
import { mutantRecord } from '../helpers/readings.ts';

const url = 'https://github.com/acme/web/pull/31';
const now = new Date('2026-12-20T09:00:00.000Z');
const orderedAt = new Date('2026-12-20T07:00:00.000Z');
const head = 'a'.repeat(40);
const OPEN = 'open';

const lined = {
  steps: ['implement', 'review', 'audit', OPEN],
  actions: { [OPEN]: 'openPullRequest' as const },
  routes: {
    review: { findings: 'implement' },
    audit: { findings: 'implement' },
    [OPEN]: { pull_request: 'implement' },
  },
  maxRounds: 1,
  pullRequests: [url],
};
const recipes = fakeRecipes({
  lined: fakeRecipe(lined),
  twice: fakeRecipe({ ...lined, maxRounds: 2 }),
  secured: fakeRecipe({ ...lined, lenses: { review: ['diff/security'] } }),
  deep: fakeRecipe({
    ...lined,
    lenses: { review: ['diff/correctness', 'diff/design', 'diff/security'] },
  }),
  mutated: fakeRecipe({
    steps: ['implement', 'brett', OPEN],
    actions: { [OPEN]: 'openPullRequest' },
    blockingBrett: ['brett'],
    routes: { brett: { findings: 'implement' }, [OPEN]: { pull_request: 'implement' } },
    maxRounds: 1,
    pullRequests: [url],
  }),
});

const old: TastingFinding = {
  file: 'src/old.ts',
  line: 9,
  severity: 'minor',
  lens: 'diff/correctness',
  why: 'The retry loop sleeps without a jitter',
  introduced: false,
  confidence: 0.5,
};
const leak: TastingFinding = {
  file: 'src/session.ts',
  line: 11,
  severity: 'minor',
  lens: 'diff/security',
  why: 'The admin check compares loosely',
  introduced: false,
  confidence: 0.9,
};
const capability: MissingCapability = {
  capability: 'A store of orders',
  file: 'src/order.ts',
  line: 12,
};
/** A mutant as a record from before edits were kept holds it. */
const bare = mutantRecord({ file: 'src/clamp.ts', line: 7, description: 'clamp at ten' });

describe('the edges of the leftovers of a merged batch', () => {
  let store: EventStore;
  let log: CommandLog;

  beforeEach(() => {
    store = openSqliteEventStore(':memory:');
    log = createCommandLog({ store, recipes });
  });
  afterEach(() => store.close());

  const accept = (command: Parameters<CommandLog['issue']>[0]): void => {
    const at = 'kind' in command && command.kind === 'order' ? orderedAt : now;
    const decision = log.issue(command, at);
    assert.equal(decision.kind, 'accepted', JSON.stringify(decision));
  };
  const ordered = (batchId: string, recipe = 'lined'): void => {
    accept({ kind: 'order', batchId, order: { issue: Number(batchId.split('-')[0]) } });
    accept({ kind: 'route', batchId, recipe, reason: 'label', source: 'label' });
  };
  /** The scheduled attempt of `stepId`, started in a worktree of acme/web, or in none. */
  const start = (batchId: string, stepId: string, worktreeless = false) => {
    const attempts = log.state().batches.get(batchId)?.steps.get(stepId)?.attempts;
    const attempt = Math.max(...(attempts?.keys() ?? []));
    assert.equal(attempts?.get(attempt)?.phase, 'scheduled', `${stepId} is scheduled`);
    const ref = { batchId, stepId, attempt };
    const worktree = { repo: 'acme/web', path: `/w/${stepId}`, branch: stepId, commit: head };
    accept({
      kind: 'record',
      event: eventBuilders['step.started']({
        at: '2026-12-20T08:00:00.000Z',
        ...ref,
        ...(worktreeless ? {} : { worktree }),
      }),
    });
    return ref;
  };
  const run = (
    batchId: string,
    stepId: string,
    ending: Ending,
    {
      mutants,
      missing,
      worktreeless,
    }: {
      mutants?: readonly MutantRecord[];
      missing?: MissingCapability[];
      worktreeless?: boolean;
    } = {},
  ): void => {
    accept({
      kind: 'finish',
      ...start(batchId, stepId, worktreeless),
      ending,
      ...(mutants === undefined ? {} : { mutants }),
      ...(missing === undefined ? {} : { missing }),
    });
  };
  /** The push and the pull request of `batchId`, recorded and its opening step done. */
  const open = (batchId: string): void => {
    const ref = start(batchId, OPEN);
    const pushed: PushResult = { branch: 'foedrum/b/acme.web', commit: head, from: 'start' };
    for (const [key, result] of [
      [pushKey(batchId, 1), pushed],
      [pullRequestKey(batchId), url],
    ] as const) {
      accept({
        kind: 'record',
        event: eventBuilders['effect.applied']({ key: effectKey.encode(key), result }),
      });
    }
    accept({ kind: 'finish', ...ref, ending: done() });
  };
  const merge = (batchId: string): void => {
    open(batchId);
    accept({
      kind: 'record',
      event: eventBuilders['pull_request.ended']({ batchId, pullRequest: url, state: 'merged' }),
    });
  };
  /** Batch `batchId` leaves `findings` behind, and its pull request merged. */
  const shipped = (batchId: string, findings: TastingFinding[], missing?: MissingCapability[]) => {
    ordered(batchId);
    run(batchId, 'implement', done(), missing === undefined ? {} : { missing });
    run(batchId, 'review', approved(findings));
    run(batchId, 'audit', approved());
    merge(batchId);
  };
  const survived = (batchId: string, mutants: MutantRecord[]) => {
    ordered(batchId, 'mutated');
    run(batchId, 'implement', done());
    run(batchId, 'brett', lived(mutants), { mutants });
    run(batchId, 'implement', done());
    run(batchId, 'brett', lived(mutants), { mutants });
    merge(batchId);
  };

  /** The effects of `batchId` on `github`, one by one. */
  const file = async (
    batchId: string,
    github: ReturnType<typeof mutantsHost>,
    { subOrderLines = 1500, known = recipes } = {},
  ): Promise<void> => {
    const effects = mutantsCapEffects({ host: github.host, recipes: known, subOrderLines });
    for (const key of effects.due(log.state(), batchId)) {
      await effects.target.apply(effectKey.encode(key));
    }
  };
  const bodies = (github: ReturnType<typeof mutantsHost>): string[] =>
    github.issues().map(({ body = '' }) => body);

  /** The brief posted once the pull request is open and every check on its head finished. */
  const brief = async (batchId: string): Promise<string> => {
    open(batchId);
    accept({
      kind: 'record',
      event: eventBuilders['pull_request.checks_finished']({
        batchId,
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
    for (const key of effects.due(log.state(), batchId)) {
      await effects.target.apply(effectKey.encode(key));
    }
    assert.match(posted, /\*\*Ready to merge\.\*\*/);
    return posted;
  };

  it('lists once a finding a later round raised again in other words', async () => {
    ordered('1-1');
    run('1-1', 'implement', done());
    run('1-1', 'review', blocked([old]));
    run('1-1', 'implement', done([leftAsPreExisting(old)]));
    run('1-1', 'review', approved([{ ...old, why: 'The loop has no jitter at all' }]));
    run('1-1', 'audit', approved());
    merge('1-1');
    const github = mutantsHost();
    await file('1-1', github);
    const items = bodies(github).flatMap(itemsOf);
    assert.equal(items.length, 1, items.join('\n'));
    assert.match(items[0] ?? '', /no jitter at all/);
  });

  it('neither files nor says filed what a later round raised again and had fixed', async () => {
    const other = { ...old, file: 'src/other.ts', why: 'Nothing is logged' };
    ordered('1-1', 'twice');
    run('1-1', 'implement', done());
    run('1-1', 'review', blocked([old, other]));
    run('1-1', 'implement', done([old, other].map(leftAsPreExisting)));
    run('1-1', 'review', blocked([old]));
    run('1-1', 'implement', done([fixed(old)]));
    run('1-1', 'review', approved());
    run('1-1', 'audit', approved());
    const posted = await brief('1-1');
    assert.match(posted, /pre-existing at src\/old\.ts:9: It was never there$/m);
    assert.match(posted, /at src\/other\.ts:9: It was never there, filed in the leftovers issue/);
    accept({
      kind: 'record',
      event: eventBuilders['pull_request.ended']({
        batchId: '1-1',
        pullRequest: url,
        state: 'merged',
      }),
    });
    const github = mutantsHost();
    await file('1-1', github);
    const items = bodies(github).flatMap(itemsOf);
    assert.equal(items.length, 1, items.join('\n'));
    assert.match(items[0] ?? '', /Nothing is logged/);
  });

  /** The items filed after `left` was left as pre-existing and the next round approved `next`. */
  const overTwoRounds = async (left: TastingFinding, next: TastingFinding): Promise<string> => {
    ordered('1-1');
    run('1-1', 'implement', done());
    run('1-1', 'review', blocked([left]));
    run('1-1', 'implement', done([leftAsPreExisting(left)]));
    run('1-1', 'review', approved([next]));
    run('1-1', 'audit', approved());
    merge('1-1');
    const github = mutantsHost();
    await file('1-1', github);
    return bodies(github).flatMap(itemsOf).join('\n');
  };

  it('lists both of two findings with no file that two rounds of a step raised', async () => {
    const { file: _, line: _line, ...placeless } = old;
    const items = await overTwoRounds(placeless, { ...placeless, why: 'Nothing is logged' });
    assert.match(items, /without a jitter/);
    assert.match(items, /Nothing is logged/);
  });

  it('lists both findings of two lenses that two rounds raised at one place', async () => {
    const other = { ...old, lens: 'diff/design', why: 'The retry loop has no limit' };
    const items = await overTwoRounds(old, other);
    assert.match(items, /without a jitter/);
    assert.match(items, /has no limit/);
  });

  it('lists both findings of two steps at one place, the later one from a later attempt', async () => {
    const elsewhere = { ...old, file: 'src/new.ts', severity: 'major' as const, introduced: true };
    ordered('1-1');
    run('1-1', 'implement', done());
    run('1-1', 'review', approved([old]));
    run('1-1', 'audit', blocked([elsewhere]));
    run('1-1', 'implement', done([fixed(elsewhere)]));
    run('1-1', 'review', approved());
    run('1-1', 'audit', approved([{ ...old, why: 'The loop gives up too soon' }]));
    merge('1-1');
    const github = mutantsHost();
    await file('1-1', github);
    const items = bodies(github).flatMap(itemsOf).join('\n');
    assert.match(items, /without a jitter/);
    assert.match(items, /gives up too soon/);
  });

  it('lists nothing of a finding whose attempt ran in no worktree', async () => {
    ordered('1-1');
    run('1-1', 'implement', done());
    run('1-1', 'review', approved([old]), { worktreeless: true });
    run('1-1', 'audit', approved());
    merge('1-1');
    const github = mutantsHost();
    await file('1-1', github);
    assert.deepStrictEqual(github.issues(), []);
  });

  it('keeps a finding with no lens out of the issue once the Brewery lacks its recipe', async () => {
    const { lens: _, ...unlensed } = old;
    shipped('1-1', [old, { ...unlensed, file: 'src/other.ts', why: 'Nobody says what this is' }]);
    const github = mutantsHost();
    await file('1-1', github, { known: fakeRecipes({}) });
    const [body = ''] = bodies(github);
    assert.match(body, /without a jitter/);
    assert.doesNotMatch(body, /Nobody says what this is/);
  });

  it('adds no item that a full issue already holds ticked', async () => {
    shipped('1-1', [old]);
    const github = mutantsHost();
    await file('1-1', github);
    const [first] = github.api.issues['acme/web'] ?? [];
    assert.ok(first?.body !== undefined);
    first.body = first.body.replace('- [ ]', '- [X]');
    shipped('2-1', [old], [capability]);
    await file('2-1', github, { subOrderLines: 100 });
    const [, second = ''] = bodies(github);
    assert.match(second, /A store of orders/);
    assert.doesNotMatch(second, /jitter/);
  });

  it('holds a mutant recorded with no edit by its line and its bug', async () => {
    survived('1-1', [bare]);
    const github = mutantsHost();
    await file('1-1', github);
    survived('2-1', [bare, { ...bare, line: 9 }]);
    await file('2-1', github);
    // Another bug on the line the issue already lists.
    survived('3-1', [{ ...bare, description: 'clamp past ten' }]);
    await file('3-1', github);
    const [body = ''] = bodies(github);
    assert.equal(body.match(/^src\/clamp\.ts:7: clamp at ten$/gm)?.length, 1, body);
    assert.equal(body.match(/^src\/clamp\.ts:9: clamp at ten$/gm)?.length, 1, body);
    assert.equal(body.match(/^src\/clamp\.ts:7: clamp past ten$/gm)?.length, 1, body);
  });

  it('adds no section when the open issue already holds all a batch left', async () => {
    survived('1-1', [bare]);
    const github = mutantsHost();
    await file('1-1', github);
    const held = bodies(github);
    survived('2-1', [bare]);
    await file('2-1', github);
    assert.deepStrictEqual(bodies(github), held);
  });

  it("reads the batch recipe's lenses for an attempt that records no recipe", () => {
    const batchId = '1-1';
    const unrouted = fold([
      eventBuilders['batch.ordered']({ batchId }),
      eventBuilders['step.scheduled']({ batchId, stepId: 'review' }),
    ]).batches.get(batchId);
    const routed = fold([
      eventBuilders['batch.ordered']({ batchId }),
      eventBuilders['batch.recipe_chosen']({ batchId, recipe: 'secured' }),
      eventBuilders['step.scheduled']({ batchId, stepId: 'review' }),
    ]).batches.get(batchId);
    assert.ok(unrouted !== undefined && routed !== undefined);
    assert.deepStrictEqual(stepLensesOf(routed, recipes)('review', 1), ['diff/security']);
    // A step the batch never scheduled is read by its recipe too.
    assert.deepStrictEqual(stepLensesOf(routed, recipes)('audit', 1), []);
    assert.strictEqual(stepLensesOf(unrouted, recipes)('review', 1), undefined);
  });

  it('counts at the end of a section what it has no room for, mutants too', () => {
    ordered('1-1');
    const batch = log.state().batches.get('1-1');
    assert.ok(batch !== undefined);
    const remark = (words: string): Remark => ({
      list: 'wrong',
      repo: 'acme/web',
      stepId: 'review',
      kind: 'Finding',
      file: 'src/a.ts',
      line: 1,
      words,
      what: 'minor',
    });
    const left = {
      repo: 'acme/web',
      remarks: [remark('The first'), remark('The second')],
      survivors: new Map([['brett', [bare, { ...bare, line: 9 }]]]),
    };
    const section = sectionFor(batch, left, [], issueWriter(log.state(), '1-1'), '', 80) ?? '';
    assert.match(section, /The first/);
    assert.doesNotMatch(section, /The second|clamp/);
    assert.match(section, /Its pull requests merged\./);
    assert.match(section, /^and 3 more, which did not fit in an issue\.$/m);
  });

  it('lists thirty lines under Filed in the brief and counts the rest', async () => {
    // Ten from before the change and ten unmet items for each of the two Tasters: forty.
    const findings = (step: string): TastingFinding[] => [
      ...Array.from({ length: 10 }, (_, at) => ({ ...old, file: `${step}.ts`, line: at + 1 })),
      ...Array.from({ length: 10 }, (_, at) => ({
        ...inPart,
        file: `${step}-items.ts`,
        line: at + 1,
      })),
    ];
    ordered('1-1');
    run('1-1', 'implement', done());
    run('1-1', 'review', approved(findings('review')));
    run('1-1', 'audit', approved(findings('audit')));
    const filed = (await brief('1-1')).split('**Filed**\n')[1]?.split('\n\n')[0] ?? '';
    const lines = filed.split('\n');
    assert.equal(lines.length, 31, filed);
    assert.equal(lines.at(-1), '- and 10 more');
  });

  it('says filed of an answer whose finding a later approval marks past the ten it files', async () => {
    const others = Array.from({ length: 10 }, (_, at) => ({
      ...old,
      file: 'src/many.ts',
      line: at + 1,
    }));
    ordered('1-1');
    run('1-1', 'implement', done());
    run('1-1', 'review', blocked([old]));
    run('1-1', 'implement', done([leftAsPreExisting(old)]));
    run('1-1', 'review', approved([...others, old]));
    run('1-1', 'audit', approved());
    assert.match(
      await brief('1-1'),
      /pre-existing at src\/old\.ts:9: It was never there, filed in the leftovers issue/,
    );
  });

  it('says filed of the latest of two answers that left a finding as pre-existing: regression test', async () => {
    ordered('1-1', 'twice');
    run('1-1', 'implement', done());
    run('1-1', 'review', blocked([old]));
    run('1-1', 'implement', done([leftAsPreExisting(old)]));
    run('1-1', 'review', blocked([old]));
    run('1-1', 'implement', done([{ ...leftAsPreExisting(old), why: 'The loop is older still' }]));
    run('1-1', 'review', approved());
    run('1-1', 'audit', approved());
    const posted = await brief('1-1');
    assert.match(posted, /pre-existing at src\/old\.ts:9: It was never there$/m);
    assert.match(
      posted,
      /pre-existing at src\/old\.ts:9: The loop is older still, filed in the leftovers issue/,
    );
  });

  it('counts in the brief the findings each approving round marks past the ten it files: regression test', async () => {
    const marked = (name: string, count: number): TastingFinding[] =>
      Array.from({ length: count }, (_, at) => ({ ...old, file: `src/${name}.ts`, line: at + 1 }));
    const introduced = { ...old, file: 'src/new.ts', severity: 'major' as const, introduced: true };
    ordered('1-1');
    run('1-1', 'implement', done());
    run('1-1', 'review', approved(marked('first', 3)));
    run('1-1', 'audit', blocked([introduced]));
    run('1-1', 'implement', done([fixed(introduced)]));
    run('1-1', 'review', approved(marked('second', 11)));
    run('1-1', 'audit', approved());
    // The latest round's ten are filed: its eleventh and the first round's three are not.
    assert.match(
      await brief('1-1'),
      /^- `review`: and 4 more, those marked as there before the change are not filed$/m,
    );
  });

  it('counts the mutants of a repository on one line of the brief', async () => {
    ordered('1-1', 'mutated');
    const mutants = [bare, { ...bare, line: 9 }];
    run('1-1', 'implement', done());
    run('1-1', 'brett', lived(mutants), { mutants });
    run('1-1', 'implement', done());
    run('1-1', 'brett', lived(mutants), { mutants });
    assert.match(
      (await brief('1-1')).split('**Filed**\n')[1] ?? '',
      /^- 2 mutants no test catches/m,
    );
  });

  it('claims no empty review of a change whose one finding is a security one', async () => {
    ordered('1-1');
    run('1-1', 'implement', done());
    run('1-1', 'review', approved([leak]));
    run('1-1', 'audit', approved());
    const body = await brief('1-1');
    assert.match(body, /\*\*Findings\*\*\nNone is named here\./);
    assert.doesNotMatch(body, /compares loosely/);
  });

  it('names no security finding an earlier approving round marked and no later one raised', async () => {
    const elsewhere = { ...old, file: 'src/new.ts', severity: 'major' as const, introduced: true };
    ordered('1-1');
    run('1-1', 'implement', done());
    run('1-1', 'review', approved([leak, old]));
    run('1-1', 'audit', blocked([elsewhere]));
    run('1-1', 'implement', done([fixed(elsewhere)]));
    run('1-1', 'review', approved());
    run('1-1', 'audit', approved());
    const posted = await brief('1-1');
    // The other finding that round marked shows that the brief still reads what it marked.
    assert.match(posted, /^- `review`: pre-existing: [^\n]*without a jitter/m);
    assert.doesNotMatch(posted, /compares loosely|session\.ts/);
  });

  it('names no pre-existing answer of a security step at a place no finding has', async () => {
    ordered('1-1', 'secured');
    run('1-1', 'implement', done());
    run('1-1', 'review', blocked([{ ...leak, introduced: true }]));
    const elsewhere = { ...leak, file: 'src/token-store.ts' };
    run('1-1', 'implement', done([leftAsPreExisting(elsewhere)]));
    run('1-1', 'review', approved());
    run('1-1', 'audit', approved());
    assert.doesNotMatch(await brief('1-1'), /token-store/);
  });

  /** A security finding in code the change itself wrote. */
  const exposed: TastingFinding = {
    ...leak,
    file: 'src/token.ts',
    line: 4,
    why: 'The new token is logged in full',
    introduced: true,
  };
  /** The merge brief of `batchId` and the body of its pull request. */
  const shownOutside = async (batchId: string): Promise<{ posted: string; body: string }> => {
    const posted = await brief(batchId);
    const batch = log.state().batches.get(batchId);
    assert.ok(batch !== undefined);
    const reports = stepReports(batch, stepLensesOf(batch, recipes));
    return { posted, body: pullRequestText({ title: 'Add a flag', reports }).body };
  };

  it('shows an open security finding the change introduced in the brief and the pull request', async () => {
    ordered('1-1', 'secured');
    run('1-1', 'implement', done());
    run('1-1', 'review', approved([leak, exposed]));
    run('1-1', 'audit', approved());
    const { posted, body } = await shownOutside('1-1');
    assert.match(posted, /open: [^\n]*logged in full/);
    assert.match(body, /^review: open: [^\n]*logged in full/m);
    for (const text of [posted, body]) assert.doesNotMatch(text, /compares loosely|session\.ts/);
  });

  it('tells only the Brewery of an introduced security finding left as pre-existing', async () => {
    ordered('1-1', 'secured');
    run('1-1', 'implement', done());
    run('1-1', 'review', blocked([{ ...exposed, severity: 'major' }]));
    run('1-1', 'implement', done([leftAsPreExisting(exposed)]));
    run('1-1', 'review', approved([exposed]));
    run('1-1', 'audit', approved([old]));
    const { posted, body } = await shownOutside('1-1');
    for (const text of [posted, body]) {
      assert.match(text, /without a jitter/);
      assert.doesNotMatch(text, /logged in full|token\.ts/);
    }

    accept({
      kind: 'record',
      event: eventBuilders['pull_request.ended']({
        batchId: '1-1',
        pullRequest: url,
        state: 'merged',
      }),
    });
    const inBrewery = breweryInMemory();
    const effects = preExistingIssueEffects({
      host: inBrewery.host,
      brewery: 'alice/brewery',
      recipes,
    });
    for (const key of effects.due(log.state(), '1-1')) {
      await effects.target.apply(effectKey.encode(key));
    }
    assert.equal(inBrewery.issues.length, 1);
    assert.match(inBrewery.issues[0]?.body ?? '', /src\/token\.ts:4/);
    assert.match(inBrewery.issues[0]?.body ?? '', /logged in full/);
  });

  it('shows a security finding the change introduced that is open again after a fix', async () => {
    ordered('1-1', 'secured');
    run('1-1', 'implement', done());
    run('1-1', 'review', blocked([{ ...exposed, severity: 'major' }]));
    run('1-1', 'implement', done([fixed(exposed)]));
    run('1-1', 'review', approved([exposed]));
    run('1-1', 'audit', approved());
    const { posted, body } = await shownOutside('1-1');
    assert.match(posted, /open: [^\n]*logged in full/);
    assert.match(body, /^review: open: [^\n]*logged in full/m);
  });

  /**
   * The body of a batch of `recipe` after its rounds ran out and the brewer a person rewound to,
   * which no findings route gives a round, left three places as pre-existing: a security finding's,
   * another finding's and one no finding has.
   */
  const afterRewind = async (recipe: string): Promise<string> => {
    const found = [{ ...exposed, severity: 'major' as const }, old];
    ordered('1-1', recipe);
    run('1-1', 'implement', done());
    run('1-1', 'review', blocked(found));
    run('1-1', 'implement', done(found.map(fixed)));
    run('1-1', 'review', blocked(found));
    accept({
      kind: 'rewind',
      batchId: '1-1',
      toStepId: 'implement',
      shas: { 'acme/web': head },
      by: 'octocat',
      via: 'comment',
    });
    const elsewhere = { ...old, file: 'src/token-store.ts' };
    run('1-1', 'implement', done([exposed, old, elsewhere].map(leftAsPreExisting)));
    run('1-1', 'review', approved());
    run('1-1', 'audit', approved());
    return (await shownOutside('1-1')).body;
  };

  it('names no security finding the brewer a rewind scheduled left as pre-existing', async () => {
    const body = await afterRewind('lined');
    assert.doesNotMatch(body, /src\/token\.ts/);
    assert.match(body, /^implement: pre-existing at src\/old\.ts:9: /m);
    assert.match(body, /^implement: pre-existing at src\/token-store\.ts:9: /m);
  });

  it('names no pre-existing answer after a rewind once a security step tasted', async () => {
    const body = await afterRewind('secured');
    assert.doesNotMatch(body, /pre-existing at/);
  });

  /** A finding the change introduced that a person may skip past or ignore beside a security one. */
  const twice: TastingFinding = {
    ...old,
    file: 'src/flag.ts',
    why: 'The flag is read twice',
    introduced: true,
  };
  /**
   * Batch 1-1 Stuck at the security step with `findings` open, answered by `answer`, then tasted.
   * With `chosen`, a person first chose that recipe at the Stuck, and it got stuck there again.
   */
  const answered = (
    findings: TastingFinding[],
    answer: 'skip' | 'ignore',
    chosen?: string,
  ): void => {
    const stick = (): void => {
      run('1-1', 'implement', done());
      run('1-1', 'review', blocked(findings));
      run('1-1', 'implement', done());
      run('1-1', 'review', blocked(findings));
    };
    const by = { batchId: '1-1', by: 'ann', via: 'terminal' } as const;
    ordered('1-1', 'secured');
    stick();
    if (chosen !== undefined) {
      accept({ kind: 'recipe', recipe: chosen, reason: 'Taste it without that lens', ...by });
      stick();
    }
    accept(
      answer === 'skip'
        ? { kind: 'skip', ...by }
        : { kind: 'answer', ...by, answers: [], findings: { fix: [], ignore: 'all' } },
    );
    run('1-1', 'audit', approved());
  };

  for (const answer of ['skip', 'ignore'] as const) {
    it(`names no security finding there before the change after a person's ${answer}`, async () => {
      answered([leak, twice], answer);
      const { posted, body } = await shownOutside('1-1');
      for (const text of [posted, body]) {
        assert.match(text, /read twice/);
        assert.doesNotMatch(text, /compares loosely|session\.ts/);
      }
    });

    // The lens is not on the finding, and the latest attempt's recipe runs none: only the earlier
    // attempts of the step tell what it is.
    it(`names no finding of no lens whose step ran security earlier, after a person's ${answer}`, async () => {
      const { lens: _, ...unlensed } = old;
      const silent = { ...unlensed, file: 'src/other.ts', why: 'Nobody says what this is' };
      answered([silent, twice], answer, 'lined');
      const { posted, body } = await shownOutside('1-1');
      for (const text of [posted, body]) {
        assert.match(text, /read twice/);
        assert.doesNotMatch(text, /Nobody says what this is|other\.ts/);
      }
    });
  }

  it('counts a security finding a person skipped past in the brief and the pull request', async () => {
    answered([leak, twice], 'skip');
    const { posted, body } = await shownOutside('1-1');
    assert.match(posted, /^- `review`: left open by a skip: and 1 more$/m);
    assert.match(body, /^review: left open by a skip: and 1 more$/m);
  });

  it('claims no empty review once a person ignored its one security finding', async () => {
    answered([leak], 'ignore');
    const { posted, body } = await shownOutside('1-1');
    assert.match(posted, /\*\*Findings\*\*\nNone is named here\./);
    for (const text of [posted, body]) assert.doesNotMatch(text, /compares loosely|session\.ts/);
  });

  /** Two findings of one step that runs the security lens among others, at one place. */
  const shape: TastingFinding = {
    ...exposed,
    severity: 'major',
    lens: 'diff/design',
    why: 'The token has two owners',
  };
  const wrong: TastingFinding = {
    ...shape,
    lens: 'diff/correctness',
    why: 'The token is read before it is set',
  };

  it('shows a new finding of another lens where an earlier one was left as pre-existing', async () => {
    ordered('1-1', 'deep');
    run('1-1', 'implement', done());
    run('1-1', 'review', blocked([shape]));
    run('1-1', 'implement', done([leftAsPreExisting(shape)]));
    run('1-1', 'review', approved([{ ...wrong, severity: 'minor' }]));
    run('1-1', 'audit', approved());
    const { posted, body } = await shownOutside('1-1');
    assert.match(posted, /open: [^\n]*read before it is set/);
    assert.match(body, /^review: open: [^\n]*read before it is set/m);
    for (const text of [posted, body]) assert.doesNotMatch(text, /two owners|It was never there/);
  });

  it('shows a finding open again after a fix beside one left as pre-existing', async () => {
    ordered('1-1', 'deep');
    run('1-1', 'implement', done());
    run('1-1', 'review', blocked([shape, wrong]));
    run('1-1', 'implement', done([leftAsPreExisting(shape), fixed(wrong)]));
    const again = [shape, wrong].map((found) => ({ ...found, severity: 'minor' as const }));
    run('1-1', 'review', approved(again));
    run('1-1', 'audit', approved());
    const { posted, body } = await shownOutside('1-1');
    assert.match(posted, /open: [^\n]*read before it is set/);
    assert.match(body, /^review: open: [^\n]*read before it is set/m);
    for (const text of [posted, body]) assert.doesNotMatch(text, /two owners|It was never there/);
  });

  for (const answer of ['skip', 'ignore'] as const) {
    it(`shows that finding open again after a person's ${answer}`, async () => {
      ordered('1-1', 'deep');
      run('1-1', 'implement', done());
      run('1-1', 'review', blocked([shape, wrong]));
      run('1-1', 'implement', done([leftAsPreExisting(shape), fixed(wrong)]));
      run('1-1', 'review', blocked([shape, wrong]));
      const by = { batchId: '1-1', by: 'ann', via: 'terminal' } as const;
      accept(
        answer === 'skip'
          ? { kind: 'skip', ...by }
          : { kind: 'answer', ...by, answers: [], findings: { fix: [], ignore: 'all' } },
      );
      run('1-1', 'audit', approved());
      const { posted, body } = await shownOutside('1-1');
      for (const text of [posted, body]) {
        assert.match(text, /read before it is set/);
        assert.doesNotMatch(text, /two owners|It was never there/);
      }
    });
  }

  /** A security finding the change introduced, about the change as a whole. */
  const whole: TastingFinding = {
    severity: 'major',
    lens: 'diff/security',
    why: 'Nothing limits how often a sign-in is tried',
    introduced: true,
    confidence: 0.9,
  };
  /** `whole` left as pre-existing, then an approving round that raises `next`. */
  const afterWhole = async (next: TastingFinding): Promise<{ posted: string; body: string }> => {
    ordered('1-1', 'secured');
    run('1-1', 'implement', done());
    run('1-1', 'review', blocked([whole]));
    run('1-1', 'implement', done([leftAsPreExisting(whole)]));
    run('1-1', 'review', approved([next]));
    run('1-1', 'audit', approved());
    return shownOutside('1-1');
  };

  it('shows another introduced security finding about the change as a whole', async () => {
    const next = { ...whole, severity: 'minor' as const, why: 'The session never expires' };
    const { posted, body } = await afterWhole(next);
    assert.match(posted, /open: [^\n]*session never expires/);
    assert.match(body, /^review: open: [^\n]*session never expires/m);
  });

  it('holds back that finding raised again in the same words', async () => {
    const { posted, body } = await afterWhole({ ...whole, severity: 'minor' });
    for (const text of [posted, body]) assert.doesNotMatch(text, /sign-in is tried/);
  });

  it('counts in the brief the security findings past the ten it files', async () => {
    const leaks = Array.from({ length: 12 }, (_, at) => ({ ...leak, line: at + 1 }));
    ordered('1-1');
    run('1-1', 'implement', done());
    run('1-1', 'review', approved(leaks));
    run('1-1', 'audit', approved());
    const posted = await brief('1-1');
    assert.match(
      posted,
      /^- `review`: and 2 more, those marked as there before the change are not filed$/m,
    );
    assert.doesNotMatch(posted, /compares loosely/);
  });

  it('calls no finding filed that a hidden one pushed past the ten', async () => {
    const lined = Array.from({ length: 10 }, (_, at) => ({ ...old, line: at + 1 }));
    const eleventh = { ...old, line: 11, why: 'Nothing is logged' };
    ordered('1-1');
    run('1-1', 'implement', done());
    run('1-1', 'review', approved([leak, ...lined.slice(1), eleventh]));
    run('1-1', 'audit', approved());
    const posted = await brief('1-1');
    assert.doesNotMatch(posted.split('**Findings**\n')[1]?.split('\n\n')[0] ?? '', /is logged/);
    assert.match(
      posted,
      /^- `review`: and 1 more, those marked as there before the change are not filed$/m,
    );
  });

  it('repeats in no Brewery issue the words of an answer that names no step', async () => {
    const beside = { ...exposed, file: 'src/old.ts', line: 9 };
    ordered('1-1');
    run('1-1', 'implement', done());
    run('1-1', 'review', approved([beside]));
    run('1-1', 'audit', blocked([old]));
    run('1-1', 'implement', done([leftAsPreExisting(old)]));
    run('1-1', 'review', approved());
    run('1-1', 'audit', approved());
    merge('1-1');
    const inBrewery = breweryInMemory();
    const effects = preExistingIssueEffects({
      host: inBrewery.host,
      brewery: 'alice/brewery',
      recipes,
    });
    for (const key of effects.due(log.state(), '1-1')) {
      await effects.target.apply(effectKey.encode(key));
    }
    const [issue] = inBrewery.issues;
    assert.match(issue?.body ?? '', /logged in full/);
    assert.match(issue?.body ?? '', /^- Left as pre-existing by an answer that names no step/m);
    assert.doesNotMatch(issue?.body ?? '', /It was never there/);
  });

  it('reads the body of an issue that has none as empty', async () => {
    const { host } = mutantsHost({ issues: [{ number: 3, labels: [], author: 'ann' }] });
    assert.equal(await host.issueBody('acme/web', 3), '');
  });
});
