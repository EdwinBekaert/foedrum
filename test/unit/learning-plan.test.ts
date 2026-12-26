// The changes the answered list of a learning batch makes, as the driver wiring plans them for the
// writeLearnings action: the batch's latest list, its accepted numbers, the date of the
// clock and the files each destination holds at its base. Recorded events folded, no process.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { learningDestinations, learningPlan } from '../../src/cli/driver-wiring.ts';
import type { ServeSetup } from '../../src/cli/serve-config.ts';
import type { AttemptRef } from '../../src/engine/attempt-key.ts';
import { fold, type State } from '../../src/engine/fold.ts';
import type {
  LearningDestination,
  LearningWorktree,
} from '../../src/engine/learning-pull-requests.ts';
import type { Event } from '../../src/schemas/events.ts';
import { answeredList, repitchOrdered } from '../helpers/answered-list.ts';
import { fakeBranchPush } from '../helpers/fake-branch-push.ts';
import { cite, proposalOf } from '../helpers/learning-store.ts';
import { serveFixture } from '../helpers/serve-fixture.ts';

const source = cite('1-1');
const proposals = [
  proposalOf('first-rule', 'A first rule', [source]),
  proposalOf('second-rule', 'A second rule', [source]),
];
const ref = { batchId: '9-1', stepId: 'write-learnings', attempt: 1 };
const stateOf = (events: Event[]) => fold([...repitchOrdered('9-1', 9), ...events]);

const worktree: LearningWorktree = {
  open: async () => '/work',
  write: async () => {},
  read: async () => undefined,
  commit: async () => 'c'.repeat(40),
};
const destinationOf = (repo: string): LearningDestination => ({
  repo,
  base: 'main',
  worktree,
  push: fakeBranchPush(),
});

describe('learningPlan', () => {
  const f = serveFixture();
  const today = new Date('2026-12-24T10:00:00.000Z');
  const said: string[] = [];

  /** The plan of an attempt as the action has it: the files at the bases are read first. */
  const planning =
    ({ plan, bases }: ReturnType<typeof learningPlan>) =>
    async (state: State, of: AttemptRef) => {
      if (bases.unread(state, of)) await bases.read(of);
      return plan(state, of);
    };

  /** A Brewery and two repositories: `acme/web` keeps its rules itself, `acme/api` in the Brewery. */
  const wired = (held: Record<string, Record<string, string>> = {}) => {
    const [web] = f.setup.repositories;
    assert.ok(web !== undefined, 'the setup holds no repository');
    const setup: ServeSetup = {
      ...f.setup,
      repositories: [web, { ...web, repo: 'acme/api', houseYeast: 'brewery' }],
    };
    const brewery = destinationOf('Acme/Brewery');
    const repositories = [destinationOf('acme/web'), destinationOf('acme/api')];
    const files = new Map(
      [brewery, ...repositories].flatMap((each) => {
        const base = held[each.repo];
        return base === undefined ? [] : [[each, async () => base] as const];
      }),
    );
    return planning(
      learningPlan(
        setup,
        { brewery, repositories, files },
        () => today,
        (line) => said.push(line),
      ),
    );
  };

  it('writes the proposals the latest list of the batch accepted, and not the others', async () => {
    const state = stateOf(answeredList('9-1', 1, proposals, [2]));
    const { changes } = await wired()(state, ref);
    assert.deepStrictEqual(
      changes.map(({ repo, files }) => ({ repo, paths: files.map(({ path }) => path) })),
      [{ repo: 'brewery', paths: ['house-yeast/second-rule.md'] }],
    );
  });

  it('reads the latest list of a batch that was answered twice, not its first', async () => {
    const state = stateOf([
      ...answeredList('9-1', 1, proposals, [1]),
      ...answeredList('9-1', 2, proposals, [2]),
    ]);
    const { changes } = await wired()(state, ref);
    assert.deepStrictEqual(
      changes.flatMap(({ files }) => files.map(({ path }) => path)),
      ['house-yeast/second-rule.md'],
    );
  });

  it("dates a new rule with the clock's day", async () => {
    const { changes } = await wired()(stateOf(answeredList('9-1', 1, proposals, [1])), ref);
    assert.ok(changes[0]?.files[0]?.text.includes('"created": "2026-12-24"'), 'no created date');
  });

  it("reads each destination's files at its base: a rule the Brewery holds already is left out", async () => {
    const state = stateOf(answeredList('9-1', 1, proposals, [1]));
    const held = { 'Acme/Brewery': { 'house-yeast/first-rule.md': 'held' } };
    const { changes, leftOut } = await wired(held)(state, ref);
    assert.deepStrictEqual(changes, []);
    assert.match(leftOut[0]?.why ?? '', /house-yeast\/first-rule\.md exists at the base/);
  });

  it("reads a target repository's files at its base too: a rule it holds already is left out", async () => {
    const state = stateOf(
      answeredList(
        '9-1',
        1,
        [proposalOf('web-rule', 'A rule for web', [source], { repo: 'acme/web' })],
        [1],
      ),
    );
    const held = { 'acme/web': { '.foedrum/house-yeast/web-rule.md': 'held' } };
    const { changes, leftOut } = await wired(held)(state, ref);
    assert.deepStrictEqual(changes, []);
    assert.match(leftOut[0]?.why ?? '', /house-yeast\/web-rule\.md exists at the base/);
  });

  it('writes a rule to the repository named, or to the Brewery where that repository keeps its rules', async () => {
    const state = stateOf(
      answeredList(
        '9-1',
        1,
        [
          proposalOf('web-rule', 'A rule for web', [source], { repo: 'acme/web' }),
          proposalOf('api-rule', 'A rule for api', [source], { repo: 'acme/api' }),
        ],
        [1, 2],
      ),
    );
    const { changes } = await wired()(state, ref);
    assert.deepStrictEqual(
      changes
        .map(({ repo, files }) => ({ repo, paths: files.map(({ path }) => path) }))
        .sort((a, b) => a.repo.localeCompare(b.repo)),
      [
        { repo: 'acme/web', paths: ['.foedrum/house-yeast/web-rule.md'] },
        { repo: 'brewery', paths: ['house-yeast/acme/api/api-rule.md'] },
      ],
    );
  });

  it('plans an attempt once: a base that moves, or a day that turns, after its first plan changes nothing of it', async () => {
    const state = stateOf(answeredList('9-1', 1, proposals, [1]));
    let clock = today;
    const held: Record<string, string> = {};
    const brewery = destinationOf('Acme/Brewery');
    const plan = planning(
      learningPlan(
        f.setup,
        { brewery, repositories: [], files: new Map([[brewery, async () => ({ ...held })]]) },
        () => clock,
        () => {},
      ),
    );
    const first = await plan(state, ref);
    assert.equal(first.changes.length, 1);

    // The base now holds the rule the attempt is writing, and the clock is a day on.
    held['house-yeast/first-rule.md'] = 'held';
    clock = new Date('2026-12-25T10:00:00.000Z');
    assert.deepStrictEqual(await plan(state, ref), first);

    // Another attempt of the step, and another batch, read the base as it is then.
    const second = await plan(state, { ...ref, attempt: 2 });
    assert.deepStrictEqual(second.changes, []);
    assert.match(second.leftOut[0]?.why ?? '', /house-yeast\/first-rule\.md exists at the base/);
    const other = fold([...repitchOrdered('8-1', 8), ...answeredList('8-1', 1, proposals, [2])]);
    const otherPlan = await plan(other, { ...ref, batchId: '8-1' });
    assert.ok(otherPlan.changes[0]?.files[0]?.text.includes('"created": "2026-12-25"'));
  });

  it('says each accepted proposal it leaves out, with why, once for an attempt', async () => {
    said.length = 0;
    const state = stateOf(answeredList('9-1', 1, proposals, [1, 2]));
    const plan = wired({ 'Acme/Brewery': { 'house-yeast/first-rule.md': 'held' } });
    await plan(state, ref);
    await plan(state, ref);
    assert.deepStrictEqual(said, [
      'batch 9-1 leaves out the accepted proposal first-rule: house-yeast/first-rule.md exists at the base',
    ]);
  });

  it('reads no base for a batch with nothing accepted', () => {
    const brewery = destinationOf('Acme/Brewery');
    const { bases } = learningPlan(
      f.setup,
      { brewery, repositories: [], files: new Map([[brewery, async () => ({})]]) },
      () => today,
      () => {},
    );
    assert.equal(bases.unread(stateOf([]), ref), false);
    assert.equal(bases.unread(stateOf(answeredList('9-1', 1, proposals, [])), ref), false);
    assert.equal(bases.unread(stateOf(answeredList('9-1', 1, proposals, [1])), ref), true);
  });

  it('writes nothing for a batch that asked no list, as one whose every proposal was left out', async () => {
    assert.deepStrictEqual(await wired()(stateOf([]), ref), { changes: [], leftOut: [] });
  });
});

describe('learningDestinations: the files the clones read', () => {
  const f = serveFixture();
  const clone = () => ({ worktree, push: fakeBranchPush() });

  it('keeps the reader of each clone that has one, for the destination it gives, and none for a clone without', () => {
    const readBrewery = async () => ({ 'house-yeast/a.md': 'a' });
    const readWeb = async () => ({ 'house-yeast/b.md': 'b' });
    const shell = f.shell({
      learning: {
        brewery: () => ({ ...clone(), base: 'main', files: readBrewery }),
        repository: () => ({ ...clone(), files: readWeb }),
      },
    });
    const wired = learningDestinations(f.setup, shell) ?? assert.fail('no destinations');
    assert.equal(wired.files.get(wired.brewery), readBrewery);
    assert.equal(wired.files.get(wired.repositories[0] ?? assert.fail('no repository')), readWeb);

    const bare = f.shell({
      learning: { brewery: () => ({ ...clone(), base: 'main' }), repository: clone },
    });
    const none = learningDestinations(f.setup, bare) ?? assert.fail('no destinations');
    assert.equal(none.files.size, 0);
  });
});
