// A fake tasting comparison for the tests of measuring a change to text a model reads: three
// escaped cases with their keys, findings on their defects, and a comparison that plays what each
// version's Tasters found per case and run. No process starts.

import type { Key, RunRecord } from '../../scripts/tasting-compare/core.ts';
import type {
  TextComparison,
  TextComparisonCall,
  TextVersion,
} from '../../scripts/tasting-compare/text.ts';
import type { Defect } from '../../src/checks/escaped-defects.ts';
import { parseJsonc } from '../../src/formats/jsonc.ts';
import { Recipe } from '../../src/schemas/recipe.ts';

/** A major defect of `lens` on one line of a key, with the fields a test cares about over it. */
export const defectOf = (lens: string, over: Partial<Defect> = {}): Defect => ({
  id: `${lens}-defect`,
  lens,
  file: 'a.mjs',
  lines: [[1, 1]],
  what: 'x',
  severity: 'major',
  ...over,
});
export const keyOf = (...defects: Defect[]): Key => ({ defects });

/** The key of a case with two defects of the correctness lens. */
export const STALE: Key = {
  defects: [
    {
      id: 'stale-fix-list',
      lens: 'diff/correctness',
      file: 'src/engine/route.ts',
      lines: [[10, 12]],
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
/** The key of a case with one defect of the acceptance lens. */
export const REFUSAL: Key = {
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
export const KEYS = { 'stale-list': STALE, 'answer-refusal': REFUSAL };

/** The lenses the taste step of a recipe's text tastes through: one Taster's, or its group's. */
export const lensesOfRecipe = (text: string): string[] => {
  const recipe = Recipe.parse(parseJsonc(text));
  const tasters = recipe.steps.flatMap((step) => ('parallel' in step ? step.parallel : [step]));
  return tasters.flatMap((step) => {
    if (!('brewer' in step) || step.brewer !== 'taster') return [];
    const { lens, lenses } = step as { lens?: string; lenses?: readonly string[] };
    return [...(lens === undefined ? [] : [lens]), ...(lenses ?? [])];
  });
};

export const CORRECTNESS = 'defaults/lenses/diff/correctness.md';
export const ACCEPTANCE = 'defaults/lenses/diff/acceptance.md';

export const finding = (file: string, line: number) => ({
  file,
  line,
  severity: 'major' as 'blocker' | 'major' | 'minor',
  why: `a finding at ${file}:${line}`,
  introduced: true,
  confidence: 0.9,
});
/** One finding on each of the defects of the keys above. */
export const ROUTE = finding('src/engine/route.ts', 11);
export const BRIEF = finding('src/engine/brief.ts', 6);
export const ANSWER = finding('src/cli/answer.ts', 41);

export type Places = ReturnType<typeof finding>[];
/** What each version's Tasters found, per case and run (run 1 first). */
export type Script = Record<TextVersion, Record<string, Places[]>>;

export const run = (setup: string, number: number, findings: Places): RunRecord<string> => ({
  setup,
  run: number,
  ended: 'on_tap',
  wallMs: 60_000,
  attempts: [
    {
      stepId: 'taste',
      lenses: ['diff/correctness', 'diff/acceptance'],
      failure: undefined,
      findings,
      usage: { inputTokens: 100, outputTokens: 20, cacheReadTokens: 1000, cacheWriteTokens: 300 },
      turns: 5,
      durationMs: 30_000,
      models: ['claude-opus-5-5'],
    },
  ],
});

/** A tasting comparison that plays `script` and keeps the calls it got. */
export const fake = (script: Script) => {
  const calls: TextComparisonCall[] = [];
  const compare: TextComparison = async (call) => {
    calls.push(call);
    return call.cases.flatMap((name) =>
      Array.from({ length: call.runs }, (_, n) =>
        run(name, n + 1, script[call.version][name]?.[n] ?? []),
      ),
    );
  };
  return { compare, calls };
};

/** No version finds anything. */
export const NEVER: Script = { old: {}, new: {} };

/**
 * The old text finds 1, 1 and 0 defects in its three runs; the new finds 2, 1 and 2, and never the
 * defect of answer-refusal.
 */
export const IMPROVED: Script = {
  old: { 'stale-list': [[ROUTE], [ROUTE], []], 'answer-refusal': [[], [], []] },
  new: {
    'stale-list': [[ROUTE, BRIEF], [ROUTE], [ROUTE, BRIEF]],
    'answer-refusal': [[], [], []],
  },
};
