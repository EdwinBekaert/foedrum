// What a learning list's proposal keeps in the store beside its numbered line (ADR 0908e): its id and
// the attempts it cites, so a later list can tell a lesson a person left out by id or by source.

import { PathSafeId } from './ids.ts';
import { z } from './zod.ts';

/** What an attempt of a proposal came from: the step and attempt of a batch. */
export const ProposalSource = z.strictObject({
  batch: PathSafeId,
  step: PathSafeId,
  attempt: z.int().positive(),
});

/** The most sources one proposal cites: a model writes them, the store keeps them and every later list compares them. */
export const MOST_SOURCES = 50;

/** A proposal as the store keeps it. */
export const Lesson = z.strictObject({
  id: PathSafeId,
  sources: z.array(ProposalSource).min(1).max(MOST_SOURCES),
});
export type Lesson = z.infer<typeof Lesson>;
