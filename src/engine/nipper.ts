// Whether the Barkeeper may have an issue with no batch ordered, by what GitHub says of it: its
// kind, its state, its labels and who wrote the text its brewers read (docs/design/security.md).
// Pure.

import { hasMarkerLine } from './claim-effects.ts';
import { same } from './issue-claims.ts';
import { isFoedrums, MAINTAINERS, type OrderActivity } from './order-changes.ts';
import { recipeLabels } from './recipe-labels.ts';
import { isTalkComment } from './talk-comment.ts';

/** barkeeperRecipe's default: the one recipe of an order the Barkeeper gives. */
export const NIP = 'nip';

/** Why an issue that had a batch gets no order from the Barkeeper. */
export const ONLY_NEW = 'the Barkeeper orders only an issue that never had one';

/** An issue with no batch, as GitHub has it. */
export interface NipIssue extends OrderActivity {
  /** Who opened it; undefined for a deleted account. */
  author: string | undefined;
  state: 'open' | 'closed';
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

/**
 * Why the Barkeeper may not have `name` ordered; undefined when it may. `everyComment`: its brewers
 * read every comment on it, as of a claimed issue, not its maintainers' alone.
 */
export const nipRefusal = (
  name: string,
  {
    author,
    state,
    pullRequest,
    labels,
    body,
    renamed,
    edited,
    moreEdits,
    comments,
    login,
  }: NipIssue,
  {
    users,
    everyComment,
    recipe: nip = NIP,
    once = false,
  }: { users: readonly string[]; everyComment: boolean; recipe?: string; once?: boolean },
): string | undefined => {
  if (pullRequest) return `${name} is a pull request: the Barkeeper orders issues alone`;
  if (state === 'closed') return `${name} is closed: the Barkeeper orders open issues alone`;
  // A brewer can write the text of an issue Foedrum files, which gh's login then opens.
  if (hasMarkerLine(body)) {
    return `${name} has a line that is a Foedrum marker, as an issue Foedrum filed has: the Barkeeper orders only what users wrote`;
  }
  const other = recipeLabels(labels).find((recipe) => !same(recipe, nip));
  if (other !== undefined) {
    return `${name} has the label recipe:${other}: the Barkeeper orders with ${nip} alone`;
  }
  // A discussion posts what a model wrote under gh's login, so ordering what holds it is the
  // engineer's word.
  if (
    !once &&
    comments.some(({ by, body }) => isFoedrums(by, body, login) && isTalkComment(body))
  ) {
    return `${name} holds a comment of a discussion, which is the Barkeeper's: the Barkeeper orders it only through foedrum once, on the engineer's word`;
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
