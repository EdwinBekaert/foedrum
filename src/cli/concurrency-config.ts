// The counts `concurrency` and `checkConcurrency` of foedrum.jsonc as text: edited in place
// with the file's comments and layout kept, read, and followed by serve while it runs.

import type { HolderCounts } from '../engine/driver-lock.ts';
import { stringEnd, toJson } from '../formats/jsonc.ts';
import { messageOf } from '../platform/errors.ts';
import { BreweryConfig } from '../schemas/brewery-config.ts';
import { readJsonc } from '../schemas/read.ts';
import { DEFAULT_CONCURRENCY, joinedLines } from './serve-config.ts';

/** How many batches brew at once, and how many check steps run at once, none without a cap. */
export type Counts = HolderCounts;

/** The index of the first character from `from` on that is no white space. */
const nonSpace = (json: string, from: number): number => {
  const space = /\s*/y;
  space.lastIndex = from;
  space.exec(json);
  return space.lastIndex;
};

/** The index just past the value that starts at `start`: at its `,` or the `}` that closes its object. */
const valueEnd = (json: string, start: number): number => {
  let depth = 0;
  let i = start;
  while (i < json.length) {
    const c = json[i];
    if (c === '"') {
      i = stringEnd(json, i);
      continue;
    }
    if (c === '{' || c === '[') depth++;
    else if (c === '}' || c === ']') {
      if (depth === 0) break;
      depth--;
    } else if (c === ',' && depth === 0) break;
    i++;
  }
  return start + json.slice(start, i).trimEnd().length;
};

/**
 * The value of each top-level member of the object in `json` (the file without its comments, which
 * keeps every position), where the object opens and where its first member starts.
 */
const members = (json: string) => {
  const values = new Map<string, { start: number; end: number }>();
  let open = -1;
  let firstKey = -1;
  let depth = 0;
  for (let i = 0; i < json.length; i++) {
    const c = json[i];
    if (c === '"') {
      const end = stringEnd(json, i);
      const colon = nonSpace(json, end);
      if (depth === 1 && json[colon] === ':') {
        const start = nonSpace(json, colon + 1);
        const stop = valueEnd(json, start);
        values.set(json.slice(i + 1, end - 1), { start, end: stop });
        if (firstKey === -1) firstKey = i;
        i = stop - 1;
      } else {
        i = end - 1;
      }
    } else if (c === '{' || c === '[') {
      depth++;
      if (open === -1) open = i;
    } else if (c === '}' || c === ']') {
      depth--;
    }
  }
  return { values, open, firstKey };
};

/**
 * `text` with `concurrency` (and `checkConcurrency` when given) set in place, or added as a line
 * of their own at the top of the file; refused when the edited file no longer passes its schema.
 */
export const setConcurrency = (
  text: string,
  change: Counts,
): { kind: 'edited'; text: string } | { kind: 'refused'; reason: string } => {
  let json: string;
  try {
    json = toJson(text);
  } catch (error) {
    return { kind: 'refused', reason: messageOf(error) };
  }
  const { values, open, firstKey } = members(json);
  const before = json.slice(json.lastIndexOf('\n', firstKey) + 1, firstKey);
  const indent = before.slice(0, before.length - before.trimStart().length);
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const edits: { start: number; end: number; insert: string }[] = [];
  const added: string[] = [];
  for (const [key, count] of Object.entries(change)) {
    const found = values.get(key);
    // JSON writes a count that is no number as null, which the schema refuses by its name.
    const value = JSON.stringify(count);
    if (found === undefined) added.push(`${eol}${indent}"${key}": ${value},`);
    else edits.push({ ...found, insert: value });
  }
  if (added.length > 0) edits.push({ start: open + 1, end: open + 1, insert: added.join('') });
  let edited = text;
  for (const { start, end, insert } of edits.sort((a, b) => b.start - a.start)) {
    edited = edited.slice(0, start) + insert + edited.slice(end);
  }
  const read = readJsonc(edited, BreweryConfig);
  return read.valid
    ? { kind: 'edited', text: edited }
    : { kind: 'refused', reason: joinedLines(read.reason) };
};

/** The counts `text` names: one batch at once and no cap on checks for one that names none. */
export const readCounts = (
  text: string,
): { kind: 'read'; counts: Counts } | { kind: 'refused'; problem: string } => {
  const read = readJsonc(text, BreweryConfig);
  if (!read.valid) return { kind: 'refused', problem: joinedLines(read.reason) };
  const { concurrency = DEFAULT_CONCURRENCY, checkConcurrency } = read.value;
  return {
    kind: 'read',
    counts: { concurrency, ...(checkConcurrency === undefined ? {} : { checkConcurrency }) },
  };
};

/**
 * `setConcurrency` for a change that is recorded: with it each count as `text` had it and as it is
 * set, so both are of one read. Refused when `text` has no counts to read.
 */
export const recordedChange = (
  text: string,
  change: Counts,
): { kind: 'edited'; text: string; said: string[] } | { kind: 'refused'; reason: string } => {
  const was = readCounts(text);
  if (was.kind === 'refused') return { kind: 'refused', reason: was.problem };
  const edited = setConcurrency(text, change);
  if (edited.kind === 'refused') return edited;
  const from = was.counts;
  const to = { ...from, ...change };
  return {
    ...edited,
    said: [
      `concurrency ${from.concurrency} -> ${to.concurrency}`,
      `checkConcurrency ${from.checkConcurrency ?? 'none'} -> ${to.checkConcurrency ?? 'none'}`,
    ],
  };
};

/** How the counts read in a line: the cap on checks when there is one. */
const counted = ({ concurrency, checkConcurrency }: Counts): string =>
  `concurrency ${concurrency}${checkConcurrency === undefined ? '' : `, checkConcurrency ${checkConcurrency}`}`;

/** The lines that say what changed between two counts, one for both. */
const changes = (from: Counts, to: Counts): string[] => {
  const said: string[] = [];
  if (from.concurrency !== to.concurrency) {
    said.push(`concurrency ${from.concurrency} -> ${to.concurrency}`);
  }
  if (from.checkConcurrency !== to.checkConcurrency) {
    said.push(
      `checkConcurrency ${from.checkConcurrency ?? 'none'} -> ${to.checkConcurrency ?? 'none'}`,
    );
  }
  return said.length === 0 ? [] : [said.join(', ')];
};

/**
 * The counts serve follows from `start`: each `refresh` reads the file again and returns the lines to
 * say, a change of the counts or the problem that keeps the last counts that passed, said once.
 */
export const liveCounts = (start: Counts, readText: () => string) => {
  let current = start;
  let problem: string | undefined;
  return {
    counts: (): Counts => current,
    refresh: (): string[] => {
      let read: ReturnType<typeof readCounts>;
      try {
        read = readCounts(readText());
      } catch (error) {
        read = { kind: 'refused', problem: `cannot be read: ${joinedLines(messageOf(error))}` };
      }
      if (read.kind === 'refused') {
        const same = read.problem === problem;
        problem = read.problem;
        return same ? [] : [`foedrum.jsonc ${read.problem}; keeping ${counted(current)}`];
      }
      problem = undefined;
      const said = changes(current, read.counts);
      if (said.length > 0) current = read.counts;
      return said;
    },
  };
};
