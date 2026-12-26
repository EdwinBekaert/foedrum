// What a merged batch leaves behind: one open leftovers issue per target repository takes a section
// per batch, and a security finding stays out of it, in an issue of its own in the Brewery. The
// command log is the real one on a store in memory, the target's code host is the Brewery's marks on
// a fake GitHub API, the Brewery's issues are kept in memory, and no process starts.

import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { effectMarker } from '../../src/engine/claim-effects.ts';
import { type CommandLog, createCommandLog } from '../../src/engine/command-log.ts';
import type { Ending } from '../../src/engine/decide.ts';
import { type Driver, type DriverEffects, openDriver } from '../../src/engine/driver.ts';
import { effectKey } from '../../src/engine/effect-key.ts';
import { combineEffects } from '../../src/engine/effects.ts';
import type { EventStore } from '../../src/engine/event-store.ts';
import type { State } from '../../src/engine/fold.ts';
import type { MissingCapability } from '../../src/engine/handover.ts';
import { filedLeftovers, mutantsCapEffects } from '../../src/engine/mutants-cap.ts';
import { nipRefusal } from '../../src/engine/nipper.ts';
import { preExistingIssueEffects } from '../../src/engine/pre-existing-issues.ts';
import { pullRequestKey } from '../../src/engine/pull-request.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import { type StatusComments, statusEffects } from '../../src/engine/status-comment.ts';
import type { MutantRecord } from '../../src/schemas/events.ts';
import type { TastingFinding } from '../../src/schemas/out-doc.ts';
import { defaultLimits } from '../helpers/brewing.ts';
import { eventBuilders } from '../helpers/events.ts';
import type { FakeApiIssue } from '../helpers/fake-github-api.ts';
import { fakeLock } from '../helpers/fake-lock.ts';
import { type FakeRecipe, fakeRecipe, fakeRecipes } from '../helpers/fake-recipes.ts';
import {
  absent,
  approved,
  blocked,
  done,
  fixed,
  inPart,
  leftAsPreExisting,
} from '../helpers/follow-on-endings.ts';
import { breweryInMemory, filedOf, itemsOf } from '../helpers/leftovers.ts';
import { asksForChange, lived } from '../helpers/mutants-cap-endings.ts';
import { LEFTOVERS_ISSUE, type Lost, MUTANTS_ISSUE, mutantsHost } from '../helpers/mutants-host.ts';
import { written } from '../helpers/nip-issue.ts';
import { mutantRecord } from '../helpers/readings.ts';

const brewery = 'alice/brewery';
const target = 'acme/web';
const library = 'acme/lib';
const web = 'https://github.com/acme/web/pull/31';
const lib = 'https://github.com/acme/lib/pull/5';
/** A repository whose owner and name are as long as GitHub takes them. */
const farRepo = `${'o'.repeat(39)}/${'r'.repeat(100)}`;
const far = `https://github.com/${farRepo}/pull/31`;
/** The clock of the fake GitHub API too, so what it writes is newer than every batch's order. */
const now = new Date('2026-12-20T09:00:00.000Z');
/** When a batch is ordered: before every later command and every pass, which are at `now`. */
const orderedAt = new Date('2026-12-20T07:00:00.000Z');

/** Brett's survivors go back once, the two Tasters' findings and the audit's do too. */
const lined: FakeRecipe = {
  steps: ['implement', 'brett', 'acceptance', 'review', 'audit'],
  blockingBrett: ['brett'],
  routes: {
    brett: { findings: 'implement' },
    acceptance: { findings: 'implement' },
    review: { findings: 'implement' },
    audit: { findings: 'implement' },
  },
  maxRounds: 1,
  pullRequests: [web],
};
const recipes = fakeRecipes({
  lined: fakeRecipe(lined),
  // `review` of `secured` reads through the security lens after another one; that of `styled`
  // through another lens only.
  secured: fakeRecipe({ ...lined, lenses: { review: ['diff/correctness', 'diff/security'] } }),
  styled: fakeRecipe({ ...lined, lenses: { review: ['diff/correctness'] } }),
  both: fakeRecipe({ ...lined, pullRequests: [web, lib] }),
  fined: fakeRecipe({ steps: ['implement', 'fine'], pullRequests: [web] }),
  far: fakeRecipe({ steps: ['implement', 'fine'], pullRequests: [far] }),
});

/** A finding there before the change. */
const old: TastingFinding = {
  file: 'src/old.ts',
  line: 9,
  severity: 'minor',
  lens: 'diff/correctness',
  why: 'The retry loop sleeps without a jitter',
  introduced: false,
  confidence: 0.5,
};
const { lens: _lens, ...unlensed } = old;
/** A security finding there before the change. */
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
  capability: 'A repository of its own for a Brewery order',
  file: 'src/order.ts',
  line: 12,
};
const clamp = mutantRecord({
  file: 'src/clamp.ts',
  line: 7,
  original: 'if (n > 10) return 10;',
  replacement: 'if (n >= 10) return 10;',
  description: 'clamp at ten',
});

/** What one batch leaves, and where its attempts ran. */
interface Left {
  recipe?: string;
  findings?: TastingFinding[];
  unmet?: TastingFinding[];
  missing?: MissingCapability[];
  survivors?: MutantRecord[];
  repo?: string;
}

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

describe('the leftovers issue', () => {
  let store: EventStore;
  let log: CommandLog;
  const drivers: Driver[] = [];

  beforeEach(() => {
    store = openSqliteEventStore(':memory:');
    log = createCommandLog({ store, recipes });
  });
  afterEach(() => {
    for (const driver of drivers.splice(0)) driver.close();
    store.close();
  });

  const accept = (command: Parameters<CommandLog['issue']>[0]): void => {
    const decision = log.issue(
      command,
      'kind' in command && command.kind === 'order' ? orderedAt : now,
    );
    assert.equal(decision.kind, 'accepted', JSON.stringify(decision));
  };
  /** The scheduled attempt of `stepId`, started in a worktree of `repo` and ended. */
  const run = (
    batchId: string,
    stepId: string,
    ending: Ending,
    {
      mutants,
      missing,
      repo = target,
    }: {
      mutants?: readonly MutantRecord[];
      missing?: MissingCapability[];
      repo?: string;
    } = {},
  ): void => {
    const attempts = log.state().batches.get(batchId)?.steps.get(stepId)?.attempts;
    const attempt = Math.max(...(attempts?.keys() ?? []));
    assert.equal(attempts?.get(attempt)?.phase, 'scheduled', `${stepId} is scheduled`);
    const ref = { batchId, stepId, attempt };
    const worktree = { repo, path: `/w/${stepId}`, branch: stepId, commit: 'c'.repeat(40) };
    accept({
      kind: 'record',
      event: eventBuilders['step.started']({ at: '2026-12-20T08:00:00.000Z', ...ref, worktree }),
    });
    accept({
      kind: 'finish',
      ...ref,
      ending,
      ...(mutants === undefined ? {} : { mutants }),
      ...(missing === undefined ? {} : { missing }),
    });
  };
  const ordered = (batchId: string, recipe = 'lined'): void => {
    accept({ kind: 'order', batchId, order: { issue: Number(batchId.split('-')[0]) } });
    accept({ kind: 'route', batchId, recipe, reason: 'label', source: 'label' });
  };
  /** The pull requests of `batchId` open and merge. */
  const merge = (batchId: string, pullRequests: readonly string[] = [web]): void => {
    const key = effectKey.encode(pullRequestKey(batchId));
    accept({
      kind: 'record',
      event: eventBuilders['effect.applied']({ key, result: pullRequests[0] }),
    });
    for (const pullRequest of pullRequests) {
      accept({
        kind: 'record',
        event: eventBuilders['pull_request.ended']({ batchId, pullRequest, state: 'merged' }),
      });
    }
  };
  /** Batch `batchId` leaves `left` behind, and its pull request merged. */
  const shipped = (
    batchId: string,
    { recipe, findings = [], unmet = [], missing, survivors = [], repo = target }: Left = {},
  ): void => {
    ordered(batchId, recipe);
    run(batchId, 'implement', done(), { repo });
    if (survivors.length > 0) {
      run(batchId, 'brett', lived(survivors), { mutants: survivors, repo });
      run(batchId, 'implement', done(), { repo });
      run(batchId, 'brett', lived(survivors), { mutants: survivors, repo });
    } else {
      run(batchId, 'brett', done(), { mutants: [], repo });
    }
    run(batchId, 'acceptance', approved(unmet), {
      ...(missing === undefined ? {} : { missing }),
      repo,
    });
    run(batchId, 'review', approved(findings), { repo });
    run(batchId, 'audit', approved(), { repo });
    merge(batchId);
  };

  /** The filing effects over a target and a Brewery of their own. */
  const hosts = ({
    issues = [],
    lost = {},
    subOrderLines = 1500,
  }: {
    issues?: FakeApiIssue[];
    lost?: Lost;
    subOrderLines?: number;
  } = {}) => {
    const github = mutantsHost({ issues, lost });
    const inBrewery = breweryInMemory();
    /** Effects of their own, as after a restart. */
    const effects = (): DriverEffects =>
      combineEffects(
        preExistingIssueEffects({ host: inBrewery.host, brewery, recipes }),
        mutantsCapEffects({ host: github.host, recipes, subOrderLines }),
      );
    return { github, inBrewery, effects };
  };
  /** Applies each effect of `batchId` due that the ledger does not hold, as a driver's pass does. */
  const pass = async (
    effects: DriverEffects,
    batchId: string,
    state: State = log.state(),
  ): Promise<void> => {
    for (const key of effects.due(state, batchId)) {
      const encoded = effectKey.encode(key);
      if (log.state().effects.has(encoded)) continue;
      const found = await effects.target.find(encoded);
      const result = found === undefined ? await effects.target.apply(encoded) : found.result;
      accept({ kind: 'record', event: eventBuilders['effect.applied']({ key: encoded, result }) });
    }
  };
  const bodyOf = (issue: FakeApiIssue | undefined): string => issue?.body ?? '';
  /** `body` from its first batch's heading on: what the batches wrote, not the text above. */
  const sectionOf = (body: string): string => {
    const at = body.indexOf('### Batch ');
    assert.ok(at >= 0, body);
    return body.slice(at);
  };
  const occurrences = (text: string, part: string): number => text.split(part).length - 1;
  /** A leftovers issue as a person finds it open, with `more` on top. */
  const openIssue = (more: Partial<FakeApiIssue> = {}): FakeApiIssue => ({
    number: 7,
    labels: ['foedrum:leftovers'],
    author: 'ann',
    title: 'Leftovers',
    body: `Left by merged batches.\n\n${LEFTOVERS_ISSUE}`,
    ...more,
  });

  it("a merged batch's findings, missing items and mutants land in one section of the leftovers issue", async () => {
    shipped('12-1', {
      findings: [old],
      unmet: [inPart],
      missing: [capability],
      survivors: [clamp],
    });
    const { github, inBrewery, effects } = hosts();
    const filing = effects();
    const keys = filing.due(log.state(), '12-1').map((key) => effectKey.encode(key));
    await pass(filing, '12-1');

    assert.equal(github.issues().length, 1);
    const [issue] = github.issues();
    assert.deepStrictEqual(issue?.labels, ['foedrum:leftovers']);
    assert.deepStrictEqual([...(github.api.labels.get(target) ?? [])], ['foedrum:leftovers']);
    const body = bodyOf(issue);
    assert.ok(body.includes(LEFTOVERS_ISSUE), body);
    assert.equal(keys.filter((key) => body.includes(effectMarker(key))).length, 1, body);
    assert.equal(occurrences(body, '### Batch `12-1`'), 1, body);
    const section = sectionOf(body);
    assert.match(section, /acme\/web#31/);
    const wrong = section.indexOf('Already wrong');
    const missing = section.indexOf('Still missing');
    const mutants = section.indexOf('Mutants no test catches');
    assert.ok(wrong >= 0 && wrong < missing && missing < mutants, body);
    const items = itemsOf(body);
    assert.equal(items.length, 3, body);
    assert.match(items[0] ?? '', /src\/old\.ts:9/);
    const still = section.slice(missing, mutants);
    assert.match(still, /share the ordering code/);
    assert.match(still, /A repository of its own/);
    assert.match(section.slice(mutants), /^src\/clamp\.ts:7: [^\n]*clamp at ten$/m);
    assert.deepStrictEqual(inBrewery.issues, []);
  });

  it('writes each item with its place, severity, step and words, and why a finding was left', async () => {
    const made: TastingFinding = {
      file: 'src/new.ts',
      line: 3,
      severity: 'major',
      why: 'The flag is read twice',
      introduced: true,
      confidence: 0.9,
    };
    ordered('12-1');
    run('12-1', 'implement', done());
    run('12-1', 'brett', done(), { mutants: [] });
    run('12-1', 'acceptance', approved([inPart]), { missing: [capability] });
    run('12-1', 'review', blocked([made, old]));
    run('12-1', 'implement', done([fixed(made), leftAsPreExisting(old)]));
    run('12-1', 'brett', done(), { mutants: [] });
    run('12-1', 'acceptance', approved([inPart]));
    run('12-1', 'review', approved());
    run('12-1', 'audit', approved());
    merge('12-1');
    const { github, effects } = hosts();
    await pass(effects(), '12-1');
    const items = itemsOf(bodyOf(github.issues()[0]));
    assert.equal(items.length, 3, bodyOf(github.issues()[0]));
    const itemWith = (words: RegExp): string => items.find((item) => words.test(item)) ?? '';
    const wrong = itemWith(/without a jitter/);
    const unmet = itemWith(/share the ordering code/);
    const missing = itemWith(/A repository of its own/);
    for (const part of [/src\/old\.ts:9/, /minor/, /review/, /without a jitter/]) {
      assert.match(wrong, part);
    }
    assert.match(wrong, /It was never there/);
    for (const part of [/src\/status\.ts:40/, /minor/, /acceptance/, /share the ordering code/]) {
      assert.match(unmet, part);
    }
    for (const part of [/src\/order\.ts:12/, /acceptance/, /A repository of its own/]) {
      assert.match(missing, part);
    }
  });

  it('leaves out a list the batch has nothing for', async () => {
    shipped('12-1', { missing: [capability] });
    const { github, effects } = hosts();
    await pass(effects(), '12-1');
    const section = sectionOf(bodyOf(github.issues()[0]));
    assert.match(section, /Still missing/);
    assert.doesNotMatch(section, /Already wrong|Mutants no test catches/);
  });

  it('a second batch adds its section to the open leftovers issue and leaves the first as it is', async () => {
    shipped('12-1', { findings: [old] });
    const { github, effects } = hosts();
    await pass(effects(), '12-1');
    const first = bodyOf(github.issues()[0]);
    shipped('13-1', { unmet: [absent] });
    await pass(effects(), '13-1');
    assert.equal(github.issues().length, 1);
    const body = bodyOf(github.issues()[0]);
    assert.ok(body.startsWith(first), body);
    const section = body.slice(first.length);
    assert.match(section, /### Batch `13-1`/);
    assert.match(section, /add a --yaml flag/);
    assert.doesNotMatch(section, /without a jitter/);
  });

  it('a leftovers issue labelled to brew takes no more sections and a new one opens', async () => {
    shipped('12-1', { findings: [old] });
    const brewing = openIssue({ labels: ['foedrum:leftovers', 'foedrum:brew'] });
    const { github, effects } = hosts({ issues: [brewing] });
    await pass(effects(), '12-1');
    assert.equal(github.issues().length, 2);
    assert.equal(github.issues()[0]?.body, brewing.body);
    assert.deepStrictEqual(github.issues()[1]?.labels, ['foedrum:leftovers']);
    assert.match(bodyOf(github.issues()[1]), /without a jitter/);
  });

  it('lists again a finding that only an issue labelled to brew holds', async () => {
    const { github, effects } = hosts();
    shipped('12-1', { findings: [old] });
    await pass(effects(), '12-1');
    const [brewing] = github.issues();
    assert.ok(brewing);
    brewing.labels = ['foedrum:leftovers', 'foedrum:brew'];
    shipped('13-1', { findings: [old] });
    await pass(effects(), '13-1');
    assert.equal(github.issues().length, 2);
    assert.match(itemsOf(bodyOf(github.issues()[1])).join('\n'), /without a jitter/);
  });

  it('adds nothing to an open mutants issue, and opens a leftovers issue', async () => {
    shipped('12-1', { survivors: [clamp] });
    const mutantsIssue = openIssue({
      labels: ['enhancement'],
      title: 'Mutants',
      body: MUTANTS_ISSUE,
    });
    const { github, effects } = hosts({ issues: [mutantsIssue] });
    await pass(effects(), '12-1');
    assert.equal(github.issues().length, 2);
    assert.equal(github.issues()[0]?.body, MUTANTS_ISSUE);
    assert.deepStrictEqual(github.issues()[1]?.labels, ['foedrum:leftovers']);
    assert.match(bodyOf(github.issues()[1]), /clamp at ten/);
  });

  /** A finding there before the change in `src/<name>.ts`, with words of its own. */
  const found = (name: string): TastingFinding => ({
    ...old,
    file: `src/${name}.ts`,
    why: `The ${name} loop never ends`,
  });

  it('a full leftovers issue takes no more sections and a new one opens', async () => {
    // 250 changed lines: an item counts 100, a mutant 50.
    const { github, effects } = hosts({ subOrderLines: 250 });
    shipped('12-1', { findings: [found('first')], survivors: [clamp] });
    await pass(effects(), '12-1');
    shipped('13-1', { findings: [found('second')] });
    await pass(effects(), '13-1');
    assert.equal(github.issues().length, 1, 'exactly full');
    const other = mutantRecord({ ...clamp, file: 'src/limit.ts' });
    shipped('14-1', { survivors: [other] });
    await pass(effects(), '14-1');
    assert.equal(github.issues().length, 2);
    assert.doesNotMatch(bodyOf(github.issues()[0]), /src\/limit\.ts/);
    assert.match(bodyOf(github.issues()[1]), /^src\/limit\.ts:7: /m);
    assert.ok(bodyOf(github.issues()[1]).includes(LEFTOVERS_ISSUE));
  });

  it('opens an issue of its own for a batch with more than fits, its section not split', async () => {
    const { github, effects } = hosts({ subOrderLines: 150 });
    shipped('12-1', { findings: [found('first')] });
    await pass(effects(), '12-1');
    shipped('13-1', { findings: [found('second'), found('third'), found('fourth')] });
    await pass(effects(), '13-1');
    assert.equal(github.issues().length, 2);
    assert.equal(itemsOf(bodyOf(github.issues()[0])).length, 1);
    assert.equal(itemsOf(bodyOf(github.issues()[1])).length, 3);
    assert.equal(occurrences(bodyOf(github.issues()[1]), '### Batch `13-1`'), 1);
  });

  it('files a batch whose items are together longer than GitHub takes', async () => {
    const many = Array.from({ length: 40 }, (_, at) => ({
      file: `test/case${at + 1}.test.ts`,
      why: 'long words '.repeat(200),
    }));
    ordered('12-1', 'fined');
    run('12-1', 'implement', done());
    run('12-1', 'fine', {
      kind: 'succeeded',
      output: {
        status: 'done',
        summary: 'Fined',
        assumptions: [],
        unchanged: 'Already small',
        testFindings: many,
      },
    });
    merge('12-1');
    const { github, effects } = hosts();
    const api = github.api;
    const filing = effects();
    const keys = filing.due(log.state(), '12-1').map((key) => effectKey.encode(key));
    await pass(filing, '12-1');
    assert.equal(github.issues().length, 1, api.requests.join('\n'));
    const body = bodyOf(github.issues()[0]);
    assert.ok(body.length <= 65_536, String(body.length));
    assert.match(body, /test\/case1\.test\.ts/);
    // Every finding is either listed or counted among those left out.
    const listed = many.filter(({ file }) => body.includes(file)).length;
    const leftOut = Number(/\b(\d+) more\b/.exec(body)?.[1] ?? 0);
    assert.equal(listed + leftOut, many.length, `${listed} listed, ${leftOut} left out`);
    assert.ok(body.includes(LEFTOVERS_ISSUE));
    assert.ok(keys.some((key) => body.includes(effectMarker(key))));
  });

  it('opens an issue GitHub takes for a batch that fills its room to the last character: regression test', async () => {
    // A long repository name and batch id, as they are in the text around the items too.
    const words = (length: number): string => 'long words '.repeat(200).slice(0, length);
    /** The body of the issue that batch `probe` opens, its last finding `length` characters long. */
    const opened = async (probe: number, length: number): Promise<string> => {
      const batchId = `12-${probe}-`.padEnd(60, 'x');
      const full = Array.from({ length: 32 }, (_, at) => ({
        file: `test/case${at + 10}.test.ts`,
        why: words(1900),
      }));
      ordered(batchId, 'far');
      // What never fits after the findings, so the section ends with a count.
      const missing = [{ ...capability, capability: words(300) }];
      run(batchId, 'implement', done(), { repo: farRepo, missing });
      run(
        batchId,
        'fine',
        {
          kind: 'succeeded',
          output: {
            status: 'done',
            summary: 'Fined',
            assumptions: [],
            unchanged: 'Already small',
            testFindings: [...full, { file: 'test/last.test.ts', why: words(length) }],
          },
        },
        { repo: farRepo },
      );
      merge(batchId, [far]);
      const { github, effects } = hosts();
      await pass(effects(), batchId);
      const issues = github.api.issues[farRepo] ?? [];
      assert.equal(issues.length, 1);
      return bodyOf(issues[0]);
    };
    const holdsLast = (body: string): boolean => body.includes('test/last.test.ts');
    let fits = 10;
    let tooLong = 2000;
    let fullest = await opened(1, fits);
    assert.ok(holdsLast(fullest), 'a short last finding is listed');
    assert.ok(!holdsLast(await opened(2, tooLong)), 'a long last finding is counted');
    for (let probe = 3; tooLong - fits > 1; probe += 1) {
      const length = Math.floor((fits + tooLong) / 2);
      const body = await opened(probe, length);
      if (holdsLast(body)) {
        fits = length;
        fullest = body;
      } else {
        tooLong = length;
      }
    }
    assert.match(fullest, /^and 1 more, which did not fit in an issue\.$/m);
    assert.ok(fullest.length <= 65_536, `${fullest.length} characters`);
  });

  it('a finding the open leftovers issue already holds is not added again', async () => {
    const { github, effects } = hosts();
    shipped('12-1', { findings: [old] });
    await pass(effects(), '12-1');
    shipped('13-1', { findings: [old, found('other')] });
    await pass(effects(), '13-1');
    assert.equal(github.issues().length, 1);
    const body = bodyOf(github.issues()[0]);
    assert.equal(occurrences(body, 'without a jitter'), 1, body);
    assert.equal(itemsOf(body).length, 2, body);
    assert.match(body, /The other loop never ends/);
  });

  /** The items of the one leftovers issue after `first` and then `second` were filed. */
  const afterTwo = async (first: Left, second: Left): Promise<string[]> => {
    const { github, effects } = hosts();
    shipped('12-1', first);
    await pass(effects(), '12-1');
    shipped('13-1', second);
    await pass(effects(), '13-1');
    assert.equal(github.issues().length, 1);
    return itemsOf(bodyOf(github.issues()[0]));
  };

  it('leaves out a held finding whose words the issue shows escaped or cut', async () => {
    const marked = { ...old, why: 'Ping @alice about <b>this</b> loop\nand the one after it' };
    const long = { ...found('long'), why: 'a very long remark '.repeat(150) };
    const items = await afterTwo(
      { findings: [marked, long] },
      { findings: [marked, long, found('other')] },
    );
    assert.equal(items.length, 3, items.join('\n'));
    assert.match(items[2] ?? '', /The other loop never ends/);
  });

  it('adds a finding with the words of a held one at another place', async () => {
    const items = await afterTwo({ findings: [old] }, { findings: [{ ...old, line: 90 }] });
    assert.equal(items.length, 2);
    assert.match(items[1] ?? '', /src\/old\.ts:90/);
  });

  it('adds a finding at the place of a held one with other words', async () => {
    const other = { ...old, why: 'The retry loop has no limit' };
    const items = await afterTwo({ findings: [old] }, { findings: [other] });
    assert.equal(items.length, 2);
    assert.match(items[1] ?? '', /has no limit/);
  });

  it('adds an unmet item at the place and in the words of a held finding, as another kind', async () => {
    const unmet = { ...old, unmet: 'missing' } as TastingFinding;
    const items = await afterTwo({ findings: [old] }, { unmet: [unmet] });
    assert.equal(items.length, 2);
  });

  it('leaves out an item with no place whose words the open issue holds', async () => {
    const { file: _, line: _line, ...placeless } = absent;
    const items = await afterTwo(
      { unmet: [placeless] },
      { unmet: [placeless, { ...placeless, why: 'No decision record' }] },
    );
    assert.equal(items.length, 2);
    assert.match(items[1] ?? '', /No decision record/);
  });

  it('leaves out a missing capability the open issue holds at the same place', async () => {
    const other = { ...capability, capability: 'A queue of briefs' };
    const items = await afterTwo({ missing: [capability] }, { missing: [capability, other] });
    assert.equal(items.length, 2);
    assert.match(items[1] ?? '', /A queue of briefs/);
  });

  it('leaves out a finding a person ticked off, in the CRLF lines GitHub saves an edit in', async () => {
    const { github, effects } = hosts();
    shipped('12-1', { findings: [old] });
    await pass(effects(), '12-1');
    const [issue] = github.issues();
    assert.ok(issue);
    assert.match(bodyOf(issue), /^- \[ \] /m);
    issue.body = bodyOf(issue).replace('- [ ] ', '- [x] ').replace(/\n/g, '\r\n');
    shipped('13-1', { findings: [old, found('other')] });
    await pass(effects(), '13-1');
    assert.equal(github.issues().length, 1);
    assert.equal(occurrences(bodyOf(github.issues()[0]), 'without a jitter'), 1);
    assert.match(bodyOf(github.issues()[0]), /The other loop never ends/);
  });

  it('leaves out a mutant the open issue lists by its file and edit, whatever its line', async () => {
    const moved = { ...clamp, line: 19 };
    const other = mutantRecord({
      ...clamp,
      replacement: 'if (n > 10) return 11;',
      description: 'clamp past ten',
    });
    const { github, effects } = hosts();
    shipped('12-1', { survivors: [clamp] });
    await pass(effects(), '12-1');
    shipped('13-1', { survivors: [moved, other] });
    await pass(effects(), '13-1');
    assert.equal(github.issues().length, 1);
    const body = bodyOf(github.issues()[0]);
    assert.equal(occurrences(body, 'clamp at ten'), 1, body);
    assert.match(body, /clamp past ten/);
  });

  it('leaves out a mutant the open issue lists that the next batch kept from an earlier round', async () => {
    const other = mutantRecord({
      ...clamp,
      replacement: 'if (n > 10) return 11;',
      description: 'clamp past ten',
    });
    const { github, effects } = hosts();
    shipped('12-1', { survivors: [clamp] });
    await pass(effects(), '12-1');
    shipped('13-1', { survivors: [{ ...clamp, keptFrom: 1 }, other] });
    await pass(effects(), '13-1');
    const body = bodyOf(github.issues()[0]);
    assert.match(body, /clamp past ten/);
    assert.equal(occurrences(body, 'clamp at ten'), 1, body);
  });

  /** The body after a batch left `held`, and the next one `again` and another mutant of that line. */
  const afterMutants = async (held: MutantRecord, again: MutantRecord): Promise<string> => {
    const other = mutantRecord({
      ...clamp,
      replacement: 'if (n > 10) return 11;',
      description: 'clamp past ten',
    });
    const { github, effects } = hosts();
    shipped('12-1', { survivors: [held] });
    await pass(effects(), '12-1');
    shipped('13-1', { survivors: [again, other] });
    await pass(effects(), '13-1');
    assert.equal(github.issues().length, 1);
    const body = bodyOf(github.issues()[0]);
    assert.match(body, /clamp past ten/);
    return body;
  };

  it('leaves out a held mutant whose bug the next batch words otherwise: regression test', async () => {
    const body = await afterMutants(clamp, { ...clamp, description: 'ten is let through' });
    assert.match(body, /clamp at ten/);
    assert.doesNotMatch(body, /ten is let through/);
  });

  for (const [what, text] of [
    ['a comment marker', '<!-- ten -->'],
    ['a long run of backticks', '`'.repeat(20)],
  ] as const) {
    it(`leaves out a held mutant whose edit has ${what}, which the issue shows otherwise: regression test`, async () => {
      const marked = { ...clamp, original: `if (n > 10) return '${text}';` };
      const body = await afterMutants(marked, marked);
      assert.ok(!body.includes(text), body);
      assert.equal(occurrences(body, 'clamp at ten'), 1, body);
    });
  }

  it('counts a finding a later round raised again once', async () => {
    ordered('12-1');
    run('12-1', 'implement', done());
    run('12-1', 'brett', done(), { mutants: [] });
    run('12-1', 'acceptance', approved());
    run('12-1', 'review', approved([old]));
    run('12-1', 'audit', asksForChange);
    run('12-1', 'implement', done());
    run('12-1', 'brett', done(), { mutants: [] });
    run('12-1', 'acceptance', approved());
    run('12-1', 'review', approved([old]));
    run('12-1', 'audit', approved());
    merge('12-1');
    const { github, effects } = hosts();
    await pass(effects(), '12-1');
    assert.equal(itemsOf(bodyOf(github.issues()[0])).length, 1);
  });

  it('writes a remark two Tasters of one batch raised at one place once', async () => {
    ordered('12-1');
    run('12-1', 'implement', done());
    run('12-1', 'brett', done(), { mutants: [] });
    run('12-1', 'acceptance', approved([old]));
    run('12-1', 'review', approved([old]));
    run('12-1', 'audit', approved());
    merge('12-1');
    const { github, effects } = hosts();
    await pass(effects(), '12-1');
    assert.equal(itemsOf(bodyOf(github.issues()[0])).length, 1);
  });

  it('a restart between the write and the ledger adds no second section', async () => {
    const { github, effects } = hosts({ lost: { update: true } });
    shipped('12-1', { findings: [old] });
    await pass(effects(), '12-1');
    shipped('13-1', { unmet: [absent] });
    await assert.rejects(pass(effects(), '13-1'), /killed before the answer came/);
    // Each pass with its own effects, as after a restart.
    await pass(effects(), '13-1');
    await pass(effects(), '13-1');
    assert.equal(github.issues().length, 1);
    const body = bodyOf(github.issues()[0]);
    assert.equal(occurrences(body, '### Batch `13-1`'), 1, body);
    assert.equal(occurrences(body, 'add a --yaml flag'), 1, body);
  });

  /** Batch `12-1` leaves two items in the target and one in the library, and both merged. */
  const shippedInTwo = (): void => {
    ordered('12-1', 'both');
    run('12-1', 'implement', done(), { missing: [capability] });
    run('12-1', 'brett', done(), { mutants: [] });
    run('12-1', 'acceptance', approved([absent]), { repo: library });
    run('12-1', 'review', approved([old]));
    run('12-1', 'audit', approved());
    merge('12-1', [web, lib]);
  };

  it('a batch of two repositories adds to each only what it left there', async () => {
    shippedInTwo();
    const { github, effects } = hosts();
    await pass(effects(), '12-1');
    const bodiesIn = (repo: string): string =>
      (github.api.issues[repo] ?? []).map(bodyOf).join('\n');
    const inWeb = bodiesIn(target);
    const inLib = bodiesIn(library);
    assert.equal(github.api.issues[target]?.length, 1);
    assert.equal(github.api.issues[library]?.length, 1);
    assert.match(inWeb, /A repository of its own/);
    assert.match(inWeb, /without a jitter/);
    assert.match(inWeb, /acme\/web#31/);
    assert.doesNotMatch(inWeb, /add a --yaml flag|acme\/lib/);
    assert.match(inLib, /add a --yaml flag/);
    assert.match(inLib, /acme\/lib#5/);
    assert.doesNotMatch(inLib, /A repository of its own|without a jitter|acme\/web/);
  });

  it('puts what attempts left in two spellings of a repository in one section', async () => {
    ordered('12-1');
    run('12-1', 'implement', done());
    run('12-1', 'brett', done(), { mutants: [] });
    run('12-1', 'acceptance', approved([absent]), { repo: 'Acme/Web' });
    run('12-1', 'review', approved([old]));
    run('12-1', 'audit', approved());
    merge('12-1');
    const { github, effects } = hosts();
    await pass(effects(), '12-1');
    assert.equal(github.issues().length, 1);
    const body = bodyOf(github.issues()[0]);
    assert.equal(occurrences(body, '### Batch `12-1`'), 1, body);
    assert.equal(itemsOf(body).length, 2, body);
  });

  it('leaves a secret out of an item and shows a mention and markup as text', async () => {
    const key = ['ghp', 'a1B2'.repeat(9)].join('_');
    const finding = { ...old, why: 'Ping @alice about <b>this</b> loop' };
    ordered('12-1');
    run('12-1', 'implement', done());
    run('12-1', 'brett', done(), { mutants: [] });
    run('12-1', 'acceptance', approved());
    run('12-1', 'review', blocked([{ ...finding, severity: 'major', introduced: true }]));
    run(
      '12-1',
      'implement',
      done([{ ...leftAsPreExisting(finding), why: `The key ${key} was there` }]),
    );
    run('12-1', 'brett', done(), { mutants: [] });
    run('12-1', 'acceptance', approved());
    run('12-1', 'review', approved());
    run('12-1', 'audit', approved());
    merge('12-1');
    const { github, effects } = hosts();
    await pass(effects(), '12-1');
    const body = bodyOf(github.issues()[0]);
    assert.match(body, /Ping &#64;alice about &lt;b&gt;this&lt;\/b&gt; loop/);
    assert.match(body, /looks like a secret/);
    assert.doesNotMatch(body, /ghp_|@alice|<b>/);
  });

  it("keeps a marker in an item's words from passing as one of the engine's", async () => {
    const planted = effectMarker('["13-1","planted"]');
    shipped('12-1', {
      findings: [{ ...old, why: `${planted} ${LEFTOVERS_ISSUE} planted words` }],
    });
    const { github, effects } = hosts();
    await pass(effects(), '12-1');
    const body = bodyOf(github.issues()[0]);
    assert.match(body, /planted words/);
    assert.ok(!body.includes(planted), body);
    assert.equal(occurrences(body, LEFTOVERS_ISSUE), 1, body);
  });

  it('has the Barkeeper’s nip refuse the leftovers issue, markers in its middle and at its end, and the pre-existing issue', async () => {
    shipped('12-1', { findings: [leak, old] });
    const { github, inBrewery, effects } = hosts();
    await pass(effects(), '12-1');
    shipped('13-1', { unmet: [absent] });
    await pass(effects(), '13-1');
    const leftovers = bodyOf(github.issues()[0]);
    const [preExisting] = inBrewery.issues;
    assert.equal(occurrences(leftovers, '<!-- foedrum:["'), 2, leftovers);
    assert.ok(preExisting);
    for (const body of [leftovers, preExisting.body]) {
      const refusal = nipRefusal('#7', written({ body }), {
        users: ['ann'],
        everyComment: false,
        archived: new Set(),
      });
      assert.match(refusal ?? '', /Foedrum/, body);
    }
  });

  it('keeps a finding of the security lens out of the leftovers issue and opens a Brewery issue for it', async () => {
    shipped('12-1', { findings: [leak, old] });
    const { github, inBrewery, effects } = hosts();
    await pass(effects(), '12-1');
    assert.equal(github.issues().length, 1);
    const body = bodyOf(github.issues()[0]);
    assert.match(body, /without a jitter/);
    assert.doesNotMatch(body, /compares loosely|session\.ts/);
    assert.doesNotMatch(sectionOf(body), /security|Brewery/i);
    assert.equal(inBrewery.issues.length, 1);
    assert.match(inBrewery.issues[0]?.body ?? '', /compares loosely/);
    assert.deepStrictEqual(inBrewery.issues[0]?.labels, ['foedrum:pre-existing']);
  });

  /** The one finding went to the Brewery, and the target's issue holds the capability alone. */
  const assertKeptOut = (
    inBrewery: ReturnType<typeof breweryInMemory>,
    github: ReturnType<typeof mutantsHost>,
  ): void => {
    assert.equal(inBrewery.issues.length, 1);
    assert.match(inBrewery.issues[0]?.body ?? '', /without a jitter/);
    assert.equal(github.issues().length, 1);
    const body = bodyOf(github.issues()[0]);
    assert.match(body, /A repository of its own/);
    assert.doesNotMatch(body, /without a jitter|old\.ts/);
  };

  it('a pre-existing finding of a step that runs the security lens counts as a security finding', async () => {
    shipped('12-1', { recipe: 'secured', findings: [unlensed], missing: [capability] });
    const { github, inBrewery, effects } = hosts();
    await pass(effects(), '12-1');
    assertKeptOut(inBrewery, github);
  });

  it('files a finding with no lens of a step of another lens in the leftovers issue', async () => {
    shipped('12-1', { recipe: 'styled', findings: [unlensed] });
    const { github, inBrewery, effects } = hosts();
    await pass(effects(), '12-1');
    assert.match(bodyOf(github.issues()[0]), /without a jitter/);
    assert.deepStrictEqual(inBrewery.issues, []);
  });

  it('reads the step lens of the recipe the attempt ran under, not one chosen since', async () => {
    shipped('12-1', { recipe: 'secured', findings: [unlensed], missing: [capability] });
    const state = log.state();
    const batch = state.batches.get('12-1');
    assert.ok(batch?.recipe);
    const rechosen = { ...batch, recipe: { ...batch.recipe, name: 'styled' } };
    const { github, inBrewery, effects } = hosts();
    await pass(effects(), '12-1', {
      ...state,
      batches: new Map(state.batches).set('12-1', rechosen),
    });
    assertKeptOut(inBrewery, github);
  });

  /** A driver over the filing effects and the status comment, and what it wrote. */
  const driven = async () => {
    const { github, effects } = hosts();
    const { comments, latest } = commentsInMemory();
    const driver = await openDriver({
      store,
      runner: { start: () => assert.fail('no attempt starts'), progress: () => undefined },
      recipes,
      clock: () => now,
      lock: () => fakeLock('cellar'),
      takes: () => true,
      stateBranch: { flush: async () => ({ kind: 'unchanged' }) },
      limits: () => defaultLimits,
      effects: combineEffects(
        effects(),
        statusEffects({ brewery, comments, recipes, clock: () => now }),
      ),
      report: () => {},
    });
    drivers.push(driver);
    const shown = (batchId: string): boolean | undefined =>
      createCommandLog({ store, recipes }).state().batches.get(batchId)?.endShown;
    return { driver, github, latest, shown };
  };

  it('links the leftovers issue once in the status comment, with the number of items', async () => {
    shipped('12-1', { findings: [old], unmet: [inPart], missing: [capability] });
    const { driver, github, latest, shown } = await driven();
    await driver.tick();
    await driver.tick();
    const [issue] = github.issues();
    assert.ok(issue);
    const filed = filedOf(latest());
    assert.equal(filed.length, 1, latest());
    assert.match(filed[0] ?? '', new RegExp(`acme/web#${issue.number}\\b`));
    assert.match(filed[0] ?? '', /\b3 items\b/);
    assert.equal(shown('12-1'), true);
  });

  it("links each repository's leftovers issue in the status comment, with its own number of items", async () => {
    shippedInTwo();
    const { driver, github, latest } = await driven();
    await driver.tick();
    await driver.tick();
    const filed = filedOf(latest());
    assert.equal(filed.length, 2, latest());
    for (const [repo, count] of [
      [target, /\b2 items\b/],
      [library, /\b1 items?\b/],
    ] as const) {
      const [issue] = github.api.issues[repo] ?? [];
      assert.ok(issue, `an issue in ${repo}`);
      const link = new RegExp(`${repo}#${issue.number}\\b`);
      const lines = filed.filter((line) => link.test(line));
      assert.equal(lines.length, 1, latest());
      assert.match(lines[0] ?? '', count);
    }
  });

  it('counts in the status comment only the items a batch added, not one the issue held', async () => {
    shipped('12-1', { findings: [old] });
    const { driver, latest } = await driven();
    await driver.tick();
    await driver.tick();
    shipped('13-1', { findings: [old, found('other')] });
    await driver.tick();
    await driver.tick();
    assert.ok(latest().includes('13-1'), latest());
    const filed = filedOf(latest());
    assert.equal(filed.length, 1, latest());
    assert.match(filed[0] ?? '', /\b1 items?\b/);
  });

  it('counts each mutant a batch added among the items in the status comment', async () => {
    const other = mutantRecord({ ...clamp, file: 'src/limit.ts' });
    shipped('12-1', { findings: [old], survivors: [clamp, other] });
    const { driver, latest } = await driven();
    await driver.tick();
    await driver.tick();
    const filed = filedOf(latest());
    assert.equal(filed.length, 1, latest());
    assert.match(filed[0] ?? '', /\b3 items\b/);
  });

  it('counts after a restart the items of its own section alone in the status comment', async () => {
    const { effects } = hosts({ lost: { update: true } });
    shipped('12-1', { findings: [old] });
    await pass(effects(), '12-1');
    shipped('13-1', { unmet: [absent] });
    await assert.rejects(pass(effects(), '13-1'), /killed before the answer came/);
    await pass(effects(), '13-1');
    const { driver, latest } = await driven();
    await driver.tick();
    await driver.tick();
    assert.ok(latest().includes('13-1'), latest());
    const filed = filedOf(latest());
    assert.equal(filed.length, 1, latest());
    assert.match(filed[0] ?? '', /\b1 item\b/);
  });

  it('counts no mutant in the status comment for a place a finding was left with', async () => {
    const reason = 'It was there since src/old.ts:4: the first commit';
    ordered('12-1');
    run('12-1', 'implement', done());
    run('12-1', 'brett', done(), { mutants: [] });
    run('12-1', 'acceptance', approved());
    run('12-1', 'review', blocked([{ ...old, severity: 'major', introduced: true }]));
    run('12-1', 'implement', done([{ ...leftAsPreExisting(old), why: reason }]));
    run('12-1', 'brett', done(), { mutants: [] });
    run('12-1', 'acceptance', approved());
    run('12-1', 'review', approved());
    run('12-1', 'audit', approved());
    merge('12-1');
    const { driver, github, latest } = await driven();
    await driver.tick();
    await driver.tick();
    assert.match(bodyOf(github.issues()[0]), /^ {2}Left as pre-existing: .*old\.ts:4: /m);
    const filed = filedOf(latest());
    assert.equal(filed.length, 1, latest());
    assert.match(filed[0] ?? '', /\b1 item\b/);
  });

  it('counts after a restart none of the items a later batch added below its section', async () => {
    const { effects } = hosts({ lost: { update: true } });
    shipped('12-1', { findings: [old] });
    await pass(effects(), '12-1');
    shipped('13-1', { findings: [found('second')] });
    await assert.rejects(pass(effects(), '13-1'), /killed before the answer came/);
    shipped('14-1', { findings: [found('third'), found('fourth')] });
    await pass(effects(), '14-1');
    await pass(effects(), '13-1');
    const state = log.state();
    const batch = state.batches.get('13-1');
    assert.ok(batch);
    assert.deepStrictEqual(
      filedLeftovers(state, batch, recipes).map(({ items }) => items),
      [1],
    );
  });

  it('says under Filed in the status comment only that an issue opened in the Brewery for a security finding', async () => {
    shipped('12-1', { findings: [leak] });
    const { driver, latest, shown } = await driven();
    await driver.tick();
    await driver.tick();
    const filed = filedOf(latest());
    assert.equal(filed.length, 1, latest());
    assert.match(filed[0] ?? '', /#70\b/);
    assert.match(filed[0] ?? '', /Brewery/);
    assert.doesNotMatch(filed[0] ?? '', /compares loosely|session\.ts|security|minor/i);
    assert.equal(shown('12-1'), true);
  });

  it('ends a batch whose every item the open issue already holds, and opens no other', async () => {
    shipped('12-1', { findings: [old] });
    const { driver, github, latest, shown } = await driven();
    await driver.tick();
    await driver.tick();
    shipped('13-1', { findings: [old] });
    await driver.tick();
    await driver.tick();
    assert.equal(github.issues().length, 1);
    assert.equal(occurrences(bodyOf(github.issues()[0]), 'without a jitter'), 1);
    assert.equal(shown('13-1'), true);
    // Its status comment claims no item as filed.
    assert.ok(latest().includes('13-1'), latest());
    assert.doesNotMatch(filedOf(latest()).join('\n'), /\b[1-9]\d* items?\b/);
  });
});
