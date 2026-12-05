// The ADR index, rebuilt from the records (issue #312): the table in docs/adr/README.md and the
// "Amended by" / "Superseded by" part of each record's status line, worked out by reversing every
// record's `Amends [NNNN](…)` / `Supersedes [NNNN](…)` links. Pure: file texts in, new texts out;
// scripts/adr-index.ts reads and writes the folder (ADR 0021).

export interface AdrFile {
  /** The file's name in docs/adr/, such as `0024-state-branch.md`. */
  name: string;
  text: string;
}

export type Rebuild =
  | {
      ok: true;
      /** README.md's new text. */
      readme: string;
      /** The records whose text changes, with their new text. */
      records: AdrFile[];
      /** One line per difference, `<file>[:<line>]: <what changes>`; empty when nothing does. */
      changes: string[];
    }
  | { ok: false; problems: string[] };

/** What a later record does to an earlier one, named as the earlier one's status line says it. */
type Kind = 'superseded' | 'amended' | 'generalised' | 'extended';

// The table lists them in this order; a superseded record says so first.
const KINDS: Kind[] = ['superseded', 'amended', 'generalised', 'extended'];

// A segment of the later record's status line that starts with one of these links forward.
const FORWARD: Record<string, Kind> = {
  Supersedes: 'superseded',
  Amends: 'amended',
  Generalises: 'generalised',
  Extends: 'extended',
};

// A record's id: four digits or more, then a letter for a second record of one issue (`0024`,
// `1452`, `1452b`, ADR 1455).
const ID = String.raw`\d{4,}[a-z]?`;
const RECORD_NAME = new RegExp(String.raw`^(${ID})-.+\.md$`);

/** A record's id by its file name (`0024-state-branch.md`, `1452b-x.md`), or undefined for another file. */
const idOf = (name: string): string | undefined => RECORD_NAME.exec(name)?.[1];

/** Whether a file in docs/adr/ is a record, by its name (`0024-state-branch.md`). */
export const isRecordName = (name: string): boolean => RECORD_NAME.test(name);

// Ids and names in number order: `1452` before `1452b`, and `10000` after both (ADR 1455).
const byNumber = (a: string, b: string): number => a.localeCompare(b, 'en', { numeric: true });

/** One problem per record that takes a number an earlier one (by name) has: `a.md and b.md: two records numbered N`. */
export const numberClashes = (names: string[]): string[] => {
  const fileOf = new Map<string, string>();
  const clashes: string[] = [];
  for (const name of names.filter(isRecordName).sort(byNumber)) {
    const number = idOf(name) ?? '';
    const other = fileOf.get(number);
    if (other !== undefined) clashes.push(`${other} and ${name}: two records numbered ${number}`);
    else fileOf.set(number, name);
  }
  return clashes;
};

// A forward link followed by a possessive names only part of the record: `[0008](…)'s client`.
const PART = /^['’]s\b/;
const TITLE = new RegExp(String.raw`^# (${ID})\. (.+)$`);
const STATUS = /^(Date: .*? · Status: )(.*)$/;
const STATUS_LINE = 2; // the third line: title, blank, status
const SEGMENTS = ' · ';
const LINK = new RegExp(String.raw`\[(${ID})\]\([^)\s]*\)`, 'y');
const BACK_PHRASE = new RegExp(
  String.raw`\b(superseded|amended|generalised|extended) by (?=\[${ID}\]\()`,
  'gi',
);
const SEPARATOR = new RegExp(String.raw`(?:\s*,\s*(?:and\s+)?|\s+and\s+)(?=\[${ID}\]\()`, 'y');
const TABLE_HEADER = '| # | Decision | Status |';
const TABLE_RULE = '|---|---|---|';
const TEMPLATE = '## Template';

interface Link {
  number: string;
  start: number;
  end: number;
  /** How many parentheses outside links are open where it starts. */
  depth: number;
}

// The `[NNNN](…)` links in the text up to `until`, each with the parenthesis depth around it
// (a link's own parentheses do not count), and the depth at `until`.
const walk = (text: string, until = text.length): { links: Link[]; depth: number } => {
  const links: Link[] = [];
  let depth = 0;
  for (let at = 0; at < until; ) {
    LINK.lastIndex = at;
    const link = text[at] === '[' ? LINK.exec(text) : null;
    if (link !== null) {
      links.push({ number: link[1] ?? '', start: at, end: LINK.lastIndex, depth });
      at = LINK.lastIndex;
      continue;
    }
    if (text[at] === '(') depth += 1;
    if (text[at] === ')') depth = Math.max(0, depth - 1);
    at += 1;
  }
  return { links, depth };
};

const linksIn = (text: string): Link[] => walk(text).links;

const depthAt = (text: string, index: number): number => walk(text, index).depth;

interface Entry {
  number: string;
  /** The link and its annotation, such as `[0020](0020-x.md) (input limits)`. */
  text: string;
}

/** A back clause such as `amended by [0011](…) and [0024](…) (why)` inside one segment. */
interface Clause {
  kind: Kind;
  segment: number;
  /** Where its phrase starts, where its list starts and where the list ends. */
  start: number;
  list: number;
  end: number;
  entries: Entry[];
}

// The end of the parenthesis that opens at `open`, or -1.
const closing = (text: string, open: number): number => {
  let depth = 0;
  for (let at = open; at < text.length; at += 1) {
    LINK.lastIndex = at;
    const link = text[at] === '[' ? LINK.exec(text) : null;
    if (link !== null) {
      at = LINK.lastIndex - 1;
      continue;
    }
    if (text[at] === '(') depth += 1;
    if (text[at] === ')') {
      depth -= 1;
      if (depth === 0) return at;
    }
  }
  return -1;
};

const clausesIn = (text: string, segment: number): Clause[] => {
  const clauses: Clause[] = [];
  for (const phrase of text.matchAll(BACK_PHRASE)) {
    if (depthAt(text, phrase.index) > 0) continue;
    const kind = (phrase[1] ?? '').toLowerCase() as Kind;
    const list = phrase.index + phrase[0].length;
    const entries: Entry[] = [];
    let at = list;
    for (;;) {
      LINK.lastIndex = at;
      const link = LINK.exec(text);
      if (link === null) break;
      const start = at;
      at = LINK.lastIndex;
      if (text.startsWith(' (', at)) {
        const close = closing(text, at + 1);
        if (close !== -1) at = close + 1;
      }
      entries.push({ number: link[1] ?? '', text: text.slice(start, at) });
      SEPARATOR.lastIndex = at;
      if (SEPARATOR.exec(text) === null) break;
      at = SEPARATOR.lastIndex;
    }
    clauses.push({ kind, segment, start: phrase.index, list, end: at, entries });
  }
  return clauses;
};

const forwardKind = (segment: string): Kind | undefined => FORWARD[segment.split(' ', 1)[0] ?? ''];

interface Parsed {
  name: string;
  number: string;
  title: string;
  lines: string[];
  prefix: string;
  eol: string;
  segments: string[];
  /** Forward links: kind and the numbers it names, in the order the line names the kinds. */
  forward: Map<Kind, Set<string>>;
  /** The numbers a `Supersedes` link names only a part of. */
  partly: Set<string>;
  links: string[];
}

const parse = (file: AdrFile, problems: string[]): Parsed | undefined => {
  const number = idOf(file.name) ?? '';
  const lines = file.text.split('\n');
  const [first = ''] = lines;
  const title = TITLE.exec(first.replace(/^﻿/, '').replace(/\r$/, ''));
  if (title === null || title[1] !== number) {
    problems.push(`${file.name}:1: the first line is not \`# ${number}. <title>\``);
    return undefined;
  }
  const raw = lines[STATUS_LINE] ?? '';
  const eol = raw.endsWith('\r') ? '\r' : '';
  const status = STATUS.exec(raw.slice(0, raw.length - eol.length));
  if (status === null) {
    problems.push(`${file.name}:${STATUS_LINE + 1}: no \`Date: … · Status: …\` line`);
    return undefined;
  }
  const segments = (status[2] ?? '').split(SEGMENTS);
  const forward = new Map<Kind, Set<string>>();
  const partly = new Set<string>();
  for (const segment of segments) {
    const kind = forwardKind(segment);
    if (kind === undefined) continue;
    const numbers = forward.get(kind) ?? new Set<string>();
    for (const link of linksIn(segment)) {
      if (link.depth > 0) continue;
      numbers.add(link.number);
      if (kind === 'superseded' && PART.test(segment.slice(link.end))) partly.add(link.number);
    }
    forward.set(kind, numbers);
  }
  return {
    name: file.name,
    number,
    title: title[2] ?? '',
    lines,
    prefix: status[1] ?? '',
    eol,
    segments,
    forward,
    partly,
    links: segments.flatMap((segment) => linksIn(segment).map((link) => link.number)),
  };
};

const listed = (items: string[]): string =>
  items.length <= 1 ? items.join('') : `${items.slice(0, -1).join(', ')} and ${items.at(-1)}`;

const capitalised = (text: string): string => `${text.charAt(0).toUpperCase()}${text.slice(1)}`;

interface Rewritten {
  segments: string[];
  changes: string[];
}

// The status line's segments with every back clause matching `expected`, and what changed.
const rewrite = (
  record: Parsed,
  expected: Map<Kind, Set<string>>,
  /** The records that supersede only part of this one. */
  partlyBy: Set<string>,
  fileOf: Map<string, string>,
  problems: string[],
): Rewritten => {
  let segments = [...record.segments];
  const changes: string[] = [];
  for (const kind of KINDS) {
    const want = expected.get(kind) ?? new Set<string>();
    const clauses = segments.flatMap((segment, index) =>
      forwardKind(segment) === undefined
        ? clausesIn(segment, index).filter((clause) => clause.kind === kind)
        : [],
    );
    const named = clauses.flatMap((clause) => clause.entries.map((e) => e.number));
    const credited = new Set(named);
    const allAdded = [...want].filter((number) => !credited.has(number)).sort(byNumber);
    const removed = [...credited].filter((number) => !want.has(number)).sort(byNumber);
    const twice = [...credited]
      .filter((n) => named.indexOf(n) !== named.lastIndexOf(n))
      .sort(byNumber);
    if (allAdded.length === 0 && removed.length === 0 && twice.length === 0) continue;
    changes.push(
      `${kind} by ${[
        allAdded.length > 0 ? `${listed(allAdded)} added` : '',
        removed.length > 0 ? `${listed(removed)} removed` : '',
        twice.length > 0 ? `${listed(twice)} named twice` : '',
      ]
        .filter((part) => part !== '')
        .join(', ')}`,
    );
    const fresh = (number: string): Entry => ({
      number,
      text: `[${number}](${fileOf.get(number)})`,
    });
    // A new segment goes after the last one that links forward or back.
    const insert = (text: string): void => {
      const after = segments.reduce(
        (last, segment, index) =>
          forwardKind(segment) !== undefined || clausesIn(segment, index).length > 0 ? index : last,
        0,
      );
      segments.splice(after + 1, 0, text);
    };
    // A record that supersedes only part of this one gets a segment of its own that says so.
    const part = allAdded.filter((number) => kind === 'superseded' && partlyBy.has(number));
    const added = allAdded.filter((number) => !part.includes(number));
    const insertPart = (): void => {
      if (part.length > 0) insert(`Partly superseded by ${listed(part.map((n) => fresh(n).text))}`);
    };
    if (clauses.length === 0) {
      if (added.length > 0) {
        insert(`${capitalised(kind)} by ${listed(added.map((number) => fresh(number).text))}`);
      }
      insertPart();
      continue;
    }
    // Each clause keeps its own entries that still hold, once; the first takes the new ones.
    const seen = new Set<string>();
    const edits = clauses.map((clause, index) => {
      const kept = clause.entries.filter((entry) => {
        const keep = want.has(entry.number) && !seen.has(entry.number);
        seen.add(entry.number);
        return keep;
      });
      const entries = index === 0 ? [...kept, ...added.map(fresh)] : kept;
      entries.sort((a, b) => byNumber(a.number, b.number));
      return { clause, entries };
    });
    const dropped = new Set<number>();
    for (const { clause, entries } of edits.reverse()) {
      const text = segments[clause.segment] ?? '';
      if (entries.length > 0) {
        const list = listed(entries.map((entry) => entry.text));
        segments[clause.segment] = `${text.slice(0, clause.list)}${list}${text.slice(clause.end)}`;
      } else if (clause.start === 0 && clause.end === text.length && clause.segment > 0) {
        dropped.add(clause.segment);
      } else if (clause.end === text.length && text.slice(0, clause.start).endsWith(', ')) {
        segments[clause.segment] = text.slice(0, clause.start - 2);
      } else {
        problems.push(
          `${record.name}:${STATUS_LINE + 1}: cannot drop "${text.slice(clause.start, clause.end)}" from its text`,
        );
      }
    }
    segments = segments.filter((_, index) => !dropped.has(index));
    insertPart();
  }
  return { segments, changes };
};

const verbOf = (kind: Kind): string =>
  (Object.keys(FORWARD).find((verb) => FORWARD[verb] === kind) ?? '').toLowerCase();

const row = (record: Parsed, expected: Map<Kind, Set<string>>, partlyBy: Set<string>): string => {
  const verbs = [...record.forward].flatMap(([kind, numbers]) => {
    const sorted = [...numbers].sort(byNumber);
    const whole = sorted.filter((number) => kind !== 'superseded' || !record.partly.has(number));
    const part = sorted.filter((number) => !whole.includes(number));
    return [
      ...(whole.length > 0 ? [`${verbOf(kind)} ${listed(whole)}`] : []),
      ...(part.length > 0 ? [`${verbOf(kind)} part of ${listed(part)}`] : []),
    ];
  });
  const title = `${record.title}${verbs.length > 0 ? ` (${verbs.join(', ')})` : ''}`;
  const [own = ''] = record.segments;
  const firstClause = clausesIn(own, 0)[0];
  const ownStatus = (firstClause === undefined ? own : own.slice(0, firstClause.start))
    .replace(/,\s*$/, '')
    .trim();
  // A record superseded only in part says so last, after what amends it.
  const parts = KINDS.flatMap((kind) => {
    const numbers = [...(expected.get(kind) ?? [])]
      .filter((number) => kind !== 'superseded' || !partlyBy.has(number))
      .sort(byNumber);
    return numbers.length > 0 ? [`${kind} by ${listed(numbers)}`] : [];
  });
  if (partlyBy.size > 0) parts.push(`partly superseded by ${listed([...partlyBy].sort(byNumber))}`);
  const status =
    ownStatus === ''
      ? capitalised(parts.join('; '))
      : [ownStatus, parts.join('; ')].filter(Boolean).join(', ');
  const cell = (text: string): string => text.replaceAll('|', '\\|');
  return `| [${record.number}](${record.name}) | ${cell(title)} | ${cell(status)} |`;
};

const ROW_NUMBER = new RegExp(String.raw`^\| \[(${ID})\]`);

const rebuildTable = (
  readme: string,
  rows: string[],
  problems: string[],
): { text: string; changes: string[] } | undefined => {
  const lines = readme.split('\n');
  const bare = lines.map((line) => line.replace(/\r$/, ''));
  const header = bare.indexOf(TABLE_HEADER);
  const template = bare.indexOf(TEMPLATE);
  if (header === -1 || bare[header + 1] !== TABLE_RULE || template < header) {
    problems.push(`README.md: no \`${TABLE_HEADER}\` table before \`${TEMPLATE}\``);
    return undefined;
  }
  let end = header + 2;
  while (end < template && bare[end]?.startsWith('|')) end += 1;
  const eol = lines[header]?.endsWith('\r') ? '\r' : '';
  const before = new Map(
    bare.slice(header + 2, end).map((line) => [ROW_NUMBER.exec(line)?.[1] ?? line, line]),
  );
  const after = new Map(rows.map((line) => [ROW_NUMBER.exec(line)?.[1] ?? line, line]));
  const changed = [...new Set([...before.keys(), ...after.keys()])].sort(byNumber).flatMap((n) => {
    const old = before.get(n);
    const now = after.get(n);
    if (old === now) return [];
    return [
      `README.md: row ${n} ${old === undefined ? 'added' : now === undefined ? 'removed' : 'changed'}`,
    ];
  });
  // Rows compared by number hide a doubled or reordered row; the lines as a list show it.
  const reordered =
    changed.length === 0 && bare.slice(header + 2, end).join('\n') !== rows.join('\n');
  const changes = reordered ? ['README.md: rows out of order or doubled'] : changed;
  const text = [
    ...lines.slice(0, header + 2),
    ...rows.map((line) => `${line}${eol}`),
    ...lines.slice(end),
  ].join('\n');
  return { text, changes };
};

export const rebuild = (readme: string, records: AdrFile[]): Rebuild => {
  const problems: string[] = [];
  const files = records
    .filter((file) => isRecordName(file.name))
    .sort((a, b) => byNumber(a.name, b.name));
  const parsed = files.flatMap((file) => parse(file, problems) ?? []);
  problems.push(...numberClashes(files.map((file) => file.name)));
  // With a clash the problems end the rebuild below, so which file a number maps to does not matter.
  const fileOf = new Map(files.map((file): [string, string] => [idOf(file.name) ?? '', file.name]));
  for (const record of parsed) {
    for (const number of new Set(record.links)) {
      if (!fileOf.has(number)) {
        problems.push(`${record.name}:${STATUS_LINE + 1}: links to ${number}, which has no record`);
      }
    }
  }
  if (problems.length > 0) return { ok: false, problems };

  const expected = new Map<string, Map<Kind, Set<string>>>();
  for (const record of parsed) {
    for (const [kind, numbers] of record.forward) {
      for (const number of numbers) {
        const kinds = expected.get(number) ?? new Map<Kind, Set<string>>();
        kinds.set(kind, (kinds.get(kind) ?? new Set()).add(record.number));
        expected.set(number, kinds);
      }
    }
  }

  const changed: AdrFile[] = [];
  const recordChanges: string[] = [];
  const rows: string[] = [];
  for (const record of parsed) {
    const kinds = expected.get(record.number) ?? new Map<Kind, Set<string>>();
    const partlyBy = new Set(
      parsed.filter((other) => other.partly.has(record.number)).map((other) => other.number),
    );
    const { segments, changes } = rewrite(record, kinds, partlyBy, fileOf, problems);
    rows.push(row(record, kinds, partlyBy));
    if (changes.length === 0) continue;
    const lines = [...record.lines];
    lines[STATUS_LINE] = `${record.prefix}${segments.join(SEGMENTS)}${record.eol}`;
    changed.push({ name: record.name, text: lines.join('\n') });
    for (const change of changes)
      recordChanges.push(`${record.name}:${STATUS_LINE + 1}: ${change}`);
  }
  const table = rebuildTable(readme, rows, problems);
  if (table === undefined || problems.length > 0) return { ok: false, problems };
  return {
    ok: true,
    readme: table.text,
    records: changed,
    changes: [...table.changes, ...recordChanges],
  };
};
