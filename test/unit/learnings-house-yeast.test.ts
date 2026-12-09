// The house-yeast selection in the `learnings` input (ADR 1189): each finished attempt that recorded
// the rules it was given and those a budget cut writes them on a line of its own, over every batch the
// store holds, so a cropper can tell a rule no attempt was given from one every reviewer cut. Recorded
// events folded, no process, no model.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { fold } from '../../src/engine/fold.ts';
import { learningsInput } from '../../src/engine/learnings.ts';
import type { Event, Receipt } from '../../src/schemas/events.ts';
import type { HouseYeastSelection } from '../../src/schemas/house-yeast.ts';
import { eventBuilders, recipeChosenBy } from '../helpers/events.ts';

const at = '2026-10-15T12:00:00.000Z';

const textOf = (events: readonly Event[]): string => learningsInput(fold([...events]), []).text;

/** The lines of `text` that state a house-yeast selection. */
const selectionLines = (text: string): string[] =>
  text.split('\n').filter((line) => line.includes('house-yeast'));

const ordered = (batchId: string, issue: number): Event[] => [
  eventBuilders['batch.ordered']({ batchId, order: { issue }, routeBy: at }),
  recipeChosenBy.label({ batchId, recipe: 'pint', reason: 'label' }),
];

/** Attempt `n` of `stepId` in `batchId`, scheduled, started and finished with `more`. */
const attempt = (
  batchId: string,
  stepId: string,
  n: number,
  more: { houseYeast?: HouseYeastSelection; receipt?: Receipt } = {},
): Event[] => {
  const ref = { batchId, stepId, attempt: n };
  return [
    eventBuilders['step.scheduled']({ ...ref, deadlineAt: at }),
    eventBuilders['step.started']({ ...ref, at }),
    eventBuilders['step.finished']({ ...ref, at, ...more }),
  ];
};

describe('learningsInput: the house-yeast selection of each attempt (ADR 1189)', () => {
  it('writes the rules an attempt was given and those a budget cut, on a line with its place', () => {
    const text = textOf([
      ...ordered('1-1', 1),
      ...attempt('1-1', 'lens', 1, {
        houseYeast: { selected: ['poll-needs-a-deadline', 'name-the-stub'], cut: ['old-rule'] },
      }),
    ]);
    assert.deepEqual(selectionLines(text), [
      '1-1 lens#1 house-yeast: selected poll-needs-a-deadline, name-the-stub; cut old-rule',
    ]);
  });

  it('writes none for the rules an attempt was given when it was given no rule, and none for its cut', () => {
    const text = textOf([
      ...ordered('1-1', 1),
      ...attempt('1-1', 'lens', 1, { houseYeast: { selected: [], cut: [] } }),
    ]);
    assert.deepEqual(selectionLines(text), ['1-1 lens#1 house-yeast: selected none; cut none']);
  });

  it('writes none for the cut of an attempt that cut no rule, as a writer that gets every rule does', () => {
    const text = textOf([
      ...ordered('1-1', 1),
      ...attempt('1-1', 'brew', 1, { houseYeast: { selected: ['name-the-stub'], cut: [] } }),
    ]);
    assert.deepEqual(selectionLines(text), [
      '1-1 brew#1 house-yeast: selected name-the-stub; cut none',
    ]);
  });

  it('writes the rules a reviewer was given none of and every rule it cut, each on its own side', () => {
    const text = textOf([
      ...ordered('1-1', 1),
      ...attempt('1-1', 'lens', 1, {
        houseYeast: { selected: [], cut: ['name-the-stub', 'poll-needs-a-deadline'] },
      }),
    ]);
    assert.deepEqual(selectionLines(text), [
      '1-1 lens#1 house-yeast: selected none; cut name-the-stub, poll-needs-a-deadline',
    ]);
  });

  it('writes a line for each attempt of a step, in the order of their numbers', () => {
    // Recorded second attempt first: the lines follow the attempt numbers, not the events.
    const text = textOf([
      ...ordered('1-1', 1),
      ...attempt('1-1', 'lens', 2, { houseYeast: { selected: ['second'], cut: [] } }),
      ...attempt('1-1', 'lens', 1, { houseYeast: { selected: ['first'], cut: [] } }),
    ]);
    assert.deepEqual(selectionLines(text), [
      '1-1 lens#1 house-yeast: selected first; cut none',
      '1-1 lens#2 house-yeast: selected second; cut none',
    ]);
  });

  it('writes the line of every attempt, though a later attempt of its step was given the same rules', () => {
    // A rule counts as given in each attempt that got it: a resumed session is no duplicate here.
    const same = { selected: ['name-the-stub'], cut: [] };
    const text = textOf([
      ...ordered('1-1', 1),
      ...attempt('1-1', 'lens', 1, { houseYeast: same }),
      ...attempt('1-1', 'lens', 2, { houseYeast: same }),
    ]);
    assert.deepEqual(selectionLines(text), [
      '1-1 lens#1 house-yeast: selected name-the-stub; cut none',
      '1-1 lens#2 house-yeast: selected name-the-stub; cut none',
    ]);
  });

  it('writes the lines of every batch the store holds, each with its own batch', () => {
    const text = textOf([
      ...ordered('1-1', 1),
      ...ordered('2-1', 2),
      ...attempt('2-1', 'lens', 1, { houseYeast: { selected: ['b-rule'], cut: [] } }),
      ...attempt('1-1', 'lens', 1, { houseYeast: { selected: ['a-rule'], cut: ['c-rule'] } }),
    ]);
    assert.deepEqual(selectionLines(text), [
      '1-1 lens#1 house-yeast: selected a-rule; cut c-rule',
      '2-1 lens#1 house-yeast: selected b-rule; cut none',
    ]);
  });

  it('writes the lines of the steps of a batch apart, each with its own step', () => {
    const text = textOf([
      ...ordered('1-1', 1),
      ...attempt('1-1', 'brew', 1, { houseYeast: { selected: ['writer-rule'], cut: [] } }),
      ...attempt('1-1', 'taste', 1, { houseYeast: { selected: ['lens-rule'], cut: ['cut-rule'] } }),
    ]);
    assert.deepEqual(selectionLines(text), [
      '1-1 brew#1 house-yeast: selected writer-rule; cut none',
      '1-1 taste#1 house-yeast: selected lens-rule; cut cut-rule',
    ]);
  });

  it('writes no selection line for an attempt that recorded none, and still shows its receipt (regression test)', () => {
    const receipt: Receipt = {
      complete: true,
      durationMs: 4_000,
      turns: 7,
      edits: 1,
      toolErrors: 0,
      denied: [],
    };
    const text = textOf([...ordered('1-1', 1), ...attempt('1-1', 'tidy', 1, { receipt })]);
    assert.deepEqual(selectionLines(text), []);
    assert.ok(
      text.split('\n').some((line) => line.includes('tidy#1') && line.includes('7 turns')),
      text,
    );
  });
});
