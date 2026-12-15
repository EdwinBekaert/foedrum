// The secret scan of a claimed issue (ADR 0359, ADR 0368): the parts its brewers read, a scan of each
// part not yet checked at its last change, and the record of what passed per target issue. Pure: plain
// data, a fake `commits` and a fake reader; no git, no GitHub.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { markedComment } from '../../src/engine/claim-effects.ts';
import { fold } from '../../src/engine/fold.ts';
import type { OrderActivity } from '../../src/engine/order-changes.ts';
import {
  checkedPartsOf,
  createOrderSecretGate,
  orderPartsOf,
  scanOrderParts,
} from '../../src/engine/order-secrets.ts';
import { MOST_ORDER_SECRETS } from '../../src/schemas/events.ts';
import { eventBuilders } from '../helpers/events.ts';
import {
  awsKeyId,
  checkedAt,
  checkedEvent,
  cloneCommit,
  commentPart,
  commentText,
  finding,
  githubToken,
  issuePart,
  issueText,
  keptEvent,
  minute,
  noEdit,
  partKey,
  privateKeyHeader,
  strayHex,
  unchangedSanitizer,
} from '../helpers/order-secrets.ts';

const noCommit = () => false;

describe('scanOrderParts: what looks like a secret in the parts of a claimed issue', () => {
  it('finds a token in the issue: who wrote it, the line and the kind, with the title as line 1 and the body from line 2', () => {
    const scan = scanOrderParts([issueText(`Dark theme\nPlease.\n${githubToken()}`)], [], noCommit);
    assert.deepStrictEqual(scan, {
      kind: 'found',
      found: [finding(issuePart, 3, 'GitHub token')],
      more: 0,
    });
  });

  it('counts a token in the title as line 1, and one on the first line of the body as line 2', () => {
    const inTitle = scanOrderParts([issueText(`${githubToken()}\nBody.`)], [], noCommit);
    assert.deepStrictEqual(inTitle, {
      kind: 'found',
      found: [finding(issuePart, 1, 'GitHub token')],
      more: 0,
    });
    const inBody = scanOrderParts([issueText(`Title\n${githubToken()}`)], [], noCommit);
    assert.deepStrictEqual(inBody, {
      kind: 'found',
      found: [finding(issuePart, 2, 'GitHub token')],
      more: 0,
    });
  });

  it("finds one in a comment, by the comment's number and its author", () => {
    const scan = scanOrderParts(
      [issueText('Title\nBody.'), commentText(501, `Use ${awsKeyId()} to test`, minute(5))],
      [],
      noCommit,
    );
    assert.deepStrictEqual(scan, {
      kind: 'found',
      found: [finding(commentPart(501), 1, 'AWS access key id', minute(5), 'mallory')],
      more: 0,
    });
  });

  it("scans every part whoever wrote it: the opener's, a stranger's and a maintainer's comment", () => {
    const parts = [
      issueText(`Title\n${githubToken()}`),
      commentText(501, privateKeyHeader(), minute(2), 'mallory'),
      commentText(502, awsKeyId(), minute(3), 'maintainer'),
    ];
    const scan = scanOrderParts(parts, [], noCommit);
    assert.deepStrictEqual(scan, {
      kind: 'found',
      found: [
        finding(issuePart, 2, 'GitHub token', minute(1), 'alice'),
        finding(commentPart(501), 1, 'private key', minute(2), 'mallory'),
        finding(commentPart(502), 1, 'AWS access key id', minute(3), 'maintainer'),
      ],
      more: 0,
    });
  });

  it('names nobody for the part of a deleted account', () => {
    const scan = scanOrderParts([commentText(501, githubToken(), minute(2), null)], [], noCommit);
    assert.equal(scan.kind, 'found');
    const [only] = scan.kind === 'found' ? scan.found : [];
    assert.equal(only !== undefined && 'by' in only, false);
  });

  it('never carries the text it found: no key, and no piece of it', () => {
    const hit = githubToken();
    const scan = scanOrderParts([issueText(`Title\nuse ${hit} now`)], [], noCommit);
    assert.equal(scan.kind, 'found');
    const shown = JSON.stringify(scan);
    assert.ok(shown.includes('GitHub token'), shown);
    assert.ok(!shown.includes(hit), shown);
    assert.ok(!shown.includes(hit.slice(0, 8)), shown);
    assert.ok(!shown.includes('use '), shown);
  });

  it('finds each hit of a part on its own line, in order', () => {
    const text = `Title\n${githubToken()}\nplain\n${awsKeyId()}`;
    const scan = scanOrderParts([issueText(text)], [], noCommit);
    assert.deepStrictEqual(scan, {
      kind: 'found',
      found: [finding(issuePart, 2, 'GitHub token'), finding(issuePart, 4, 'AWS access key id')],
      more: 0,
    });
  });

  it('lists the first findings and counts the rest', () => {
    const lines = Array.from({ length: MOST_ORDER_SECRETS + 2 }, () => githubToken());
    const scan = scanOrderParts([issueText(`Title\n${lines.join('\n')}`)], [], noCommit);
    assert.equal(scan.kind, 'found');
    if (scan.kind !== 'found') return;
    assert.equal(scan.found.length, MOST_ORDER_SECRETS);
    assert.deepStrictEqual(
      scan.found.map(({ line }) => line),
      Array.from({ length: MOST_ORDER_SECRETS }, (_, i) => i + 2),
    );
    assert.equal(scan.more, 2);
  });

  it('passes parts with nothing in them, recording each as it stood at its last change', () => {
    const scan = scanOrderParts(
      [issueText('Dark theme\nPlease add one.', minute(1)), commentText(501, 'Me too.', minute(4))],
      [],
      noCommit,
    );
    assert.deepStrictEqual(scan, {
      kind: 'clear',
      checked: [checkedAt(issuePart, minute(1)), checkedAt(commentPart(501), minute(4))],
    });
  });

  it('passes an issue with no part, recording nothing', () => {
    assert.deepStrictEqual(scanOrderParts([], [], noCommit), { kind: 'clear', checked: [] });
  });

  it('records nothing of the clean parts when another part holds a hit: the whole check runs again', () => {
    const scan = scanOrderParts(
      [issueText('Title\nBody.'), commentText(501, githubToken())],
      [],
      noCommit,
    );
    assert.equal(scan.kind, 'found');
    assert.equal('checked' in scan, false);
  });

  it('takes a 40-character hexadecimal word that is a commit of the clone for no secret, and another for one', () => {
    const isCommit = (sha: string) => sha === cloneCommit;
    const known = scanOrderParts([issueText(`Title\nfixed in ${cloneCommit}`)], [], isCommit);
    assert.deepStrictEqual(known, { kind: 'clear', checked: [checkedAt(issuePart, minute(1))] });
    const stray = scanOrderParts([issueText(`Title\nfixed in ${strayHex}`)], [], isCommit);
    assert.deepStrictEqual(stray, {
      kind: 'found',
      found: [finding(issuePart, 2, 'long hexadecimal string')],
      more: 0,
    });
  });
});

describe('scanOrderParts: a part is scanned once per change', () => {
  it('does not scan a part checked at its last change again, though it holds a hit', () => {
    const scan = scanOrderParts(
      [issueText(`Title\n${githubToken()}`, minute(1))],
      [checkedAt(issuePart, minute(1))],
      noCommit,
    );
    assert.deepStrictEqual(scan, { kind: 'clear', checked: [] });
  });

  it('does not scan a part checked at a later time than its last change', () => {
    const scan = scanOrderParts(
      [issueText(`Title\n${githubToken()}`, minute(1))],
      [checkedAt(issuePart, minute(3))],
      noCommit,
    );
    assert.deepStrictEqual(scan, { kind: 'clear', checked: [] });
  });

  it('scans a part again once it changed since it was checked', () => {
    const scan = scanOrderParts(
      [issueText(`Title\n${githubToken()}`, minute(3))],
      [checkedAt(issuePart, minute(1))],
      noCommit,
    );
    assert.deepStrictEqual(scan, {
      kind: 'found',
      found: [finding(issuePart, 2, 'GitHub token', minute(3))],
      more: 0,
    });
  });

  it('holds each part to its own record: a checked comment covers neither the issue nor another comment', () => {
    const scan = scanOrderParts(
      [
        issueText(`Title\n${githubToken()}`),
        commentText(501, 'Fine.', minute(2)),
        commentText(502, awsKeyId(), minute(2)),
      ],
      [checkedAt(commentPart(501), minute(2))],
      noCommit,
    );
    assert.deepStrictEqual(scan, {
      kind: 'found',
      found: [
        finding(issuePart, 2, 'GitHub token'),
        finding(commentPart(502), 1, 'AWS access key id', minute(2), 'mallory'),
      ],
      more: 0,
    });
  });

  it('records only the parts that were not checked yet, when the rest of the issue is clean', () => {
    const scan = scanOrderParts(
      [issueText('Title\nBody.', minute(1)), commentText(501, 'New.', minute(6))],
      [checkedAt(issuePart, minute(1))],
      noCommit,
    );
    assert.deepStrictEqual(scan, {
      kind: 'clear',
      checked: [checkedAt(commentPart(501), minute(6))],
    });
  });
});

describe('createOrderSecretGate: the scan of a batch, with the clone for its commits', () => {
  const batch = fold([
    eventBuilders['batch.ordered']({ batchId: 'app-7', order: { issue: 7, repo: 'acme/app' } }),
  ]).batches.get('app-7');
  assert.ok(batch !== undefined);

  const gateOver = (parts: Parameters<typeof scanOrderParts>[0], known: readonly string[] = []) => {
    const asked: { repo: string; words: readonly string[] }[] = [];
    const gate = createOrderSecretGate({
      parts: async () => [...parts],
      commits: async (repo, words) => {
        asked.push({ repo, words });
        return new Set(known);
      },
      sanitize: unchangedSanitizer,
      edit: noEdit,
    });
    return { gate, asked };
  };

  it('scans the parts it reads, and finds a token', async () => {
    const { gate } = gateOver([issueText(`Title\n${githubToken()}`)]);
    assert.deepStrictEqual(await gate(batch, []), {
      kind: 'found',
      found: [finding(issuePart, 2, 'GitHub token')],
      more: 0,
    });
  });

  it('passes the parts of a clean issue', async () => {
    const { gate } = gateOver([issueText('Title\nBody.'), commentText(501, 'Me too.')]);
    assert.deepStrictEqual(await gate(batch, []), {
      kind: 'clear',
      checked: [checkedAt(issuePart, minute(1)), checkedAt(commentPart(501), minute(2))],
    });
  });

  it("asks the target repository's clone about the 40-character hexadecimal words only, and takes its commits for no secret", async () => {
    const { gate, asked } = gateOver(
      [issueText(`Title\nfixed in ${cloneCommit}, and not in ${strayHex}\nmore text`)],
      [cloneCommit],
    );
    const scan = await gate(batch, []);
    assert.deepStrictEqual(asked, [{ repo: 'acme/app', words: [cloneCommit, strayHex] }]);
    assert.deepStrictEqual(scan, {
      kind: 'found',
      found: [finding(issuePart, 2, 'long hexadecimal string')],
      more: 0,
    });
  });

  it('knows a commit the clone names in the other case', async () => {
    const { gate } = gateOver(
      [issueText(`Title\nfixed in ${cloneCommit.toUpperCase()}`)],
      [cloneCommit],
    );
    assert.deepStrictEqual(await gate(batch, []), {
      kind: 'clear',
      checked: [checkedAt(issuePart, minute(1))],
    });
  });

  it('asks the clone nothing when no part holds such a word, or the parts were checked', async () => {
    const none = gateOver([issueText('Title\nBody.')]);
    await none.gate(batch, []);
    assert.deepStrictEqual(none.asked, []);
    const checked = gateOver([issueText(`Title\nfixed in ${cloneCommit}`)]);
    await checked.gate(batch, [checkedAt(issuePart, minute(1))]);
    assert.deepStrictEqual(checked.asked, []);
  });

  it('fails when the parts cannot be read, so no attempt is spent on a guess', async () => {
    const gate = createOrderSecretGate({
      parts: async () => {
        throw new Error('GitHub answered 502 to the events of acme/app#7');
      },
      commits: async () => new Set(),
      sanitize: unchangedSanitizer,
      edit: noEdit,
    });
    await assert.rejects(gate(batch, []), /GitHub answered 502/);
  });

  it('fails when the clone cannot say which words are commits', async () => {
    const gate = createOrderSecretGate({
      parts: async () => [issueText(`Title\nfixed in ${cloneCommit}`)],
      commits: async () => {
        throw new Error('git cat-file failed: not a git repository');
      },
      sanitize: unchangedSanitizer,
      edit: noEdit,
    });
    await assert.rejects(gate(batch, []), /git cat-file failed/);
  });
});

describe('orderPartsOf: the parts of a claimed issue its brewers read', () => {
  const activity = (more: Partial<OrderActivity> = {}): OrderActivity => ({
    labelled: [],
    renamed: [],
    edited: [],
    comments: [],
    ...more,
  });
  const issue = {
    title: 'Dark theme',
    body: 'Please add one.',
    opener: 'alice',
    created: minute(0),
  };
  const comment = (id: number, updated: string, body = 'Me too.', by = 'mallory') => ({
    id,
    by,
    association: 'NONE',
    created: updated,
    updated,
    body,
  });
  const approvedAt20 = { at: minute(20), continued: false };

  it("makes the issue's part of its title and body, by its opener, with the title as line 1", () => {
    const [part] = orderPartsOf(issue, activity(), approvedAt20, 'bot');
    assert.deepStrictEqual(part, {
      part: issuePart,
      by: 'alice',
      at: minute(0),
      text: 'Dark theme\nPlease add one.',
    });
  });

  it('names nobody for an issue its opener deleted the account of', () => {
    const [part] = orderPartsOf({ ...issue, opener: undefined }, activity(), approvedAt20, 'bot');
    assert.equal(part !== undefined && 'by' in part, false);
  });

  it("dates the issue's part at its latest change: its creation, a rename or an edit of the body", () => {
    const changed = activity({
      renamed: [{ by: 'alice', at: minute(5) }],
      edited: [
        { by: 'alice', at: minute(9) },
        { by: 'mallory', at: minute(3) },
      ],
    });
    assert.equal(orderPartsOf(issue, changed, approvedAt20, 'bot')[0]?.at, minute(9));
    const renamed = activity({
      renamed: [{ by: 'alice', at: minute(12) }],
      edited: [{ by: 'alice', at: minute(9) }],
    });
    assert.equal(orderPartsOf(issue, renamed, approvedAt20, 'bot')[0]?.at, minute(12));
  });

  it('adds each comment the approval approved as it last changed, oldest first, by its author', () => {
    const parts = orderPartsOf(
      issue,
      activity({
        comments: [
          comment(12, minute(8), 'Later.'),
          comment(11, minute(4), 'Earlier.', 'maintainer'),
        ],
      }),
      approvedAt20,
      'bot',
    );
    assert.deepStrictEqual(parts.slice(1), [
      commentText(11, 'Earlier.', minute(4), 'maintainer'),
      commentText(12, 'Later.', minute(8), 'mallory'),
    ]);
  });

  it('orders comments made at the same time by their number', () => {
    const parts = orderPartsOf(
      issue,
      activity({
        comments: [comment(14, minute(4)), comment(12, minute(4)), comment(13, minute(4))],
      }),
      approvedAt20,
      'bot',
    );
    assert.deepStrictEqual(parts.map(partKey), ['issue', 'comment 12', 'comment 13', 'comment 14']);
  });

  it('names nobody for a comment its author deleted the account of', () => {
    const parts = orderPartsOf(
      issue,
      activity({ comments: [{ ...comment(11, minute(4)), by: undefined }] }),
      approvedAt20,
      'bot',
    );
    assert.deepStrictEqual(parts[1], {
      part: commentPart(11),
      at: minute(4),
      text: 'Me too.',
    });
  });

  it('leaves out a comment changed after the approval: no brewer reads it yet', () => {
    const parts = orderPartsOf(
      issue,
      activity({ comments: [comment(11, minute(4)), comment(12, minute(25), githubToken())] }),
      approvedAt20,
      'bot',
    );
    assert.deepStrictEqual(parts.map(partKey), ['issue', 'comment 11']);
  });

  it('reads the comments a continue approved, up to and with what it showed', () => {
    const parts = orderPartsOf(
      issue,
      activity({ comments: [comment(11, minute(25)), comment(12, minute(26))] }),
      { at: minute(25), continued: true },
      'bot',
    );
    assert.deepStrictEqual(parts.map(partKey), ['issue', 'comment 11']);
  });

  it('reads no comment of an issue that was never approved, and still its own part', () => {
    const parts = orderPartsOf(
      issue,
      activity({ comments: [comment(11, minute(4))] }),
      undefined,
      'bot',
    );
    assert.deepStrictEqual(parts.map(partKey), ['issue']);
  });

  it("leaves out Foedrum's own marked comments, and keeps a stranger's that ends in its marker", () => {
    const marked = markedComment('Claimed by acme/brewery.', 'claim:app-7');
    const parts = orderPartsOf(
      issue,
      activity({
        comments: [
          comment(11, minute(4), marked, 'bot'),
          comment(12, minute(5), marked, 'mallory'),
          comment(13, minute(6), 'By hand.', 'bot'),
        ],
      }),
      approvedAt20,
      'bot',
    );
    assert.deepStrictEqual(parts.map(partKey), ['issue', 'comment 12', 'comment 13']);
  });
});

describe('checkedPartsOf: what passed or was kept, per target issue', () => {
  const ordered = (batchId: string, issue: number, repo: string) =>
    eventBuilders['batch.ordered']({ batchId, order: { issue, repo } });
  const keys = (list: readonly { part: Parameters<typeof partKey>[0]['part']; at: string }[]) =>
    list.map((each) => `${partKey(each)}@${each.at}`).sort();

  it('is empty for an issue nothing was recorded for', () => {
    const state = fold([ordered('app-7', 7, 'acme/app')]);
    assert.deepStrictEqual(checkedPartsOf(state, 'acme/app', 7), []);
  });

  it('holds the parts the gate passed and the parts a person kept, each at its time', () => {
    const state = fold([
      ordered('app-7', 7, 'acme/app'),
      checkedEvent('app-7', [checkedAt(issuePart, minute(1))]),
      keptEvent('app-7', [checkedAt(commentPart(501), minute(2))]),
    ]);
    assert.deepStrictEqual(keys(checkedPartsOf(state, 'acme/app', 7)), [
      `comment 501@${minute(2)}`,
      `issue@${minute(1)}`,
    ]);
  });

  it('keeps the latest time of a part recorded twice', () => {
    const state = fold([
      ordered('app-7', 7, 'acme/app'),
      checkedEvent('app-7', [checkedAt(issuePart, minute(1))]),
      checkedEvent('app-7', [checkedAt(issuePart, minute(5))]),
      checkedEvent('app-7', [checkedAt(issuePart, minute(3))]),
    ]);
    assert.deepStrictEqual(keys(checkedPartsOf(state, 'acme/app', 7)), [`issue@${minute(5)}`]);
  });

  it('gives a second order of the same issue what the first recorded, and nothing of another issue or repository', () => {
    const state = fold([
      ordered('app-7', 7, 'acme/app'),
      checkedEvent('app-7', [checkedAt(issuePart, minute(1))]),
      ordered('app-8', 8, 'acme/app'),
      checkedEvent('app-8', [checkedAt(commentPart(9), minute(2))]),
      ordered('web-7', 7, 'acme/web'),
      checkedEvent('web-7', [checkedAt(commentPart(9), minute(3))]),
    ]);
    assert.deepStrictEqual(keys(checkedPartsOf(state, 'acme/app', 7)), [`issue@${minute(1)}`]);
    assert.deepStrictEqual(keys(checkedPartsOf(state, 'acme/app', 8)), [`comment 9@${minute(2)}`]);
    assert.deepStrictEqual(keys(checkedPartsOf(state, 'acme/web', 7)), [`comment 9@${minute(3)}`]);
  });
});
