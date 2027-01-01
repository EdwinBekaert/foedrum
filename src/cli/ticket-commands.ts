// `foedrum ticket` and `foedrum milestone close`: any ticket of the Brewery's repositories, read,
// listed, rewritten, sized and put in a milestone (docs/design/humans/barkeeper.md). Everything read
// of GitHub is untrusted.

import { randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { FoldingCommandLog } from '../engine/command-log.ts';
import type { IssueCommand } from '../engine/decide.ts';
import type { Batch, State } from '../engine/fold.ts';
import { brewedIn } from '../engine/intake.ts';
import { passesFilter } from '../engine/issue-claims.ts';
import { barred, type IssueOutcome, kept, orderIn } from '../engine/issue-commands.ts';
import { issueKey, type MilestoneClose, type TicketChange } from '../engine/issue-ledger.ts';
import { DEFAULT_OPEN_ORDERS, waitsForOpenSlot } from '../engine/limits.ts';
import { withoutSecretLines } from '../engine/out-doc-text.ts';
import { recipeLabels } from '../engine/recipe-labels.ts';
import { isOrdered, namesOf, readMark, runningBatch, waitsItsTurn } from '../engine/talk.ts';
import { editsBetween, type RewriteEdit } from '../engine/talk-rewrites.ts';
import { sameRepo } from '../engine/task-tree.ts';
import { parseJson } from '../formats/json.ts';
import type { TalkDesk, TalkTicket, TicketIssue } from '../github/talk-desk.ts';
import { firstLineOf, messageOf } from '../platform/errors.ts';
import type { BreweryConfig } from '../schemas/brewery-config.ts';
import type { MilestoneCommand, OrderTarget, TicketCommand } from '../schemas/commands.ts';
import type { OrderRef } from '../schemas/events.ts';
import { z } from '../schemas/zod.ts';
import { done, failed, placeOf, writeBrewery } from './command-parts.ts';
import { printable } from './printable.ts';
import type { CliContext, CliResult } from './run.ts';
import { readIfThere } from './setup-files.ts';
import {
  commentText,
  dataNotice,
  dataTag,
  NO_GITHUB,
  noTicket,
  rewriteTicket,
  ticketName,
} from './talk-commands.ts';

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

/** `text` in pieces of at most `PIECE_ROOM`, cut between lines, within one only when it is longer. */
const piecesOf = (text: string): string[] => {
  // Counted in units of two bytes, as the output is cut, and never between the two of a pair.
  const within = new RegExp(
    `[\\s\\S]{1,${PIECE_ROOM}}(?!(?<=[\\uD800-\\uDBFF])[\\uDC00-\\uDFFF])`,
    'g',
  );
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

/** `entries` in as many parts as it takes for one print to hold each. */
const packed = (entries: readonly string[]): string[][] => {
  const parts: string[][] = [[]];
  let room = PART_ROOM;
  for (const entry of entries) {
    if (entry.length > room) {
      parts.push([]);
      room = PART_ROOM;
    }
    parts.at(-1)?.push(entry);
    room -= entry.length;
  }
  return parts;
};

/** Which of `parts` a heading says it is; nothing where there is one. */
const ofParts = (at: number, parts: readonly unknown[]): string =>
  parts.length > 1 ? `, part ${at + 1} of ${parts.length}` : '';

const noPart = (what: string, part: number, parts: readonly unknown[]): string =>
  `${what} has no part ${part}: its last part is ${parts.length}`;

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
  // Cut as it is printed, since an escaped control character takes more room than it had.
  const parts = packed(
    blocks.flatMap(([source, text]) =>
      piecesOf(printable(text.replaceAll('\r\n', '\n'))).map((piece, at) =>
        data(at === 0 ? source : `${source}, continued`, piece),
      ),
    ),
  );
  return parts.map((entries, at) =>
    [
      `Ticket ${name}, ${state}${ofParts(at, parts)}.`,
      dataNotice(tag),
      ...(parts.length > 1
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

// A record that does not parse, as a write cut short leaves it, counts as none: a read makes it anew.
const readSoFar = (file: string): ReadSoFar | undefined =>
  ReadSoFar.safeParse(parseJson(readIfThere(file) ?? '')).data;

const keepRead = (file: string, read: ReadSoFar): void => {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(read));
};

const read = async (at: Ticket, part: number, context: CliContext): Promise<CliResult> => {
  const ticket = await at.desk.ticket(at.host, at.order.issue);
  if (ticket === undefined || ticket.pullRequest) return failed('ticket', noTicket(at.name));
  const parts = partsOf(at, ticket);
  const text = parts[part - 1];
  if (text === undefined) return failed('ticket', noPart(at.name, part, parts));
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

/** The milestone of `host` with that name, if it has one. */
const milestoneNamed = async (desk: TalkDesk, host: string, name: string) =>
  (await desk.milestones(host)).find(({ title }) => title === name);

/** Each repository with a milestone of that name, and the milestone. */
const milestonesNamed = async (config: BreweryConfig, desk: TalkDesk, name: string) => {
  const found = [];
  for (const { host, repo } of repositoriesIn(config)) {
    const milestone = await milestoneNamed(desk, host, name);
    if (milestone !== undefined) found.push({ host, repo, milestone });
  }
  return found;
};

const noMilestone = (name: string): string =>
  `no repository of the Brewery has the milestone ${name}`;

const list = async (
  name: string,
  part: number,
  config: BreweryConfig,
  desk: TalkDesk,
): Promise<CliResult> => {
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
            orderIn({ repo: sameRepo(each.repo, brewery) ? undefined : each.repo }, each.number),
            config,
          ),
        );
      const head = `${ticketName(orderIn({ repo }, number), config)}, waits for ${waits.join(', ') || 'nothing'}:`;
      tickets.push(`${head}\n${data('title', title)}`);
    }
  }
  if (tickets.length === 0) return done(`no open issue is in the milestone ${name}\n`);
  const parts = packed(tickets);
  const entries = parts[part - 1];
  if (entries === undefined) {
    return failed('ticket', noPart(`the list of the milestone ${name}`, part, parts));
  }
  const head = [
    `The open issues of the milestone ${name}${ofParts(part - 1, parts)}. ${dataNotice(tag)}`,
    ...(parts.length > 1 ? ['Each other part: the same command with --part <n>.'] : []),
  ];
  return done(`${[...head, ...entries].join('\n\n')}\n`);
};

/**
 * Why a change of the Barkeeper's to `ticket` asks the engineer although it has the right: what the
 * ticket is now, or with `milestone` what the change would make it. Undefined when nothing does.
 */
const asksBecause = (
  state: State,
  { config, host, order }: Ticket,
  { labels, milestone: had, state: open }: TicketIssue,
  milestone: string | undefined,
): string | undefined => {
  const intake = Object.entries(config.repositories).find(([repo]) => sameRepo(repo, host))?.[1]
    .intake;
  const taken = (in_: string | undefined) =>
    intake !== undefined && passesFilter({ labels, milestone: in_ }, intake);
  if (milestone !== undefined && taken(milestone)) return 'the change would order it';
  if (namesOf(order, config.brewery).some((each) => isOrdered(state, each))) {
    return 'it is ordered';
  }
  if (waitsItsTurn(state, order, labels, config.brewery ?? '')) {
    return 'it waits for another sub-order';
  }
  // The next poll orders only an open issue with no batch of it yet.
  const byRecipe =
    order.repo === undefined &&
    recipeLabels(labels).length > 0 &&
    !state.orders.get(order.issue)?.batchIds.length;
  const byIntake = taken(had) && !brewedIn(state, host).has(order.issue);
  return open === 'open' && (byRecipe || byIntake)
    ? 'its labels order it at the next poll'
    : undefined;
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
  const to = await milestoneNamed(desk, host, input.value);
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
      const idle = (batch: Batch) => waitsForOpenSlot(state, batch, limit);
      const [runs] = namesOf(order, config.brewery).flatMap(
        (each) => runningBatch(state, each, idle) ?? [],
      );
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
      const why = `GitHub did not say the labels of ${name}, so the change may order it (${said})`;
      return failed('ticket', `${forOnce(why)}, and may fail until GitHub answers`);
    }
    if (ticket === undefined || ticket.pullRequest) return failed('ticket', noTicket(name));
    const plan = await planned(input, at, ticket);
    if ('refused' in plan) return failed('ticket', plan.refused);
    const to = input.action === 'milestone' ? input.value : undefined;
    const because = barkeeper ? asksBecause(log.state(), at, ticket, to) : undefined;
    if (because !== undefined) return failed('ticket', forOnce(`${name}: ${because}`));
    const key = issueKey(`ticket.${input.action}`, order, randomUUID());
    const keep = (edits?: RewriteEdit[]) => {
      const made: TicketChange = { change: input.action, order, ...plan.result };
      const result = edits === undefined ? made : { ...made, edits };
      return answered('ticket', kept(asked, command, { key, result }, plan.said));
    };
    if (input.action === 'milestone') {
      await plan.write();
      return keep();
    }
    // After the read of the text, so a change between the two is not taken for this one.
    const before = await desk.changes(host, order.issue);
    const login = await desk.login();
    await plan.write();
    let after: typeof before;
    try {
      after = await desk.changes(host, order.issue);
    } catch (error) {
      const result = keep();
      return result.exitCode === 0
        ? failed(
            'ticket',
            `${name} was sized, but GitHub did not tell of the change, so Foedrum does not take it for approved and may ask about it: ${firstLineOf(messageOf(error))}`,
          )
        : result;
    }
    return keep(editsBetween(before, after, login));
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
  const { host, repo } = place;
  // An alias may name the Brewery itself, whose issue is the same ticket as by its number.
  const order = orderIn({ repo: sameRepo(host, config.brewery ?? '') ? undefined : repo }, issue);
  const name = ticketName(order, config);
  const typed = name.replace(/^#/, '');
  return { config, desk, host, order, name, typed };
};

/** `foedrum ticket <action>`. */
export const runTicket = async (input: TicketCommand, context: CliContext): Promise<CliResult> => {
  const config = context.config();
  const desk = context.talkDesk?.(config);
  if (desk === undefined) return failed('ticket', NO_GITHUB);
  if (input.action === 'list') return list(input.milestone, input.part ?? 1, config, desk);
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
      open.push(...issues.map(({ number }) => ticketName(orderIn({ repo }, number), config)));
    }
    if (open.length > 0) {
      return failed(
        'milestone',
        `${name} has open issues (${open.join(', ')}): it closes once none is open`,
      );
    }
    for (const { host, milestone } of named) await desk.closeMilestone(host, milestone.number);
    const key = issueKey('milestone.close', name, randomUUID());
    const result: MilestoneClose = { close: name, repositories: named.map(({ host }) => host) };
    const said = `closed the milestone ${name}`;
    return answered('milestone', kept(asked, command, { key, result }, said));
  });
};
