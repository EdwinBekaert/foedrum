// The decisions of node scripts/tasting-compare.ts's seeded comparison, and what its other modes
// share: the setups and their recipes, how a run's Tasters are scored against the key, which run
// is next, and the table. Nothing here starts a process. The comparison and its choice rule:
// ADR 0224.

import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { cutFindingText } from '../../src/engine/decide.ts';
import { onFindings } from '../../src/engine/fold.ts';
import { parseFrontmatter } from '../../src/formats/frontmatter.ts';
import type { Event, Usage } from '../../src/schemas/events.ts';
import { DEFAULT_AGENT, Effort, ModelId, ModelLevel } from '../../src/schemas/models.ts';
import { KeptFinding, lensOfFinding, TastingFinding } from '../../src/schemas/out-doc.ts';
import type { StepOutcome } from '../../src/schemas/step-outcome.ts';
import { z } from '../../src/schemas/zod.ts';
import type { Scripted } from '../../test/helpers/nip-fixture.ts';

/** The seven default diff lenses, in the order the apart setup's group runs them. */
const SEVEN = [
  'diff/acceptance',
  'diff/correctness',
  'diff/cross-platform',
  'diff/design-conformance',
  'diff/necessity',
  'diff/security',
  'diff/test-design',
] as const;

/** The three lenses Nip had when the comparison was measured, kept so its setup means what it meant. */
const NIP = ['diff/correctness', 'diff/acceptance', 'diff/security'] as const;

/** A setup that runs, and its lenses. */
export const SETUPS = {
  'apart-7': { lenses: SEVEN as readonly string[] },
  'together-7': { lenses: SEVEN as readonly string[] },
  'together-nip': { lenses: NIP as readonly string[] },
} as const;
export type SetupName = keyof typeof SETUPS;
const SETUP_NAMES = Object.keys(SETUPS) as SetupName[];

/**
 * The level a measured brewer's step names, which the run's models.jsonc maps to the given model:
 * no other step of its recipe runs on it.
 */
export const MEASURED: ModelLevel = 'strong';

/** The level Taster steps on `model` name: the level itself, or `strong`, which models.jsonc maps to an id. */
export const levelOf = (model: string): ModelLevel => {
  const level = ModelLevel.safeParse(model);
  return level.success ? level.data : MEASURED;
};

/** The models.jsonc of a run whose Tasters are on `model`: none for a level, `strong` mapped to an id. */
export const modelsFileOf = (model: string): Record<string, string> =>
  ModelLevel.safeParse(model).success
    ? {}
    : {
        'models.jsonc': `${JSON.stringify({ [DEFAULT_AGENT]: { kind: 'claude', models: { [MEASURED]: model } } }, null, 2)}\n`,
      };

/** `--model`, a level or a model id, and `--effort`, checked; throws on either. */
export const tasterModelOf = (model: string, effort: string): { model: string; effort: Effort } => {
  if (!ModelLevel.safeParse(model).success && !ModelId.safeParse(model).success) {
    throw new Error(
      `--model takes a level, ${ModelLevel.options.join(', ')}, or a model id models.jsonc accepts, such as claude-opus-5-5, not "${model}"`,
    );
  }
  const parsed = Effort.safeParse(effort);
  if (!parsed.success) {
    throw new Error(`--effort takes one of ${Effort.options.join(', ')}, not "${effort}"`);
  }
  return { model, effort: parsed.data };
};

/** A run's scratch folder name: a setup's name with what Windows refuses in a folder's name replaced. */
export const scratchNameOf = (name: string): string => name.replace(/[^A-Za-z0-9._-]/g, '_');

/** The Tasters' model, a level or a model id, and effort, which a seeded run is given. */
export interface SeededTaster {
  model: string;
  effort: Effort;
}

/**
 * The seeded mode's `--model` and `--effort`, or undefined without them, and with `--real` or
 * `--brewer`, whose runs read them; throws on a wrong combination.
 */
export const seededTasterOf = (given: {
  real?: boolean;
  plan?: boolean;
  brewer?: string;
  model?: string;
  effort?: string;
}): SeededTaster | undefined => {
  const { real, plan, brewer, model, effort } = given;
  if (real === true || brewer !== undefined) return undefined;
  if (model === undefined && effort === undefined) return undefined;
  if (plan === true) {
    throw new Error("--model and --effort set the seeded change's Tasters: not with --plan");
  }
  if (model === undefined) throw new Error('--effort needs --model <level or id>');
  if (effort === undefined) throw new Error('--model needs --effort <effort>');
  return tasterModelOf(model, effort);
};

/** The folders of a seeded run's records: none by default, `seeded/<model>-<effort>` given a Taster. */
export const seededFolders = (taster?: SeededTaster): string[] =>
  taster === undefined ? [] : ['seeded', scratchNameOf(`${taster.model}-${taster.effort}`)];

/** The line that heads the table of a run given a Taster: what it asked for, and what the receipts named. */
export const tasterLine = (
  { model, effort }: SeededTaster,
  records: readonly RunRecord[],
): string => {
  const named = [
    ...new Set(records.flatMap(({ attempts }) => attempts.flatMap(({ models = [] }) => models))),
  ];
  const ran = named.length === 0 ? ': not named' : ` ${named.join(', ')}`;
  return escapeCell(`Tasters on ${model} at ${effort}; ran on${ran}`);
};

/** The step that commits the seeded change: a scripted Cellarman, no model. */
export const IMPLEMENT = 'implement';
/** The step id of a together setup's one Taster, and of the apart setup's group. */
export const TASTE = 'taste';

/**
 * Where a run's Tasters send their findings: back to the scripted step, once, as every Taster's
 * findings go back. That step's next turn ends the run, so a run measures one round.
 */
export const backTo = (goto: string) => ({ onFindings: { goto, maxRounds: 1 } });

/** The summary of the scripted step's turn that ends a run after its first tasting round. */
export const ROUND_ONE_END = 'tasting-compare ends the run after its first tasting round';

/**
 * The scripted step's turn after the Tasters' first round sent the batch back: it ends
 * blocked, so the batch is Stuck and the run ends with round 1 alone, at no more Taster sessions.
 */
export const AFTER_ROUND_ONE: Scripted = {
  files: {},
  message: '',
  summary: ROUND_ONE_END,
  doc: { status: 'blocked', blockerKind: 'environment' },
};

/** How a run ended that its scripted step ended after the first tasting round. */
export const ENDED_AFTER_ROUND_ONE = 'after round 1';

/** A lens step's id in the apart group: the lens's name without its folder. */
export const stepIdOf = (lens: string): string => lens.slice(lens.indexOf('/') + 1);

/** The lenses each Taster step of `setup` reviews through, by step id. */
const tasterSteps = (setup: SetupName): Map<string, readonly string[]> => {
  const { lenses } = SETUPS[setup];
  return setup === 'apart-7'
    ? new Map(lenses.map((lens) => [stepIdOf(lens), [lens]]))
    : new Map([[TASTE, lenses]]);
};

/**
 * The recipe of `setup`: the scripted implementer, then its Tasters, each the default `taster`
 * on `standard` at `moderate`, or on the level and effort of `taster`, and the pull request a
 * recipe that commits must open, on the fake code host. No check runs, and testFirst off skips
 * the Gauger and the Cellarman's tests input: the seeded change is not test-first.
 */
export const recipeText = (
  setup: SetupName,
  taster: SeededTaster = { model: 'standard', effort: 'moderate' },
): string => {
  const { lenses } = SETUPS[setup];
  const levels = { model: levelOf(taster.model), effort: taster.effort };
  const taste =
    setup === 'apart-7'
      ? {
          id: TASTE,
          parallel: lenses.map((lens) => ({
            id: stepIdOf(lens),
            brewer: 'taster',
            ...levels,
            lens,
          })),
          ...backTo(IMPLEMENT),
        }
      : {
          id: TASTE,
          brewer: 'taster',
          ...levels,
          lenses,
          ...backTo(IMPLEMENT),
        };
  const recipe = {
    name: setup,
    type: 'brew',
    description: `The seeded change of #567, tasted ${setup.startsWith('apart') ? 'apart' : 'together'}`,
    guidance: {
      chooseWhen: 'The seeded change of #567, to compare tastings',
      notWhen: 'Any real order',
      bestUsed: 'Through node scripts/tasting-compare.ts',
    },
    testFirst: false,
    steps: [
      {
        id: 'gauge',
        brewer: 'gauger',
        model: 'standard',
        effort: 'larger',
        when: 'recipe.testFirst',
      },
      { id: IMPLEMENT, brewer: 'cellarman', model: 'standard', effort: 'larger' },
      taste,
      { action: 'openPullRequest' },
    ],
  };
  return `// node scripts/tasting-compare.ts's setup ${setup} (ADR 0224).\n${JSON.stringify(recipe, null, 2)}\n`;
};

/** The Brewery's files of a seeded run beyond Nip's: its recipe, and with a model id its models.jsonc. */
export const seededBreweryFiles = (
  setup: SetupName,
  taster?: SeededTaster,
): Record<string, string> => ({
  [`recipes/${setup}.jsonc`]: recipeText(setup, taster),
  ...(taster === undefined ? {} : modelsFileOf(taster.model)),
});

/** One planted defect: its lens, its file, the line ranges it is in, and what it is. */
export interface Defect {
  id: string;
  lens: string;
  file: string;
  lines: readonly (readonly [number, number])[];
  what: string;
}
export interface Key {
  defects: readonly Defect[];
}

const Line = z.int().positive();
const KeyFile = z.strictObject({
  defects: z
    .array(
      z.strictObject({
        id: z.string().min(1),
        lens: z.string().min(1),
        file: z.string().min(1),
        lines: z
          .array(
            z
              .tuple([Line, Line])
              .refine(([from, to]) => from <= to, 'A range must not end before it starts'),
          )
          .min(1),
        what: z.string().min(1),
      }),
    )
    .min(1),
});

/** The key of `key.json`'s text; throws when it is not one. */
export const readKey = (text: string): Key => KeyFile.parse(JSON.parse(text));

/** The lines a patch adds, by the new file's path and its line number there. */
export const addedLines = (patch: string): Map<string, Set<number>> => {
  const added = new Map<string, Set<number>>();
  let file: string | undefined;
  let line = 0;
  // The lines of the hunk still to come, by its header's counts: inside one, `+++ ` is a line.
  let oldLeft = 0;
  let newLeft = 0;
  for (const text of patch.split(/\r?\n/)) {
    if (oldLeft > 0 || newLeft > 0) {
      if (text.startsWith('+')) {
        if (file !== undefined) added.set(file, (added.get(file) ?? new Set()).add(line));
        line += 1;
        newLeft -= 1;
      } else if (text.startsWith('-')) oldLeft -= 1;
      else if (!text.startsWith('\\')) {
        // A context line; `\ No newline at end of file` counts as none.
        line += 1;
        oldLeft -= 1;
        newLeft -= 1;
      }
      continue;
    }
    const hunk = /^@@ -\d+(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(text);
    if (text.startsWith('diff --git ')) file = undefined;
    else if (text.startsWith('+++ ')) file = text.startsWith('+++ b/') ? text.slice(6) : undefined;
    else if (hunk !== null) {
      oldLeft = Number(hunk[1] ?? '1');
      line = Number(hunk[2]);
      newLeft = Number(hunk[3] ?? '1');
    }
  }
  return added;
};

/** What is wrong with `key` against the change's patch: a defect must sit on lines it adds. */
export const keyProblems = (key: Key, patch: string): string[] => {
  const added = addedLines(patch);
  const problems: string[] = [];
  for (const { id, file, lines } of key.defects) {
    const ours = added.get(file);
    if (ours === undefined) {
      problems.push(`${id}: the change adds no line to ${file}`);
      continue;
    }
    for (const [from, to] of lines) {
      if (![...ours].some((line) => from <= line && line <= to)) {
        problems.push(`${id}: ${file}:${from}-${to} has no line the change adds`);
      }
    }
  }
  return problems;
};

/** A Taster's step's attempt as `step.finished` records it. */
export interface FinishedAttempt {
  stepId: string;
  attempt: number;
  outcome: StepOutcome;
  /** A Taster's findings, recorded when they blocked it. */
  findings?: { kept: readonly unknown[]; more: number } | undefined;
  usage?: Usage | undefined;
  receipt?:
    | {
        turns: number;
        durationMs?: number | undefined;
        models?: readonly { model: string }[] | undefined;
      }
    | undefined;
}

/**
 * A finding of a run. A Taster blocked by its findings is read from the event's record, which the
 * engine keeps without the confidence (ADR 0817): it has one only when the Taster's out doc gives it.
 */
export type RecordedFinding = KeptFinding & { confidence?: number };

/** One Taster attempt of a run. */
export interface TasterAttempt {
  stepId: string;
  lenses: readonly string[];
  /** Why the attempt did not succeed with a valid out doc; undefined when it did. */
  failure: string | undefined;
  findings: readonly RecordedFinding[];
  usage: Usage | undefined;
  turns: number | undefined;
  durationMs: number | undefined;
  /** The risks it left, which are no findings. */
  riskLeft?: readonly string[];
  /** The models it ran on, by claude's receipt. */
  models?: readonly string[];
  /** The real mode's reading of its transcript: the files it read, by path in its worktree. */
  opened?: readonly string[];
  /** What it reached outside its worktree, which fails its run. */
  outside?: readonly string[];
  /** What it asked for outside its worktree and was refused. */
  refused?: readonly string[];
  /** Why its transcript cannot say what it read, of an attempt that succeeded: no measurement at all. */
  unreadable?: string;
  /** Its out doc's text past the frontmatter, from its transcript. */
  body?: string;
}

/** One run of a setup, as the shell keeps it. */
export interface RunRecord<Setup extends string = SetupName> {
  setup: Setup;
  run: number;
  /** A failed run's second go. */
  retry?: true;
  /** `on_tap`, or how the batch ended instead. */
  ended: string;
  wallMs: number;
  attempts: readonly TasterAttempt[];
}

/** The records of a results.jsonl's text, one per line. */
export const recordsIn = <Run>(text: string): Run[] =>
  text
    .split(/\r?\n/)
    .filter((line) => line !== '')
    .map((line) => JSON.parse(line) as Run);

/** The records of a comparison's folder, from its results.jsonl; none when it has no file. */
export const readRecordsIn = <
  Setup extends string,
  Run extends RunRecord<Setup> = RunRecord<Setup>,
>(
  folder: string,
): Run[] => {
  const file = join(folder, 'results.jsonl');
  return existsSync(file) ? recordsIn<Run>(readFileSync(file, 'utf8')) : [];
};

/** The findings of a Taster's output, read by `schema`, and how many it refused. */
const findingsOf = <Finding extends RecordedFinding>(
  output: unknown,
  schema: z.ZodType<Finding>,
): { findings: Finding[]; refused: number } => {
  const listed =
    typeof output === 'object' && output !== null && 'findings' in output
      ? output.findings
      : undefined;
  const findings: Finding[] = [];
  let refused = 0;
  for (const item of Array.isArray(listed) ? listed : []) {
    const read = schema.safeParse(item);
    if (read.success) findings.push(read.data);
    else refused += 1;
  }
  return { findings, refused };
};

/**
 * `kept` with the confidence the Taster's out doc `doc` gave each of them, which the engine's record
 * of a Taster blocked by its findings lacks (ADR 0817). The record cuts a finding's text, so the doc's
 * is cut the same way to find it; a finding the doc does not hold stays without one.
 */
const withConfidences = (kept: readonly RecordedFinding[], doc: string): RecordedFinding[] => {
  let data: Record<string, unknown>;
  try {
    data = parseFrontmatter(doc).data;
  } catch {
    return [...kept];
  }
  const { findings } = findingsOf(data, TastingFinding);
  return kept.map((finding) => {
    const given = findings.find(
      (each) =>
        each.line === finding.line &&
        each.severity === finding.severity &&
        cutFindingText(each.why) === finding.why &&
        (each.file === undefined ? undefined : cutFindingText(each.file)) === finding.file,
    );
    return given === undefined ? finding : { ...finding, confidence: given.confidence };
  });
};

/** The risks a succeeded Taster's output left, none when it lists none. */
const risksOf = (output: unknown): { riskLeft?: readonly string[] } => {
  const read = z.looseObject({ riskLeft: z.array(z.string()).min(1) }).safeParse(output);
  return read.success ? { riskLeft: read.data.riskLeft } : {};
};

/** A Taster attempt's out doc, by its step's id and attempt; undefined when it cannot be had. */
export type DocOf = (stepId: string, attempt: number) => string | undefined;

/**
 * The attempts of `steps`, the lenses of each Taster step by id, in the order they finished. A
 * Taster blocked by its findings gets their confidence from its out doc, when `docOf` has it.
 */
const attemptsIn = (
  finished: readonly FinishedAttempt[],
  steps: ReadonlyMap<string, readonly string[]>,
  docOf?: DocOf,
): TasterAttempt[] => {
  const attempts: TasterAttempt[] = [];
  for (const { stepId, attempt, outcome, usage, receipt, findings: recorded } of finished) {
    const lenses = steps.get(stepId);
    if (lenses === undefined) continue;
    let failure: string | undefined;
    let findings: RecordedFinding[] = [];
    switch (outcome.kind) {
      case 'succeeded': {
        const read = findingsOf(outcome.output, TastingFinding);
        findings = read.findings;
        if (read.refused > 0) {
          failure = `succeeded with ${read.refused} finding${read.refused === 1 ? '' : 's'} the schema refuses`;
        }
        break;
      }
      case 'failed': {
        // A Taster blocked by its findings reviewed: the event recorded them, its first ones when
        // there were more.
        if (!onFindings(outcome)) {
          failure = `failed: ${outcome.reason}`;
          break;
        }
        const read = findingsOf({ findings: recorded?.kept ?? [] }, KeptFinding);
        const doc = docOf?.(stepId, attempt);
        findings = doc === undefined ? read.findings : withConfidences(read.findings, doc);
        const more = recorded?.more ?? 0;
        if (more > 0) failure = `blocked by its findings, ${more} of them not recorded`;
        break;
      }
      case 'needs_input':
      case 'cancelled':
        failure = outcome.kind;
        break;
      default:
        outcome satisfies never;
    }
    attempts.push({
      stepId,
      lenses,
      failure,
      findings,
      usage,
      turns: receipt?.turns,
      durationMs: receipt?.durationMs,
      ...(outcome.kind === 'succeeded' ? risksOf(outcome.output) : {}),
      ...(receipt?.models === undefined
        ? {}
        : { models: receipt.models.map(({ model }) => model) }),
    });
  }
  return attempts;
};

/** The Taster attempts of a run of `setup`, in the order they finished; the implementer's left out. */
export const attemptsOf = (
  finished: readonly FinishedAttempt[],
  setup: SetupName,
): TasterAttempt[] => attemptsIn(finished, tasterSteps(setup));

/** A run's record from its store's events: how its batch ended, and the attempts of `steps`. */
export const recordIn = (
  events: readonly { event: Event }[],
  steps: ReadonlyMap<string, readonly string[]>,
  docOf?: DocOf,
): Pick<RunRecord, 'ended' | 'attempts'> => {
  // The last end counts: a Stuck batch that was resumed may go on tap after all.
  let ended = 'not ended';
  const finished: FinishedAttempt[] = [];
  for (const { event } of events) {
    if (event.type === 'batch.on_tap') ended = 'on_tap';
    else if (event.type === 'batch.stuck') {
      const { reason } = event;
      ended =
        reason.kind === 'blocked' && reason.summary === ROUND_ONE_END
          ? ENDED_AFTER_ROUND_ONE
          : `stuck: ${reason.kind}`;
    } else if (event.type === 'batch.cancelled') ended = 'cancelled';
    else if (event.type === 'step.finished') finished.push(event);
  }
  return { ended, attempts: attemptsIn(finished, steps, docOf) };
};

/** A run's record from its store's events: how its batch ended, and its Taster attempts. */
export const recordOf = (
  events: readonly { event: Event }[],
  setup: SetupName,
  docOf?: DocOf,
): Pick<RunRecord, 'ended' | 'attempts'> => recordIn(events, tasterSteps(setup), docOf);

/** Why a run whose batch ended as it should failed all the same: one of its Taster attempts failed. */
export const attemptFailure = (attempts: readonly TasterAttempt[]): string | undefined => {
  const failed = attempts.find(({ failure }) => failure !== undefined);
  return failed === undefined ? undefined : `${failed.stepId}: ${failed.failure}`;
};

/** Why a run failed, or undefined: its batch is not on tap, or one of its Taster attempts failed. */
export const runFailure = ({
  ended,
  attempts,
}: Pick<RunRecord, 'ended' | 'attempts'>): string | undefined =>
  ended !== 'on_tap' && ended !== ENDED_AFTER_ROUND_ONE
    ? `the batch ended ${ended}`
    : attemptFailure(attempts);

/** A finding outside the key, for a person to judge. */
export interface OtherFinding {
  stepId: string;
  finding: RecordedFinding;
}
export interface RunScore {
  /** The defects of the setup's lenses a finding is on, in the key's order. */
  found: { defect: string; ownLens: boolean }[];
  others: OtherFinding[];
}

/** Whether a Taster's `file` names `file`: as it is, with `./` or backslashes, or as a longer path. */
const sameFile = (given: string, file: string): boolean => {
  const path = given.replaceAll('\\', '/').replace(/^(\.\/)+/, '');
  return path === file || path.endsWith(`/${file}`);
};

export const onDefect = ({ file, line }: RecordedFinding, defect: Defect): boolean =>
  file !== undefined &&
  line !== undefined &&
  sameFile(file, defect.file) &&
  defect.lines.some(([from, to]) => from <= line && line <= to);

/** The defects of `lenses` in `key`. */
const defectsOf = (key: Key, lenses: readonly string[]): Defect[] =>
  key.defects.filter(({ lens }) => lenses.includes(lens));

/** Scores `attempts` against `planted`, by what `isOn` says of a finding; every other finding is listed. */
export const scoreAttempts = <Planted extends { id: string; lens: string }>(
  attempts: readonly TasterAttempt[],
  planted: readonly Planted[],
  isOn: (finding: RecordedFinding, one: Planted) => boolean,
): RunScore => {
  const hits = new Map<string, boolean>();
  const others: OtherFinding[] = [];
  for (const { stepId, lenses: stepLenses, findings } of attempts) {
    const stepLens = stepLenses.length === 1 ? stepLenses[0] : undefined;
    for (const finding of findings) {
      const on = planted.filter((one) => isOn(finding, one));
      if (on.length === 0) others.push({ stepId, finding });
      for (const { id, lens } of on) {
        const own = lensOfFinding(finding, stepLens) === lens;
        hits.set(id, (hits.get(id) ?? false) || own);
      }
    }
  }
  const found = planted
    .filter(({ id }) => hits.has(id))
    .map(({ id }) => ({ defect: id, ownLens: hits.get(id) === true }));
  return { found, others };
};

/** Scores a run against the defects of its setup's lenses; every other finding is listed. */
export const scoreRun = (record: RunRecord, key: Key) =>
  scoreAttempts(record.attempts, defectsOf(key, SETUPS[record.setup].lenses), onDefect);

/**
 * The confidence of each finding of a run that is on a planted defect of its setup's lenses, in the
 * order the attempts report them; a finding with none (ADR 0817) is left out.
 */
export const plantedConfidences = (record: RunRecord, key: Key): number[] => {
  const planted = defectsOf(key, SETUPS[record.setup].lenses);
  return record.attempts.flatMap(({ findings }) =>
    findings.flatMap((finding) =>
      finding.confidence !== undefined && planted.some((defect) => onDefect(finding, defect))
        ? [finding.confidence]
        : [],
    ),
  );
};

/** The confidence of the findings of a comparison, by what the measurement says each one is. */
export interface ConfidenceGroups {
  planted: readonly number[];
  real: readonly number[];
  noise: readonly number[];
}

/**
 * How confidence is spread over the three groups, as a markdown table of a row per group: how many
 * findings, and the lowest, mean and highest confidence to two decimals; `-` for a group with none.
 */
export const confidenceSpread = (groups: ConfidenceGroups): string => {
  const rows = (
    [
      ['planted found', groups.planted],
      ['real other', groups.real],
      ['noise', groups.noise],
    ] as const
  ).map(([name, values]) => {
    if (values.length === 0) return `| ${name} | 0 | - | - | - |`;
    const mean = values.reduce((sum, each) => sum + each, 0) / values.length;
    const cells = [Math.min(...values), mean, Math.max(...values)].map((each) => each.toFixed(2));
    return `| ${name} | ${values.length} | ${cells.join(' | ')} |`;
  });
  return `${['| Group | Findings | Lowest | Mean | Highest |', '|---|---|---|---|---|', ...rows].join('\n')}\n`;
};

/** A setup as the table shows it: the three that run, and Nip's three apart read from apart-7. */
export type Shown = SetupName | 'apart-nip';
const SHOWN: readonly Shown[] = ['apart-7', 'together-7', 'apart-nip', 'together-nip'];

export interface Tokens extends Usage {
  total: number;
}
export interface SetupSummary<Setup extends string = Shown> {
  setup: Setup;
  /** The planted defects of the setup's lenses. */
  defects: number;
  /** Per scored run, in run order: the defects found, those of them its own lens named, the others. */
  found: number[];
  ownLens: number[];
  meanFound: number;
  /** In how many scored runs each defect was found, by its id. */
  perDefect: Map<string, number>;
  /** In how many of those runs a finding that names its own lens found each defect. */
  ownPerDefect: Map<string, number>;
  others: OtherFinding[][];
  meanTokens: Tokens;
  meanTurns: number;
  meanAttemptMs: number;
  /** The tasting's time: a group's steps side by side, a step's attempts one after the other. */
  meanTasteMs: number;
  meanWallMs: number;
  failed: { run: number; why: string }[];
}

const mean = (values: readonly number[]): number =>
  values.length === 0 ? Number.NaN : values.reduce((sum, value) => sum + value, 0) / values.length;

export const tokensOf = (attempts: readonly TasterAttempt[]): Tokens => {
  const sum = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 };
  for (const { usage } of attempts) {
    if (usage === undefined) continue;
    sum.inputTokens += usage.inputTokens;
    sum.outputTokens += usage.outputTokens;
    sum.cacheReadTokens += usage.cacheReadTokens;
    sum.cacheWriteTokens += usage.cacheWriteTokens;
  }
  const total = sum.inputTokens + sum.outputTokens + sum.cacheReadTokens + sum.cacheWriteTokens;
  return { ...sum, total };
};

/**
 * How long a run tasted: each step's attempts one after the other, the steps of a group side by
 * side, so the longest step; the same measure in every setup, where a run's wall time also holds
 * its implementer and its pull request.
 */
const tasteMsOf = (attempts: readonly TasterAttempt[]): number => {
  const steps = new Map<string, number>();
  for (const { stepId, durationMs } of attempts) {
    steps.set(stepId, (steps.get(stepId) ?? 0) + (durationMs ?? 0));
  }
  return Math.max(0, ...steps.values());
};

/** A scored run's view for one shown setup: its attempts and its wall time. */
export interface Scored {
  attempts: readonly TasterAttempt[];
  wallMs: number;
}

/** One shown setup's sums over its scored runs and their scores, of `planted`. */
export const summaryOf = <Setup extends string>(
  setup: Setup,
  planted: readonly { id: string }[],
  scored: readonly Scored[],
  scores: readonly RunScore[],
  failed: SetupSummary['failed'],
): SetupSummary<Setup> => {
  const runsFinding = (id: string, own: boolean): number =>
    scores.filter(({ found }) =>
      found.some(({ defect, ownLens }) => defect === id && (ownLens || !own)),
    ).length;
  const perDefect = new Map(planted.map(({ id }) => [id, runsFinding(id, false)]));
  const ownPerDefect = new Map(planted.map(({ id }) => [id, runsFinding(id, true)]));
  const tokens = scored.map(({ attempts }) => tokensOf(attempts));
  const meanOf = (pick: (tokens: Tokens) => number): number => mean(tokens.map(pick));
  const sumOf = (
    attempts: readonly TasterAttempt[],
    pick: (a: TasterAttempt) => number | undefined,
  ) => attempts.reduce((sum, attempt) => sum + (pick(attempt) ?? 0), 0);
  const found = scores.map(({ found }) => found.length);
  return {
    setup,
    defects: planted.length,
    found,
    ownLens: scores.map(({ found }) => found.filter(({ ownLens }) => ownLens).length),
    meanFound: mean(found),
    perDefect,
    ownPerDefect,
    others: scores.map(({ others }) => others),
    meanTokens: {
      inputTokens: meanOf((t) => t.inputTokens),
      outputTokens: meanOf((t) => t.outputTokens),
      cacheReadTokens: meanOf((t) => t.cacheReadTokens),
      cacheWriteTokens: meanOf((t) => t.cacheWriteTokens),
      total: meanOf((t) => t.total),
    },
    meanTurns: mean(scored.map(({ attempts }) => sumOf(attempts, (a) => a.turns))),
    meanAttemptMs: mean(scored.map(({ attempts }) => sumOf(attempts, (a) => a.durationMs))),
    meanTasteMs: mean(scored.map(({ attempts }) => tasteMsOf(attempts))),
    meanWallMs: mean(scored.map(({ wallMs }) => wallMs)),
    failed,
  };
};

/** A setup's runs: per run number the run that did not fail is scored, and every failed one is listed. */
export const runsOfSetup = <Setup extends string, Run extends RunRecord<Setup> = RunRecord<Setup>>(
  records: readonly Run[],
  setup: Setup,
  failure: (record: Run) => string | undefined,
): { scored: Run[]; failed: SetupSummary['failed'] } => {
  const scored: Run[] = [];
  const failed: SetupSummary['failed'] = [];
  for (const record of records.filter((each) => each.setup === setup)) {
    const why = failure(record);
    if (why !== undefined) failed.push({ run: record.run, why });
    else if (!scored.some(({ run }) => run === record.run)) scored.push(record);
  }
  scored.sort((a, b) => a.run - b.run);
  return { scored, failed };
};

/** `scored` as the steps of `lenses` alone, which never ran on their own, so have no wall time. */
export const runsReadFrom = (scored: readonly Scored[], lenses: readonly string[]): Scored[] => {
  const steps = new Set(lenses.map(stepIdOf));
  return scored.map(({ attempts }) => ({
    attempts: attempts.filter(({ stepId }) => steps.has(stepId)),
    wallMs: Number.NaN,
  }));
};

/**
 * Each shown setup over its runs. Nip's three apart are apart-7's correctness, acceptance and
 * security attempts, side by side: their tasting time is the longest of the three, and they have no
 * wall time of their own.
 */
export const summarize = (records: readonly RunRecord[], key: Key): SetupSummary[] =>
  SHOWN.map((setup) => {
    const read = setup === 'apart-nip';
    const { scored, failed } = runsOfSetup(records, read ? 'apart-7' : setup, runFailure);
    const planted = defectsOf(key, read ? NIP : SETUPS[setup].lenses);
    const runs: readonly Scored[] = read ? runsReadFrom(scored, NIP) : scored;
    const scores = runs.map(({ attempts }) => scoreAttempts(attempts, planted, onDefect));
    return summaryOf(setup, planted, runs, scores, failed);
  });

/**
 * The next run to brew of `setups`, setup by setup and run by run: a run with no record yet, or once
 * again a run whose only record failed; undefined once every setup has `runs` runs.
 */
export const nextRunOf = <Setup extends string, Run extends RunRecord<Setup> = RunRecord<Setup>>(
  setups: readonly Setup[],
  records: readonly Run[],
  runs: number,
  failure: (record: Run) => string | undefined,
): { setup: Setup; run: number; retry: boolean } | undefined => {
  for (const setup of setups) {
    for (let run = 1; run <= runs; run += 1) {
      const tried = records.filter((record) => record.setup === setup && record.run === run);
      if (tried.length === 0) return { setup, run, retry: false };
      if (tried.length === 1 && tried[0] !== undefined && failure(tried[0]) !== undefined) {
        return { setup, run, retry: true };
      }
    }
  }
  return undefined;
};

/** The next run of the three setups (`nextRunOf`). */
export const nextRun = (records: readonly RunRecord[], runs: number) =>
  nextRunOf(SETUP_NAMES, records, runs, runFailure);

export type Choice = 'together' | 'apart';

/**
 * The choice rule, written before the runs: together when it finds on average at least as many
 * planted defects as apart, less half a defect, with at least 30 % fewer tokens (the four kinds
 * summed); otherwise apart. Undefined while either setup has no scored run.
 */
export const choiceBetween = (
  summaries: readonly Pick<SetupSummary<string>, 'setup' | 'meanFound' | 'meanTokens'>[],
  apart: string,
  together: string,
): Choice | undefined => {
  const a = summaries.find(({ setup }) => setup === apart);
  const t = summaries.find(({ setup }) => setup === together);
  if (a === undefined || t === undefined) return undefined;
  if (Number.isNaN(a.meanFound) || Number.isNaN(t.meanFound)) return undefined;
  const asGood = t.meanFound >= a.meanFound - 0.5;
  // In whole numbers: 10 t <= 7 a, so 0.7's binary fraction never decides.
  const cheaper = t.meanTokens.total * 10 <= a.meanTokens.total * 7;
  return asGood && cheaper ? 'together' : 'apart';
};

/** The choice for the seven lenses and for Nip's. */
export const choiceOf = (
  summaries: readonly Pick<SetupSummary, 'setup' | 'meanFound' | 'meanTokens'>[],
): { seven: Choice | undefined; nip: Choice | undefined } => ({
  seven: choiceBetween(summaries, 'apart-7', 'together-7'),
  nip: choiceBetween(summaries, 'apart-nip', 'together-nip'),
});

/** Model text as one Markdown table cell or list line: nothing in it is read as Markdown or HTML. */
export const escapeCell = (text: string): string =>
  text
    .replace(/\r\n|[\r\n\p{Zl}\p{Zp}]/gu, ' ')
    .replace(/[\\`*_[\]|]/g, (character) => `\\${character}`)
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;');

/** Where a finding is, as a list line shows it. */
export const placeShown = ({ file, line }: RecordedFinding): string =>
  file === undefined ? 'no file' : `${file}${line === undefined ? '' : `:${line}`}`;

const round = (value: number, digits = 1): string =>
  Number.isNaN(value) ? '-' : String(Number(value.toFixed(digits)));
const thousands = (value: number): string =>
  Number.isNaN(value) ? '-' : Math.round(value).toLocaleString('en-US');
const seconds = (ms: number): string => (Number.isNaN(ms) ? '-' : `${round(ms / 1000, 0)} s`);

/** What a mode's one table names: its planted word and rows, its choices, and a setup that is only read. */
interface TableParts {
  planted: string;
  rows: readonly { id: string; lens: string }[];
  choices: readonly string[];
  readFromAnother: string;
}

/** A table's lines with a row per planted item and a column per setup, each cell as `cell` says. */
const rowsPerItem = (
  heading: string,
  rows: readonly { id: string; lens: string }[],
  summaries: readonly SetupSummary<string>[],
  cell: (summary: SetupSummary<string>, id: string) => string,
): string[] => [
  `| ${heading} | Lens | ${summaries.map(({ setup }) => setup).join(' | ')} |`,
  `|---|---|${summaries.map(() => '---|').join('')}`,
  ...rows.map(
    ({ id, lens }) => `| ${id} | ${lens} | ${summaries.map((s) => cell(s, id)).join(' | ')} |`,
  ),
];

/** The one table: per setup, per planted item, the choice, and every other finding. */
export const tableOf = (summaries: readonly SetupSummary<string>[], parts: TableParts): string => {
  const { planted, rows, choices, readFromAnother } = parts;
  const lines = [
    '| Setup | Found (mean) | Per run | Own lens (mean) | Other findings (mean) | Input | Output | Cache read | Cache write | Tokens | Turns | Attempts | Tasting | Wall | Failed runs |',
    '|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|',
  ];
  for (const s of summaries) {
    if (s.found.length === 0) {
      lines.push(
        `| ${s.setup} | no runs |  |  |  |  |  |  |  |  |  |  |  |  | ${s.failed.length} |`,
      );
      continue;
    }
    const t = s.meanTokens;
    lines.push(
      `| ${s.setup} | ${round(s.meanFound)} / ${s.defects} | ${s.found.join(', ')} | ${round(mean(s.ownLens))} | ${round(mean(s.others.map((o) => o.length)))} | ${thousands(t.inputTokens)} | ${thousands(t.outputTokens)} | ${thousands(t.cacheReadTokens)} | ${thousands(t.cacheWriteTokens)} | ${thousands(t.total)} | ${round(s.meanTurns)} | ${seconds(s.meanAttemptMs)} | ${seconds(s.meanTasteMs)} | ${seconds(s.meanWallMs)} | ${s.failed.length} |`,
    );
  }
  lines.push(
    '',
    ...rowsPerItem(planted, rows, summaries, ({ perDefect, found }, id) => {
      const times = perDefect.get(id);
      return times === undefined || found.length === 0 ? '-' : `${times}/${found.length}`;
    }),
  );
  lines.push('', ...choices);
  for (const s of summaries) {
    if (s.setup === readFromAnother) continue;
    for (const [index, others] of s.others.entries()) {
      if (others.length === 0) continue;
      lines.push('', `Other findings of ${s.setup}, scored run ${index + 1}:`, '');
      for (const { stepId, finding } of others) {
        const lens = finding.lens === undefined ? '' : `${finding.lens}, `;
        lines.push(
          `- ${stepId}: ${escapeCell(`${lens}${finding.severity} in ${placeShown(finding)}: ${finding.why}`)}`,
        );
      }
    }
  }
  for (const s of summaries) {
    if (s.setup === readFromAnother) continue;
    for (const { run, why } of s.failed) {
      lines.push('', `Failed: ${s.setup} run ${run}: ${escapeCell(why)}`);
    }
  }
  return `${lines.join('\n')}\n`;
};

/** The word a choice is shown by, when it was made or not. */
export const saidChoice = (made: Choice | undefined): string => made ?? 'not measured';

/**
 * The line per planted defect, as a table of its own: per setup, in how many of its scored
 * runs the defect was found by its own lens, found by others only, and not found.
 */
const foundByTable = (summaries: readonly SetupSummary[], key: Key): string => {
  const lines = rowsPerItem(
    'Defect found by',
    key.defects,
    summaries,
    ({ perDefect, ownPerDefect, found }, id) => {
      const times = perDefect.get(id);
      const own = ownPerDefect.get(id);
      if (times === undefined || own === undefined || found.length === 0) return '-';
      return `own ${own}, other ${times - own}, none ${found.length - times}`;
    },
  );
  return `${lines.join('\n')}\n`;
};

/** The diff mode's table, then its line per planted defect. */
export const tableMarkdown = (summaries: readonly SetupSummary[], key: Key): string => {
  const choice = choiceOf(summaries);
  const table = tableOf(summaries, {
    planted: 'Defect',
    rows: key.defects,
    choices: [
      `- Nip's three lenses as measured, which nip has a fourth beside since ADR 0343: ${saidChoice(choice.nip)} (apart-nip against together-nip)`,
      `- Seven lenses: ${saidChoice(choice.seven)} (apart-7 against together-7)`,
    ],
    readFromAnother: 'apart-nip',
  });
  return `${table}\n${foundByTable(summaries, key)}`;
};

/** The dry run's Tasters: each step reports the key's defects of its lenses. */
export const scriptedTastings = (setup: SetupName, key: Key): Record<string, readonly Scripted[]> =>
  Object.fromEntries(
    [...tasterSteps(setup)].map(([stepId, lenses]) => {
      // A one-lens step's findings are its lens's; a lenses step's each name theirs.
      const findings = defectsOf(key, lenses).map(({ lens, file, lines, what }) => ({
        file,
        line: lines[0]?.[0] ?? 1,
        severity: 'major' as const,
        why: what,
        introduced: true,
        confidence: 0.9,
        ...(lenses.length > 1 ? { lens } : {}),
      }));
      const tasting = { verdict: findings.length === 0 ? 'approve' : 'changes', findings } as const;
      const summary = `The dry run's scripted Taster: ${findings.length} planted defects.`;
      return [stepId, [{ files: {}, message: '', summary, tasting }]];
    }),
  );
