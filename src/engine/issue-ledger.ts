// What the ledger keeps of the commands on issues, under a batch id of its own. Pure.

import { createHash } from 'node:crypto';
import { OrderRef } from '../schemas/events.ts';
import { type BatchEffectKey, ISSUE_LEDGER } from '../schemas/store.ts';
import { z } from '../schemas/zod.ts';
import { orderKey, type State } from './fold.ts';

/** An issue a command opened, with the issues grouped into it: none for a filed one. */
export const OpenedTicket = z.strictObject({
  ticket: OrderRef,
  originals: z.array(z.int().positive()),
});

/** What a label or a close keeps: the issue. */
export const OnIssue = z.strictObject({ order: OrderRef });

/** The key of a `kind` command on what `of` names, so the same command finds what it did. */
export const issueKey = (kind: string, ...of: readonly unknown[]): BatchEffectKey => ({
  batchId: ISSUE_LEDGER,
  effect: `${kind}.${createHash('sha256').update(JSON.stringify(of)).digest('hex')}`,
});

const OF_ISSUES = `["${ISSUE_LEDGER}",`;

/** The issues the commands opened, by `orderKey`, each with the issues grouped into it. */
export const openedTickets = (state: State): ReadonlyMap<string, readonly number[]> =>
  new Map(
    [...state.effects].flatMap(([key, result]) => {
      if (!key.startsWith(OF_ISSUES)) return [];
      const opened = OpenedTicket.safeParse(result);
      return opened.success ? [[orderKey(opened.data.ticket), opened.data.originals] as const] : [];
    }),
  );
