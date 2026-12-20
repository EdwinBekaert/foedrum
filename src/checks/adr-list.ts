// The decision records a change asks its reader for: which to read, which to know of, and which
// could not be read. Pure: the records, the changed paths and the coloured diff in, one text out;
// scripts/adr-list.ts asks git for them.

import { stripVTControlCharacters } from 'node:util';
import {
  type AdrFile,
  type AdrRecord,
  clausesIn,
  FORWARD,
  ID,
  idOf,
  isRecordName,
  type Kind,
  linkGraph,
  readRecords,
} from './adr-records.ts';

export interface AdrListInput {
  /** The files of docs/adr/ at the base commit, by their names in that folder. */
  records: AdrFile[];
  /** The paths the change touches, from the repository root, with `/`. */
  changed: string[];
  /** `git diff` from the base, coloured with the shell's fixed line colours. */
  diff: string;
}

export const adrListArgs = (argv: string[]): { base: string } => {
  const [base, ...more] = argv;
  if (base === undefined || more.length > 0) {
    throw new Error('usage: node scripts/adr-list.ts <full commit id>');
  }
  // A full SHA-1 or SHA-256 id: git would read anything else as a revision or an option.
  if (!/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(base)) {
    throw new Error(`the base must be a full commit id, not ${JSON.stringify(base)}`);
  }
  return { base };
};

const FOLDER = 'docs/adr/';
// The index stays short enough to read: at most this many records, and only those that a file
// changed by the diff reaches with a name that few records use.
const MAX_INDEX = 40;
const MAX_NAMING = 20;
const MIN_HITS = 2;
// Record text is untrusted: each piece of it that the output quotes is cut to this length.
const MAX_TEXT = 300;
// What a file name may hold for its path to be written out as a list item.
const SAFE_NAME = /^[A-Za-z0-9._-]+$/;
// A record file name, whatever else it holds: one with a line break in it is reported, not dropped.
const RECORD_FILE = new RegExp(String.raw`^${ID}-[\s\S]+\.md$`);
// Must read stays short enough to copy and read: the records past this many are named, not listed.
const MAX_MUST_READ = 40;
// The text that opens the output, once, for whoever reads it next.
const READING =
  'Read every record under Must read in full. Index lines summarise records that the changed files reach: open any of them that the change needs. Name every record you read under `Rules read:`. Could not read names what could not be read or listed.';
// The kinds of link a later record makes, in the order FORWARD names them.
const KINDS = Object.values(FORWARD);

const byNumber = (a: string, b: string): number => a.localeCompare(b, 'en', { numeric: true });

// One line of text that no control character, line break or run of spaces can bend: the output is
// read line by line, and a record's text must not forge a line of its own.
const oneLine = (text: string): string => {
  const line = text.replace(/[\p{Cc}\s]+/gu, ' ').trim();
  return line.length > MAX_TEXT ? `${line.slice(0, MAX_TEXT - 1)}…` : line;
};

// The sign of a line that git colours as written (`color.diff.new=green`); a moved line has its
// own two colours and an old, removed or context line none that starts so.
const WRITTEN = '\u001b[32m+';
// A file header (`+++ b/<path>`) is bold: `color.diff.meta` is fixed so it never starts like WRITTEN.
// A hunk header is cyan and a context line plain (`color.diff.frag`, `color.diff.context`), so the
// line numbers below hold under any setting of the user's.
const HEADER = '\u001b[1m+++ ';
// biome-ignore lint/suspicious/noControlCharactersInRegex: the escape that opens git's colour is what it reads.
const HUNK = /^\u001b\[36m@@ -\d+(?:,\d+)? \+(\d+)/;
// A line of the new side: a context line, or an added one in any colour.
// biome-ignore lint/suspicious/noControlCharactersInRegex: the escape that opens git's colour is what it reads.
const NEW_SIDE = /^(?: |\u001b\[[\d;]*m\+)/;

/**
 * The arguments of the `git diff` whose output `listAdrs` reads: the colours of a written and of a
 * moved line, and how git finds a moved block, are fixed here so no setting of the user decides them.
 * `zebra` paints a moved line with `newMoved` or `newMovedAlternative` and nothing else.
 */
export const diffArgs = (range: string): string[] => [
  '-c',
  'color.diff.meta=bold',
  '-c',
  'color.diff.frag=cyan',
  '-c',
  'color.diff.context=normal',
  '-c',
  'color.diff.new=green',
  '-c',
  'color.diff.newMoved=bold cyan',
  '-c',
  'color.diff.newMovedAlternative=bold yellow',
  'diff',
  '--color=always',
  '--color-moved=zebra',
  '--color-moved-ws=allow-indentation-change',
  '--no-ext-diff',
  '--no-textconv',
  range,
];

const NAMED_ID = new RegExp(String.raw`(?<![A-Za-z0-9])ADR[\s-]+(${ID})(?![A-Za-z0-9])`, 'g');
const WORD = /[\p{L}\p{N}_./@+-]{1,256}/gu;

const withoutTrailingDots = (word: string): string => {
  let end = word.length;
  while (end > 0 && word[end - 1] === '.') end -= 1;
  return word.slice(0, end);
};

// The names a text holds: each path-like word, and each end of it from a `/` on, so that
// `../adr/0007-x.md` holds `0007-x.md`. A word that goes on past a name (`a.tsx`, `a.ts.snap`)
// holds no such name.
const namesIn = (text: string): Set<string> => {
  const names = new Set<string>();
  for (const [word] of text.matchAll(WORD)) {
    const path = withoutTrailingDots(word);
    for (let from = 0; ; from = path.indexOf('/', from) + 1) {
      names.add(path.slice(from));
      if (path.indexOf('/', from) === -1) break;
    }
  }
  return names;
};

const nameOf = (path: string): string => path.slice(path.lastIndexOf('/') + 1);

export interface WrittenLine {
  /** The path of the file in the new tree, or `/dev/null`. */
  file: string;
  /** The line's number in the new file; 0 when the diff gave no hunk header before it. */
  line: number;
  text: string;
}

/**
 * The lines the change wrote, read from the diff `diffArgs` asks for: a line git colours as moved is
 * no written line, though it is new in its place and counts for the numbers after it.
 */
export const writtenLines = (diff: string): WrittenLine[] => {
  const found: WrittenLine[] = [];
  let file = '';
  let next = 0;
  for (const raw of diff.split('\n')) {
    const hunk = HUNK.exec(raw);
    if (raw.startsWith(HEADER)) {
      // git ends the name of a path with a space in it with a tab.
      file = stripVTControlCharacters(raw)
        .slice('+++ '.length)
        .replace(/^b\//, '')
        .replace(/\t$/, '');
    } else if (hunk !== null) {
      next = Number(hunk[1]);
    } else {
      if (raw.startsWith(WRITTEN)) {
        found.push({ file, line: next, text: stripVTControlCharacters(raw).slice(1) });
      }
      if (NEW_SIDE.test(raw)) next += 1;
    }
  }
  return found;
};

// The files at the base that the lines the change wrote name, by `ADR <id>` or by file name.
const namedByWrittenLines = (diff: string, files: string[]): Set<string> => {
  const byId = new Map(files.map((name) => [String(idOf(name)), name]));
  const known = new Set(files);
  const found = new Set<string>();
  for (const { text } of writtenLines(diff)) {
    for (const [, id] of text.matchAll(NAMED_ID)) {
      const name = byId.get(String(id));
      if (name !== undefined) found.add(name);
    }
    for (const word of namesIn(text)) if (known.has(word)) found.add(word);
  }
  return found;
};

// The record's first paragraph of `## Decision`, past any subheading, as far as its first sentence.
const decisionSentence = (lines: string[]): string => {
  const start = lines.findIndex((line) => line.trimEnd() === '## Decision');
  if (start === -1) return '';
  const paragraph: string[] = [];
  for (const line of lines.slice(start + 1)) {
    if (/^#{1,2} /.test(line)) break;
    const text = line.trim();
    const skipped = text === '' || text.startsWith('###');
    if (skipped && paragraph.length > 0) break;
    if (!skipped) paragraph.push(text);
  }
  const text = paragraph.join(' ').replace(/^(?:[-*+]|\d+[.)])\s+/, '');
  // A full stop in `v24.12` or `x.ts` is no end: a space or the end of the text follows an end.
  const end = /[.!?][*_)"'’”`]*(?=\s|$)/u.exec(text);
  return end === null ? text : text.slice(0, end.index + end[0].length);
};

type Reverse = ReturnType<typeof linkGraph>['reverse'];

// What later records did to this one, read from their forward links and never from the record's
// own status line. `whole` are the records that supersede all of it.
const laterRecords = (
  record: AdrRecord,
  reverse: Reverse,
  records: AdrRecord[],
): { whole: string[]; phrases: string[] } => {
  const partly = records
    .filter((other) => other.partly.has(record.number))
    .map((other) => other.number)
    .sort(byNumber);
  const by = (kind: Kind): string[] =>
    [...(reverse.get(record.number)?.get(kind) ?? [])]
      .filter((number) => kind !== 'superseded' || !partly.includes(number))
      .sort(byNumber);
  const phrases = KINDS.filter((kind) => by(kind).length > 0).map(
    (kind) => `${kind} by ${by(kind).join(', ')}`,
  );
  if (partly.length > 0) phrases.push(`partly superseded by ${partly.join(', ')}`);
  return { whole: by('superseded'), phrases };
};

// The record's own first status segment without a back clause it may hold, then what later records did.
const currentStatus = (record: AdrRecord, phrases: string[]): string => {
  const [own = ''] = record.segments;
  const clause = clausesIn(own, 0)[0];
  const kept = (clause === undefined ? own : own.slice(0, clause.start))
    .replace(/,\s*$/, '')
    .trim();
  return [kept, phrases.join('; ')].filter(Boolean).join(', ');
};

interface Candidate {
  record: AdrRecord;
  hits: string[];
}

// The records that name at least two changed files that few records name, the most reached first.
const reachedBy = (records: AdrRecord[], changed: string[]): Candidate[] => {
  // A changed file counts by its file name, once: two files of one name are one name for a record to use.
  const keys = [...new Set(changed.filter((path) => !path.startsWith(FOLDER)).map(nameOf))];
  const named = records.map((record) => {
    // `names` holds every end of a path from a `/` on, so a text that names a path names its file name too.
    const names = namesIn(record.lines.join('\n'));
    return { record, hits: keys.filter((key) => names.has(key)) };
  });
  const counts = new Map<string, number>();
  for (const { hits } of named) {
    for (const key of hits) counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  const rare = new Set(keys.filter((key) => (counts.get(key) ?? 0) <= MAX_NAMING));
  return named
    .map(({ record, hits }) => ({ record, hits: hits.filter((key) => rare.has(key)) }))
    .filter(({ hits }) => hits.length >= MIN_HITS);
};

const section = (heading: string, lines: string[]): string[] => [`## ${heading}`, '', ...lines, ''];

export const listAdrs = ({ records: files, changed, diff }: AdrListInput): string => {
  const { records, refused } = readRecords(files);
  const names = files.map(({ name }) => name).filter(isRecordName);
  const problems = refused.map(
    ({ name, line, reason }) => `${FOLDER}${oneLine(name)}:${line}: ${reason}`,
  );

  const changedRecords = changed
    .filter((path) => path.startsWith(FOLDER))
    .map((path) => path.slice(FOLDER.length))
    .filter((name) => RECORD_FILE.test(name));
  const toRead = [...new Set([...changedRecords, ...namedByWrittenLines(diff, names)])].sort(
    byNumber,
  );
  for (const name of toRead.filter((name) => !SAFE_NAME.test(name))) {
    problems.push(`${FOLDER}${oneLine(name)}: its name holds more than a file name may`);
  }

  const { reverse } = linkGraph(records);
  const listed = new Set(toRead);
  const ranked = reachedBy(records, changed)
    // A record under Must read is read in full: its index line would say it twice.
    .filter(({ record }) => !listed.has(record.name))
    .map(({ record, hits }) => ({ record, hits, later: laterRecords(record, reverse, records) }))
    .filter(({ later }) => later.whole.length === 0)
    .sort((a, b) => b.hits.length - a.hits.length || byNumber(a.record.number, b.record.number));
  const index = ranked
    .slice(0, MAX_INDEX)
    .sort((a, b) => byNumber(a.record.number, b.record.number))
    .map(({ record, later }) => {
      const sentence = oneLine(decisionSentence(record.lines));
      const status = oneLine(currentStatus(record, later.phrases));
      return `- ${record.number} ${oneLine(record.title)} — ${status}${sentence === '' ? '' : ` — ${sentence}`}`;
    });
  const dropped = ranked.slice(MAX_INDEX).map(({ record }) => record.number);
  if (dropped.length > 0) {
    index.push(
      `- Left out of the index, which holds at most ${MAX_INDEX} records: ${dropped.sort(byNumber).join(', ')}`,
    );
  }

  const safe = toRead.filter((name) => SAFE_NAME.test(name));
  const mustRead = safe.slice(0, MAX_MUST_READ).map((name) => `- ${FOLDER}${name}`);
  const cut = safe.slice(MAX_MUST_READ).map((name) => String(idOf(name)));
  if (cut.length > 0) {
    mustRead.push(
      `- Left out of this list, which holds at most ${MAX_MUST_READ} records: ${cut.join(', ')}`,
    );
  }

  return [
    READING,
    '',
    // Three empty sections alone would read the same as a change that reaches no record.
    ...(names.length === 0 ? [`No decision records in ${FOLDER}`, ''] : []),
    ...section('Must read', mustRead),
    ...section('Index', index),
    ...section(
      'Could not read',
      problems.map((problem) => `- ${problem}`),
    ),
  ].join('\n');
};
