// The ADR index, rebuilt from the records: the table in docs/adr/README.md and the
// "Amended by" / "Superseded by" part of each record's status line, worked out by reversing every
// record's `Amends [NNNN](…)` / `Supersedes [NNNN](…)` links. Pure: file texts in, new texts out;
// scripts/adr-index.ts reads and writes the folder.

import {
  type AdrFile,
  type AdrRecord,
  clausesIn,
  type Entry,
  FORWARD,
  forwardKind,
  ID,
  idOf,
  isRecordName,
  type Kind,
  parse,
  SEGMENTS,
  STATUS_LINE,
} from '../../src/checks/adr-records.ts';

export { type AdrFile, isRecordName };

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

// The table lists them in this order; a superseded record says so first.
const KINDS: Kind[] = ['superseded', 'amended', 'generalised', 'extended'];

// Ids and names in number order: `1452` before `1452b`, and `10000` after both.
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

const TABLE_HEADER = '| # | Decision | Status |';
const TABLE_RULE = '|---|---|---|';
const TEMPLATE = '## Template';

const listed = (items: string[]): string =>
  items.length <= 1 ? items.join('') : `${items.slice(0, -1).join(', ')} and ${items.at(-1)}`;

const capitalised = (text: string): string => `${text.charAt(0).toUpperCase()}${text.slice(1)}`;

interface Rewritten {
  segments: string[];
  changes: string[];
}

// The status line's segments with every back clause matching `expected`, and what changed.
const rewrite = (
  record: AdrRecord,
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

const row = (
  record: AdrRecord,
  expected: Map<Kind, Set<string>>,
  partlyBy: Set<string>,
): string => {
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
