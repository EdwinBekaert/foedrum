// The key of an escaped case and when a finding is on one of its defects: what the tasting comparison
// scores and what the measuring of a change to text a model reads counts. The set:
// docs/design/evaluation.md.

import type { KeptFinding } from '../schemas/out-doc.ts';
import { z } from '../schemas/zod.ts';

/** One planted defect: its lens, its file, the line ranges it is in, and what it is. */
export interface Defect {
  id: string;
  lens: string;
  file: string;
  lines: readonly (readonly [number, number])[];
  what: string;
  /** The severity a finding must have at least to count. */
  severity?: KeptFinding['severity'];
}
export interface Key {
  defects: readonly Defect[];
  /** The lines that must get no finding. */
  noFinding?: readonly { file: string; lines: readonly (readonly [number, number])[] }[];
}

const Line = z.int().positive();
const KeyFile = z.strictObject({
  defects: z
    .array(
      z.strictObject({
        id: z.string().min(1),
        lens: z.string().min(1),
        file: z.string().min(1),
        lines: z
          .array(
            z
              .tuple([Line, Line])
              .refine(([from, to]) => from <= to, 'A range must not end before it starts'),
          )
          .min(1),
        what: z.string().min(1),
      }),
    )
    .min(1),
});

/** The key of `key.json`'s text; throws when it is not one. */
export const readKey = (text: string): Key => KeyFile.parse(JSON.parse(text));

/** Whether a Taster's `file` names `file`: as it is, with `./` or backslashes, or as a longer path. */
const sameFile = (given: string, file: string): boolean => {
  const path = given.replaceAll('\\', '/').replace(/^(\.\/)+/, '');
  return path === file || path.endsWith(`/${file}`);
};

/** Where a finding is: the only part of it that says which defect it is on. */
type Placed = Pick<KeptFinding, 'file' | 'line'>;

export const onDefect = ({ file, line }: Placed, defect: Defect): boolean =>
  file !== undefined &&
  line !== undefined &&
  sameFile(file, defect.file) &&
  defect.lines.some(([from, to]) => from <= line && line <= to);

/** The records of run `run`, by case: a failed run's retry is its second record, which is the run. */
export const ofRun = <T extends { setup: string; run: number }>(
  records: readonly T[],
  run: number,
): Map<string, T> =>
  new Map(records.filter((record) => record.run === run).map((record) => [record.setup, record]));

/** The ids of the defects of `key` that a finding of `attempts` is on, whatever lens it names. */
export const foundIn = (attempts: readonly { findings: readonly Placed[] }[], key: Key): string[] =>
  key.defects
    .filter((defect) =>
      attempts.some(({ findings }) => findings.some((finding) => onDefect(finding, defect))),
    )
    .map(({ id }) => id);
