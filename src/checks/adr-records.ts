// The decision records in docs/adr/ as read: which parse, which are refused and why, and the links
// between them. Pure: file texts in.

export interface AdrFile {
  /** The file's name in docs/adr/, such as `0024-state-branch.md`. */
  name: string;
  text: string;
}

/** What a later record does to an earlier one, named as the earlier one's status line says it. */
export type Kind = 'superseded' | 'amended' | 'generalised' | 'extended';

// A segment of the later record's status line that starts with one of these links forward.
export const FORWARD: Record<string, Kind> = {
  Supersedes: 'superseded',
  Amends: 'amended',
  Generalises: 'generalised',
  Extends: 'extended',
};

// A record's id: four digits or more, then a letter for a second record of one issue (`0024`,
// `1452`, `1452b`).
export const ID = String.raw`\d{4,}[a-z]?`;
const RECORD_NAME = new RegExp(String.raw`^(${ID})-.+\.md$`);

/** A record's id by its file name (`0024-state-branch.md`, `1452b-x.md`), or undefined for another file. */
export const idOf = (name: string): string | undefined => RECORD_NAME.exec(name)?.[1];

/** Whether a file in docs/adr/ is a record, by its name (`0024-state-branch.md`). */
export const isRecordName = (name: string): boolean => RECORD_NAME.test(name);

// A forward link followed by a possessive names only part of the record: `[0008](…)'s client`.
const PART = /^['’]s\b/;
const TITLE = new RegExp(String.raw`^# (${ID})\. (.+)$`);
const STATUS = /^(Date: .*? · Status: )(.*)$/;
export const STATUS_LINE = 2; // the third line: title, blank, status
export const SEGMENTS = ' · ';
const LINK = new RegExp(String.raw`\[(${ID})\]\([^)\s]*\)`, 'y');
const BACK_PHRASE = new RegExp(
  String.raw`\b(superseded|amended|generalised|extended) by (?=\[${ID}\]\()`,
  'gi',
);
const SEPARATOR = new RegExp(String.raw`(?:\s*,\s*(?:and\s+)?|\s+and\s+)(?=\[${ID}\]\()`, 'y');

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
      links.push({ number: String(link[1]), start: at, end: LINK.lastIndex, depth });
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

export interface Entry {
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

export const clausesIn = (text: string, segment: number): Clause[] => {
  const clauses: Clause[] = [];
  for (const phrase of text.matchAll(BACK_PHRASE)) {
    if (depthAt(text, phrase.index) > 0) continue;
    const kind = String(phrase[1]).toLowerCase() as Kind;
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
      entries.push({ number: String(link[1]), text: text.slice(start, at) });
      SEPARATOR.lastIndex = at;
      if (SEPARATOR.exec(text) === null) break;
      at = SEPARATOR.lastIndex;
    }
    clauses.push({ kind, segment, start: phrase.index, list, end: at, entries });
  }
  return clauses;
};

export const forwardKind = (segment: string): Kind | undefined =>
  FORWARD[String(segment.split(' ', 1)[0])];

export interface AdrRecord {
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

export interface Refusal {
  name: string;
  /** The line that could not be read, counted from 1. */
  line: number;
  reason: string;
}

const parse = (file: AdrFile): AdrRecord | Refusal => {
  const number = String(idOf(file.name));
  const lines = file.text.split('\n');
  const [first = ''] = lines;
  const title = TITLE.exec(first.replace(/^\uFEFF/, '').replace(/\r$/, ''));
  if (title === null || title[1] !== number) {
    return { name: file.name, line: 1, reason: `the first line is not \`# ${number}. <title>\`` };
  }
  const raw = lines[STATUS_LINE] ?? '';
  const eol = raw.endsWith('\r') ? '\r' : '';
  const status = STATUS.exec(raw.slice(0, raw.length - eol.length));
  if (status === null) {
    return { name: file.name, line: STATUS_LINE + 1, reason: 'no `Date: … · Status: …` line' };
  }
  const segments = String(status[2]).split(SEGMENTS);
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
    title: String(title[2]),
    lines,
    prefix: String(status[1]),
    eol,
    segments,
    forward,
    partly,
    links: segments.flatMap((segment) => linksIn(segment).map((link) => link.number)),
  };
};

/** A record's id, then what kind of link, then the ids at the other end. */
export type Links = Map<string, Map<Kind, Set<string>>>;

export interface LinkGraph {
  /** From a record to the ones it names. */
  forward: Links;
  /** From a record to the ones that name it. */
  reverse: Links;
}

/** Reads every record among the files; one that cannot be read is listed and the rest still are. */
export const readRecords = (files: AdrFile[]): { records: AdrRecord[]; refused: Refusal[] } => {
  const records: AdrRecord[] = [];
  const refused: Refusal[] = [];
  for (const file of files.filter(({ name }) => isRecordName(name))) {
    const read = parse(file);
    if ('reason' in read) refused.push(read);
    else records.push(read);
  }
  return { records, refused };
};

const addLink = (links: Links, from: string, kind: Kind, to: string): void => {
  const kinds = links.get(from) ?? new Map<Kind, Set<string>>();
  kinds.set(kind, (kinds.get(kind) ?? new Set()).add(to));
  links.set(from, kinds);
};

export const linkGraph = (records: AdrRecord[]): LinkGraph => {
  const forward: Links = new Map();
  const reverse: Links = new Map();
  for (const record of records) {
    for (const [kind, numbers] of record.forward) {
      for (const number of numbers) {
        addLink(forward, record.number, kind, number);
        addLink(reverse, number, kind, record.number);
      }
    }
  }
  return { forward, reverse };
};
