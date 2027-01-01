// `foedrum ticket` and `foedrum milestone close`: any ticket of the Brewery's repositories, read,
// listed, rewritten, sized and put in a milestone (docs/design/humans/barkeeper.md). Everything read
// of GitHub is untrusted.

import { randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { FoldingCommandLog } from '../engine/command-log.ts';
import type { IssueCommand } from '../engine/decide.ts';
import type { State } from '../engine/fold.ts';
import { passesFilter } from '../engine/issue-claims.ts';
import { barred, type IssueOutcome, kept } from '../engine/issue-commands.ts';
import { issueKey } from '../engine/issue-ledger.ts';
import { DEFAULT_OPEN_ORDERS, waitsForOpenSlot } from '../engine/limits.ts';
import { withoutSecretLines } from '../engine/out-doc-text.ts';
import { recipeLabels } from '../engine/recipe-labels.ts';
import { isOrdered, readMark, runningBatch, waitsItsTurn } from '../engine/talk.ts';
import { sameRepo } from '../engine/task-tree.ts';
import type { TalkDesk, TalkTicket, TicketIssue } from '../github/talk-desk.ts';
import { firstLineOf, messageOf } from '../platform/errors.ts';
import type { BreweryConfig } from '../schemas/brewery-config.ts';
import type { MilestoneCommand, OrderTarget, TicketCommand } from '../schemas/commands.ts';
import type { OrderRef } from '../schemas/events.ts';
import { z } from '../schemas/zod.ts';
import { done, failed, placeOf, writeBrewery } from './command-parts.ts';
import type { CliContext, CliResult } from './run.ts';
import { readIfThere } from './setup-files.ts';
import { commentText, dataNotice, dataTag, rewriteTicket, ticketName } from './talk-commands.ts';

const NO_GITHUB = 'nothing here reaches GitHub';

interface Ticket {
  config: BreweryConfig;
  desk: TalkDesk;
  /** The repository on GitHub the ticket is in. */
  host: string;
  order: OrderRef;
  name: string;
  /** The ticket as a command takes it: `12` or `web#7`, since a shell reads `#12` as a comment. */
  typed: string;
}

// A character is about a fourth of a token, and a command's output is cut at 30,000 characters.
const PART_ROOM = 25_000;
const PIECE_ROOM = 20_000;
/** What the tags around a piece add to it, at most. */
const TAGS_ROOM = 200;

/** `text` in pieces of at most `PIECE_ROOM`, cut between lines, within one only when it is longer. */
const piecesOf = (text: string): string[] => {
  const within = new RegExp(`[\\s\\S]{1,${PIECE_ROOM}}`, 'gu');
  const pieces: string[] = [];
  let piece = '';
  for (const line of text.split(/(?<=\n)/).flatMap((whole) => whole.match(within) ?? [])) {
    if (piece !== '' && piece.length + line.length > PIECE_ROOM) {
      pieces.push(piece);
      piece = '';
    }
    piece += line;
  }
  return [...pieces, piece];
};

/** The ticket as it is printed, in as many parts as it takes. */
const partsOf = ({ name, typed }: Ticket, ticket: TalkTicket): string[] => {
  const { tag, data } = dataTag();
  const { title, body, labels, milestone = '', state, comments } = ticket;
  // Title and text come first, so where they are cut depends on nothing else.
  const blocks: [string, string][] = [
    ['title', title],
    ['text', body],
    ['labels', labels.join(', ')],
    ['milestone', milestone],
    ...comments.map((comment): [string, string] => [`comment ${comment.id}`, commentText(comment)]),
  ];
  const parts: string[][] = [[]];
  let room = PART_ROOM;
  for (const [source, text] of blocks) {
    piecesOf(text.replaceAll('\r\n', '\n')).forEach((piece, at) => {
      if (piece.length + TAGS_ROOM > room) {
        parts.push([]);
        room = PART_ROOM;
      }
      parts.at(-1)?.push(data(at === 0 ? source : `${source}, continued`, piece));
      room -= piece.length + TAGS_ROOM;
    });
  }
  const many = parts.length > 1;
  return parts.map((entries, at) =>
    [
      `Ticket ${name}, ${state}${many ? `, part ${at + 1} of ${parts.length}` : ''}.`,
      dataNotice(tag),
      ...(many
        ? [`It is read whole once every part was: foedrum ticket read ${typed} --part <n>.`]
        : []),
      ...entries,
    ].join('\n\n'),
  );
};

/** What was read of a ticket: its title and text (`readMark`), and which of how many parts. */
const ReadSoFar = z.strictObject({
  mark: z.string(),
  parts: z.int().positive(),
  read: z.array(z.int().positive()),
});
type ReadSoFar = z.infer<typeof ReadSoFar>;

// A file of the Brewery's checkout and no event: a read writes nothing to the log.
const readFileOf = (context: CliContext, { host, order }: Ticket): string =>
  join(
    context.cwd,
    '.foedrum',
    'ticket-reads',
    ...host.toLowerCase().split('/'),
    `${order.issue}.json`,
  );

const readSoFar = (file: string): ReadSoFar | undefined => {
  const text = readIfThere(file);
  return text === undefined ? undefined : ReadSoFar.parse(JSON.parse(text));
};

const keepRead = (file: string, read: ReadSoFar): void => {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(read));
};

const noTicket = (name: string): CliResult => failed('ticket', `GitHub has no ticket ${name}`);

const read = async (at: Ticket, part: number, context: CliContext): Promise<CliResult> => {
  const ticket = await at.desk.ticket(at.host, at.order.issue);
  if (ticket === undefined || ticket.pullRequest) return noTicket(at.name);
  const parts = partsOf(at, ticket);
  const text = parts[part - 1];
  if (text === undefined) {
    return failed('ticket', `${at.name} has no part ${part}: its last part is ${parts.length}`);
  }
  const file = readFileOf(context, at);
  const mark = readMark(ticket.title, ticket.body);
  const before = readSoFar(file);
  const others = before?.mark === mark ? before.read.filter((each) => each !== part) : [];
  keepRead(file, { mark, parts: parts.length, read: [...others, part] });
  return done(`${text}\n`);
};

/** The mark of the ticket as it was read whole; none while a part was not read. */
const wholeMark = (file: string): string | undefined => {
  const found = readSoFar(file);
  if (found === undefined) return undefined;
  const every = Array.from({ length: found.parts }, (_, n) => n + 1);
  return every.every((part) => found.read.includes(part)) ? found.mark : undefined;
};

const rewrite = (at: Ticket, typed: string, title: string | undefined, context: CliContext) => {
  const file = readFileOf(context, at);
  return rewriteTicket(
    {
      ...at,
      command: 'ticket',
      context,
      mark: wholeMark(file),
      stale: `${at.name} was not read whole, or changed since: run foedrum ticket read ${at.typed}, every part of it, then rewrite what it holds now`,
      keep: (mark) => keepRead(file, { mark, parts: 1, read: [1] }),
    },
    typed,
    title,
  );
};

/** Every repository of the Brewery, its own first; `repo` is what an order names it by. */
const repositoriesIn = ({ brewery = '', repositories }: BreweryConfig) => [
  { host: brewery, repo: undefined },
  ...Object.keys(repositories)
    .filter((repo) => !sameRepo(repo, brewery))
    .map((repo) => ({ host: repo, repo })),
];

const orderIn = (repo: string | undefined, issue: number): OrderRef => ({
  issue,
  ...(repo === undefined ? {} : { repo }),
});

/** Each repository with a milestone of that name, and the milestone. */
const milestonesNamed = async (config: BreweryConfig, desk: TalkDesk, name: string) => {
  const found = [];
  for (const { host, repo } of repositoriesIn(config)) {
    const milestone = (await desk.milestones(host)).find(({ title }) => title === name);
    if (milestone !== undefined) found.push({ host, repo, milestone });
  }
  return found;
};

const noMilestone = (name: string): string =>
  `no repository of the Brewery has the milestone ${name}`;

const list = async (name: string, config: BreweryConfig, desk: TalkDesk): Promise<CliResult> => {
  const named = await milestonesNamed(config, desk, name);
  if (named.length === 0) return failed('ticket', noMilestone(name));
  const { brewery = '' } = config;
  const { tag, data } = dataTag();
  const tickets: string[] = [];
  for (const { host, repo, milestone } of named) {
    for (const { number, title, blockedBy } of await desk.inMilestone(host, milestone.number)) {
      const blockers = blockedBy === 0 ? [] : await desk.blockers(host, number);
      const waits = blockers
        .filter(({ state }) => state === 'open')
        .map((each) =>
          ticketName(
            orderIn(sameRepo(each.repo, brewery) ? undefined : each.repo, each.number),
            config,
          ),
        );
      const head = `${ticketName(orderIn(repo, number), config)}, waits for ${waits.join(', ') || 'nothing'}:`;
      tickets.push(`${head}\n${data('title', title)}`);
    }
  }
  if (tickets.length === 0) return done(`no open issue is in the milestone ${name}\n`);
  const head = `The open issues of the milestone ${name}. ${dataNotice(tag)}`;
  return done(`${[head, ...tickets].join('\n\n')}\n`);
};

/**
 * Why a change of the Barkeeper's to `ticket` asks the engineer although it has the right: what the
 * ticket is now, or with `milestone` what the change would make it. Undefined when nothing does.
 */
const asksBecause = (
  state: State,
  { config, host, order }: Ticket,
  { labels, milestone: had }: TicketIssue,
  milestone: string | undefined,
): string | undefined => {
  const intake = Object.entries(config.repositories).find(([repo]) => sameRepo(repo, host))?.[1]
    .intake;
  const taken = (in_: string | undefined) =>
    intake !== undefined && passesFilter({ labels, milestone: in_ }, intake);
  if (milestone !== undefined && taken(milestone)) return 'the change would order it';
  if (isOrdered(state, order)) return 'it is ordered';
  if (waitsItsTurn(state, order, labels, config.brewery ?? '')) {
    return 'it waits for another sub-order';
  }
  const byRecipe = order.repo === undefined && recipeLabels(labels).length > 0;
  return byRecipe || taken(had) ? 'its labels order it at the next poll' : undefined;
};

/** The longest an old size line is kept in the log. */
const MOST_OLD = 200;

/** `body` with its size said as `lines`: its last `Size:` line replaced, or one added at its end. */
const sized = (body: string, lines: number) => {
  const now = `Size: about ${lines} changed line${lines === 1 ? '' : 's'}.`;
  const had = [...body.matchAll(/^Size:[^\r\n]*/gm)].at(-1);
  if (had === undefined) {
    return { body: body === '' ? now : `${body}\n\n${now}`, was: null, now };
  }
  const was = withoutSecretLines(had[0], '[left out]', () => true).slice(0, MOST_OLD);
  const after = body.slice(had.index + had[0].length);
  return { body: `${body.slice(0, had.index)}${now}${after}`, was, now };
};

type Change = Extract<TicketCommand, { action: 'size' | 'milestone' }>;

/** What a change writes, what the log keeps of it, and what is said once it is made. */
interface Planned {
  write: () => Promise<void>;
  result: { was: string | null; now: string };
  said: string;
}

const planned = async (
  input: Change,
  { desk, host, order, name }: Ticket,
  ticket: TicketIssue,
): Promise<Planned | { refused: string }> => {
  if (input.action === 'size') {
    const { body, was, now } = sized(ticket.body, input.value);
    return {
      write: () => desk.edit(host, order.issue, { body }),
      result: { was, now },
      said: `sized ${name}: ${now}`,
    };
  }
  const to = (await desk.milestones(host)).find(({ title }) => title === input.value);
  if (to === undefined) return { refused: `${host} has no milestone ${input.value}` };
  return {
    write: () => desk.setMilestone(host, order.issue, to.number),
    result: { was: ticket.milestone ?? null, now: to.title },
    said: `put ${name} in the milestone ${to.title}`,
  };
};

const forOnce = (why: string): string =>
  `${why}: run it with foedrum once, which asks the engineer`;

const answered = (command: 'ticket' | 'milestone', outcome: IssueOutcome): CliResult =>
  'refused' in outcome ? failed(command, outcome.refused) : done(`${outcome.said}\n`);

const change = async (input: Change, at: Ticket, context: CliContext): Promise<CliResult> => {
  const { config, desk, host, order, name } = at;
  return writeBrewery('ticket', context, async (log: FoldingCommandLog) => {
    const asked = { log, now: context.now };
    const command: IssueCommand = {
      kind: 'ticket',
      order,
      change: input.action,
      value: String(input.value),
      by: context.user(),
      via: context.surface,
    };
    // The right first, so a command without it reads nothing.
    const why = barred(asked, command);
    if (why !== undefined) return failed('ticket', why);
    const barkeeper = context.surface === 'barkeeper';
    if (input.action === 'size') {
      const state = log.state();
      const limit = config.openOrders ?? DEFAULT_OPEN_ORDERS;
      const runs = runningBatch(state, order, (batch) => waitsForOpenSlot(state, batch, limit));
      if (runs !== undefined) {
        return failed(
          'ticket',
          `batch ${runs.id} of an order of ${name} runs, so its size stays as it is; set it once no order of it runs`,
        );
      }
    }
    let ticket: TicketIssue | undefined;
    try {
      ticket = await desk.issue(host, order.issue);
    } catch (error) {
      if (input.action !== 'milestone' || !barkeeper) throw error;
      const said = firstLineOf(messageOf(error));
      return failed(
        'ticket',
        forOnce(`GitHub did not say the labels of ${name}, so the change may order it (${said})`),
      );
    }
    if (ticket === undefined || ticket.pullRequest) return noTicket(name);
    const plan = await planned(input, at, ticket);
    if ('refused' in plan) return failed('ticket', plan.refused);
    const to = input.action === 'milestone' ? input.value : undefined;
    const because = barkeeper ? asksBecause(log.state(), at, ticket, to) : undefined;
    if (because !== undefined) return failed('ticket', forOnce(`${name}: ${because}`));
    await plan.write();
    const result = { change: input.action, order, ...plan.result };
    const key = issueKey(`ticket.${input.action}`, order, randomUUID());
    return answered('ticket', kept(asked, command, { key, result }, plan.said));
  });
};

/** The ticket `target` names, or why it is none of the Brewery's repositories. */
const ticketAt = (
  { alias, issue }: OrderTarget,
  config: BreweryConfig,
  desk: TalkDesk,
): Ticket | { refused: string } => {
  const place = placeOf(alias, config);
  if ('refused' in place) return place;
  const order = orderIn(place.repo, issue);
  const name = ticketName(order, config);
  const typed = name.replace(/^#/, '');
  return { config, desk, host: place.host, order, name, typed };
};

/** `foedrum ticket <action>`. */
export const runTicket = async (input: TicketCommand, context: CliContext): Promise<CliResult> => {
  const config = context.config();
  const desk = context.talkDesk?.(config);
  if (desk === undefined) return failed('ticket', NO_GITHUB);
  if (input.action === 'list') return list(input.milestone, config, desk);
  const at = ticketAt(input.issue, config, desk);
  if ('refused' in at) return failed('ticket', at.refused);
  switch (input.action) {
    case 'read':
      return read(at, input.part ?? 1, context);
    case 'rewrite':
      return rewrite(at, input.value, input.title, context);
    default:
      return change(input, at, context);
  }
};

/** `foedrum milestone close <name>`, in every repository of the Brewery that has it. */
export const runMilestone = async (
  { name }: MilestoneCommand,
  context: CliContext,
): Promise<CliResult> => {
  const config = context.config();
  const desk = context.talkDesk?.(config);
  if (desk === undefined) return failed('milestone', NO_GITHUB);
  return writeBrewery('milestone', context, async (log) => {
    const asked = { log, now: context.now };
    const command: IssueCommand = {
      kind: 'milestone',
      name,
      by: context.user(),
      via: context.surface,
    };
    const why = barred(asked, command);
    if (why !== undefined) return failed('milestone', why);
    const named = await milestonesNamed(config, desk, name);
    if (named.length === 0) return failed('milestone', noMilestone(name));
    // Every repository is checked before the first is closed.
    const open: string[] = [];
    for (const { host, repo, milestone } of named) {
      const issues = await desk.inMilestone(host, milestone.number);
      open.push(...issues.map(({ number }) => ticketName(orderIn(repo, number), config)));
    }
    if (open.length > 0) {
      return failed(
        'milestone',
        `${name} has open issues (${open.join(', ')}): it closes once none is open`,
      );
    }
    for (const { host, milestone } of named) await desk.closeMilestone(host, milestone.number);
    const key = issueKey('milestone.close', name, randomUUID());
    const result = { close: name, repositories: named.map(({ host }) => host) };
    const said = `closed the milestone ${name}`;
    return answered('milestone', kept(asked, command, { key, result }, said));
  });
};
