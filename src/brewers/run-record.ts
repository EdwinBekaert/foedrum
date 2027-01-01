// What a brewer's run did: the files it changed and read, its commands and its last messages. Small
// enough for its step.finished and for the prompt of a new session that takes over its worktree.
// Every text is model output, so it is kept on one line and left out when it looks like a secret.
// Pure; a reader of any agent's output records through it.

import type { Step } from '../engine/fold.ts';
import { withoutSecretLines, withoutSecrets } from '../engine/out-doc-text.ts';
import { ranIn } from '../engine/ran-in.ts';
import {
  MOST_RECORDED_COMMANDS,
  MOST_RECORDED_FILES,
  MOST_RECORDED_MESSAGES,
  type RunRecord,
} from '../schemas/events.ts';
import type { PromptInput } from './prompt.ts';

// In bytes: with the most entries of each, the text a prompt holds stays within a route input's
// limit.
const MAX_PATH = 200;
const MAX_COMMAND = 300;
const MAX_MESSAGE = 2000;

type Command = RunRecord['commands'][number];

const LEFT_OUT = '[left out: a line that looks like a secret]';

/** `text` on one line, read for a secret, and cut to `limit` bytes, never in half a character. */
const held = (text: string, limit: number): string => {
  // Read whole before the cut, which would keep a part of a secret no later reading knows: line by
  // line, then as joined, since joining can make a match.
  const joined = withoutSecretLines(text, LEFT_OUT, () => false)
    .replace(/[\s\p{Cc}]+/gu, ' ')
    .trim();
  const line = withoutSecrets(joined, '', () => false);
  const bytes = Buffer.from(line);
  if (bytes.length <= limit) return line;
  let end = limit - Buffer.byteLength('…');
  while ((bytes.readUInt8(end) & 0xc0) === 0x80) end--;
  return `${bytes.subarray(0, end).toString()}…`;
};

/** `item` as the latest of `list`, which keeps its latest `most`. */
const latest = <T>(list: T[], item: T, most: number): void => {
  list.push(item);
  if (list.length > most) list.shift();
};

const without = (list: string[], item: string): void => {
  const at = list.indexOf(item);
  if (at >= 0) list.splice(at, 1);
};

export const runRecorder = () => {
  const files = { changed: [] as string[], read: [] as string[] };
  const commands: Command[] = [];
  const messages: string[] = [];

  /** A file once, the latest last; one both read and changed is listed as changed. */
  const place = (how: keyof typeof files, path: string): void => {
    if (path === '' || (how === 'read' && files.changed.includes(path))) return;
    without(files.read, path);
    without(files[how], path);
    latest(files[how], path, MOST_RECORDED_FILES);
  };

  return {
    file(how: keyof typeof files, path: string): void {
      place(how, held(path, MAX_PATH));
    },
    /** The command's entry, on which the caller sets how it ended; none for an empty one. */
    command(text: string): Command | undefined {
      const command = held(text, MAX_COMMAND);
      if (command === '') return undefined;
      const entry: Command = { command };
      latest(commands, entry, MOST_RECORDED_COMMANDS);
      return entry;
    },
    message(text: string): void {
      const kept = held(text, MAX_MESSAGE);
      if (kept !== '') latest(messages, kept, MOST_RECORDED_MESSAGES);
    },
    /** What a later run of the same work recorded. */
    add(record: RunRecord): void {
      for (const path of record.changed) place('changed', path);
      for (const path of record.read) place('read', path);
      for (const entry of record.commands) latest(commands, { ...entry }, MOST_RECORDED_COMMANDS);
      for (const message of record.messages) latest(messages, message, MOST_RECORDED_MESSAGES);
    },
    /** What was recorded; none when nothing was. */
    record(): RunRecord | undefined {
      const { changed, read } = files;
      if ([changed, read, commands, messages].every((list) => list.length === 0)) return undefined;
      return {
        changed: [...changed],
        read: [...read],
        commands: commands.map((entry) => ({ ...entry })),
        messages: [...messages],
      };
    },
  };
};

/** The records of runs that followed one another, as one with the same limits. */
export const joinRecords = (records: readonly (RunRecord | undefined)[]): RunRecord | undefined => {
  const joined = runRecorder();
  for (const record of records) if (record !== undefined) joined.add(record);
  return joined.record();
};

/** What the attempts of `step` before attempt `n` did in the worktree that attempt `made` made. */
export const recordedIn = (step: Step, made: number, n: number): RunRecord | undefined =>
  joinRecords(
    [...step.attempts.values()].map((each) =>
      each.attempt < n && each.phase === 'finished' && ranIn(step, each)?.attempt === made
        ? each.runRecord
        : undefined,
    ),
  );

const section = (title: string, entries: readonly string[]): string[] =>
  entries.length === 0 ? [] : [[title, ...entries.map((entry) => `- ${entry}`)].join('\n')];

/** The record as the input of a session that takes over the worktree. */
export const runRecordInput = (stepId: string, record: RunRecord): PromptInput => ({
  source: { kind: 'run-record', step: stepId },
  text: [
    ...section('Files it changed:', record.changed),
    ...section('Files it read:', record.read),
    ...section(
      'Commands it ran, oldest first:',
      record.commands.map(({ command, ended = 'no answer' }) => `${ended}: ${command}`),
    ),
    ...section('Its last messages, oldest first:', record.messages),
  ].join('\n\n'),
});
