// Whether the Barkeeper may have an issue with no batch ordered, by what GitHub says of it: its
// kind, its labels and who wrote the text its brewers read (docs/design/security.md). Pure.

import { same } from './issue-claims.ts';
import { isFoedrums, MAINTAINERS, type OrderActivity } from './order-changes.ts';
import { recipeLabels } from './recipe-labels.ts';

/** The one recipe of an order the Barkeeper gives. */
export const NIP = 'nip';

/** Why an issue that had a batch gets no order from the Barkeeper. */
export const ONLY_NEW = 'the Barkeeper orders only an issue that never had one';

/** An issue with no batch, as GitHub has it. */
export interface NipIssue extends OrderActivity {
  /** Who opened it; undefined for a deleted account. */
  author: string | undefined;
  pullRequest: boolean;
  labels: readonly string[];
  body: string;
  /** Its comments, an edited one with who made each edit, undefined for one not known. */
  comments: readonly (OrderActivity['comments'][number] & {
    editors?: readonly (string | undefined)[];
  })[];
  /** The login gh uses, which Foedrum comments as. */
  login: string;
}

// The marker that ends the Brewery issue Foedrum opens as the order of a claimed batch.
const ORDER_OF = /<!-- foedrum:\["([^"]+)","order\.issue"\] -->\s*$/;

/**
 * Why the Barkeeper may not have `name` ordered; undefined when it may. `everyComment`: its brewers
 * read every comment on it, as of a claimed issue, not its maintainers' alone. `archived`: the
 * batch ids the archive holds.
 */
export const nipRefusal = (
  name: string,
  { author, pullRequest, labels, body, renamed, edited, moreEdits, comments, login }: NipIssue,
  {
    users,
    everyComment,
    archived,
  }: { users: readonly string[]; everyComment: boolean; archived: ReadonlySet<string> },
): string | undefined => {
  if (pullRequest) return `${name} is a pull request: the Barkeeper orders issues alone`;
  // Its batches are under the claimed issue's ids, so the number finds none of them.
  if (archived.has(ORDER_OF.exec(body)?.[1] ?? '')) {
    return `${name} is the order of a batch that rack archived: ${ONLY_NEW}`;
  }
  const other = recipeLabels(labels).find((recipe) => !same(recipe, NIP));
  if (other !== undefined) {
    return `${name} has the label of the recipe ${other}: the Barkeeper orders with ${NIP} alone`;
  }
  const read = comments.filter(
    ({ by, body, association }) =>
      !isFoedrums(by, body, login) && (everyComment || MAINTAINERS.has(association)),
  );
  const wrote = [
    { did: 'opened', by: author },
    ...renamed.map(({ by }) => ({ did: 'retitled', by })),
    ...edited.map(({ by }) => ({ did: 'edited', by })),
    ...read.map(({ by }) => ({ did: 'commented on', by })),
    ...read.flatMap(({ editors = [] }) =>
      editors.map((by) => ({ did: 'changed in a comment', by })),
    ),
  ];
  const stranger = wrote.find(({ by }) => by === undefined || !users.some((u) => same(u, by)));
  if (stranger !== undefined) {
    const { did, by } = stranger;
    const who =
      by === undefined
        ? 'a deleted account, or one GitHub does not name'
        : `${by}, who is not in users`;
    return `${name} was ${did} by ${who}: the Barkeeper orders only what users wrote`;
  }
  return moreEdits
    ? `the body of ${name} has more edits than one read of GitHub lists, so not every editor is known`
    : undefined;
};
