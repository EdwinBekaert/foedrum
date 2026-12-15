// Foedrum's edit of a part of a claimed issue the sanitizer changed (ADR 1729): the issue's title
// and body, or one comment, written back as the sanitizer cleaned it, through the login of `gh`.

import type { OrderEdit } from '../engine/order-secrets.ts';
import { GitHubComment, GitHubIssue } from '../schemas/github.ts';
import { z } from '../schemas/zod.ts';
import { checked, refused, repoPath } from './answers.ts';
import type { GitHubClient } from './client.ts';

const updated = { updated_at: z.iso.datetime({ offset: true }) };
const EditedIssue = GitHubIssue.extend(updated);
const EditedComment = GitHubComment.extend(updated);

/** What GitHub answers when the login may not make the edit, or does not take its text: the engineer's to fix. */
const REFUSALS: ReadonlySet<number> = new Set([403, 404, 410, 422]);

/**
 * The edit of `part` of a batch's claimed issue on GitHub: a refusal of GitHub (the login may not
 * edit it) is an answer, any other failure rejects. The time it answers is GitHub's for the part
 * now, which the part's own last change is counted from.
 */
export const githubOrderEdit =
  (client: Pick<GitHubClient, 'rest'>): OrderEdit =>
  async (batch, part, text, signal) => {
    const { repo, issue } = batch;
    if (repo === undefined) throw new Error(`batch ${batch.id} has no target repository to edit`);
    const where = `/repos/${repoPath(repo)}/issues`;
    if (part.what === 'comment') {
      const what = `editing the comment ${part.comment} of ${repo}`;
      const answer = await client.rest(
        'PATCH',
        `${where}/comments/${part.comment}`,
        { body: text },
        signal,
      );
      if (REFUSALS.has(answer.status)) {
        return { kind: 'refused', refusal: refused(answer.status, answer.body, what).message };
      }
      if (answer.status !== 200) throw refused(answer.status, answer.body, what);
      return { kind: 'edited', at: checked(EditedComment, answer.body, what).updated_at };
    }
    // The part is the title, a line break and the body: the title has no line break.
    const lineBreak = text.indexOf('\n');
    const request =
      lineBreak < 0
        ? { title: text, body: '' }
        : { title: text.slice(0, lineBreak), body: text.slice(lineBreak + 1) };
    const what = `editing the issue ${repo}#${issue}`;
    const answer = await client.rest('PATCH', `${where}/${issue}`, request, signal);
    if (REFUSALS.has(answer.status)) {
      return { kind: 'refused', refusal: refused(answer.status, answer.body, what).message };
    }
    if (answer.status !== 200) throw refused(answer.status, answer.body, what);
    return { kind: 'edited', at: checked(EditedIssue, answer.body, what).updated_at };
  };
