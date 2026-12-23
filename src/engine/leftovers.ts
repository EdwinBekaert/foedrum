// A batch's section in a target's leftovers issue: the remarks it lists, how each is written, which
// of them the open issue already holds, and how much of an issue a text fills
// (docs/design/recipes/follow-on-issues.md).

import type { MutantRecord, pullRequestOf } from '../schemas/events.ts';
import { lensFirst, placeOf } from '../schemas/out-doc.ts';
import { code, longest } from './comment-text.ts';
import type { Batch } from './fold.ts';
import { type FollowOn, followOnsOf } from './follow-on-issues.ts';
import {
  type issueWriter,
  longestWhy,
  type PreExisting,
  preExistingOf,
} from './pre-existing-issues.ts';
import { fenceAround, shortRuns } from './pull-request.ts';
import { ranIn } from './ran-in.ts';
import type { StepLenses } from './security-findings.ts';
import { survivorText } from './survivors.ts';
import { sameRepo } from './task-tree.ts';

/** How many changed lines of a batch's size a mutant line of the issue counts for, and an item. */
const LINES_PER_SURVIVOR = 50;
const LINES_PER_ITEM = 100;

/** The most survivors the note, and a step's list in the issue, name, and a count of the rest. */
export const MOST_SURVIVORS = 50;

const MUTANTS_TITLE = '**Mutants no test catches**';

/** The heading of a batch's section, which also finds where the section starts. */
export const sectionHeading = (batchId: string): string => `### Batch ${code(batchId)}`;

const CHECKBOX = /^- \[[ xX]\] /;
const PLACE = /:\d+: /;

/** One remark of a batch to list with a checkbox; its texts are model text, untrusted. */
export interface Remark {
  list: 'wrong' | 'missing';
  repo: string;
  stepId: string;
  /** With the place and the words, what tells it from another. */
  kind: 'Finding' | 'Unmet' | 'Capability';
  file?: string | undefined;
  line?: number | undefined;
  words: string;
  /** What it is, as the engine knows it: its severity or how it was judged. */
  what: string;
  /** Why a finding was left: a brewer's words, or that only the Taster's mark left it. */
  left?: { why: string; by: string } | 'marked';
}

const judged = { part: 'built in part', missing: 'not built' } as const;

const unmetOrMissing = ({ unmet, severity, asked, ...found }: FollowOn): Remark => ({
  ...found,
  list: 'missing',
  kind: unmet === undefined ? 'Capability' : 'Unmet',
  words: asked,
  what: unmet === undefined ? 'missing capability' : `${severity}, ${judged[unmet]}`,
});

const alreadyWrong = (found: PreExisting, repo: string): Remark => {
  const { stepId, finding } = found;
  const { file, line, why: words } = finding;
  const remark = { list: 'wrong', kind: 'Finding', repo, stepId, file, line, words } as const;
  if (found.by === 'finer') return { ...remark, what: 'a test finding' };
  const left = found.left === undefined ? 'marked' : { why: found.left.why, by: found.leftBy };
  return { ...remark, what: found.finding.severity, left };
};

/** Whether a later round of the step of `found` raised its finding again, by its lens and place. */
const raisedAgain = (found: PreExisting, all: readonly PreExisting[]): boolean => {
  if (found.by === 'finer' || found.finding.file === undefined) return false;
  const spot = (each: PreExisting) =>
    JSON.stringify([
      each.stepId,
      each.by === 'taster' && lensFirst(each.finding),
      placeOf(each.finding),
    ]);
  return all.some((later) => later.attempt > found.attempt && spot(later) === spot(found));
};

/** The remarks of `batch` for its leftovers issues: no security finding is among them. */
export const remarksOf = (batch: Batch, lensesOf: StepLenses): Remark[] => {
  const wrong = preExistingOf(batch, lensesOf).filter(({ security }) => !security);
  return [
    ...wrong
      .filter((found) => !raisedAgain(found, wrong))
      .flatMap((found) => {
        const step = batch.steps.get(found.stepId);
        const attempt = step?.attempts.get(found.attempt);
        const repo = step && attempt && ranIn(step, attempt)?.worktree.repo;
        return repo === undefined ? [] : [alreadyWrong(found, repo)];
      }),
    ...followOnsOf(batch).map(unmetOrMissing),
  ];
};

type Writer = ReturnType<typeof issueWriter>;

/** An item's first line without its checkbox, which an open issue holds it by. */
const identityOf = (remark: Remark, { told }: Writer): string => {
  const { kind, stepId, words } = remark;
  return `${kind} at ${told(placeOf(remark), stepId, longest)}: ${told(words, stepId, longestWhy)}`;
};

const itemText = (remark: Remark, identity: string, { told }: Writer): string => {
  const { stepId, what, left } = remark;
  const why =
    left === undefined
      ? []
      : [
          left === 'marked'
            ? '  Marked by the Taster as there before the change, so it sent no round.'
            : `  Left as pre-existing: ${told(left.why, left.by, longestWhy)}`,
        ];
  return [`- [ ] ${identity}`, `  ${what}, found by ${code(stepId)}`, ...why].join('\n');
};

/** Each survivor's place, mutant and the bug it plants, a line each in a fence. */
export const fenced = (
  survivors: readonly MutantRecord[],
  stepId: string,
  oneLine: Writer['oneLine'],
): string => {
  const lines = survivors
    .slice(0, MOST_SURVIVORS)
    .map((survivor) => survivorText(survivor, (text) => oneLine(text, stepId)));
  const more = survivors.length - lines.length;
  const quoted = quotedLines([...lines, ...(more > 0 ? [`and ${more} more`] : [])].join('\n'));
  const fence = fenceAround(quoted);
  return `${fence}text\n${quoted}\n${fence}`;
};

// A survivor's text must not read as one of the markers the engine finds its own texts by.
const quotedLines = (text: string): string => shortRuns(text).replaceAll('<!--', '<!- -');

/**
 * Whether one of `lines` lists `survivor`, by its file and edit, whatever line it moved to; one with
 * no edit is told apart by its line and its bug.
 */
const listed = (
  lines: readonly string[],
  survivor: MutantRecord,
  stepId: string,
  { oneLine }: Writer,
): boolean => {
  const edited = survivor.original !== undefined;
  const unplaced = (line: string) => (edited ? line.replace(PLACE, ': ') : line);
  const sought = survivorText(
    { ...survivor, keptFrom: undefined, ...(edited ? { description: '' } : {}) },
    (text) => oneLine(text, stepId),
  );
  return lines.some((line) => unplaced(line).startsWith(unplaced(quotedLines(sought))));
};

/** What a batch left in one repository. */
export interface RepoLeft {
  repo: string;
  remarks: readonly Remark[];
  /** Each step's survivors, each mutant once in all. */
  survivors: ReadonlyMap<string, readonly MutantRecord[]>;
}

/** How many checkbox items and mutant lines `text` holds. */
export const countOf = (text: string): { items: number; mutants: number } => {
  const lines = text.split(/\r?\n/);
  return {
    items: lines.filter((line) => CHECKBOX.test(line)).length,
    mutants: lines.filter((line) => !/^[- ] /.test(line) && PLACE.test(line)).length,
  };
};

/** How many changed lines of a batch's size what `text` lists counts for. */
export const sizeOf = (text: string): number => {
  const { items, mutants } = countOf(text);
  return items * LINES_PER_ITEM + mutants * LINES_PER_SURVIVOR;
};

/** A part of a section that stands or is left out whole, under the title of its list. */
interface Part {
  title: string;
  text: string;
  counts: number;
}

const partsOf = (left: RepoLeft, held: string, writer: Writer): Part[] => {
  const lines = held.split(/\r?\n/);
  const seen = new Set(
    lines.filter((line) => CHECKBOX.test(line)).map((line) => line.replace(CHECKBOX, '')),
  );
  const items = left.remarks.flatMap((remark): Part[] => {
    const identity = identityOf(remark, writer);
    if (seen.has(identity)) return [];
    seen.add(identity);
    const title = remark.list === 'wrong' ? '**Already wrong**' : '**Still missing**';
    return [{ title, text: itemText(remark, identity, writer), counts: 1 }];
  });
  const mutants = [...left.survivors].flatMap(([stepId, survivors]): Part[] => {
    const news = survivors.filter((survivor) => !listed(lines, survivor, stepId, writer));
    if (news.length === 0) return [];
    const text = `Step ${code(stepId)}:\n\n${fenced(news, stepId, writer.oneLine)}`;
    return [{ title: MUTANTS_TITLE, text, counts: news.length }];
  });
  return [...items, ...mutants];
};

/**
 * The section of `batch` for what it left in one repository, less what `held`, the open issues'
 * text, already lists; none when that is all of it. It is never split: what `room` characters do not
 * take is counted at its end.
 */
export const sectionFor = (
  batch: Batch,
  left: RepoLeft,
  pullRequests: readonly ReturnType<typeof pullRequestOf>[],
  writer: Writer,
  held: string,
  room: number,
): string | undefined => {
  const parts = partsOf(left, held, writer);
  if (parts.length === 0) return undefined;
  let used = 0;
  const past = parts.findIndex(({ text }) => {
    used += text.length + 1;
    return used > room;
  });
  const shown = past < 0 ? parts : parts.slice(0, past);
  const more = parts.slice(shown.length).reduce((sum, { counts }) => sum + counts, 0);
  const lists = [...Map.groupBy(shown, ({ title }) => title)].map(([title, each]) => {
    const apart = title === MUTANTS_TITLE ? '\n\n' : '\n';
    return `${title}\n\n${each.map(({ text }) => text).join(apart)}`;
  });
  const here = pullRequests
    .filter((each) => sameRepo(each.repo, left.repo))
    .map((each) => `${each.repo}#${each.number}`);
  return [
    sectionHeading(batch.id),
    here.length === 0 ? 'Its pull requests merged.' : `Merged as ${here.join(', ')}.`,
    ...lists,
    ...(more > 0 ? [`and ${more} more, which did not fit in an issue.`] : []),
  ].join('\n\n');
};
