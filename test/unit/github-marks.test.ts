// The marks of a claimed issue on GitHub: assignee, label and the Brewery's
// own comments, from synthetic answers in the shape GitHub's REST API gives
// (test/fixtures/github/), through a fake `fetch`; no network.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import type { IssueMarks, MarkedComment } from '../../src/engine/claim-effects.ts';
import { createGitHubClient } from '../../src/github/client.ts';
import { githubIssueMarks } from '../../src/github/marks.ts';
import { createGitHubReads } from '../../src/github/reads.ts';
import { type Answer, fakeFetch } from '../helpers/fake-fetch.ts';
import { ghOver } from '../helpers/fake-gh.ts';

// Only what a poster builds is postable; these tests read the GitHub layer alone.
const marked = (text: string) => text as MarkedComment;

const fixture = (name: string): unknown =>
  JSON.parse(readFileSync(new URL(`../fixtures/github/${name}.json`, import.meta.url), 'utf8'));

const api = 'https://api.github.com';
const repo = 'acme/web';
/**
 * How many of the longest bodies GitHub keeps (65,536 characters, 6 bytes each as `\u` escapes)
 * fit in the client's 4 MiB answer limit.
 */
const longestFit = Math.floor((4 * 1024 * 1024) / (65_536 * 6 + 4096));
const perPage = (url: string | undefined): number =>
  Number(new URL(url ?? 'https://x').searchParams.get('per_page'));
const marker = '<!-- foedrum:["web-7","claim.comment"] -->';

const marksWith = (answers: Answer[], login = 'alice') => {
  const fake = fakeFetch(answers);
  const client = createGitHubClient({ exec: ghOver(fake.fetch).exec });
  const marks = githubIssueMarks({ client, reads: createGitHubReads(client), login });
  return { marks, requests: fake.requests };
};

const asked = (requests: { method: string; url: string; body: unknown }[]) =>
  requests.map(({ method, url, body }) => ({ method, url, body }));

describe('githubIssueMarks', () => {
  it('reads the assignees and the labels of the issue', async () => {
    const { marks, requests } = marksWith([
      { status: 200, body: fixture('issue') },
      { status: 200, body: fixture('issue') },
    ]);
    assert.deepStrictEqual(await marks.assignees(repo, 7), ['Alice', 'carol']);
    assert.deepStrictEqual(await marks.labels(repo, 7), ['foedrum', 'foedrum:claimed']);
    assert.equal(requests[0]?.url, `${api}/repos/acme/web/issues/7`);
  });

  it('reads assignees given as null as none, and labels given as plain names', async () => {
    const issue = { ...(fixture('issue') as object), assignees: null, labels: ['foedrum'] };
    const { marks } = marksWith([
      { status: 200, body: issue },
      { status: 200, body: issue },
    ]);
    assert.deepStrictEqual(await marks.assignees(repo, 7), []);
    assert.deepStrictEqual(await marks.labels(repo, 7), ['foedrum']);
  });

  it('reads the issue again with its ETag', async () => {
    const { marks, requests } = marksWith([
      { status: 200, body: fixture('issue'), headers: { etag: '"seven"' } },
      { status: 304 },
    ]);
    await marks.assignees(repo, 7);
    assert.deepStrictEqual(await marks.labels(repo, 7), ['foedrum', 'foedrum:claimed']);
    assert.equal(requests[1]?.headers['if-none-match'], '"seven"');
  });

  it('assigns the issue, and fails when GitHub left the assignee out', async () => {
    const { marks, requests } = marksWith([{ status: 201, body: fixture('issue') }], 'Alice');
    await marks.assign(repo, 7, 'alice');
    assert.deepStrictEqual(asked(requests), [
      {
        method: 'POST',
        url: `${api}/repos/acme/web/issues/7/assignees`,
        body: { assignees: ['alice'] },
      },
    ]);
    // GitHub drops an assignee without access to the repository, and answers 201 all the same.
    const dropped = marksWith([{ status: 201, body: fixture('issue') }]);
    await assert.rejects(dropped.marks.assign(repo, 7, 'dave'), /did not assign dave/);
  });

  it('adds a label', async () => {
    const { marks, requests } = marksWith([{ status: 200, body: [{ name: 'foedrum:claimed' }] }]);
    await marks.addLabel(repo, 7, 'foedrum:claimed');
    assert.deepStrictEqual(asked(requests), [
      {
        method: 'POST',
        url: `${api}/repos/acme/web/issues/7/labels`,
        body: { labels: ['foedrum:claimed'] },
      },
    ]);
  });

  it('makes a label in the repository, and counts one that is there already as made (#406)', async () => {
    const exists = {
      message: 'Validation Failed',
      errors: [{ resource: 'Label', code: 'already_exists', field: 'name' }],
    };
    const { marks, requests } = marksWith([
      { status: 201, body: { name: 'foedrum:brewing' } },
      { status: 422, body: exists },
    ]);
    await marks.createLabel(repo, 'foedrum:brewing');
    await marks.createLabel(repo, 'foedrum:brewing');
    assert.deepStrictEqual(asked(requests), [
      {
        method: 'POST',
        url: `${api}/repos/acme/web/labels`,
        body: { name: 'foedrum:brewing', color: 'ededed' },
      },
      {
        method: 'POST',
        url: `${api}/repos/acme/web/labels`,
        body: { name: 'foedrum:brewing', color: 'ededed' },
      },
    ]);
  });

  it('fails to make a label GitHub refuses for another reason (#406)', async () => {
    const invalid = {
      message: 'Validation Failed',
      errors: [{ resource: 'Label', code: 'invalid', field: 'name' }],
    };
    const { marks } = marksWith([{ status: 422, body: invalid }]);
    await assert.rejects(marks.createLabel(repo, 'foedrum:brewing'), /422 .*Validation Failed/);
  });

  it('removes a label by its encoded name, and counts one that is not there as removed', async () => {
    const { marks, requests } = marksWith([
      { status: 200, body: [] },
      { status: 404, body: { message: 'Label does not exist' } },
    ]);
    await marks.removeLabel(repo, 7, 'foedrum:claimed');
    await marks.removeLabel(repo, 7, 'foedrum:claimed');
    assert.deepStrictEqual(
      requests.map(({ method, url }) => [method, url]),
      [
        ['DELETE', `${api}/repos/acme/web/issues/7/labels/foedrum%3Aclaimed`],
        ['DELETE', `${api}/repos/acme/web/issues/7/labels/foedrum%3Aclaimed`],
      ],
    );
  });

  it('fails to remove a label from an issue that is not there', async () => {
    const { marks } = marksWith([{ status: 404, body: { message: 'Not Found' } }]);
    await assert.rejects(marks.removeLabel(repo, 7, 'foedrum:claimed'), /404 .*Not Found/);
  });

  it('finds only a comment of its own login that carries the marker', async () => {
    const { marks, requests } = marksWith([{ status: 200, body: fixture('comments') }]);
    // mallory's comment 501 carries the marker too, and comes first.
    assert.equal(await marks.findComment(repo, 7, marker), 502);
    assert.equal(requests[0]?.url, `${api}/repos/acme/web/issues/7/comments?per_page=10`);
    const other = marksWith([{ status: 200, body: fixture('comments') }], 'bob');
    assert.equal(await other.marks.findComment(repo, 7, marker), undefined);
  });

  it('asks for pages small enough that a page of the longest comments stays under the answer limit', async () => {
    const { marks, requests } = marksWith([{ status: 200, body: [] }]);
    await marks.findComment(repo, 7, marker);
    // Anyone may comment on a public repository: long comments must not stop the claim's
    // effects.
    assert.ok(perPage(requests[0]?.url) >= 1);
    assert.ok(perPage(requests[0]?.url) <= longestFit, `per_page ${perPage(requests[0]?.url)}`);
  });

  it('skips its own comments that carry another marker or none', async () => {
    const own = (id: number, body: string) => ({ id, user: { login: 'alice' }, body });
    const release = '<!-- foedrum:["web-7","release.comment"] -->';
    const comments = [own(500, 'No marker at all.'), own(501, `Claimed.\n\n${marker}`)];
    const { marks } = marksWith([
      { status: 200, body: comments },
      { status: 200, body: comments },
    ]);
    // The release comment is not posted yet: the claim comment must not stand in for it.
    assert.equal(await marks.findComment(repo, 7, release), undefined);
    assert.equal(await marks.findComment(repo, 7, marker), 501);
  });

  it('finds the comment on a later page', async () => {
    const comments = fixture('comments') as unknown[];
    const { marks } = marksWith([
      {
        status: 200,
        body: comments.slice(0, 1),
        headers: { link: `<${api}/repositories/42/issues/7/comments?page=2>; rel="next"` },
      },
      { status: 200, body: comments.slice(1) },
    ]);
    assert.equal(await marks.findComment(repo, 7, marker), 502);
  });

  it('comments, and answers the new comment id', async () => {
    const { marks, requests } = marksWith([{ status: 201, body: { id: 504, body: 'Hello' } }]);
    assert.equal(await marks.comment(repo, 7, marked('Hello')), 504);
    assert.deepStrictEqual(asked(requests), [
      { method: 'POST', url: `${api}/repos/acme/web/issues/7/comments`, body: { body: 'Hello' } },
    ]);
  });

  it('fails on an answer it did not expect, naming the issue and never the token', async () => {
    const refusals: [string, (marks: IssueMarks) => Promise<unknown>][] = [
      ['assignees', (marks) => marks.assignees(repo, 7)],
      ['assign', (marks) => marks.assign(repo, 7, 'alice')],
      ['labels', (marks) => marks.labels(repo, 7)],
      ['addLabel', (marks) => marks.addLabel(repo, 7, 'foedrum:claimed')],
      ['removeLabel', (marks) => marks.removeLabel(repo, 7, 'foedrum:claimed')],
      ['findComment', (marks) => marks.findComment(repo, 7, marker)],
      ['comment', (marks) => marks.comment(repo, 7, marked('Hello'))],
      ['title', (marks) => marks.title(repo, 7)],
      ['setIssueState', (marks) => marks.setIssueState(repo, 7, 'closed')],
    ];
    for (const [name, call] of refusals) {
      const { marks } = marksWith([{ status: 410, body: { message: 'Issues are disabled' } }]);
      await assert.rejects(call(marks), (error: Error) => {
        assert.match(error.message, /410 .*acme\/web#7.*Issues are disabled/, name);
        assert.doesNotMatch(error.message, /ghp_test/);
        return true;
      });
    }
  });

  describe('the Brewery issue that is the order of a claimed issue (ADR 0144)', () => {
    const brewery = 'acme/brewery';
    const order = '<!-- foedrum:["web-7","order.issue"] -->';
    const made = (number: number, login: string, body: string, fields: object = {}) => ({
      number,
      state: 'open',
      user: { login },
      labels: [],
      title: `Issue ${number}`,
      body,
      ...fields,
    });

    it('reads the title and the state of an issue', async () => {
      const { marks } = marksWith([
        { status: 200, body: fixture('issue') },
        { status: 200, body: { ...(fixture('issue') as object), state: 'closed' } },
      ]);
      assert.equal(await marks.title(repo, 7), 'Add a dark theme');
      assert.equal(await marks.issueState(repo, 7), 'closed');
      const open = marksWith([{ status: 200, body: fixture('issue') }]);
      assert.equal(await open.marks.issueState(repo, 7), 'open');
    });

    it('answers gone only for an issue a person deleted, and fails when issues are off or out of reach', async () => {
      for (const message of ['This issue was deleted', 'This issue was Deleted']) {
        const deleted = marksWith([{ status: 410, body: { message } }]);
        assert.equal(await deleted.marks.issueState(brewery, 200), 'gone', message);
      }
      const refusals = [
        { status: 410, body: { message: 'Issues are disabled for this repo' } },
        { status: 410, body: { message: 'This issue was undeleted' } },
        { status: 404, body: { message: 'This issue was deleted' } },
        { status: 404, body: { message: 'Not Found' } },
        { status: 403, body: { message: 'Resource not accessible' } },
      ];
      for (const refusal of refusals) {
        const { marks } = marksWith([refusal]);
        await assert.rejects(
          marks.issueState(brewery, 200),
          new RegExp(`${refusal.status} .*acme/brewery#200`),
          String(refusal.status),
        );
      }
    });

    it('fails on an issue without a title', async () => {
      const { title: _, ...untitled } = fixture('issue') as { title: string };
      const { marks } = marksWith([{ status: 200, body: untitled }]);
      await assert.rejects(marks.title(repo, 7), /acme\/web#7/);
    });

    it('opens an issue with the title and the body, and answers its number', async () => {
      const { marks, requests } = marksWith([
        { status: 201, body: made(200, 'alice', `Body\n\n${order}`) },
      ]);
      assert.equal(await marks.openIssue(brewery, 'Add a dark theme', 'Body', []), 200);
      assert.deepStrictEqual(asked(requests), [
        {
          method: 'POST',
          url: `${api}/repos/acme/brewery/issues`,
          body: { title: 'Add a dark theme', body: 'Body' },
        },
      ]);
    });

    it('opens an issue with its labels in the same request', async () => {
      const { marks, requests } = marksWith([
        { status: 201, body: made(200, 'alice', `Body\n\n${order}`) },
      ]);
      assert.equal(await marks.openIssue(brewery, 'Add a dark theme', 'Body', ['recipe:nip']), 200);
      assert.equal(requests.length, 1);
      assert.deepStrictEqual(requests[0]?.body, {
        title: 'Add a dark theme',
        body: 'Body',
        labels: ['recipe:nip'],
      });
    });

    it('closes and reopens an issue', async () => {
      const { marks, requests } = marksWith([
        { status: 200, body: made(200, 'alice', '', { state: 'closed' }) },
        { status: 200, body: made(200, 'alice', '') },
      ]);
      await marks.setIssueState(brewery, 200, 'closed');
      await marks.setIssueState(brewery, 200, 'open');
      assert.deepStrictEqual(asked(requests), [
        { method: 'PATCH', url: `${api}/repos/acme/brewery/issues/200`, body: { state: 'closed' } },
        { method: 'PATCH', url: `${api}/repos/acme/brewery/issues/200`, body: { state: 'open' } },
      ]);
    });

    it('finds only an issue its own login opened with the marker, never a pull request', async () => {
      const listed = [
        made(196, 'alice', 'No marker at all.'),
        made(197, 'alice', order, { pull_request: {} }),
        made(198, 'mallory', order),
        made(199, 'alice', '<!-- foedrum:["web-8","order.issue"] -->'),
        made(200, 'Alice', `The order of acme/web#7.\n\n${order}`),
      ];
      const { marks, requests } = marksWith([{ status: 200, body: listed }]);
      assert.equal(await marks.findIssue(brewery, order), 200);
      const url = new URL(requests[0]?.url ?? '');
      assert.equal(url.pathname, '/repos/acme/brewery/issues');
      assert.equal(url.searchParams.get('state'), 'all');
      assert.equal(url.searchParams.get('creator'), 'alice');
      assert.ok(perPage(requests[0]?.url) <= longestFit);
      const none = marksWith([{ status: 200, body: listed.slice(0, 4) }]);
      assert.equal(await none.marks.findIssue(brewery, order), undefined);
    });

    it('the search for an opened issue lists only items updated since the batch was ordered', async () => {
      const { marks, requests } = marksWith([{ status: 200, body: [made(200, 'alice', order)] }]);
      const orderedAt = '2026-12-22T09:00:00.000Z';
      assert.equal(await marks.findIssue(brewery, order, undefined, orderedAt), 200);
      const { searchParams } = new URL(requests[0]?.url ?? '');
      // An hour before the order, for a clock that runs apart from GitHub's.
      assert.equal(searchParams.get('since'), '2026-12-22T08:00:00Z');
      assert.equal(searchParams.get('state'), 'all');
      assert.equal(searchParams.get('creator'), 'alice');
    });

    it('the search for an issue of a batch with no recorded order time lists every item', async () => {
      const { marks, requests } = marksWith([{ status: 200, body: [made(200, 'alice', order)] }]);
      assert.equal(await marks.findIssue(brewery, order, undefined, undefined), 200);
      assert.equal(new URL(requests[0]?.url ?? '').searchParams.has('since'), false);
    });

    it("fails a refused write of an issue's body, naming the issue", async () => {
      const fake = fakeFetch([{ status: 410, body: { message: 'Issues are disabled' } }]);
      const client = createGitHubClient({ exec: ghOver(fake.fetch).exec });
      const marks = githubIssueMarks({ client, reads: createGitHubReads(client), login: 'alice' });
      await assert.rejects(
        marks.setIssueBody(brewery, 200, 'Body'),
        /410 .*acme\/brewery#200.*Issues are disabled/,
      );
    });

    it('fails on an answer it did not expect, naming the repository', async () => {
      for (const call of [
        (marks: IssueMarks) => marks.findIssue(brewery, order),
        (marks: IssueMarks) => marks.openIssue(brewery, 'Title', 'Body', []),
      ]) {
        const { marks } = marksWith([{ status: 410, body: { message: 'Issues are disabled' } }]);
        await assert.rejects(call(marks), /410 .*acme\/brewery.*Issues are disabled/);
      }
    });
  });

  it('fails on a comment id or an issue it cannot read', async () => {
    const noId = marksWith([{ status: 201, body: { body: 'Hello' } }]);
    await assert.rejects(noId.marks.comment(repo, 7, marked('Hello')), /acme\/web#7/);
    const broken = marksWith([{ status: 200, body: { assignees: 'alice' } }]);
    await assert.rejects(broken.marks.assignees(repo, 7), /acme\/web#7/);
  });

  describe('the milestone of an issue (#2133)', () => {
    const inMilestone = (milestone: unknown) => ({
      ...(fixture('issue') as object),
      milestone,
    });

    it("answers the number of the issue's milestone", async () => {
      const { marks, requests } = marksWith([
        { status: 200, body: inMilestone({ number: 2, title: 'M1', state: 'open' }) },
      ]);
      assert.equal(await marks.milestone(repo, 7), 2);
      assert.equal(requests[0]?.url, `${api}/repos/acme/web/issues/7`);
    });

    it('answers no milestone for an issue that has none', async () => {
      const { marks } = marksWith([{ status: 200, body: inMilestone(null) }]);
      assert.equal(await marks.milestone(repo, 7), undefined);
    });

    it('answers no milestone for an issue a person deleted', async () => {
      const { marks } = marksWith([{ status: 410, body: { message: 'This issue was deleted' } }]);
      assert.equal(await marks.milestone(repo, 7), undefined);
    });

    it('fails on an issue it cannot read, rather than answer no milestone', async () => {
      const { marks } = marksWith([{ status: 404, body: { message: 'Not Found' } }]);
      await assert.rejects(marks.milestone(repo, 7), /404 .*acme\/web#7/);
    });

    it('fails on a milestone GitHub answers without its number', async () => {
      const { marks } = marksWith([{ status: 200, body: inMilestone({ title: 'M1' }) }]);
      await assert.rejects(marks.milestone(repo, 7), /acme\/web#7/);
    });

    it('opens an issue with its milestone in the same request', async () => {
      const { marks, requests } = marksWith([{ status: 201, body: inMilestone(null) }]);
      await marks.openIssue(repo, 'Title', 'Body', ['enhancement'], undefined, 2);
      assert.deepStrictEqual(asked(requests), [
        {
          method: 'POST',
          url: `${api}/repos/acme/web/issues`,
          body: { title: 'Title', body: 'Body', labels: ['enhancement'], milestone: 2 },
        },
      ]);
    });
  });

  it('refuses a repository that is no owner/name or an issue that is no number before asking', async () => {
    const { marks, requests } = marksWith([]);
    await assert.rejects(marks.labels('acme/../x', 7), /owner\/name/);
    await assert.rejects(marks.comment(repo, 0, marked('Hello')), /positive integer/);
    assert.equal(requests.length, 0);
  });

  it('stops each call when its signal aborts', async () => {
    type Marks = ReturnType<typeof marksWith>['marks'];
    const calls: [string, (marks: Marks, signal: AbortSignal) => Promise<unknown>][] = [
      ['assignees', (marks, signal) => marks.assignees(repo, 7, signal)],
      ['assign', (marks, signal) => marks.assign(repo, 7, 'alice', signal)],
      ['labels', (marks, signal) => marks.labels(repo, 7, signal)],
      ['addLabel', (marks, signal) => marks.addLabel(repo, 7, 'foedrum:claimed', signal)],
      ['removeLabel', (marks, signal) => marks.removeLabel(repo, 7, 'foedrum:claimed', signal)],
      ['findComment', (marks, signal) => marks.findComment(repo, 7, marker, signal)],
      ['comment', (marks, signal) => marks.comment(repo, 7, marked('Hello'), signal)],
      ['title', (marks, signal) => marks.title(repo, 7, signal)],
      ['issueState', (marks, signal) => marks.issueState(repo, 7, signal)],
      ['setIssueState', (marks, signal) => marks.setIssueState(repo, 7, 'open', signal)],
      ['findIssue', (marks, signal) => marks.findIssue(repo, marker, signal)],
      ['openIssue', (marks, signal) => marks.openIssue(repo, 'Title', 'Body', [], signal)],
      ['openIssuesWith', (marks, signal) => marks.openIssuesWith(repo, marker, signal)],
      ['setIssueBody', (marks, signal) => marks.setIssueBody(repo, 7, 'Body', signal)],
      ['milestone', (marks, signal) => marks.milestone(repo, 7, signal)],
    ];
    for (const [name, call] of calls) {
      const { marks, requests } = marksWith(['hang']);
      const controller = new AbortController();
      const calling = call(marks, controller.signal);
      controller.abort(new Error('the effect is past its deadline'));
      await assert.rejects(calling, /past its deadline/, name);
      assert.equal(requests[0]?.signal?.aborted, true, name);
    }
  });
});
