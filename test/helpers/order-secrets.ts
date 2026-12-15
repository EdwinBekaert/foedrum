// What the tests of the secret scan of a claimed issue share: text that looks like a secret, built at
// run time so that no literal of this file is one, the parts of an issue, and the events of the scan,
// which no builder of test/helpers/events.ts builds.

import type { OrderEdit, OrderPartText, OrderSanitizer } from '../../src/engine/order-secrets.ts';
import type { CheckedPart, Event, OrderPart, OrderSecret } from '../../src/schemas/events.ts';

/** A sanitizer that finds nothing aimed at an AI agent in any part. */
export const unchangedSanitizer: OrderSanitizer = async (parts) =>
  parts.map(({ part }) => ({ part, unchanged: true }));

/** An edit for a test that expects none: it fails the test that asks for one. */
export const noEdit: OrderEdit = async (_batch, part) => {
  throw new Error(`no edit of ${JSON.stringify(part)} was expected`);
};

/** A GitHub token, the kind `findSecrets` calls 'GitHub token'. */
export const githubToken = (): string => ['ghp', 'A1b2C3d4E5f6G7h8I9j0K1l2M3n4'].join('_');

/** An AWS access key id, the kind `findSecrets` calls 'AWS access key id'. */
export const awsKeyId = (): string => ['AKIA', 'IOSFODNN7EXAMPLE'].join('');

/** The header of a private key, the kind `findSecrets` calls 'private key'. */
export const privateKeyHeader = (): string => ['-----', 'BEGIN RSA PRIVATE KEY', '-----'].join('');

/** A commit id of the target repository's clone, and one it does not hold. */
export const cloneCommit = 'c'.repeat(40);
export const strayHex = 'd'.repeat(40);

/** A minute of 10 November 2026, as GitHub writes a time. */
export const minute = (n: number): string => `2026-11-10T10:${String(n).padStart(2, '0')}:00Z`;

export const issuePart: OrderPart = { what: 'issue' };
export const commentPart = (comment: number): OrderPart => ({ what: 'comment', comment });

/** The issue's part, opened by alice, last changed at `at`. */
export const issueText = (text: string, at = minute(1)): OrderPartText => ({
  part: issuePart,
  by: 'alice',
  at,
  text,
});

/** A comment's part by `by` (nobody with `null`: a default applies to `undefined`), last changed at `at`. */
export const commentText = (
  comment: number,
  text: string,
  at = minute(2),
  by: string | null = 'mallory',
): OrderPartText => ({
  part: commentPart(comment),
  ...(by === null ? {} : { by }),
  at,
  text,
});

/** What the scan records of a part that passed. */
export const checkedAt = (part: OrderPart, at: string): CheckedPart => ({ part, at });

/** A finding of the scan, in the shape the Stuck reason keeps it (`by` is `null` for a deleted account). */
export const finding = (
  part: OrderPart,
  line: number,
  kind: string,
  at = minute(1),
  by: string | null = 'alice',
): OrderSecret => ({ part, ...(by === null ? {} : { by }), at, line, kind });

/** The key of a part, to put lists of parts in one order. */
export const partKey = ({ part }: { part: OrderPart }): string =>
  part.what === 'issue' ? 'issue' : `comment ${part.comment}`;

/** The gate's pass, as the event the engine records. */
export const checkedEvent = (
  batchId: string,
  parts: CheckedPart[],
): Extract<Event, { type: 'order.checked' }> => ({
  type: 'order.checked',
  batchId,
  parts,
});

/** A person's keep, as the event the engine records. */
export const keptEvent = (
  batchId: string,
  parts: CheckedPart[],
): Extract<Event, { type: 'order.kept' }> => ({
  type: 'order.kept',
  batchId,
  parts,
  by: 'ada',
  via: 'terminal',
});
