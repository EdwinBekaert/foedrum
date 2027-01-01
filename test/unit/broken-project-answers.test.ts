// The guards of the question about a repository's broken files that its story in
// broken-project-file.test.ts does not reach: which reply answers, which answers are refused, what
// a load names beyond its files, when a kept answer no longer holds, and what a stop lists. Pure:
// the log and GitHub are fakes.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { statusRow } from '../../src/cli/status.ts';
import { formatStuck } from '../../src/cli/stuck.ts';
import {
  askedWithAnswer,
  BROKEN_QUESTION,
  replaceable,
  replacementFor,
  waitsForAsker,
} from '../../src/engine/broken-project.ts';
import { type IssueReply, recordReplies } from '../../src/engine/broken-replies.ts';
import { type Command, type Context, decide } from '../../src/engine/decide.ts';
import { fold, type State } from '../../src/engine/fold.ts';
import {
  type BrokenProject,
  brokenProject,
  loadProject,
  withoutFiles,
} from '../../src/engine/project-files.ts';
import type { BreweryFiles } from '../../src/engine/recipe-files.ts';
import type { Recipes } from '../../src/engine/recipes.ts';
import { renderStatus } from '../../src/engine/status-comment.ts';
import { createGitHubClient } from '../../src/github/client.ts';
import { githubIssueComments } from '../../src/github/order-activity.ts';
import { createGitHubReads } from '../../src/github/reads.ts';
import {
  type Event,
  MAX_FILE_PROBLEM,
  MOST_BROKEN_FILES,
  type StuckReason,
} from '../../src/schemas/events.ts';
import { brewerFile, writerFile } from '../helpers/brewery-files.ts';
import { eventBuilders, recipeChosenBy } from '../helpers/events.ts';
import { fakeFetch } from '../helpers/fake-fetch.ts';
import { ghOver } from '../helpers/fake-gh.ts';
import { fakeRecipe, fakeRecipes, hour } from '../helpers/fake-recipes.ts';
import { ownFiles } from '../helpers/project-files.ts';
import { filesWith, GATED } from '../helpers/security-stocktake.ts';
import { lensFile, tastedRecipe, tasterFile } from '../helpers/shelf.ts';

const BASE = 'a'.repeat(40);
const ASKED = '2026-10-15T12:00:00.000Z';
const AFTER = '2026-10-15T12:00:01.000Z';
const MILD = { path: '.foedrum/recipes/mild.jsonc', problem: 'not JSON' };
const STOUT = {
  path: '.foedrum/recipes/stout.jsonc',
  problem: 'not JSON',
  instead: 'brewery' as const,
};

type Broken = Extract<StuckReason, { kind: 'broken_project' }>;

const reason = (more: Partial<Broken> = {}): Broken => ({
  kind: 'broken_project',
  repo: 'acme/web',
  commit: BASE,
  digest: 'd',
  files: [STOUT],
  more: 0,
  askedAt: ASKED,
  ...more,
});

/** Orders of Brewery issues 12 onwards, each asking with `stops`, as `b1`, `b2` and so on. */
const askingAll = (...stops: StuckReason[]): Event[] =>
  stops.flatMap((stop, index) => {
    const batchId = `b${index + 1}`;
    return [
      eventBuilders['batch.ordered']({ batchId, order: { issue: 12 + index } }),
      eventBuilders['batch.stuck']({ batchId, reason: stop, options: ['answer', 'cancel'] }),
    ];
  });

const reply = (more: Partial<IssueReply> = {}): IssueReply => ({
  id: 7,
  by: 'Ann',
  created: AFTER,
  updated: AFTER,
  body: '/foedrum answer again',
  ...more,
});

interface Pass {
  state?: State;
  comments?: (issue: number) => readonly IssueReply[];
  refuse?: (command: Command) => boolean;
  abort?: boolean;
  users?: string[];
}

/** One reading of the replies; what it issued, read, failed on and was refused. */
const read = async ({
  state = fold(askingAll(reason())),
  comments = () => [reply()],
  refuse = () => false,
  abort = false,
  users = ['ann'],
}: Pass) => {
  const issued: Command[] = [];
  const issues: number[] = [];
  const failures: string[] = [];
  const refusals: string[] = [];
  const stop = new AbortController();
  await recordReplies(
    {
      log: {
        state: () => state,
        issue: (issuable) => {
          // The reader issues a command as it is, never one built inside the transaction.
          const command = issuable as Command;
          issued.push(command);
          return refuse(command)
            ? { kind: 'refused', reason: 'no' }
            : { kind: 'accepted', events: [] };
        },
      },
      replies: async (_repo, issue) => {
        issues.push(issue);
        if (abort) stop.abort();
        return comments(issue);
      },
      brewery: 'acme/brewery',
      users,
      clock: () => new Date(AFTER),
      failed: (what) => failures.push(what),
      refused: (batchId, why) => refusals.push(`${batchId}: ${why}`),
    },
    stop.signal,
  );
  return { issued, issues, failures, refusals };
};

const answered = (word: string, id = 7) => ({
  kind: 'answer',
  batchId: 'b1',
  by: 'Ann',
  via: 'comment',
  answers: [{ q: BROKEN_QUESTION, answer: word }],
  reply: id,
});

describe('a reply about broken files', () => {
  it('answers with the word of a comment that is the command alone, spaces around it apart', async () => {
    const { issued } = await read({
      comments: () => [reply({ body: '  /foedrum answer replace\n' })],
    });

    assert.deepEqual(issued, [answered('replace')]);
  });

  for (const body of [
    'please /foedrum answer again',
    '/foedrum answer again now',
    '/foedrum answer again\nthanks',
    '/foedrum answer againn',
    '/foedrum  answer again',
    '/Foedrum answer again',
    'foedrum answer again',
    '/foedrum answer',
    '> /foedrum answer again',
  ]) {
    it(`takes nothing from ${JSON.stringify(body)}`, async () => {
      const { issued } = await read({ comments: () => [reply({ body })] });

      assert.deepEqual(issued, []);
    });
  }

  for (const [name, comment] of Object.entries({
    'of a deleted account': reply({ by: undefined }),
    'of a login outside users': reply({ by: 'mallory' }),
    'that was edited': reply({ updated: '2026-10-15T12:00:02.000Z' }),
    'made as the question was asked': reply({ created: ASKED, updated: ASKED }),
  })) {
    it(`takes nothing from a comment ${name}`, async () => {
      const { issued } = await read({ comments: () => [comment] });

      assert.deepEqual(issued, []);
    });
  }

  it('takes no reply up to the one that answered before, and the next one after it', async () => {
    const resumed = eventBuilders['batch.resumed']({
      batchId: 'b1',
      action: 'answer',
      routeBy: '2026-10-15T13:00:00.000Z',
      reply: 7,
    });
    const again = eventBuilders['batch.stuck']({
      batchId: 'b1',
      reason: reason(),
      options: ['answer', 'cancel'],
    });
    const state = fold([...askingAll(reason()), resumed, again]);

    const { issued } = await read({
      state,
      comments: () => [reply({ id: 6 }), reply(), reply({ id: 8 })],
    });

    assert.deepEqual(issued, [answered('again', 8)]);
  });

  it('says why a reply was not taken, tries the next, and stops at the first taken', async () => {
    const { issued, refusals } = await read({
      comments: () => [
        reply({ id: 7, body: '/foedrum answer replace' }),
        reply({ id: 8 }),
        reply({ id: 9, body: '/foedrum answer cancel' }),
      ],
      refuse: (command) => command.kind === 'answer' && command.answers[0]?.answer === 'replace',
    });

    assert.deepEqual(issued, [answered('replace'), answered('again', 8)]);
    assert.deepEqual(refusals, ['b1: the reply of Ann was not taken: no']);
  });

  it('says which issue could not be read, and reads the next one', async () => {
    const { issued, failures } = await read({
      state: fold(askingAll(reason(), reason({ repo: 'acme/app' }))),
      comments: (issue) => {
        if (issue === 12) throw new Error('GitHub is down');
        return [reply()];
      },
    });

    assert.deepEqual(failures, ['reading the replies on acme/brewery#12']);
    assert.deepEqual(issued, [{ ...answered('again'), batchId: 'b2' }]);
  });

  it('takes the reply of a user whose login users names with capitals', async () => {
    const { issued } = await read({ users: ['Ann'], comments: () => [reply({ by: 'ann' })] });

    assert.deepEqual(issued, [{ ...answered('again'), by: 'ann' }]);
  });

  it('answers nothing once it was told to stop', async () => {
    const { issued } = await read({ abort: true });

    assert.deepEqual(issued, []);
  });

  it('reads no issue of a batch that asks something else, nor of a claim with no Brewery issue', async () => {
    const other = fold([
      ...askingAll({ kind: 'routing', deadlineAt: ASKED }),
      eventBuilders['batch.ordered']({ batchId: 'web-3', order: { repo: 'acme/web', issue: 3 } }),
      eventBuilders['batch.stuck']({
        batchId: 'web-3',
        reason: reason(),
        options: ['answer', 'cancel'],
      }),
    ]);

    const { issues } = await read({ state: other });

    assert.deepEqual(issues, []);
  });
});

const context: Context = {
  now: new Date(AFTER),
  reminderMs: 48 * hour,
  routingMs: hour,
  recipes: fakeRecipes({}),
};

const decided = (stop: StuckReason, answers: readonly [string, string][], note?: string) =>
  decide(
    fold(askingAll(stop)),
    {
      kind: 'answer',
      batchId: 'b1',
      by: 'ada',
      via: 'terminal',
      answers: answers.map(([q, answer]) => ({ q, answer })),
      ...(note === undefined ? {} : { note }),
    },
    context,
  );

const refusal = (...given: Parameters<typeof decided>): string => {
  const decision = decided(...given);
  assert.equal(decision.kind, 'refused', JSON.stringify(decision));
  return decision.kind === 'refused' ? decision.reason : '';
};

describe('an answer about broken files that is refused', () => {
  it('is one to another question', () => {
    assert.match(refusal(reason(), [['why?', 'again']]), /asks one question/);
  });

  it('is two answers', () => {
    const both: [string, string][] = [
      [BROKEN_QUESTION, 'again'],
      [BROKEN_QUESTION, 'cancel'],
    ];

    assert.match(refusal(reason(), both), /asks one question/);
  });

  it('is another word', () => {
    assert.equal(
      refusal(reason(), [[BROKEN_QUESTION, 'yes']]),
      'answer again, replace or cancel, not "yes"',
    );
  });

  it('is replace where a file has no other version, which it names alone', () => {
    const why = refusal(reason({ files: [STOUT, MILD] }), [[BROKEN_QUESTION, 'replace']]);

    assert.equal(
      why,
      `batch b1 cannot replace: ${MILD.path} has no other version; answer again or cancel`,
    );
  });

  for (const [name, beyond] of Object.entries({
    'a problem of no file': { rest: ['two recipes of one name'] },
    'more broken files than are named': { more: 1 },
  })) {
    it(`is replace with ${name}`, () => {
      assert.match(
        refusal(reason(beyond), [[BROKEN_QUESTION, 'replace']]),
        /not all in files that could be replaced/,
      );
    });
  }

  it('carries a note', () => {
    assert.match(refusal(reason(), [[BROKEN_QUESTION, 'again']], 'fixed it'), /no brewer reads/);
  });
});

describe('the orders that waited for a question about broken files', () => {
  const OLD = '2026-10-15T13:00:00.000Z';
  const late: Context = { ...context, now: new Date('2026-10-16T12:00:00.000Z') };
  const NEW = '2026-10-16T13:00:00.000Z';
  const waiting = (batchId: string, order: { issue: number; repo?: string }): Event =>
    eventBuilders['batch.ordered']({ batchId, order, routeBy: OLD });

  /** The routing deadline of each waiting order once `command` answered the question late. */
  const deadlines = (command: Command): Record<string, string | undefined> => {
    const events = [
      ...askingAll(reason()),
      waiting('b2', { issue: 13 }),
      waiting('web-3', { repo: 'acme/web', issue: 3 }),
      waiting('app-5', { repo: 'acme/app', issue: 5 }),
    ];
    const decision = decide(fold(events), command, late);
    assert.ok(decision.kind === 'accepted', JSON.stringify(decision));
    const { batches } = fold([...events, ...decision.events]);
    return Object.fromEntries(
      ['b2', 'web-3', 'app-5'].map((batchId) => {
        const lane = batches.get(batchId)?.lane;
        return [batchId, lane?.kind === 'ordered' ? lane.routeBy : lane?.kind];
      }),
    );
  };

  it('get a new routing deadline at a late answer, and no order of another repository does', () => {
    const after = deadlines({
      kind: 'answer',
      batchId: 'b1',
      by: 'ada',
      via: 'terminal',
      answers: [{ q: BROKEN_QUESTION, answer: 'again' }],
    });

    assert.deepEqual(after, { b2: NEW, 'web-3': NEW, 'app-5': OLD });
  });

  it('get a new routing deadline at a late cancel, and no order of another repository does', () => {
    const after = deadlines({ kind: 'cancel', batchId: 'b1', by: 'ada', via: 'terminal' });

    assert.deepEqual(after, { b2: NEW, 'web-3': NEW, 'app-5': OLD });
  });

  it('are no guest tasting, which reads nothing of the repository', () => {
    const state = fold([
      ...askingAll(reason()),
      waiting('web-3', { repo: 'acme/web', issue: 3 }),
      eventBuilders['batch.ordered']({
        batchId: 'web-7',
        order: { repo: 'acme/web', issue: 7 },
        claimedPullRequest: { head: BASE, base: 'main', author: 'ada' },
      }),
    ]);

    assert.deepEqual(
      ['web-3', 'web-7'].map((batchId) => waitsForAsker(state, batchId)?.id),
      ['b1', undefined],
    );
  });
});

describe('a recipe chosen again for a batch that committed on replaced files', () => {
  it('keeps the versions it built its commits on, though a later answer holds by now', () => {
    const ref = { batchId: 'b1', stepId: 'brew', attempt: 1 };
    const kept = {
      files: [{ path: STOUT.path, instead: 'brewery' as const }],
      via: 'terminal' as const,
    };
    const events = [
      eventBuilders['batch.ordered']({ batchId: 'b1', order: { issue: 12 } }),
      recipeChosenBy.label({
        batchId: 'b1',
        recipe: 'pale',
        base: BASE,
        projectFiles: true,
        replaced: kept,
      }),
      eventBuilders['step.scheduled'](ref),
      eventBuilders['step.started']({
        ...ref,
        worktree: { repo: 'acme/web', path: '/work/brew', branch: 'b', commit: BASE },
      }),
      eventBuilders['step.finished']({ ...ref, tip: 'c'.repeat(40) }),
      eventBuilders['batch.stuck']({ batchId: 'b1', options: ['retry', 'recipe', 'cancel'] }),
    ];
    const later = { digest: 'e', paths: new Set([MILD.path]), via: 'comment' as const };
    const state = { ...fold(events), replacements: new Map([['acme/web', later]]) };
    const recipes: Recipes = {
      ...fakeRecipes({ pale: fakeRecipe({ steps: ['brew'] }) }),
      projectFiles: () => true,
      broken: () => ({ digest: 'd', files: [STOUT], more: 0 }),
    };

    const decision = decide(
      state,
      {
        kind: 'recipe',
        batchId: 'b1',
        recipe: 'pale',
        reason: 'once more',
        by: 'ada',
        via: 'terminal',
        base: 'f'.repeat(40),
      },
      { ...context, recipes, repositories: [{ repo: 'acme/web' }] },
    );

    assert.ok(decision.kind === 'accepted', JSON.stringify(decision));
    const chosen = decision.events.find(({ type }) => type === 'batch.recipe_chosen');
    assert.ok(chosen?.type === 'batch.recipe_chosen');
    assert.deepEqual([chosen.base, chosen.replaced], [BASE, kept]);
  });
});

describe('the comments read for a reply', () => {
  it('say when a comment was last changed, apart from when it was made', async () => {
    const { fetch } = fakeFetch([
      {
        status: 200,
        body: [
          {
            id: 501,
            user: { login: 'ann' },
            author_association: 'OWNER',
            created_at: '2026-10-15T12:00:01Z',
            updated_at: '2026-10-15T12:00:02Z',
            body: '/foedrum answer again',
          },
        ],
      },
    ]);
    const reads = createGitHubReads(createGitHubClient({ exec: ghOver(fetch).exec }));

    const comments = await githubIssueComments(reads)('acme/brewery', 12);

    assert.deepEqual(comments, [
      {
        id: 501,
        by: 'ann',
        created: '2026-10-15T12:00:01Z',
        updated: '2026-10-15T12:00:02Z',
        body: '/foedrum answer again',
      },
    ]);
  });

  it('name no author for a comment of a deleted account', async () => {
    const at = '2026-10-15T12:00:01Z';
    const { fetch } = fakeFetch([
      {
        status: 200,
        body: [
          {
            id: 502,
            user: null,
            author_association: 'NONE',
            created_at: at,
            updated_at: at,
            body: '/foedrum answer again',
          },
        ],
      },
    ]);
    const reads = createGitHubReads(createGitHubClient({ exec: ghOver(fetch).exec }));

    const [comment] = await githubIssueComments(reads)('acme/brewery', 12);

    assert.equal(comment?.by, undefined);
  });
});

const house: BreweryFiles = {
  recipes: [tastedRecipe('pale', 'brewmaster', 'diff/malt')],
  brewers: [writerFile('brewmaster'), tasterFile, brewerFile('maltster')],
  lenses: [lensFile('diff/malt', 'The Brewery minds the malt.\n')],
};

const loaded = (files: Parameters<typeof ownFiles>[0], brewery = house): BrokenProject => {
  const broken = brokenProject(brewery, 'acme/web', ownFiles(files), { unsandboxed: false });
  assert.ok(broken !== undefined);
  return broken;
};

const unreadable = (name: string, why = 'it is a link') => ({
  path: `recipes/${name}.jsonc`,
  unreadable: why,
});

describe("what a repository's broken files are named as", () => {
  it('counts the files past the most that are named', () => {
    const names = Array.from({ length: MOST_BROKEN_FILES + 2 }, (_, at) => unreadable(`r${at}`));

    const broken = loaded({ recipes: names });

    assert.equal(broken.files.length, MOST_BROKEN_FILES);
    assert.equal(broken.more, 2);
  });

  it('counts the problems of no file of its own past the most that are named', () => {
    // A Taster's file that writes breaks every recipe of the Brewery that tastes.
    const recipes = Array.from({ length: MOST_BROKEN_FILES + 3 }, (_, at) =>
      tastedRecipe(`pale-${at}`, 'brewmaster', 'diff/malt'),
    );
    const own = ownFiles({ brewers: [writerFile('taster')] });
    const load = loadProject({ ...house, recipes }, 'acme/web', own, { unsandboxed: false });
    assert.ok(!load.valid);

    const broken = loaded({ brewers: [writerFile('taster')] }, { ...house, recipes });

    assert.deepEqual(broken.files, []);
    assert.equal(broken.rest?.length, MOST_BROKEN_FILES);
    assert.equal(broken.more, load.problems.length - MOST_BROKEN_FILES);
  });

  it('cuts what is wrong with a file at the length the log keeps', () => {
    const broken = loaded({ recipes: [unreadable('mild', 'x '.repeat(MAX_FILE_PROBLEM))] });

    assert.equal(broken.files[0]?.problem.length, MAX_FILE_PROBLEM);
  });

  it('leaves a replaced lens out of the files of the repository', () => {
    const own = ownFiles({ lenses: [lensFile('diff/malt', 'Mind the malt.\n')] });
    const paths = new Set(own.lenses.map(({ path }) => path));
    assert.equal(paths.size, 1);

    assert.deepStrictEqual(withoutFiles(own, paths).lenses, []);
  });

  it('names a broken file that shows only once another is left out', () => {
    // A rule that leads outside is read only when every file of the load parses.
    const broken = loaded({
      recipes: [{ path: 'recipes/pale.jsonc', text: '{\n' }],
      brewers: [brewerFile('maltster', { tools: { allow: ['read(/etc/**)'] } })],
    });

    assert.deepEqual(
      broken.files.map(({ path, instead }) => [path, instead]),
      [
        ['.foedrum/recipes/pale.jsonc', 'brewery'],
        ['.foedrum/brewers/maltster.md', 'brewery'],
      ],
    );
  });

  it('drops a problem of no file of its own once leaving the broken files out ends it', () => {
    // A Watchman that does not load leaves the fields the Brewery's stocktake reads with no step.
    const brewery = filesWith(GATED);
    const own = ownFiles({
      brewers: [{ path: 'brewers/watchman.md', text: 'no frontmatter\n' }],
    });
    const first = loadProject(brewery, 'acme/web', own, { unsandboxed: false });
    assert.ok(!first.valid);
    assert.ok(
      first.problems.some((line) => line.startsWith('recipes/security-stocktake.jsonc: ')),
      first.problems.join('\n'),
    );

    const broken = brokenProject(brewery, 'acme/web', own, { unsandboxed: false });

    assert.ok(broken !== undefined);
    assert.deepEqual(
      broken.files.map(({ path }) => path),
      ['.foedrum/brewers/watchman.md'],
    );
    assert.equal(broken.rest, undefined);
    assert.equal(replaceable(broken), true);
  });

  it('keeps what is wrong outside its own files apart from them', () => {
    // A Taster's file that writes breaks the Brewery's recipe, not the project's file of it.
    const broken = loaded({ brewers: [writerFile('taster')] });

    assert.deepEqual(broken.files, []);
    assert.match(broken.rest?.join('\n') ?? '', /^recipes\/pale\.jsonc: /);
  });

  it('gives another digest once a file that could not be read says why anew', () => {
    const first = loaded({ recipes: [unreadable('mild')] });
    const second = loaded({ recipes: [unreadable('mild', 'it is a submodule')] });

    assert.notEqual(first.digest, second.digest);
  });
});

describe('a kept answer about broken files', () => {
  const state: State = {
    ...fold([]),
    replacements: new Map([
      ['acme/web', { digest: 'd', paths: new Set([STOUT.path]), via: 'terminal' }],
    ]),
  };
  const held = (broken: Partial<BrokenProject>, repo = 'Acme/Web') => {
    const recipes = { broken: () => ({ digest: 'd', files: [STOUT], more: 0, ...broken }) };
    return replacementFor(state, recipes as unknown as Recipes, { repo, commit: BASE });
  };

  it('holds for the same files of the repository, whatever case names it', () => {
    assert.deepEqual(held({}), {
      files: [{ path: STOUT.path, instead: 'brewery' }],
      via: 'terminal',
    });
  });

  it('does not hold once the files differ', () => {
    assert.equal(held({ digest: 'e' }), undefined);
  });

  it('does not hold for a broken file it was not given for', () => {
    assert.equal(held({ files: [STOUT, { ...MILD, instead: 'default' }] }), undefined);
  });

  it('does not hold for another repository', () => {
    assert.equal(held({}, 'acme/app'), undefined);
  });

  it('leaves a choice not made yet nothing an earlier one replaced, where no answer holds', () => {
    const recipes = { broken: () => undefined };
    const replaced = [STOUT.path];

    const asked = askedWithAnswer(state, recipes, { repo: 'acme/web', commit: BASE, replaced });

    assert.deepStrictEqual(asked, { repo: 'acme/web', commit: BASE });
  });
});

describe('a stop about broken files', () => {
  const stop = reason({
    files: [STOUT, MILD],
    rest: ['two recipes\nof one name'],
    more: 3,
  });

  it('lists in foedrum stuck each file, what is wrong beyond them and the question', () => {
    const text = formatStuck(fold(askingAll(stop)));

    for (const line of [
      `    ${STOUT.path}: not JSON`,
      `    ${MILD.path}: not JSON`,
      '    two recipes of one name',
      `  1. ${BROKEN_QUESTION} (again, cancel)`,
    ]) {
      assert.ok(text.split('\n').includes(line), `${line}\n---\n${text}`);
    }
  });

  it('lists the question right after the files in foedrum stuck where nothing else is wrong', () => {
    const lines = formatStuck(fold(askingAll(reason()))).split('\n');

    const at = lines.indexOf(`    ${STOUT.path}: not JSON`);

    assert.notEqual(at, -1, lines.join('\n'));
    assert.equal(lines[at + 1], `  1. ${BROKEN_QUESTION} (again, replace, cancel)`);
  });

  it('names every file on the foedrum status row, however long, and points to foedrum stuck', () => {
    const paths = ['porter', 'saison', 'dubbel'].map(
      (name) => `.foedrum/recipes/a-long-recipe-name-${name}.jsonc`,
    );
    const long = reason({ files: paths.map((path) => ({ ...STOUT, path })) });
    const state = fold(askingAll(long));
    const batch = state.batches.get('b1');
    assert.ok(batch !== undefined);

    const [, , , detail = ''] = statusRow(state, batch, new Map(), new Date(AFTER));

    for (const path of paths) assert.ok(detail.includes(path), detail);
    assert.ok(detail.endsWith(' (foedrum stuck)'), detail);
  });

  it('counts no unnamed file in the status comment where every one is named', () => {
    const batch = fold(askingAll(reason())).batches.get('b1');
    assert.ok(batch !== undefined);

    const text = renderStatus(batch);

    assert.match(text, /^- .*stout.*Brewery version/m);
    assert.doesNotMatch(text, /and 0 more/);
  });

  it('says in the status comment what is wrong beyond the files, and how many are not named', () => {
    const batch = fold(askingAll(stop)).batches.get('b1');
    assert.ok(batch !== undefined);

    const text = renderStatus(batch);

    assert.match(text, /^- .*mild.*no other version/m);
    assert.match(text, /^- .*stout.*Brewery version/m);
    assert.match(text, /^- two recipes of one name$/m);
    assert.match(text, /^- and 3 more$/m);
  });
});
