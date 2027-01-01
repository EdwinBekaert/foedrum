// `foedrum lenses`: per lens, the findings of its steps' rounds by severity and by how
// they ended, the rounds its steps took to pass, and the tokens of its steps' attempts, from
// the folded events. A step's lens comes from the recipe its batch chose, as the files are now; a
// step they no longer have, or no longer give a lens, is listed apart when a round of it shows a
// Taster (a verdict, or recorded findings).

import { attemptKey } from '../engine/attempt-key.ts';
import { cutFindingText } from '../engine/finding-text.ts';
import type { Attempt, Batch, State } from '../engine/fold.ts';
import { answeredFindings, approved, lensRounds } from '../engine/lens-rounds.ts';
import { reviewedPullRequests } from '../engine/review-misses.ts';
import type { Usage } from '../schemas/events.ts';
import {
  type Disposition,
  type KeptFinding,
  lensOfFinding,
  tastingOf,
} from '../schemas/out-doc.ts';
import { addUsage, byName, type LoadedBrewers, number, tokensLine } from './brewer-report.ts';

/** The lenses in use and what each recipe's step reviews through now, from the loaded files. */
export interface LensSource {
  /** Every lens a recipe's lens step reviews through, with its file. */
  lenses: readonly { name: string; path: string }[];
  /**
   * Step `stepId` of recipe `recipe` as the files have it, with the lens it reviews through when it
   * is a lens step, or its lenses together, or `undefined` when no recipe of that name
   * has that step.
   */
  step: (
    recipe: string,
    stepId: string,
  ) => { lens: string | undefined; together?: readonly string[] } | undefined;
}

/** A lens's findings by their latest severity. */
export interface Severities {
  blocker: number;
  major: number;
  minor: number;
}

/** How a lens's findings ended: each in exactly one. */
export interface Ends {
  fixed: number;
  dismissed: number;
  'pre-existing': number;
  open: number;
}

/** What the rounds of some lens steps found and cost. */
export interface LensTally {
  /** The attempts that reviewed: a Taster's verdict, or blocked by findings. */
  rounds: number;
  /**
   * The rounds each of its steps took to pass: per step of a batch that approved, the
   * number of its first round with an `approve` verdict, in the order the steps were counted.
   */
  passed: number[];
  /** Each finding once, by its latest severity. */
  severity: Severities;
  ends: Ends;
  /**
   * The findings a person marked fix in an answer, by the word given with each (`none` for no
   * word); absent while no person fixed a finding of the lens.
   */
  words?: { context: number; call: number; engine: number; none: number };
  /** Rounds blocked by findings no event recorded, and findings past the ones a round kept. */
  notRecorded: { rounds: number; findings: number };
  /** The sum of the finished attempts' usage. */
  usage: Usage;
}

/** The rounds and tokens of steps that run the same lenses together: tokens no lens's own. */
export interface SharedTally {
  lenses: readonly string[];
  rounds: number;
  usage: Usage;
}

export interface LensReport {
  /** Every lens in use, by name, also those with no rounds. */
  lenses: readonly (LensTally & { name: string; path: string })[];
  /** The lens steps the recipe files no longer have, or no longer give a lens, by recipe and step. */
  gone: readonly (LensTally & { recipe: string; stepId: string })[];
  /** The steps of lenses together, by their lenses, in the order of their names. */
  shared: readonly SharedTally[];
}

const counts = (): LensTally => ({
  rounds: 0,
  passed: [],
  severity: { blocker: 0, major: 0, minor: 0 },
  ends: { fixed: 0, dismissed: 0, 'pre-existing': 0, open: 0 },
  notRecorded: { rounds: 0, findings: 0 },
  usage: { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 },
});

type Place = { file?: string | undefined; line?: number | undefined };
// A file as step.finished keeps a finding's, so a recorded finding meets the disposition written
// against the Taster's own out doc.
const fileOf = ({ file }: Place): string | undefined =>
  file === undefined ? undefined : cutFindingText(file);
const samePlace = (a: Place, b: Place): boolean => fileOf(a) === fileOf(b) && a.line === b.line;

/**
 * One finding of a lens step across its rounds: its latest severity, and its disposition once it has
 * one, and the model's tally of the round that raised it first.
 */
type Tracked = Place &
  Pick<KeptFinding, 'severity' | 'introduced'> & {
    end?: Exclude<Disposition['disposition'], 'not-this-changes'>;
    by: Counted;
  };

/**
 * The findings of a round and how many more it did not keep: a success's from its out doc, one
 * blocked by findings from its event, or `undefined` for one whose event recorded no findings.
 */
const findingsOf = (
  ran: Extract<Attempt, { phase: 'finished' }>,
): { findings: readonly KeptFinding[]; more: number } | undefined => {
  if (ran.outcome.kind === 'succeeded') {
    return { findings: tastingOf(ran.outcome.output)?.findings ?? [], more: 0 };
  }
  return ran.findings === undefined
    ? undefined
    : { findings: ran.findings.kept, more: ran.findings.more };
};

/**
 * Where an attempt of a lens step counts: the tallies of the lenses it reviewed through, which each
 * of its rounds counts in, the tally a finding goes to, and the row its tokens add to, also by
 * model. A step of lenses together gives each finding to the lens it names and its tokens to a
 * shared row, never to a lens.
 */
interface Target {
  tallies: readonly LensTally[];
  of: (finding: KeptFinding) => LensTally | undefined;
  row: LensTally | SharedTally;
  shared?: SharedTally;
}

/** A model's tally as it is built: with the counts of what no event recorded, whatever they are. */
type Counted = ModelTally & { notRecorded: { rounds: number; findings: number } };

/** Each tally's counts by the model of the attempts that made them, `undefined` for none recorded. */
type Split = Map<LensTally | SharedTally, Map<string | undefined, Counted>>;

const modelTally = (
  split: Split,
  row: LensTally | SharedTally,
  model: string | undefined,
): Counted => {
  const byModel = split.get(row) ?? new Map<string | undefined, Counted>();
  split.set(row, byModel);
  const { rounds, severity, ends, usage } = counts();
  const found: Counted = byModel.get(model) ?? {
    model,
    rounds,
    severity,
    ends,
    usage,
    notRecorded: { rounds: 0, findings: 0 },
  };
  byModel.set(model, found);
  return found;
};

/**
 * Adds the rounds of `stepId` in `batch` to the tallies `targetOf` gives each attempt. Each finding
 * counts once: one at the place of a finding still open is the same finding raised again, with its
 * latest severity; one at the place of a disposed finding is a contest of it, a new finding. A finding ends with the disposition paired to it as the next round is
 * told (`roundLines`: one per finding, by place, the first not taken), or pre-existing when the
 * Taster said it was there before the change, or open.
 */
const addRounds = (
  batch: Batch,
  stepId: string,
  targetOf: (attempt: number) => Target | undefined,
  split: Split,
): void => {
  const tracked = new Map<LensTally, Tracked[]>();
  let passed = false;
  for (const [index, round] of lensRounds(batch, stepId).entries()) {
    const { attempt, ran, dispositions } = round;
    const target = targetOf(attempt);
    if (target === undefined) continue;
    const model = ran.claude?.model;
    if (target.shared !== undefined) {
      target.shared.rounds += 1;
      modelTally(split, target.shared, model).rounds += 1;
    }
    if (!passed && approved(ran)) {
      passed = true;
      for (const tally of target.tallies) tally.passed.push(index + 1);
    }
    const found = findingsOf(ran);
    for (const tally of target.tallies) {
      const byModel = modelTally(split, tally, model);
      tally.rounds += 1;
      byModel.rounds += 1;
      if (found === undefined) {
        tally.notRecorded.rounds += 1;
        byModel.notRecorded.rounds += 1;
      } else {
        // Findings past the kept ones name no lens an event kept: each lens of the step counts them.
        tally.notRecorded.findings += found.more;
        byModel.notRecorded.findings += found.more;
      }
    }
    if (found === undefined) continue;
    const raised = new Set<Tracked>();
    // A failing check's disposition says nothing of a finding of a Taster.
    const left = dispositions.filter((each) => each.disposition !== 'not-this-changes');
    for (const { finding, disposition } of answeredFindings({ ...round, dispositions: left })) {
      const { file, line, severity, introduced } = finding;
      const at = { file, line };
      const tally = target.of(finding);
      // A lens the files no longer give its step: whose it is now is unknown, so each lens counts
      // it as not recorded, whatever disposition is paired with it.
      if (tally === undefined) {
        for (const each of target.tallies) {
          each.notRecorded.findings += 1;
          modelTally(split, each, model).notRecorded.findings += 1;
        }
        continue;
      }
      const known = tracked.get(tally) ?? [];
      tracked.set(tally, known);
      let same = known.find(
        (each) => !raised.has(each) && each.end === undefined && samePlace(each, at),
      );
      if (same === undefined) {
        same = { ...at, severity, introduced, by: modelTally(split, tally, model) };
        known.push(same);
      } else {
        same.severity = severity;
        same.introduced = introduced;
      }
      raised.add(same);
      const end = disposition?.disposition;
      if (end !== undefined && end !== 'not-this-changes') same.end = end;
    }
  }
  for (const [tally, known] of tracked) {
    for (const { severity, introduced, end, by } of known) {
      const ended = end ?? (introduced ? 'open' : 'pre-existing');
      tally.severity[severity] += 1;
      tally.ends[ended] += 1;
      by.severity[severity] += 1;
      by.ends[ended] += 1;
    }
  }
};

/**
 * The tallies over `state`, each attempt under its recipe in `ran` (`recipesRun` of the events
 * `state` folds) and each step's lens from `source`, and each tally's split by model.
 */
const build = (state: State, source: LensSource, ran: ReadonlyMap<string, string>) => {
  const split: Split = new Map();
  const lenses = new Map(source.lenses.map(({ name, path }) => [name, { ...counts(), path }]));
  const gone = new Map<string, LensTally & { recipe: string; stepId: string }>();
  const shared = new Map<string, SharedTally>();
  const lensTally = (lens: string): LensTally => {
    const found = lenses.get(lens) ?? { ...counts(), path: '' };
    lenses.set(lens, found);
    return found;
  };
  for (const batch of state.batches.values()) {
    // A batch has steps only once a recipe was chosen.
    const recipe = batch.recipe?.name;
    if (recipe === undefined) continue;
    for (const step of batch.steps.values()) {
      // A Taster's step: a round with its verdict, or blocked with the findings only a Taster
      // records. Any brewer may block on findings, so that alone makes no lens step.
      const tasted = lensRounds(batch, step.id).some(
        ({ ran }) => ran.outcome.kind === 'succeeded' || ran.findings !== undefined,
      );
      // Where an attempt counts: its lens's tally, its lenses' together, or, for a Taster's step,
      // its step's apart when the files no longer give it a lens; nowhere for no lens step.
      const targetOf = (attempt: number): Target | undefined => {
        const key = attemptKey.encode({ batchId: batch.id, stepId: step.id, attempt });
        const ranIn = ran.get(key) ?? recipe;
        const inFiles = source.step(ranIn, step.id);
        if (inFiles?.together !== undefined) {
          const names = inFiles.together;
          const byLens = new Map(names.map((name) => [name, lensTally(name)]));
          const row = shared.get(names.join(',')) ?? {
            lenses: names,
            rounds: 0,
            usage: { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 },
          };
          shared.set(names.join(','), row);
          return {
            tallies: [...byLens.values()],
            of: (finding) => byLens.get(lensOfFinding(finding, undefined) ?? ''),
            row,
            shared: row,
          };
        }
        const one = (tally: LensTally): Target => ({
          tallies: [tally],
          of: () => tally,
          row: tally,
        });
        if (inFiles?.lens !== undefined) return one(lensTally(inFiles.lens));
        if (!tasted) return undefined;
        const apart = JSON.stringify([ranIn, step.id]);
        const found = gone.get(apart) ?? { ...counts(), recipe: ranIn, stepId: step.id };
        gone.set(apart, found);
        return one(found);
      };
      for (const attempt of step.attempts.values()) {
        if (attempt.phase !== 'finished') continue;
        const target = targetOf(attempt.attempt);
        if (target === undefined) continue;
        addUsage(target.row.usage, attempt.usage);
        // An attempt that reported no usage and made no round adds no model to the split.
        if (attempt.usage !== undefined) {
          addUsage(modelTally(split, target.row, attempt.claude?.model).usage, attempt.usage);
        }
      }
      addRounds(batch, step.id, targetOf, split);
      for (const { stepId, attempt, finding, word } of batch.fixed ?? []) {
        const tally = stepId === step.id ? targetOf(attempt)?.of(finding) : undefined;
        if (tally === undefined) continue;
        tally.words ??= { context: 0, call: 0, engine: 0, none: 0 };
        tally.words[word ?? 'none'] += 1;
      }
    }
  }
  return {
    lenses: [...lenses].sort(([a], [b]) => byName(a, b)),
    gone: [...gone.values()].sort(
      (a, b) => byName(a.recipe, b.recipe) || byName(a.stepId, b.stepId),
    ),
    shared: [...shared].sort(([a], [b]) => byName(a, b)).map(([, row]) => row),
    split,
  };
};

/**
 * The report over `state`, each attempt under its recipe in `ran` (`recipesRun` of the events
 * `state` folds) and each step's lens from `source`.
 */
export const lensReport = (
  state: State,
  source: LensSource,
  ran: ReadonlyMap<string, string>,
): LensReport => {
  const { lenses, gone, shared } = build(state, source, ran);
  return { lenses: lenses.map(([name, tally]) => ({ name, ...tally })), gone, shared };
};

const counted = (n: number, one: string, many: string): string =>
  `${number(n)} ${n === 1 ? one : many}`;

/** The non-zero counts of `of`, in its order, each with its name. */
const nonZero = <K extends string>(of: Record<K, number>, names: readonly K[]): string =>
  names
    .filter((name) => of[name] > 0)
    .map((name) => `${number(of[name])} ${name}`)
    .join(', ');

// How many steps passed after each number of rounds, fewest rounds first: `1 (2 steps), 3 (1 step)`.
const toPass = (passed: readonly number[]): string => {
  const steps = new Map<number, number>();
  for (const rounds of passed) steps.set(rounds, (steps.get(rounds) ?? 0) + 1);
  return [...steps]
    .sort(([a], [b]) => a - b)
    .map(([rounds, n]) => `${number(rounds)} (${counted(n, 'step', 'steps')})`)
    .join(', ');
};

// The rounds and their findings by severity, how those ended, what was not recorded, and the tokens.
const tallyLines = ({
  rounds,
  passed,
  severity,
  ends,
  words,
  notRecorded,
  usage,
}: LensTally): string[] => {
  if (rounds === 0) {
    const spent = Object.values(usage).some((count) => count > 0);
    return ['  no rounds', ...(spent ? [tokensLine(usage)] : [])];
  }
  const found = severity.blocker + severity.major + severity.minor;
  const unknown = [
    ...(notRecorded.rounds === 0 ? [] : [counted(notRecorded.rounds, 'round', 'rounds')]),
    ...(notRecorded.findings === 0 ? [] : [counted(notRecorded.findings, 'finding', 'findings')]),
  ];
  return [
    `  ${counted(rounds, 'round', 'rounds')}, ${
      found === 0
        ? 'no findings'
        : `${counted(found, 'finding', 'findings')}: ${nonZero(severity, ['blocker', 'major', 'minor'])}`
    }`,
    ...(found === 0
      ? []
      : [`  ended: ${nonZero(ends, ['fixed', 'dismissed', 'pre-existing', 'open'])}`]),
    ...(words === undefined
      ? []
      : [
          `  fixed by word: ${nonZero({ ...words, 'no word': words.none }, ['context', 'call', 'engine', 'no word'])}`,
        ]),
    ...(passed.length === 0 ? [] : [`  rounds to pass: ${toPass(passed)}`]),
    ...(unknown.length === 0 ? [] : [`  not recorded: ${unknown.join(', ')}`]),
    tokensLine(usage),
  ];
};

/** What `foedrum lenses` prints. */
export const formatLensReport = ({ lenses, gone, shared }: LensReport): string => {
  if (lenses.length === 0 && gone.length === 0) return 'No lenses.\n';
  const lines = [
    ...lenses.flatMap((lens) => [`${lens.name}  ${lens.path}`, ...tallyLines(lens)]),
    ...(shared.length === 0
      ? []
      : [
          '',
          'Lenses together, their tokens not split:',
          ...shared.flatMap(({ lenses: names, rounds, usage }) => [
            names.join(' + '),
            `  ${counted(rounds, 'round', 'rounds')}`,
            tokensLine(usage),
          ]),
        ]),
    ...(gone.length === 0
      ? []
      : [
          '',
          'Lens steps the recipe files no longer have:',
          ...gone.flatMap((step) => [`${step.recipe}/${step.stepId}`, ...tallyLines(step)]),
        ]),
  ];
  return `${lines.join('\n')}\n`;
};

/**
 * What `foedrum lenses` prints of what reviews missed: how many pull requests were reviewed, how
 * many of them have a miss, and each miss; nothing while none was reviewed.
 */
export const formatMisses = (state: State): string => {
  const reviewed = reviewedPullRequests(state).size;
  if (reviewed === 0) return '';
  const misses = [...state.batches.values()].flatMap((batch) => batch.misses ?? []);
  const missed = new Set(misses.map(({ pullRequest }) => pullRequest)).size;
  const lines = [
    `${counted(reviewed, 'pull request', 'pull requests')} reviewed, ${number(missed)} with a miss`,
    ...misses.map(({ pullRequest, repo, issue }) => `  ${pullRequest}: a miss, ${repo}#${issue}`),
  ];
  return `${lines.join('\n')}\n`;
};

/** What the rounds and attempts that ran on one model found and cost. */
export interface ModelTally {
  /** The full model id of the attempts' init event, or `undefined` for attempts that recorded none. */
  model: string | undefined;
  rounds: number;
  severity: Severities;
  ends: Ends;
  usage: Usage;
  /** The rounds and findings of this model no event recorded: absent when there are none. */
  notRecorded?: { rounds: number; findings: number };
}

/** Each lens's tally split by the model its attempts ran on. */
export interface LensModels {
  /** Every lens in use, in the report's order, with its models by id and the unrecorded one last. */
  lenses: readonly { name: string; models: readonly ModelTally[] }[];
  /** The lens steps the recipe files no longer have, split the same way. */
  gone: readonly { recipe: string; stepId: string; models: readonly ModelTally[] }[];
  /** The steps of lenses together, split the same way: their rounds and tokens only. */
  shared: readonly { lenses: readonly string[]; models: readonly ModelTally[] }[];
}

// The models of a tally by full id, the attempts with none last.
const modelsOf = (split: Split, row: LensTally | SharedTally): ModelTally[] =>
  [...(split.get(row)?.values() ?? [])]
    .sort((a, b) =>
      a.model === undefined ? 1 : b.model === undefined ? -1 : byName(a.model, b.model),
    )
    .map(({ notRecorded, ...each }) =>
      notRecorded.rounds + notRecorded.findings === 0 ? each : { ...each, notRecorded },
    );

/** The split of `lensReport`'s tallies by the model each attempt recorded. */
export const lensModels = (
  state: State,
  source: LensSource,
  ran: ReadonlyMap<string, string>,
): LensModels => {
  const { lenses, gone, shared, split } = build(state, source, ran);
  return {
    lenses: lenses.map(([name, tally]) => ({ name, models: modelsOf(split, tally) })),
    gone: gone.map((step) => ({
      recipe: step.recipe,
      stepId: step.stepId,
      models: modelsOf(split, step),
    })),
    shared: shared.map((row) => ({ lenses: row.lenses, models: modelsOf(split, row) })),
  };
};

const modelName = (model: string | undefined): string => model ?? 'model not recorded';

// Each model under its id, with the lines of its tally, which has no rounds-to-pass count.
const modelLines = (models: readonly ModelTally[]): string[] =>
  models.flatMap((each) => [
    `  ${modelName(each.model)}`,
    ...tallyLines({
      ...each,
      passed: [],
      notRecorded: each.notRecorded ?? { rounds: 0, findings: 0 },
    }).map((line) => `  ${line}`),
  ]);

/** What `foedrum lenses` prints after the report: each lens by model, or nothing when none ran. */
export const formatLensModels = ({ lenses, gone, shared }: LensModels): string => {
  const ran = lenses.filter(({ models }) => models.length > 0);
  const joint = shared.filter(({ models }) => models.length > 0);
  if (ran.length === 0 && gone.length === 0 && joint.length === 0) return '';
  const lines = [
    'By model:',
    ...ran.flatMap(({ name, models }) => [name, ...modelLines(models)]),
    ...(joint.length === 0
      ? []
      : [
          '',
          'Lenses together, their tokens not split:',
          ...joint.flatMap(({ lenses: names, models }) => [
            names.join(' + '),
            ...models.flatMap(({ model, rounds, usage }) => [
              `  ${modelName(model)}`,
              `    ${counted(rounds, 'round', 'rounds')}`,
              `  ${tokensLine(usage)}`,
            ]),
          ]),
        ]),
    ...(gone.length === 0
      ? []
      : [
          '',
          'Lens steps the recipe files no longer have:',
          ...gone.flatMap((step) => [`${step.recipe}/${step.stepId}`, ...modelLines(step.models)]),
        ]),
  ];
  return `${lines.join('\n')}\n`;
};

/** A step's lens, or its lenses together. */
const together = (
  found: { lens?: string; together?: readonly string[] } | undefined,
): { lens: string | undefined; together?: readonly string[] } =>
  found?.together === undefined
    ? { lens: found?.lens }
    : { lens: undefined, together: found.together };

/** The lenses in use and each recipe's lens steps, from the loaded files. */
export const lensSource = ({ recipes, brewers, catalog }: LoadedBrewers): LensSource => ({
  lenses: catalog.lenses
    .filter(({ name }) => catalog.named.reviewLenses.has(name))
    .map(({ name, path }) => ({ name, path })),
  step: (recipe, stepId) =>
    recipes.find(recipe)?.has(stepId) === true ? together(brewers.find(recipe, stepId)) : undefined,
});
