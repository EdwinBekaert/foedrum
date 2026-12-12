// The question of a step that chooses proposals, and a person's answer to it (ADR 0908a): the
// engine builds the numbered question from the proposals, and reads the answer as the numbers
// accepted. Pure: no process starts.

import { proposeRule } from '../brewers/house-yeast.ts';
import { quoted } from '../checks/quoted.ts';
import type { AttemptReads } from '../schemas/events.ts';
import type { Proposed } from '../schemas/learning-list.ts';
import type { Lesson, LessonSource, RuleScope } from '../schemas/lesson.ts';
import type { Question, StepOutcome } from '../schemas/step-outcome.ts';
import type { Attempt, State } from './fold.ts';
import { withoutSecrets } from './out-doc-text.ts';
import { ranIn } from './ran-in.ts';
import { counted, receiptParts } from './receipt.ts';

/** The answer that accepts no proposal. */
const NONE = 'none';

/** The attempts `proposal` cites: none for a curation (ADR 1189). */
const sourcesOf = (proposal: Proposed): readonly LessonSource[] =>
  'sources' in proposal ? proposal.sources : [];

/** The one line that says how many of `total` proposals the check left out, and why. */
export const leftOutLine = (refused: ProposalCheck['refused'], total: number): string =>
  `${refused.length} of ${total} proposals left out: ${refused.map(({ id, why }) => `${id} (${why})`).join('; ')}`;

/**
 * How many sources an option quotes, and how long a handover line may be: a proposal cites up to 50
 * sources, and an option reaches a terminal and a comment whole (ADR 1688).
 */
const MOST_SOURCES_SHOWN = 5;
const LONGEST_LINE = 160;

/** `line` cut at `LONGEST_LINE` characters, ending in `…`, as the lines of a finding are. */
const cutLine = (line: string): string => {
  const chars = [...line];
  return chars.length <= LONGEST_LINE ? line : `${chars.slice(0, LONGEST_LINE - 1).join('')}…`;
};

/**
 * What `state` records of the attempt a proposal cites, after a fixed prefix: the handover lines it
 * left, each cut and then JSON-quoted, since the model that wrote them must not pass for an option,
 * then the counts of its receipt. None for an attempt that did not finish, or that the store does
 * not hold.
 */
const evidenceOf = (state: State, { batch, step, attempt }: LessonSource) => {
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
    ].join(' '),
  ];
};

/**
 * The evidence an option quotes for `sources`: each distinct source once, where it is first cited,
 * the first `MOST_SOURCES_SHOWN` that have evidence as one part each, then how many more sources
 * there were, those without evidence included.
 */
export const evidenceOfSources = (state: State, sources: readonly LessonSource[]): string[] => {
  const distinct = sources.filter(
    (source, at) => sources.findIndex((first) => sameSource(first, source)) === at,
  );
  const shown = distinct
    .flatMap((source) => evidenceOf(state, source))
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
 * person reads to see what it holds for, and a rule's repository before them, to see where it is
 * written; the line of text of any other proposal.
 */
const scopeShown = (proposal: Proposed): string => {
  switch (proposal.kind) {
    case 'rule':
      return `${proposal.repo}: ${partsOf(proposal.scope)}`;
    case 'combine':
      return partsOf(proposal.scope);
    case 'guidance':
    case 'merge':
    case 'retire':
      return proposal.scope;
  }
};

/** What the store keeps of `proposal` (ADR 1190a), whole, by its kind. */
const lessonOf = (proposal: Proposed): Lesson => {
  const { id, text } = proposal;
  switch (proposal.kind) {
    case 'rule': {
      const { sources, repo, scope, ruleKind, recipe } = proposal;
      return { id, kind: 'rule', text, sources, repo, scope, ruleKind, recipe };
    }
    case 'guidance': {
      const { sources, recipe, field } = proposal;
      return { id, kind: 'guidance', text, sources, recipe, field };
    }
    case 'combine': {
      const { rules, scope, ruleKind } = proposal;
      return { id, kind: 'combine', text, rules, scope, ruleKind };
    }
    default: {
      const { kind, rules } = proposal;
      return { id, kind, text, rules };
    }
  }
};

type Finished = Extract<Attempt, { phase: 'finished' }>;
type RuleLesson = Extract<Lesson, { kind: 'rule' }>;

/**
 * The finished attempt `source` names when a prove attempt can run it again for a rule of `recipe`
 * (ADR 1192e): an attempt of that recipe that committed and recorded what it read, and is no prove
 * attempt itself. A cropper's model wrote the source: only what the store holds counts.
 */
export const provableAttempt = (
  state: State,
  { batch, step, attempt }: LessonSource,
  recipe: string,
): Finished | undefined => {
  const ran = state.batches.get(batch)?.steps.get(step);
  const found = ran?.attempts.get(attempt);
  return ran !== undefined &&
    found?.phase === 'finished' &&
    found.recipe === recipe &&
    ranIn(ran, found) !== undefined &&
    found.read !== undefined &&
    found.proof === undefined
    ? found
    : undefined;
};

/** Whether a proof's end says what its run found: a stop's end and a question say nothing. */
const spoke = ({ kind }: StepOutcome): boolean => kind === 'succeeded' || kind === 'failed';

/**
 * The latest proof of the rule `id` of `recipe` that ended with a result, and the source it ran
 * again, whichever list it was in: an earlier proof shows where the latest ran nothing.
 */
const latestProof = (state: State, id: string, recipe: string) => {
  let latest: { proof: Finished; source: Finished } | undefined;
  for (const batch of state.batches.values()) {
    for (const step of batch.steps.values()) {
      for (const proof of step.attempts.values()) {
        if (proof.phase !== 'finished' || proof.proof?.proposal !== id || !spoke(proof.outcome)) {
          continue;
        }
        const source = provableAttempt(state, proof.proof.source, recipe);
        if (source === undefined) continue;
        if (latest === undefined || proof.finishedAt >= latest.proof.finishedAt) {
          latest = { proof, source };
        }
      }
    }
  }
  return latest;
};

/**
 * What an attempt left, as keys: each handover line by its text, each tool error and each denied call
 * by its tool family and prefix (a family with no prefix by itself).
 */
const leftBy = ({ handover = [], receipt }: Finished): Set<string> => {
  const family = (kind: string, tool: string, prefixes: readonly string[]) =>
    (prefixes.length === 0 ? [''] : prefixes).map((prefix) => JSON.stringify([kind, tool, prefix]));
  return new Set([
    ...handover.map((line) => JSON.stringify(['handover', line])),
    ...(receipt?.toolErrors ?? []).flatMap(({ tool, prefixes }) => family('error', tool, prefixes)),
    ...(receipt?.denied ?? []).flatMap(({ tool, refused }) => family('denied', tool, refused)),
  ]);
};

/** The inputs that belong to one attempt, never to what it was asked to do again. */
const OWN_INPUTS = new Set(['retry', 'route', 'answers', 'rewind', 'answer-note']);

/** One thing an attempt read, by a key that two attempts share, and the words for it changing. */
interface Read {
  key: string;
  shown: string;
  digest: string;
}

/** `text` on one line and cut, as a name from a stream or a file may be longer or hold line breaks. */
const plain = (text: string): string => cutLine(text.replace(/\s+/g, ' '));

/** The shown words of each read that differs between `was` and `now`, or that only one of them holds. */
const differing = (was: readonly Read[], now: readonly Read[]): string[] => {
  const before = new Map(was.map(({ key, digest }) => [key, digest]));
  const after = new Map(now.map(({ key, digest }) => [key, digest]));
  const seen = new Set<string>();
  return [...was, ...now].flatMap(({ key, shown }) => {
    if (seen.has(key)) return [];
    seen.add(key);
    return before.get(key) === after.get(key) ? [] : [shown];
  });
};

/** Each input by its name and its place among the inputs of that name. */
const inputReads = (inputs: AttemptReads['inputs']): Read[] => {
  const places = new Map<string, number>();
  return inputs
    .filter(({ name }) => !OWN_INPUTS.has(name))
    .map(({ name, digest }) => {
      const place = places.get(name) ?? 0;
      places.set(name, place + 1);
      const shown = name === 'order' ? 'issue text edited since' : `${plain(name)} changed since`;
      return { key: `${name}#${place}`, shown, digest };
    });
};

const commentReads = (comments: AttemptReads['comments']): Read[] =>
  comments.map(({ repo, issue, id, digest }) => ({
    // GitHub reads a repository's name in any case.
    key: `${repo.toLowerCase()}#${issue}#${id}`,
    shown: `comment ${id} of ${plain(repo)}#${issue} edited since`,
    digest,
  }));

/** The rules by id, but the rule `proposed`, which only the proof was given. */
const ruleReads = (rules: AttemptReads['rules'], proposed: string): Read[] =>
  rules
    .filter(({ id }) => id !== proposed)
    .map(({ id, digest }) => ({ key: id, shown: `rule ${plain(id)} changed since`, digest }));

/** The models an attempt's receipt names, as one text. */
const modelsOf = (attempt: Finished): string | undefined =>
  attempt.receipt?.models?.map(({ model }) => plain(model)).join(', ');

/** How many changes the mark names; the rest are counted. */
const MOST_CHANGES_SHOWN = 8;

/**
 * What the proof `now` read or ran on that its source `was` did not: the brewer prompt, each input,
 * comment and rule by its digest, and the model, the first `MOST_CHANGES_SHOWN`, then how many more.
 * A proof that recorded no digests names none.
 */
const changesOf = (was: Finished, now: Finished, proposed: string): string[] => {
  const { read: before } = was;
  const { read: after } = now;
  const [wasModel, nowModel] = [modelsOf(was), modelsOf(now)];
  const changes =
    before === undefined || after === undefined
      ? []
      : [
          ...(before.brewer === after.brewer ? [] : ['brewer prompt changed since']),
          ...differing(inputReads(before.inputs), inputReads(after.inputs)),
          ...differing(commentReads(before.comments), commentReads(after.comments)),
          ...differing(ruleReads(before.rules, proposed), ruleReads(after.rules, proposed)),
        ];
  const all = [
    ...changes,
    ...(wasModel !== undefined && nowModel !== undefined && wasModel !== nowModel
      ? [`model was ${wasModel}, now ${nowModel}`]
      : []),
  ];
  const more = all.length - MOST_CHANGES_SHOWN;
  return [...all.slice(0, MOST_CHANGES_SHOWN), ...(more > 0 ? [`and ${more} more changed`] : [])];
};

/**
 * What a rule's option says of its proof (ADR 1192h): none while no proof of it ended with a result,
 * `proof: no provable source` when it cites no attempt a prove attempt can run, the reason of a proof
 * that ran nothing (read for a secret, cut and JSON-quoted as a handover line is), else `mistake
 * again` when the proof left what its source left, or `mistake gone`, with the proof's turns and what
 * it read or ran on that its source did not.
 */
const proofMark = (state: State, { id, sources, recipe }: RuleLesson): string | undefined => {
  if (!sources.some((source) => provableAttempt(state, source, recipe) !== undefined)) {
    return 'proof: no provable source';
  }
  const found = latestProof(state, id, recipe);
  if (found === undefined) return undefined;
  const { proof, source } = found;
  if (proof.outcome.kind === 'failed') {
    return `proof: ${quoted(cutLine(withoutSecrets(proof.outcome.reason, '', () => false)))}`;
  }
  const proved = leftBy(proof);
  const again = [...leftBy(source)].some((left) => proved.has(left));
  return [
    `proof: mistake ${again ? 'again' : 'gone'}`,
    ...(proof.receipt === undefined ? [] : [counted(proof.receipt.turns, 'turn')]),
    ...changesOf(source, proof, id),
  ].join(', ');
};

/**
 * `question` with the mark of each rule's proof after its option, and, with a repeat setting of 1,
 * the line that a proof of a single run may be luck.
 */
export const withProofMarks = (
  question: Question,
  state: State,
  lessonRepeats: number,
): Question => ({
  ...question,
  options: question.options.map((option, at) => {
    const lesson = question.lessons?.[at];
    const mark = lesson?.kind === 'rule' ? proofMark(state, lesson) : undefined;
    return mark === undefined ? option : `${option} ${mark}`;
  }),
  whyBlocking: `${question.whyBlocking}${lessonRepeats === 1 ? '; a proof of a single run may be luck' : ''}`,
});

/**
 * The one question of a list of `proposals`: an option for each, in order, one line numbered from 1,
 * then `none`. It recommends `none`, since nothing the Brewery learns changes without a person's yes.
 * It keeps each proposal's id, sources and what it is written with as its `lessons`, each rule's id
 * and recipe as its `rules`, and says which proposals the check left out (`refused`) on its last
 * line. Given the `state` of the store, each option goes on to quote the evidence of its first
 * sources, on the same line; given the check's `lessonRepeats` too, it marks each rule by its proof.
 */
export const learningQuestion = (
  proposals: readonly Proposed[],
  refused: ProposalCheck['refused'] = [],
  state?: State,
  lessonRepeats?: number,
): Question => {
  const question: Question = {
    q: 'Which proposals do you accept?',
    options: [
      ...proposals.map((proposal, at) => {
        const { kind, text } = proposal;
        return [
          `${at + 1}. ${kind}: ${text} (${scopeShown(proposal)})`,
          ...('rules' in proposal ? [`rules: ${proposal.rules.join(', ')}`] : []),
          ...(state === undefined ? [] : evidenceOfSources(state, sourcesOf(proposal))),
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
  };
  return state === undefined || lessonRepeats === undefined
    ? question
    : withProofMarks(question, state, lessonRepeats);
};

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
}

const sameSource = (a: LessonSource, b: LessonSource) =>
  a.batch === b.batch && a.step === b.step && a.attempt === b.attempt;

/**
 * Holds each of `proposals` to `lessonRepeats` distinct batches of `facts` that cite it, through the
 * shared counter of ADR 0908b. A proposal a person left out counts only the batches the store gained
 * after the latest answer of a list that left out its id or a source it cites, never a batch that list
 * cited, and a guidance change only batches with a sign. A curation cites no batch: it is kept unless
 * a person left it out, and then it counts every batch after that answer (ADR 1189).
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
    if (isCuration && leftOut.length === 0) {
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
    const candidates = citing
      .filter((batch) => counted.has(batch))
      .map((batch) => ({
        lesson: proposal.id,
        review: batch,
        source: batch,
        seen: '1970-01-01',
        kind: 'semantic' as const,
        scope: {},
        rule: proposal.text,
      }));
    if (proposeRule(candidates, proposal.id, lessonRepeats) !== undefined) kept.push(proposal);
    else {
      const batches = new Set(candidates.map(({ review }) => review)).size;
      refused.push({
        id: proposal.id,
        why: isCuration
          ? `${batches} of ${lessonRepeats} batches came after the answer that left it out`
          : `${batches} of ${lessonRepeats} batches that count cite it`,
      });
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
