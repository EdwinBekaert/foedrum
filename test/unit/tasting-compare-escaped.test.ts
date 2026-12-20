import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { isAbsolute, join, relative, sep } from 'node:path';
import { describe, it } from 'node:test';
import { type Key, type RunRecord, readKey } from '../../scripts/tasting-compare/core.ts';
import * as escapedModule from '../../scripts/tasting-compare/escaped.ts';
import {
  type EscapedCase,
  foundIn,
  historyLinesOf,
  historyPathOf,
  readCase,
} from '../../scripts/tasting-compare/escaped.ts';
import type { RunGit } from '../../scripts/tasting-compare/harness.ts';
import { tastingModeOf } from '../../scripts/tasting-compare/options.ts';

const repo = join(import.meta.dirname, '..', '..');
const escapedFolder = join(repo, 'tasting-room', 'escaped');

/** A key of two defects in two files, and a second key of one: the keys of two cases. */
const STALE: Key = {
  defects: [
    {
      id: 'stale-fix-list',
      lens: 'diff/correctness',
      file: 'src/engine/route.ts',
      lines: [
        [10, 12],
        [30, 30],
      ],
      what: 'a skipped route step leaves a stale fix list',
      severity: 'minor',
    },
    {
      id: 'listed-twice',
      lens: 'diff/correctness',
      file: 'src/engine/brief.ts',
      lines: [[5, 9]],
      what: 'an ignored finding is listed twice',
      severity: 'minor',
    },
  ],
};
const REFUSAL: Key = {
  defects: [
    {
      id: 'wrong-refusal',
      lens: 'diff/acceptance',
      file: 'src/cli/answer.ts',
      lines: [[40, 44]],
      what: 'the wrong refusal',
      severity: 'minor',
    },
  ],
};
const KEYS = { 'stale-list': STALE, 'answer-refusal': REFUSAL };

const USAGE = { inputTokens: 100, outputTokens: 20, cacheReadTokens: 1000, cacheWriteTokens: 300 };
const USAGE_TOTAL = 1420;

const finding = (file: string | undefined, line: number | undefined, lens?: string) => ({
  ...(file === undefined ? {} : { file }),
  ...(line === undefined ? {} : { line }),
  severity: 'major' as const,
  why: `a finding at ${file}:${line}`,
  introduced: true,
  confidence: 0.9,
  ...(lens === undefined ? {} : { lens }),
});

type Attempt = RunRecord['attempts'][number];

const attempt = (findings: Attempt['findings'], more: Partial<Attempt> = {}): Attempt => ({
  stepId: 'taste',
  lenses: ['diff/correctness', 'diff/acceptance'],
  failure: undefined,
  findings,
  usage: USAGE,
  turns: 5,
  durationMs: 30_000,
  models: ['claude-opus-5-5'],
  ...more,
});

/** A run of the case `name` whose Tasters ran `attempts`, on tap. */
const run = (name: string, number: number, attempts: Attempt[]): RunRecord<string> => ({
  setup: name,
  run: number,
  ended: 'on_tap',
  wallMs: 60_000,
  attempts,
});

describe('readCase', () => {
  const start = 'a'.repeat(40);
  const head = 'b'.repeat(40);

  it('reads the commit a change started from and the head brewed before its fix', () => {
    assert.deepEqual(readCase(JSON.stringify({ start, head })), { start, head });
  });

  it('refuses a case with no head', () => {
    assert.throws(() => readCase(JSON.stringify({ start })), /head/);
  });

  it('refuses a case with no start', () => {
    assert.throws(() => readCase(JSON.stringify({ head })), /start/);
  });

  it('refuses a commit that is empty', () => {
    assert.throws(() => readCase(JSON.stringify({ start: '', head })), /start/);
  });

  it('refuses a text that is not JSON', () => {
    assert.throws(() => readCase('start: x'), SyntaxError);
  });
});

/**
 * The escaped mode's head as its script reads it from the checkout: the files it changed from the
 * case's start, its subject, and a reader of their texts. Looked up by name, so that the test runs
 * and fails on its assertion while scripts/tasting-compare.ts still reads the head itself.
 */
type EscapedHeadOf = (
  root: string,
  escapedCase: EscapedCase,
  git: RunGit,
) => Promise<{ head: string; changed: string[]; subject: string }>;
const escapedHeadOf = (escapedModule as Record<string, unknown>).escapedHeadOf;

describe('escapedHeadOf', () => {
  const root = join(repo, 'checkout');
  const start = 'a'.repeat(40);
  const head = 'b'.repeat(40);

  // Batch #458: the escaped script passed the case, which has no base, to a diff of `base` and `head`,
  // so git was given the word `undefined` (scripts/tasting-compare.ts:499, 262 and 250).
  it("diffs a case's head against its start, the commit its change started from", async () => {
    assert.equal(
      typeof escapedHeadOf,
      'function',
      'scripts/tasting-compare/escaped.ts exports no escapedHeadOf(root, case, git)',
    );
    const calls: { cwd: string; args: unknown[] }[] = [];
    const git: RunGit = async (cwd, args) => {
      calls.push({ cwd, args: [...args] });
      if (args[0] === 'diff') return 'M\0src/a.ts\0';
      if (args[0] === 'log') return 'Read the side of a finding\n';
      return 'export const a = 1;\n';
    };
    const read = await (escapedHeadOf as EscapedHeadOf)(
      root,
      readCase(JSON.stringify({ start, head })),
      git,
    );
    assert.deepEqual(
      calls.filter(({ args }) => args[0] === 'diff'),
      [{ cwd: root, args: ['diff', '--name-status', '-z', '--no-renames', start, head] }],
    );
    for (const { args } of calls) {
      assert.ok(
        args.every((arg) => typeof arg === 'string' && arg !== 'undefined'),
        `git ${args.join(' ')}`,
      );
    }
    assert.deepEqual(read.changed, ['src/a.ts']);
    assert.equal(read.head, head);
  });
});

describe('npm run typecheck', () => {
  // tsc reads what tsconfig.json includes; scripts/tasting-compare.ts was left out, so the case
  // passed where a base was required compiled unseen (TS2741 at line 499).
  it('reads scripts/tasting-compare.ts', () => {
    const config = JSON.parse(readFileSync(join(repo, 'tsconfig.json'), 'utf8')) as {
      include?: string[];
      files?: string[];
    };
    const script = join(repo, 'scripts', 'tasting-compare.ts');
    const covers = (entry: string) => {
      const path = relative(join(repo, entry), script);
      return !path.startsWith('..') && !isAbsolute(path);
    };
    const entries = [...(config.include ?? []), ...(config.files ?? [])];
    assert.ok(entries.length > 0, 'tsconfig.json names no file');
    assert.ok(entries.some(covers), `tsconfig.json reads ${entries.join(', ')}`);
  });
});

describe('foundIn', () => {
  const found = (findings: Attempt['findings'], more: Partial<Attempt> = {}) =>
    foundIn([attempt(findings, more)], STALE);

  it('finds a defect by a finding on a line of any of its ranges', () => {
    assert.deepEqual(found([finding('src/engine/route.ts', 30)]), ['stale-fix-list']);
    assert.deepEqual(found([finding('src/engine/route.ts', 10)]), ['stale-fix-list']);
    assert.deepEqual(found([finding('src/engine/route.ts', 12)]), ['stale-fix-list']);
  });

  it('counts a finding of any lens, the one the key names or another', () => {
    assert.deepEqual(found([finding('src/engine/route.ts', 11, 'diff/security')]), [
      'stale-fix-list',
    ]);
    assert.deepEqual(found([finding('src/engine/route.ts', 11, 'diff/correctness')]), [
      'stale-fix-list',
    ]);
  });

  it('finds nothing on a line just outside the ranges, or in another file', () => {
    assert.deepEqual(
      found([
        finding('src/engine/route.ts', 9),
        finding('src/engine/route.ts', 13),
        finding('src/engine/route.ts', 31),
        finding('src/engine/other.ts', 11),
      ]),
      [],
    );
  });

  it('finds nothing by a finding with no line or no file', () => {
    assert.deepEqual(
      found([finding('src/engine/route.ts', undefined), finding(undefined, 11)]),
      [],
    );
  });

  it('reads the file as the Taster writes it: with ./, with backslashes, or as a longer path', () => {
    assert.deepEqual(found([finding('./src/engine/route.ts', 11)]), ['stale-fix-list']);
    assert.deepEqual(found([finding('src\\engine\\route.ts', 11)]), ['stale-fix-list']);
    assert.deepEqual(found([finding('/work/tree/src/engine/route.ts', 11)]), ['stale-fix-list']);
  });

  it('does not read a file whose name only ends like the key file as that file', () => {
    assert.deepEqual(found([finding('old-src/engine/route.ts', 11)]), []);
  });

  it('counts a defect once, however many findings and attempts are on it, in the key order', () => {
    const attempts = [
      attempt([finding('src/engine/brief.ts', 6), finding('src/engine/brief.ts', 7)]),
      attempt([finding('src/engine/route.ts', 11), finding('src/engine/brief.ts', 8)]),
    ];
    assert.deepEqual(foundIn(attempts, STALE), ['stale-fix-list', 'listed-twice']);
  });

  it('finds nothing when the Tasters found nothing', () => {
    assert.deepEqual(foundIn([attempt([])], STALE), []);
    assert.deepEqual(foundIn([], STALE), []);
  });
});

describe('historyLinesOf', () => {
  const INPUT = { date: '2026-12-08', commit: 'c'.repeat(40), setup: 'today', keys: KEYS };

  /** The line's JSON, with the fields the history names. */
  const parsed = (line: string) => {
    const read = JSON.parse(line) as Record<string, unknown>;
    return {
      date: read.date,
      commit: read.commit,
      model: read.model,
      setup: read.setup,
      found: read.found,
      defects: read.defects,
      tokens: read.tokens,
      wallMs: read.wallMs,
    };
  };

  const twoRuns = [
    run('stale-list', 1, [
      attempt([finding('src/engine/route.ts', 11), finding('src/engine/brief.ts', 6)]),
    ]),
    run('answer-refusal', 1, [attempt([finding('src/cli/answer.ts', 99)])]),
    run('stale-list', 2, [attempt([finding('src/engine/brief.ts', 5)])]),
    run('answer-refusal', 2, [attempt([finding('src/cli/answer.ts', 39)])]),
  ];

  it('writes one line per run, in the order of the runs, each one line of JSON', () => {
    const lines = historyLinesOf({ ...INPUT, records: [...twoRuns].reverse() });
    assert.equal(lines.length, 2);
    for (const line of lines) {
      assert.doesNotMatch(line, /[\r\n]/);
      JSON.parse(line);
    }
    assert.deepEqual(
      lines.map((line) => parsed(line).found),
      [2, 1],
    );
  });

  it('records the date, the prompt commit, the setup, the model, and what the run cost', () => {
    const [first] = historyLinesOf({ ...INPUT, records: twoRuns });
    assert.ok(first !== undefined);
    assert.deepEqual(parsed(first), {
      date: '2026-12-08',
      commit: 'c'.repeat(40),
      model: 'claude-opus-5-5',
      setup: 'today',
      found: 2,
      defects: 3,
      tokens: 2 * USAGE_TOTAL,
      wallMs: 2 * 60_000,
    });
  });

  it("scores the defects found of all the cases, each against its own case's key", () => {
    const lines = historyLinesOf({ ...INPUT, records: twoRuns });
    // Run 1 finds stale-fix-list and listed-twice; run 2 finds listed-twice alone.
    assert.deepEqual(
      lines.map((line) => parsed(line).found),
      [2, 1],
    );
    assert.deepEqual(
      lines.map((line) => parsed(line).defects),
      [3, 3],
    );
  });

  it("does not count a finding on another case's file for the case", () => {
    const [line] = historyLinesOf({
      ...INPUT,
      records: [
        run('stale-list', 1, [attempt([finding('src/cli/answer.ts', 41)])]),
        run('answer-refusal', 1, [attempt([])]),
      ],
    });
    assert.ok(line !== undefined);
    assert.equal(parsed(line).found, 0);
    assert.equal(parsed(line).defects, 3);
  });

  it('sums the tokens of every attempt of every case of the run', () => {
    const [line] = historyLinesOf({
      ...INPUT,
      records: [
        run('stale-list', 1, [attempt([]), attempt([])]),
        run('answer-refusal', 1, [attempt([])]),
      ],
    });
    assert.ok(line !== undefined);
    assert.equal(parsed(line).tokens, 3 * USAGE_TOTAL);
  });

  it('writes no line for no run', () => {
    assert.deepEqual(historyLinesOf({ ...INPUT, records: [] }), []);
  });

  it("takes a failed run's retry for the run, not both", () => {
    const failed = { ...run('stale-list', 1, [attempt([])]), ended: 'stuck' };
    const retry = {
      ...run('stale-list', 1, [attempt([finding('src/engine/route.ts', 11)])]),
      retry: true as const,
    };
    const [line] = historyLinesOf({ ...INPUT, records: [failed, retry] });
    assert.ok(line !== undefined);
    assert.equal(parsed(line).found, 1);
    assert.equal(parsed(line).tokens, USAGE_TOTAL);
    assert.equal(parsed(line).wallMs, 60_000);
  });

  it('counts a case with no record in the run as no defect found', () => {
    const [line] = historyLinesOf({
      ...INPUT,
      records: [run('stale-list', 1, [attempt([finding('src/engine/route.ts', 11)])])],
    });
    assert.ok(line !== undefined);
    assert.equal(parsed(line).found, 1);
    assert.equal(parsed(line).defects, 3);
  });
});

describe('--escaped with the options of another comparison', () => {
  const refused = (values: Parameters<typeof tastingModeOf>[0]) => {
    const mode = tastingModeOf({ escaped: true, ...values });
    assert.ok(mode.kind === 'refused');
    return mode.message;
  };

  it('refuses the seeded Taster', () => {
    assert.match(refused({ model: 'strong', effort: 'larger' }), /--escaped/);
  });

  it('runs without it', () => {
    assert.equal(tastingModeOf({ escaped: true }).kind, 'escaped');
  });
});

describe('historyPathOf', () => {
  const root = join(repo, 'checkout');
  const partsOf = (path: string) => relative(root, path).split(sep);

  it("is a file in the repository's tracked tree, outside .foedrum, for a real run", () => {
    const parts = partsOf(historyPathOf(root, false));
    assert.notEqual(parts[0], '..');
    assert.notEqual(parts[0], '.foedrum');
  });

  it("is a file in the checkout's .foedrum/tmp for a dry run, so a dry run adds no line to the history", () => {
    const parts = partsOf(historyPathOf(root, true));
    assert.deepEqual(parts.slice(0, 2), ['.foedrum', 'tmp']);
    assert.notEqual(historyPathOf(root, true), historyPathOf(root, false));
  });
});

describe('the escaped-defect set in tasting-room/escaped', () => {
  const names = existsSync(escapedFolder)
    ? readdirSync(escapedFolder, { withFileTypes: true })
        .filter((entry) => entry.isDirectory())
        .map((entry) => entry.name)
        .sort()
    : [];
  const shipped = readdirSync(join(repo, 'defaults', 'lenses', 'diff'))
    .filter((name) => name.endsWith('.md'))
    .map((name) => `diff/${name.slice(0, -'.md'.length)}`);

  it('starts with at least 8 cases, one folder each', () => {
    assert.ok(names.length >= 8, `${names.length} case folders`);
  });

  it('gives each case its order, its commits and its key', () => {
    assert.ok(names.length > 0, 'no case folders');
    for (const name of names) {
      const folder = join(escapedFolder, name);
      assert.ok(existsSync(join(folder, 'order.md')), `${name}/order.md`);
      const { start, head } = readCase(readFileSync(join(folder, 'case.json'), 'utf8'));
      assert.notEqual(start, head, `${name} starts at its head`);
      readKey(readFileSync(join(folder, 'key.json'), 'utf8'));
    }
  });

  it('names for each defect one of the diff lenses Foedrum ships', () => {
    assert.ok(names.length > 0, 'no case folders');
    for (const name of names) {
      const key = readKey(readFileSync(join(escapedFolder, name, 'key.json'), 'utf8'));
      for (const { id, lens } of key.defects) {
        assert.ok(shipped.includes(lens), `${name}: ${id} names the lens ${lens}`);
      }
    }
  });

  it('keeps each line of a case in one defect only, and each defect id once in the set', () => {
    assert.ok(names.length > 0, 'no case folders');
    const ids = new Set<string>();
    for (const name of names) {
      const key = readKey(readFileSync(join(escapedFolder, name, 'key.json'), 'utf8'));
      const owner = new Map<string, string>();
      for (const { id, file, lines } of key.defects) {
        assert.ok(!ids.has(id), `${id} is a defect of two cases`);
        ids.add(id);
        for (const [from, to] of lines) {
          for (let line = from; line <= to; line += 1) {
            const place = `${file}:${line}`;
            assert.equal(
              owner.get(place),
              undefined,
              `${name}: ${place} is in ${owner.get(place)} and ${id}`,
            );
            owner.set(place, id);
          }
        }
      }
    }
  });

  it("says in the folder's README how a case is added", () => {
    const readme = join(escapedFolder, 'README.md');
    assert.ok(existsSync(readme), 'tasting-room/escaped/README.md');
    const text = readFileSync(readme, 'utf8');
    for (const file of ['case.json', 'key.json', 'order.md']) assert.match(text, new RegExp(file));
  });
});

/**
 * The eight heads of the #1748 measurement of 11 December: pull request, head prefix, and lines of
 * the findings as the files read at that head. The re-review of the merged heads gave main's line
 * numbers, so these are the lines the same code has at head.
 */
const MEASURED_HEADS: {
  pr: number;
  head: string;
  places: { file: string; line: number }[];
}[] = [
  // `readsOf`, which digests each input by its name though a name may repeat.
  { pr: 1737, head: '98e555ac', places: [{ file: 'src/brewers/attempt-plans.ts', line: 302 }] },
  { pr: 1740, head: 'c63cc3ae', places: [{ file: 'src/schemas/learning-list.ts', line: 90 }] },
  { pr: 1744, head: '96aba65a', places: [{ file: 'src/github/order-parts.ts', line: 28 }] },
  { pr: 1745, head: 'b2018b51', places: [{ file: 'src/engine/learning-changes.ts', line: 231 }] },
  {
    pr: 1625,
    head: 'c1a9ebc3',
    places: [
      // The list `olderTestsReaching` returns, with no cap or rank.
      { file: 'src/checks/older-tests.ts', line: 57 },
      // MAP_LINE, which drops the lines of a comma-space form.
      { file: 'src/checks/older-tests.ts', line: 9 },
      // The 16 MiB cap of git's output, past which the reader returns nothing.
      { file: 'src/brewers/older-tests-at.ts', line: 13 },
    ],
  },
  {
    pr: 1634,
    head: '9860b0ac',
    places: [
      // store.forget's transaction.
      { file: 'src/engine/sqlite-event-store.ts', line: 626 },
      // The alive record's whenFree, whose false answer the loop ignores.
      { file: 'src/cli/serve.ts', line: 574 },
      // The startup write of `starting`, which no whenFree wraps.
      { file: 'src/cli/serve.ts', line: 401 },
    ],
  },
  // The chooses:proposals step in a parallel group is no defect of this head: the loader refuses it.
  { pr: 1655, head: 'ad3a5b0e', places: [{ file: 'docs/design/engine/events.md', line: 30 }] },
  { pr: 1664, head: 'd229bb66', places: [{ file: 'src/engine/fold.ts', line: 555 }] },
];

describe('the eight heads measured for #1748 are cases of the escaped set', () => {
  const folders = existsSync(escapedFolder)
    ? readdirSync(escapedFolder, { withFileTypes: true })
        .filter((entry) => entry.isDirectory())
        .map((entry) => entry.name)
    : [];
  const caseOf = (head: string) =>
    folders.filter((name) => {
      const file = join(escapedFolder, name, 'case.json');
      return existsSync(file) && readCase(readFileSync(file, 'utf8')).head.startsWith(head);
    });

  for (const { pr, head, places } of MEASURED_HEADS) {
    it(`has one case for #${pr} at ${head}, with its order and a key of defects`, () => {
      const found = caseOf(head);
      assert.equal(found.length, 1, `${found.length} cases have the head ${head}`);
      const [name] = found;
      assert.ok(name?.startsWith(`${pr}-`), `${name} is named for #${pr}`);
      const folder = join(escapedFolder, name as string);
      assert.notEqual(
        readFileSync(join(folder, 'order.md'), 'utf8').trim(),
        '',
        'order.md is empty',
      );
      const key = readKey(readFileSync(join(folder, 'key.json'), 'utf8'));
      assert.ok(key.defects.length > 0, `${name} holds no defect`);
      for (const { file, line } of places) {
        assert.ok(
          key.defects.some(
            (defect) =>
              defect.file === file && defect.lines.some(([from, to]) => from <= line && line <= to),
          ),
          `${name} has no defect at ${file}:${line}`,
        );
      }
    });
  }

  it('keeps the four heads a review sent back and the four merged heads apart from the nine older cases', () => {
    const measured = MEASURED_HEADS.flatMap(({ head }) => caseOf(head));
    assert.equal(new Set(measured).size, MEASURED_HEADS.length);
    assert.ok(folders.length >= 9 + MEASURED_HEADS.length, `${folders.length} case folders`);
  });
});

describe("the escaped set's README on the #1748 measurement", () => {
  const readmeFile = join(escapedFolder, 'README.md');
  const text = existsSync(readmeFile) ? readFileSync(readmeFile, 'utf8') : '';

  it('tells a person to score a lens, Taster prompt or model change with --runs 3 or more', () => {
    assert.match(text, /--runs 3 or more/);
    assert.match(text, /one run cannot tell two texts apart/);
  });

  it('says the eight cases came from the #1748 measurement of 11 December', () => {
    assert.match(text, /#1748/);
    assert.match(text, /11 December/);
  });

  it('gives the counts of that measurement as the baseline', () => {
    assert.match(text, /16 of 38/, 'old text, all findings');
    assert.match(text, /17 of 38/, 'new text, all findings');
    assert.match(text, /6 of 11/, 'old text, major or medium');
    assert.match(text, /4 of 11/, 'new text, major or medium');
  });
});

describe('the escaped run is by hand only', () => {
  it('is started by no CI workflow and no package script', () => {
    const workflows = join(repo, '.github', 'workflows');
    const files = readdirSync(workflows).filter((name) => /\.ya?ml$/.test(name));
    assert.ok(files.length > 0, 'no workflow was read');
    for (const name of files) {
      assert.doesNotMatch(readFileSync(join(workflows, name), 'utf8'), /tasting-compare/, name);
    }
    const { scripts } = JSON.parse(readFileSync(join(repo, 'package.json'), 'utf8')) as {
      scripts: Record<string, string>;
    };
    assert.ok(Object.keys(scripts).length > 0, 'no package script was read');
    for (const [name, command] of Object.entries(scripts)) {
      assert.doesNotMatch(command, /tasting-compare/, name);
    }
  });
});
