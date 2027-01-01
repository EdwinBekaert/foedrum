// What the tests of `foedrum discuss` share: a scratch Brewery with tickets on the fake GitHub, a
// discussion opened on one of them, and the commands run in the environment claude was started
// with, while it runs. No process starts.

import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { CliResult } from '../../src/cli/run.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import { BrewerFrontmatter } from '../../src/schemas/brewer.ts';
import type { Event } from '../../src/schemas/events.ts';
import { readDoc } from '../../src/schemas/read.ts';
import { append, eventsOf } from './barkeeper.ts';
import {
  type BarkeeperSession,
  barkeeperSession,
  type ClaudeStart,
  type StartOptions,
} from './barkeeper-session.ts';
import { eventBuilders, recipeChosenBy } from './events.ts';
import type { FakeApiIssue } from './fake-github-api.ts';

/** The login gh uses, which is not in `users`: what Foedrum posts and edits, it does as this one. */
export const GH_LOGIN = 'brew-bot';

export const ticket = (number: number, fields: Partial<FakeApiIssue> = {}): FakeApiIssue => ({
  number,
  labels: [],
  author: 'ann',
  title: `Ticket ${number} of the mail queue`,
  body: `The text of ticket ${number}.`,
  ...fields,
});

type Options = NonNullable<Parameters<typeof barkeeperSession>[1]>;

export const storeOf = ({ brewery }: BarkeeperSession): string =>
  join(brewery, '.foedrum', 'index.db');

export const seed = (made: BarkeeperSession, events: readonly Event[]): void => {
  const store = openSqliteEventStore(storeOf(made));
  try {
    append(store, events);
  } finally {
    store.close();
  }
};

export const recorded = (made: BarkeeperSession): Event[] => {
  const store = openSqliteEventStore(storeOf(made), { readOnly: true });
  try {
    return eventsOf(store);
  } finally {
    store.close();
  }
};

/** The batch `batchId` of `order`, whose step runs. */
export const brewing = (batchId: string, order: { issue: number; repo?: string }): Event[] => {
  const ref = { batchId, stepId: 'brew', attempt: 1 };
  const at = '2026-10-15T12:00:00.000Z';
  return [
    eventBuilders['batch.ordered']({ batchId, order, routeBy: at }),
    recipeChosenBy.label({ batchId, recipe: 'pale', reason: 'label' }),
    eventBuilders['step.scheduled']({ ...ref, deadlineAt: at }),
    eventBuilders['step.started']({ ...ref, at }),
  ];
};

const opened: BarkeeperSession[] = [];

/** A Brewery with an empty store, whose repositories are private unless a test says otherwise. */
export const talkBrewery = (
  options: Options = {},
  fields: Record<string, unknown> = {},
): BarkeeperSession => {
  const made = barkeeperSession(fields, {
    login: GH_LOGIN,
    visibilities: { 'acme/brewery': 'private', 'acme/web': 'private', 'acme/api': 'private' },
    ...options,
  });
  opened.push(made);
  openSqliteEventStore(storeOf(made)).close();
  return made;
};

export const removeBreweries = (): void => {
  for (const each of opened.splice(0)) each.remove();
};

/** Runs `foedrum talk <argv>` as the open discussion does. */
export type Talk = (...argv: string[]) => Promise<CliResult>;

/**
 * Opens a discussion on `issue` and runs `act` while its claude runs. What `act` throws is thrown
 * here, since the command line would otherwise report it as a failure of its own.
 */
export const discussing = async (
  made: BarkeeperSession,
  issue: string,
  act: (talk: Talk, start: ClaudeStart) => unknown = () => undefined,
  options: StartOptions = {},
): Promise<ClaudeStart> => {
  const thrown: unknown[] = [];
  const start = await made.open({
    ...options,
    argv: ['discuss', issue],
    during: async (running) => {
      try {
        await act((...argv) => made.command(['talk', ...argv], running.env), running);
      } catch (error) {
        thrown.push(error);
      }
    },
  });
  if (thrown.length > 0) throw thrown[0];
  return start;
};

export const issueOf = (made: BarkeeperSession, repo: string, number: number): FakeApiIssue => {
  const found = made.github.issue(repo, number);
  if (found === undefined) throw new Error(`the fake has no issue ${repo}#${number}`);
  return found;
};

export const commentsOf = (made: BarkeeperSession, repo: string, number: number): string[] =>
  (made.github.comments.get(`${repo}#${number}`) ?? []).map(({ body }) => body);

/** The text of a default brewer file without its frontmatter; undefined while there is none. */
export const brewerBody = (defaults: string, name: string): string | undefined => {
  const file = join(defaults, 'brewers', `${name}.md`);
  if (!existsSync(file)) return undefined;
  const doc = readDoc(readFileSync(file, 'utf8'), BrewerFrontmatter);
  return doc.valid ? doc.body.trim() : undefined;
};

const TAGGED = /<(untrusted-input-[0-9a-f]{32})[^>]*>([\s\S]*?)<\/\1>/g;

/** What stands inside the nonce tags of `text`. */
export const inTags = (text: string): string =>
  [...text.matchAll(TAGGED)].map((found) => found[2]).join('\n');

/** `text` without what stands inside its nonce tags. */
export const outsideTags = (text: string): string => text.replace(TAGGED, '');

/** Whether a shell rule of `rules` covers `command`, a trailing ` *` or `:*` taking none too. */
export const ruled = (rules: readonly string[], command: string): boolean =>
  rules.some((rule) => {
    const specifier = /^Bash\((.*)\)$/.exec(rule)?.[1];
    if (specifier === undefined) return false;
    const pattern = specifier
      .replace(/(?::| )\*$/, '\u0000')
      .split('*')
      .map((part) => part.replace(/[.+?^${}()|[\]\\]/g, '\\$&'))
      .join('.*')
      .replace('\u0000', '(?: .*)?');
    return new RegExp(`^${pattern}$`).test(command);
  });
