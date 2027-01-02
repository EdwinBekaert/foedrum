// The question of a step that chooses proposals, and a person's answer to it: the
// engine builds the numbered question from the proposals, and reads the answer as the numbers
// accepted. Pure: no process starts.

import { quoted } from '../checks/quoted.ts';
import { type AttemptReads, pullRequestOf, type Receipt } from '../schemas/events.ts';
import type { Proposed } from '../schemas/learning-list.ts';
import type {
  Lesson,
  LessonCite,
  LessonSource,
  ProposalSource,
  RuleScope,
} from '../schemas/lesson.ts';
import { dismissedWhysOf } from '../schemas/out-doc.ts';
import type { ReviewDone } from '../schemas/review.ts';
import type { Question } from '../schemas/step-outcome.ts';
import type { Attempt, Batch, ProblemOutcome, Proof, State, Step, Taught } from './fold.ts';
import { withoutSecrets } from './out-doc-text.ts';
import { ranIn } from './ran-in.ts';
import { counted, receiptParts } from './receipt.ts';
import { recipeVersion } from './recipes.ts';
import { recordedProblems } from './review-follow-up.ts';
import { sameRepo } from './task-tree.ts';
import { decider } from './typed-by.ts';

/** The answer that accepts no proposal. */
const NONE = 'none';

/** A word of a text: letters and digits, joined by `.`, `_` or `-`, as a rule id is written. */
const WORD = /[a-z0-9](?:[a-z0-9._-]*[a-z0-9])?/g;

/** The ids among `ids` that `why` names as a whole word, so `poll` is not found in `polling`. */
export const namedIn = (why: string, ids: readonly string[]): string[] => {
  const words = new Set(why.toLowerCase().match(WORD));
  return ids.filter((id) => words.has(id));
};

/** The attempts `proposal` cites: none for a curation. */
const sourcesOf = (proposal: Proposed): readonly LessonSource[] =>
  'sources' in proposal ? proposal.sources : [];

/** The rule `proposal` excepts; none for any kind but an exception. */
export const ruleExcepted = (proposal: Proposed | Lesson): string | undefined =>
  proposal.kind === 'exception' ? proposal.rule : undefined;

/** The one line that says how many of `total` proposals the check left out, and why. */
export const leftOutLine = (refused: ProposalCheck['refused'], total: number): string =>
  `${refused.length} of ${total} proposals left out: ${refused.map(({ id, why }) => `${id} (${why})`).join('; ')}`;

/**
 * How many sources an option quotes, how many dismissals of one of them, and how long a quoted line
 * may be: a proposal cites up to 50 sources, and an option reaches a terminal and a comment whole.
 */
const MOST_SOURCES_SHOWN = 5;
const MOST_DISMISSALS_SHOWN = 3;
const LONGEST_LINE = 160;

/** `line` cut at `LONGEST_LINE` characters, ending in `…`, as the lines of a finding are. */
const cutLine = (line: string): string => {
  const chars = [...line];
  return chars.length <= LONGEST_LINE ? line : `${chars.slice(0, LONGEST_LINE - 1).join('')}…`;
};

/**
 * `text`, which a model may have written, cut and quoted as a handover line is, and read for a secret
 * before it is cut, which could hide one.
 */
const quotedWithoutSecrets = (text: string): string =>
  quoted(cutLine(withoutSecrets(text, '', () => false)));

/** Why `ran` dismissed each finding whose why names `rule`. */
const dismissalsOf = (ran: Finished, rule: string): string[] => {
  const dismissals = (
    ran.outcome.kind === 'succeeded' ? dismissedWhysOf(ran.outcome.output) : []
  ).filter((why) => namedIn(why, [rule]).length > 0);
  const more = dismissals.length - MOST_DISMISSALS_SHOWN;
  return [
    ...dismissals
      .slice(0, MOST_DISMISSALS_SHOWN)
      .map((why) => `dismissed a finding on rule ${rule}: ${quotedWithoutSecrets(why)}`),
    ...(more > 0 ? [`and ${more} more dismissed`] : []),
  ];
};

/**
 * The lessons of `batch`: the latest `--always` word on each problem, numbered in the order the
 * problems first got one, so a later word keeps its lesson's number.
 */
export const lessonsOf = (batch: Batch) => {
  const words = new Map<string, ProblemOutcome>();
  for (const each of batch.outcomes ?? []) {
    if (each.always) words.set(`${each.pullRequest} ${each.number}`, each);
  }
  return [...words.values()].map((said, at) => ({
    lesson: at + 1,
    said,
    // `point` records an outcome only for a problem a review recorded.
    problem: recordedProblems(batch, said.pullRequest).find(
      ({ number }) => number === said.number,
    ) as ReviewDone['problems'][number],
  }));
};

/** The name a lesson goes by, in the lines a Cropper reads and in what a list says of it. */
export const lessonName = ({ batch, lesson }: LessonCite): string => `${batch} lesson#${lesson}`;

/** Whether an evidence line may quote `text` of a lesson from the repository `from`. */
export type MayQuote = (from: string, text: string) => boolean;

/** What stands for the problem and reason of a lesson its readers may not see. */
const NOT_QUOTED = '[left out: not all who read this may see what it is about]';

/**
 * What a person said in the lesson a proposal cites; none when the store holds no such lesson. The
 * line reaches GitHub and the log holds the computer's user name only, so it names no one.
 */
const lessonEvidence = (
  state: State,
  { batch, lesson }: LessonCite,
  mayQuote: MayQuote,
): string[] => {
  const found = state.batches.get(batch);
  const cited = found === undefined ? undefined : lessonsOf(found)[lesson - 1];
  if (cited === undefined) return [];
  const { said, problem } = cited;
  const why = said.why === undefined ? '' : `: ${quotedWithoutSecrets(said.why)}`;
  const { repo } = pullRequestOf(said.pullRequest);
  const told = mayQuote(repo, `${problem.what} ${said.why ?? ''}`)
    ? `${quotedWithoutSecrets(problem.what)} (always ${said.outcome}${why})`
    : `${NOT_QUOTED} (always ${said.outcome})`;
  const name = lessonName({ batch, lesson });
  return [`evidence ${name}: ${told}, said by ${decider('a person', said.via)}`];
};

/** The sources among `sources` that are attempts, which alone can be proved. */
export const attemptSources = (sources: readonly LessonSource[]): ProposalSource[] =>
  sources.filter((source): source is ProposalSource => 'step' in source);

/**
 * What `state` records of the attempt a proposal cites, after a fixed prefix: the handover lines it
 * left, each cut and then JSON-quoted, since the model that wrote them must not pass for an option,
 * then the counts of its receipt, then, for an exception to `rule`, its dismissals of that rule.
 * None for an attempt that did not finish, or that the store does not hold.
 */
const evidenceOf = (
  state: State,
  source: LessonSource,
  rule: string | undefined,
  mayQuote: MayQuote,
) => {
  if ('lesson' in source) return lessonEvidence(state, source, mayQuote);
  const { batch, step, attempt } = source;
  const found = state.batches.get(batch)?.steps.get(step)?.attempts.get(attempt);
  if (found?.phase !== 'finished') return [];
  const { receipt, usage, handover = [] } = found;
  const errors = receipt?.toolErrors.reduce((sum, family) => sum + family.count, 0) ?? 0;
  const counts =
    receipt === undefined
      ? []
      : [
          // A tool's name or a refused prefix is the stream's text: it keeps to one line.
          ...receiptParts(receipt, usage, (text) => text.replace(/\s+/g, ' ')),
          ...(errors === 0 ? [] : [`${errors} tool error${errors === 1 ? '' : 's'}`]),
        ];
  return [
    [
      `evidence ${batch} ${step}#${attempt}:`,
      ...handover.map((line) => quoted(cutLine(line))),
      ...(counts.length === 0 ? [] : [`(${counts.join(', ')})`]),
      ...(rule === undefined ? [] : dismissalsOf(found, rule)),
    ].join(' '),
  ];
};

/**
 * The evidence an option quotes for `sources`: each distinct source once, where it is first cited,
 * the first `MOST_SOURCES_SHOWN` that have evidence as one part each, then how many more sources
 * there were, those without evidence included. `rule` is the one an exception is for, and
 * `mayQuote` holds back what a lesson says from readers who may not see where it comes from.
 */
export const evidenceOfSources = (
  state: State,
  sources: readonly LessonSource[],
  rule?: string,
  mayQuote: MayQuote = () => true,
): string[] => {
  const distinct = sources.filter(
    (source, at) => sources.findIndex((first) => sameSource(first, source)) === at,
  );
  const shown = distinct
    .flatMap((source) => evidenceOf(state, source, rule, mayQuote))
    .slice(0, MOST_SOURCES_SHOWN);
  const more = distinct.length - shown.length;
  return [...shown, ...(more > 0 ? [`and ${more} more source${more === 1 ? '' : 's'}`] : [])];
};

/** The parts of a rule's scope as one line, or `everywhere` for a scope that names none. */
const partsOf = ({ globs, language, lens }: RuleScope): string => {
  const parts = [
    ...(globs === undefined ? [] : [`globs ${globs.join(', ')}`]),
    ...(language === undefined ? [] : [`language ${language}`]),
    ...(lens === undefined ? [] : [`lens ${lens}`]),
  ];
  return parts.length === 0 ? 'everywhere' : parts.join('; ');
};

/**
 * What an option shows of a proposal's scope: the parts of a rule's or a combine's scope, which the
 * person reads to see what it holds for, the line of text of any other proposal; before either, the
 * layer of a rule or a curation, to see where it is written.
 */
const scopeShown = (proposal: Proposed): string => {
  switch (proposal.kind) {
    case 'rule':
    case 'combine':
      return `${proposal.repo}: ${partsOf(proposal.scope)}`;
    case 'merge':
    case 'retire':
      return `${proposal.repo}: ${proposal.scope}`;
    case 'exception':
      return `${proposal.repo}: rule ${proposal.rule}`;
    case 'guidance':
      return proposal.scope;
  }
};

/** What the store keeps of `proposal`, whole, by its kind. */
const lessonOf = (proposal: Proposed): Lesson => {
  const { id, text } = proposal;
  switch (proposal.kind) {
    case 'rule': {
      const { sources, repo, scope, ruleKind, recipe, because } = proposal;
      return { id, kind: 'rule', text, sources, repo, scope, ruleKind, recipe, because };
    }
    case 'guidance': {
      const { sources, recipe, field } = proposal;
      return { id, kind: 'guidance', text, sources, recipe, field };
    }
    case 'combine': {
      const { repo, rules, scope, ruleKind, because } = proposal;
      return { id, kind: 'combine', text, repo, rules, scope, ruleKind, because };
    }
    case 'exception': {
      const { sources, repo, rule } = proposal;
      return { id, kind: 'exception', text, sources, repo, rule, case: proposal.case };
    }
    default: {
      const { kind, repo, rules } = proposal;
      return { id, kind, text, repo, rules };
    }
  }
};

type Finished = Extract<Attempt, { phase: 'finished' }>;
type RuleLesson = Extract<Lesson, { kind: 'rule' }>;
type GuidanceLesson = Extract<Lesson, { kind: 'guidance' }>;

/**
 * Whether a prove attempt can run `source` again for a rule of `recipe`: an attempt of
 * that recipe that finished, committed and recorded what it read, and is no prove attempt itself.
 * A cropper's model wrote the source: only what the store holds counts. A learning batch with a
 * repository of its own, `repo`, proves only sources that ran in it, so a proof never runs in
 * another repository's worktree; a Brewery order with none passes no `repo` and proves any.
 */
export const provable = (
  state: State,
  source: ProposalSource,
  recipe: string,
  repo?: string,
): boolean => recipeVersion(runnable(state, source, repo)?.recipe ?? '').name === recipe;

/** The attempt `source` names when a prove attempt can run it again, whatever its recipe. */
const runnable = (
  state: State,
  { batch, step, attempt }: ProposalSource,
  repo: string | undefined,
): Finished | undefined => {
  const ran = state.batches.get(batch)?.steps.get(step);
  const found = ran?.attempts.get(attempt);
  const where = ran && found && ranIn(ran, found);
  return found?.phase === 'finished' &&
    where !== undefined &&
    (repo === undefined || sameRepo(where.worktree.repo, repo)) &&
    found.read !== undefined &&
    found.proof === undefined
    ? found
    : undefined;
};

/**
 * The Innkeeper's attempt of each batch among `sources` that has one, in the order they are cited:
 * the cited attempt when it is one, else the batch's first. An Innkeeper's attempt is a
 * runnable one that ended with a question, in a step `chooses` says chooses the recipe. With a
 * `repo`, only an attempt that ran in it, as `provable` says.
 */
export const innkeeperSources = (
  state: State,
  sources: readonly LessonSource[],
  chooses: (recipe: string, step: string, batch: string) => boolean,
  repo?: string,
): ProposalSource[] =>
  attemptSources(sources).flatMap((cited) => {
    const steps = state.batches.get(cited.batch)?.steps ?? [];
    const found = [
      cited,
      ...[...steps].flatMap(([step, { attempts }]) =>
        [...attempts.keys()].map((attempt) => ({ batch: cited.batch, step, attempt })),
      ),
    ].find((each) => {
      const ran = runnable(state, each, repo);
      return (
        ran?.outcome.kind === 'needs_input' &&
        ran.recipe !== undefined &&
        chooses(ran.recipe, each.step, each.batch)
      );
    });
    return found === undefined ? [] : [found];
  });

/** The inputs of one attempt alone: a proof never reads its source's, so they are no change. */
const OWN_INPUTS = new Set(['retry', 'route', 'answers', 'rewind', 'answer-note', 'decisions']);

/** A guidance proof's own change is its `recipes` input. */
const GUIDANCE_OWN_INPUTS = new Set([...OWN_INPUTS, 'recipes']);

/** The most changed inputs a mark names; the rest are counted. */
const MOST_CHANGES_SHOWN = 8;

const NO_PROVABLE_SOURCE = 'proof: no provable source';

const NO_INNKEEPER_ATTEMPT = 'proof: no Innkeeper attempt to compare';

/** A proof that stopped to ask a question ran no further: it says neither again nor gone. */
const NO_RESULT = 'proof: stopped to ask a question';

const troubleKeys = (kind: string, tool: string, prefixes: readonly string[]): string[] =>
  (prefixes.length === 0 ? [[kind, tool]] : prefixes.map((prefix) => [kind, tool, prefix])).map(
    (key) => JSON.stringify(key),
  );

/** What went wrong in a receipt: a tool error or a denied call, by tool family and prefix. */
const troubleOf = (receipt: Receipt | undefined): Set<string> =>
  new Set([
    ...(receipt?.toolErrors ?? []).flatMap(({ tool, prefixes }) =>
      troubleKeys('error', tool, prefixes),
    ),
    ...(receipt?.denied ?? []).flatMap(({ tool, refused }) => troubleKeys('denied', tool, refused)),
  ]);

/** The keys whose digest differs between `before` and `after`, one of them having none. */
const differing = (before: Map<string, string>, after: Map<string, string>): string[] =>
  [...new Set([...after.keys(), ...before.keys()])].filter(
    (key) => before.get(key) !== after.get(key),
  );

/** The digests of the inputs of one attempt by name; those of a repeated name stay in their order. */
const inputDigests = (
  inputs: AttemptReads['inputs'],
  own: ReadonlySet<string>,
): Map<string, string> => {
  const byName = new Map<string, string>();
  for (const { name, digest } of inputs) {
    if (!own.has(name)) byName.set(name, `${byName.get(name) ?? ''},${digest}`);
  }
  return byName;
};

const commentDigests = (comments: AttemptReads['comments']): Map<string, string> =>
  new Map(
    comments.map(({ repo, issue, id, digest }) => [`comment ${id} of ${repo}#${issue}`, digest]),
  );

const ruleDigests = (rules: AttemptReads['rules']): Map<string, string> =>
  new Map(rules.map(({ id, digest }) => [id, digest]));

/**
 * What `after` read that differs from `before`, as the mark names it; the rule `own` and the inputs
 * `ownInputs` are no change.
 */
const changesOf = (
  before: AttemptReads,
  after: AttemptReads,
  own: string,
  ownInputs: ReadonlySet<string>,
): string[] => [
  ...(before.brewer === after.brewer ? [] : ['brewer prompt changed since']),
  ...differing(inputDigests(before.inputs, ownInputs), inputDigests(after.inputs, ownInputs)).map(
    (name) => (name === 'order' ? 'issue text edited since' : `${name} changed since`),
  ),
  ...differing(commentDigests(before.comments), commentDigests(after.comments)).map(
    (comment) => `${comment} edited since`,
  ),
  ...differing(ruleDigests(before.rules), ruleDigests(after.rules))
    .filter((id) => id !== own)
    .map((id) => `rule ${id} changed since`),
];

/** The first model a receipt names, on one line: it is the stream's text. */
const modelOf = (receipt: Receipt | undefined): string | undefined => {
  const model = receipt?.models?.[0]?.model;
  return model === undefined ? undefined : cutLine(model.replace(/\s+/g, ' '));
};

/**
 * The attempt among `proofs`, this list round's prove attempts, of the rule `id` that ended last and
 * no stop cancelled: the one a person reads the rule's proof by. Rule ids are the cropper's words,
 * so another list's proof of the same id tested another text against another source.
 */
const latestProof = (
  proofs: Iterable<Attempt>,
  id: string,
): { ended: Finished; proof: Proof } | undefined => {
  let latest: { ended: Finished; proof: Proof } | undefined;
  for (const ended of proofs) {
    const { proof } = ended;
    if (
      ended.phase === 'finished' &&
      proof?.proposal === id &&
      ended.outcome.kind !== 'cancelled' &&
      (latest === undefined || Date.parse(ended.finishedAt) >= Date.parse(latest.ended.finishedAt))
    ) {
      latest = { ended, proof };
    }
  }
  return latest;
};

/**
 * What the source `ran` of `step` read: a resumed attempt's session holds what the attempts of it
 * before read, so their reads count with its own, each once. None when the attempt that
 * began the session recorded no read, as a limit stop leaves it: what the session first read is unknown.
 */
const readBy = (step: Step, ran: Finished): AttemptReads | undefined => {
  const { read } = ran;
  // A resumed session goes on under the id it resumes.
  const resumed = ran.session?.resumes;
  if (read === undefined || resumed === undefined) return read;
  const [began] = [...step.attempts.values()].flatMap((each) =>
    each.phase !== 'scheduled' && each.session?.id === resumed && each.session.resumes === undefined
      ? [each.read]
      : [],
  );
  if (began === undefined) return undefined;
  const earlier = [...step.attempts.values()].flatMap((each) =>
    each.phase === 'finished' &&
    each.attempt < ran.attempt &&
    each.session?.id === resumed &&
    each.read !== undefined
      ? [each.read]
      : [],
  );
  return {
    ...read,
    inputs: [...earlier.flatMap((each) => each.inputs), ...read.inputs],
    comments: [...earlier.flatMap((each) => each.comments), ...read.comments],
    rules: [...earlier.flatMap((each) => each.rules), ...read.rules],
  };
};

/** What the proof `ended` read or ran on that its source `ran` of `step` did not, as the mark names it. */
const changesAfter = (
  step: Step,
  ran: Finished,
  ended: Finished,
  id: string,
  ownInputs: ReadonlySet<string>,
): string[] => {
  const was = modelOf(ran.receipt);
  const now = modelOf(ended.receipt);
  const before = readBy(step, ran);
  return [
    ...(before === undefined || ended.read === undefined
      ? []
      : changesOf(before, ended.read, id, ownInputs)),
    ...(was === undefined || now === undefined || was === now
      ? []
      : [`model was ${was}, now ${now}`]),
  ];
};

/** `head` and the first of `changes`, with how many more there were. */
const withChanges = (head: string, changes: readonly string[]): string => {
  const more = changes.length - MOST_CHANGES_SHOWN;
  return [
    head,
    ...changes.slice(0, MOST_CHANGES_SHOWN),
    ...(more > 0 ? [`and ${more} more changed`] : []),
  ].join('; ');
};

/** A proof's failure reason, as its mark says it. */
const failedMark = (reason: string): string => `proof: ${quotedWithoutSecrets(reason)}`;

/**
 * What an option says of its rule's latest proof: no provable source when no source the rule cites
 * can be run again; else, after a proof ran, whether the mistake of its source came back (a handover
 * line by its text, a tool error or a denied call by tool family and prefix), the proof's turns and
 * what it read that its source did not; or why it ran nothing, cut and quoted like handover evidence.
 * None while no proof of the rule has ended, or its source is not in the store.
 */
const markOf = (
  state: State,
  proofs: readonly Attempt[],
  { id, sources, recipe }: RuleLesson,
  repo: string | undefined,
): string | undefined => {
  if (!attemptSources(sources).some((source) => provable(state, source, recipe, repo))) {
    return NO_PROVABLE_SOURCE;
  }
  const latest = latestProof(proofs, id);
  if (latest === undefined) return undefined;
  const { ended, proof } = latest;
  if (ended.outcome.kind === 'failed') return failedMark(ended.outcome.reason);
  if (ended.outcome.kind === 'needs_input') return NO_RESULT;
  const { batch, step, attempt } = proof.source;
  const sourceStep = state.batches.get(batch)?.steps.get(step);
  const ran = sourceStep?.attempts.get(attempt);
  if (sourceStep === undefined || ran?.phase !== 'finished') return undefined;
  const before = troubleOf(ran.receipt);
  const again =
    (ended.handover ?? []).some((line) => ran.handover?.includes(line)) ||
    [...troubleOf(ended.receipt)].some((key) => before.has(key));
  const head = [
    again ? 'proof: mistake again' : 'proof: mistake gone',
    ...(ended.receipt === undefined ? [] : [counted(ended.receipt.turns, 'turn')]),
  ].join(', ');
  return withChanges(head, changesAfter(sourceStep, ran, ended, id, OWN_INPUTS));
};

/** A recipe's name on one line, cut and kept free of secrets: a model's text, or a person's typing. */
const recipeShown = (recipe: string): string =>
  cutLine(withoutSecrets(recipe.replace(/\s+/g, ' '), '', () => false));

/** The recipe an Innkeeper's attempt that ended with `outcome` suggests: its question's recommendation. */
const suggestionOf = (outcome: Finished['outcome']): string | undefined =>
  outcome.kind === 'needs_input' ? outcome.questions[0]?.recommended : undefined;

/**
 * What an option says of the latest proof of its guidance change: no Innkeeper attempt
 * when none a source cites can be asked again; else, after the proof asked the Innkeeper again, the
 * recipe it suggests now, against the recipe a person switched the batch to, or against what its
 * attempt suggested before, then what the proof read that its source did not, but for the `recipes`
 * input it changed itself; or why it ran nothing, as a rule's does. None while no proof of the change
 * has ended, or what it needs is not in the store.
 */
const guidanceMarkOf = (
  state: State,
  proofs: readonly Attempt[],
  { id, sources }: GuidanceLesson,
  repo: string | undefined,
): string | undefined => {
  // The mark has no recipes to say which step chooses one: the Innkeeper's is one that asked.
  if (innkeeperSources(state, sources, () => true, repo).length === 0) return NO_INNKEEPER_ATTEMPT;
  const latest = latestProof(proofs, id);
  if (latest === undefined) return undefined;
  const { ended, proof } = latest;
  if (ended.outcome.kind === 'failed') return failedMark(ended.outcome.reason);
  const { batch, step, attempt } = proof.source;
  const sourceStep = state.batches.get(batch)?.steps.get(step);
  const ran = sourceStep?.attempts.get(attempt);
  if (sourceStep === undefined || ran?.phase !== 'finished') return undefined;
  const now = suggestionOf(ended.outcome);
  const was = suggestionOf(ran.outcome);
  if (now === undefined || was === undefined) return undefined;
  // The latest switch a person made: an answer that chose another recipe, or the recipe command.
  const switched = state.batches
    .get(batch)
    ?.taught?.findLast(
      (sign): sign is Extract<Taught, { kind: 'not-suggested' | 'recipe-command' }> =>
        sign.kind === 'not-suggested' || sign.kind === 'recipe-command',
    );
  const shown = recipeShown(now);
  const head =
    switched === undefined
      ? `proof: now suggests ${shown}, ${now === was ? 'same as before' : `was ${recipeShown(was)}`}`
      : `proof: now suggests ${shown}, ${now === switched.recipe ? '' : `not ${recipeShown(switched.recipe)}, `}the recipe the person switched to`;
  return withChanges(head, changesAfter(sourceStep, ran, ended, id, GUIDANCE_OWN_INPUTS));
};

/**
 * `question` with the mark of each rule's and each guidance change's proof among `proofs`, the prove
 * attempts of this round of its list, after its option, and, with a repeat setting of 1 and a proof
 * run, the line that a proof of a single run may be luck. A learning batch's own repository, `repo`,
 * is the only one whose sources count as provable.
 */
export const withProofMarks = (
  question: Question,
  state: State,
  proofs: readonly Attempt[],
  lessonRepeats: number,
  repo?: string,
): Question => ({
  ...question,
  options: question.options.map((option, at) => {
    const lesson = question.lessons?.[at];
    const mark =
      lesson?.kind === 'rule'
        ? markOf(state, proofs, lesson, repo)
        : lesson?.kind === 'guidance'
          ? guidanceMarkOf(state, proofs, lesson, repo)
          : undefined;
    return mark === undefined ? option : `${option} ${mark}`;
  }),
  ...(lessonRepeats === 1 && proofs.length > 0
    ? { whyBlocking: `${question.whyBlocking}; a proof of a single run may be luck` }
    : {}),
});

/**
 * The one question of a list of `proposals`: an option for each, in order, one line numbered from 1,
 * then `none`. It recommends `none`, since nothing the Brewery learns changes without a person's yes.
 * It keeps each proposal's id, sources and what it is written with as its `lessons`, each rule's id
 * and recipe as its `rules`, and says which proposals the check left out (`refused`) on its last
 * line. Given the `state` of the store, each option goes on to quote the evidence of its first
 * sources, on the same line, a lesson's only as `mayQuote` allows.
 */
export const learningQuestion = (
  proposals: readonly Proposed[],
  refused: ProposalCheck['refused'] = [],
  state?: State,
  mayQuote?: MayQuote,
): Question => ({
  q: 'Which proposals do you accept?',
  options: [
    ...proposals.map((proposal, at) => {
      const { kind, text } = proposal;
      return [
        `${at + 1}. ${kind}: ${text} (${scopeShown(proposal)})`,
        ...('because' in proposal ? [`because: ${proposal.because}`] : []),
        ...('case' in proposal ? [`case: ${proposal.case}`] : []),
        ...('rules' in proposal ? [`rules: ${proposal.rules.join(', ')}`] : []),
        ...(state === undefined
          ? []
          : evidenceOfSources(state, sourcesOf(proposal), ruleExcepted(proposal), mayQuote)),
      ].join(' ');
    }),
    NONE,
  ],
  recommended: NONE,
  whyBlocking: `A person accepts what the Brewery learns, by the numbers of its proposals${
    refused.length === 0 ? '' : `; ${leftOutLine(refused, proposals.length + refused.length)}`
  }`,
  lessons: proposals.map(lessonOf),
  rules: proposals.flatMap((proposal) =>
    proposal.kind === 'rule' ? [{ id: proposal.id, recipe: proposal.recipe }] : [],
  ),
});

/** What the store records of the batches a list's proposals cite and of the lists a person answered. */
export interface LessonFacts {
  /** Every batch of the store in the store's order, and whether a sign of a wrong recipe is on it. */
  batches: readonly { id: string; signed: boolean }[];
  /**
   * A proposal an earlier list offered and its answer left out, with the batch that list was in and
   * how many batches the store held when the list was answered.
   */
  rejected: readonly {
    id: string;
    batch: string;
    answeredAt: number;
    sources: readonly LessonSource[];
  }[];
}

/**
 * The proposals of a list that reach a person, and those the check refused with the reason. The
 * `store` is what the check read, which each kept proposal's option quotes the evidence of.
 */
export interface ProposalCheck {
  kept: readonly Proposed[];
  refused: readonly { id: string; why: string }[];
  store?: State;
  /** What the list's readers may be quoted of a lesson; without it, everything. */
  mayQuote?: MayQuote;
}

/** A cite as one text, the same for what cites the same attempt or lesson. */
const citeKey = (source: LessonSource): string =>
  'lesson' in source ? lessonName(source) : `${source.batch} ${source.step}#${source.attempt}`;

const sameSource = (a: LessonSource, b: LessonSource) => citeKey(a) === citeKey(b);

const citedLessons = (proposal: Proposed): LessonCite[] =>
  sourcesOf(proposal).flatMap((source) => ('lesson' in source ? [source] : []));

/** A refused proposal, naming each lesson of a person's that it cites, so the list says of it why. */
const refusal = (proposal: Proposed, why: string): { id: string; why: string } => {
  const lessons = citedLessons(proposal).map(citeKey);
  return {
    id: proposal.id,
    why: lessons.length === 0 ? why : `${why}, from ${lessons.join(', ')}`,
  };
};

/** The distinct batches that must cite an exception: one batch's dismissal is no exception yet. */
const EXCEPTION_BATCHES = 2;

/** Why an exception that `cited` distinct batches cite is refused when it needs `needed`. */
export const tooFewBatches = (cited: number, needed: number): string =>
  `only ${cited} ${cited === 1 ? 'batch cites' : 'batches cite'} it, and an exception needs ${needed}`;

/**
 * Refuses each curation that names a rule the layer in its `repo` lacks among `listed`, so one
 * curation never mixes layers, and each exception for a rule its layer lacks, that already has one, or
 * that fewer than two batches cite; a person's lesson needs no second batch.
 */
export const checkLayers = (
  proposals: readonly Proposed[],
  listed: readonly { layer: string; rule: { id: string; doNotApplyWhen?: unknown } }[],
): ProposalCheck => {
  const kept: Proposed[] = [];
  const refused: { id: string; why: string }[] = [];
  for (const proposal of proposals) {
    if (proposal.kind === 'exception') {
      const held = listed.find(
        ({ layer, rule }) => layer === proposal.repo && rule.id === proposal.rule,
      );
      const batches = new Set(proposal.sources.map(({ batch }) => batch)).size;
      if (held === undefined) {
        const why = `the input lists no rule ${proposal.rule} of ${proposal.repo}`;
        refused.push(refusal(proposal, why));
      } else if (held.rule.doNotApplyWhen !== undefined) {
        const why = `rule ${proposal.rule} of ${proposal.repo} already has a do not apply when`;
        refused.push(refusal(proposal, why));
      } else if (batches < EXCEPTION_BATCHES && citedLessons(proposal).length === 0) {
        refused.push({ id: proposal.id, why: tooFewBatches(batches, EXCEPTION_BATCHES) });
      } else kept.push(proposal);
      continue;
    }
    if (!('rules' in proposal)) {
      kept.push(proposal);
      continue;
    }
    const missing = proposal.rules.filter(
      (id) => !listed.some(({ layer, rule }) => layer === proposal.repo && rule.id === id),
    );
    if (missing.length === 0) kept.push(proposal);
    else {
      refused.push({
        id: proposal.id,
        why: `the input lists no rule ${missing.join(', ')} of ${proposal.repo}`,
      });
    }
  }
  return { kept, refused };
};

/** How many distinct batches of `citing` are among `counted`. */
const distinctCounted = (citing: readonly string[], counted: ReadonlySet<string>): number =>
  new Set(citing.filter((batch) => counted.has(batch))).size;

/**
 * Holds each of `proposals` to `lessonRepeats` distinct batches of `facts` that cite it. A proposal a
 * person left out counts only the batches the store gained after the latest answer of a list that
 * left out its id or a source it cites, never a batch that list cited, and a guidance change only
 * batches with a sign. A curation cites no batch: it is kept unless a person left it out, and then
 * it counts every batch after that answer. A proposal that cites a person's lesson no list left out
 * needs no batch at all.
 */
export const checkProposals = (
  proposals: readonly Proposed[],
  facts: LessonFacts,
  lessonRepeats: number,
): ProposalCheck => {
  const kept: Proposed[] = [];
  const refused: { id: string; why: string }[] = [];
  for (const proposal of proposals) {
    const cited = sourcesOf(proposal);
    const leftOut = facts.rejected.filter(
      ({ id, sources }) =>
        id === proposal.id ||
        sources.some((source) => cited.some((each) => sameSource(source, each))),
    );
    const isCuration = !('sources' in proposal);
    const freshLesson = citedLessons(proposal).some(
      (lesson) =>
        !leftOut.some(({ sources }) => sources.some((source) => sameSource(source, lesson))),
    );
    if (freshLesson || (isCuration && leftOut.length === 0)) {
      kept.push(proposal);
      continue;
    }
    const answered = Math.max(0, ...leftOut.map(({ answeredAt }) => answeredAt));
    // A batch a list may hold after its own, since it ran long, is old teaching once that list cited it.
    const seen = new Set(leftOut.flatMap(({ sources }) => sources.map(({ batch }) => batch)));
    const counted = new Set(
      facts.batches
        .filter(
          ({ id, signed }, at) =>
            at >= answered && !seen.has(id) && (signed || proposal.kind !== 'guidance'),
        )
        .map(({ id }) => id),
    );
    const citing = isCuration ? [...counted] : cited.map(({ batch }) => batch);
    const batches = distinctCounted(citing, counted);
    // Whatever the Brewery asks of a rule, an exception needs its batches too.
    const needed =
      proposal.kind === 'exception' ? Math.max(EXCEPTION_BATCHES, lessonRepeats) : lessonRepeats;
    if (batches >= needed) kept.push(proposal);
    else {
      const why = isCuration
        ? `${batches} of ${needed} batches came after the answer that left it out`
        : `${batches} of ${needed} batches that count cite it`;
      refused.push(refusal(proposal, why));
    }
  }
  return { kept, refused };
};

/**
 * The numbers a person's `answer` accepts among `count` proposals: numbers separated by commas, each
 * once, or `none`; otherwise refused, with the line to type.
 */
export const readAccepted = (
  answer: string,
  count: number,
): { accepted: readonly number[] } | { refused: string } => {
  if (answer === NONE) return { accepted: [] };
  const numbers = answer.split(',').map((word) => (/^[1-9][0-9]*$/.test(word) ? Number(word) : 0));
  if (
    numbers.every((number) => number >= 1 && number <= count) &&
    new Set(numbers).size === numbers.length
  ) {
    return { accepted: numbers };
  }
  return {
    refused: `"${answer}" is not an answer: give the numbers of the proposals to accept, from 1 to ${count}, separated by commas and each once, or ${NONE}`,
  };
};
