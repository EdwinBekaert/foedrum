// The talks the Barkeeper's start text suggests, and `foedrum not-now`, which keeps one out of
// them until its ticket changes. GitHub is a fake behind gh: no process starts.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { FOEDRUM_DEFAULTS } from '../../src/engine/brewery-files.ts';
import type { BarkeeperSession } from '../helpers/barkeeper-session.ts';
import {
  brewerBody,
  inTags,
  issueOf,
  outsideTags,
  recorded,
  removeBreweries,
  talkBrewery,
  ticket,
} from '../helpers/discussion.ts';
import type { FakeApiIssue, Instead } from '../helpers/fake-github-api.ts';

afterEach(removeBreweries);

const FIRST = 'discuss first';
const QUEUE = 'Where the mail queue lives';
const EXPORTS = 'What an export holds';

const labelled = (number: number, title: string, fields: Partial<FakeApiIssue> = {}) =>
  ticket(number, { title, labels: [FIRST], ...fields });

const withTalks = () =>
  talkBrewery({
    issues: [labelled(12, QUEUE), ticket(13, { title: 'A ticket with no label' })],
    targets: { 'acme/web': [labelled(7, EXPORTS)] },
  });

const environment = (made: BarkeeperSession) => ({
  FOEDRUM_SURFACE: 'barkeeper',
  PATH: '/made-up/bin',
  HOME: made.home,
});

const notNow = (made: BarkeeperSession, ...argv: string[]) =>
  made.command(['not-now', ...argv], environment(made));

const recordedNotNow = async (made: BarkeeperSession, issue: string): Promise<void> => {
  const result = await notNow(made, issue);
  assert.equal(result.exitCode, 0, result.stderr);
};

/** The start text of a new session of the Barkeeper: its prompt but for the shipped files. */
const startOf = async (made: BarkeeperSession): Promise<string> => {
  const { prompt } = await made.open();
  const guide = readFileSync(join(FOEDRUM_DEFAULTS, 'barkeeper', 'guide.md'), 'utf8').trim();
  return prompt.replace(brewerBody(FOEDRUM_DEFAULTS, 'barkeeper') ?? '', '').replace(guide, '');
};

const NOT_NOW = /not[ -]now/i;

/** For each place `said` stands in `text`: whether the part under its heading names a not now. */
const underNotNow = (text: string, said: string): boolean[] => {
  const found: boolean[] = [];
  for (let at = text.indexOf(said); at !== -1; at = text.indexOf(said, at + 1)) {
    const heading = Math.max(0, text.lastIndexOf('\n##', at));
    found.push(NOT_NOW.test(text.slice(heading, at)));
  }
  return found;
};

/** `said` is a talk to suggest in `text`: there, and nowhere as a not now. */
const suggested = (text: string, said: string): void => {
  const places = underNotNow(text, said);
  assert.ok(places.length > 0, `${said} is not in the start text:\n${text}`);
  assert.ok(!places.includes(true), `${said} is listed as a not now:\n${text}`);
};

/** `said` is listed in `text` as a not now and nowhere else. */
const heldBack = (text: string, said: string): void => {
  const places = underNotNow(text, said);
  assert.ok(places.length > 0, `${said} is not in the start text:\n${text}`);
  assert.ok(!places.includes(false), `${said} is still a talk to suggest:\n${text}`);
};

describe('the talks to suggest', () => {
  it('the start text lists the open tickets labelled discuss first, their titles in nonce tags', async () => {
    const titles = Array.from({ length: 11 }, (_, i) => `Talk number ${i + 100} of the Brewery`);
    const made = talkBrewery({
      issues: [
        ...titles.map((title, i) => labelled(i + 20, title)),
        labelled(40, 'A closed talk', { state: 'closed' }),
        ticket(41, { title: 'An unlabelled ticket' }),
        labelled(42, 'A labelled pull request', { pullRequest: true }),
      ],
      targets: {
        'acme/web': [labelled(7, EXPORTS)],
        'acme/api': [labelled(9, 'How the api pages')],
      },
    });
    const text = await startOf(made);
    for (const title of [...titles, EXPORTS, 'How the api pages']) {
      assert.ok(inTags(text).includes(title), `${title} is in no tag:\n${text}`);
      assert.ok(!outsideTags(text).includes(title), `${title} stands outside a tag`);
    }
    assert.ok(!text.includes('A closed talk'), text);
    assert.ok(!text.includes('An unlabelled ticket'), text);
    assert.ok(!text.includes('A labelled pull request'), text);
  });

  it('the session opens and says so when those tickets cannot be read', async () => {
    const down: Instead = { status: 502, body: { message: 'the server broke' } };
    const made = talkBrewery({
      issues: [labelled(12, QUEUE)],
      instead: (method, url) =>
        method === 'GET' &&
        url.pathname.endsWith('/issues') &&
        url.searchParams.get('labels') !== 'needs-refinement'
          ? down
          : undefined,
    });
    const text = await startOf(made);
    const lines = text
      .split('\n')
      .filter((line) => /talk|discuss first/i.test(line) && /(could|can)(not| not)/i.test(line));
    assert.equal(lines.length, 1, text);
  });
});

describe('foedrum not-now', () => {
  it('not-now takes a ticket out of the talks to suggest until it changes', async () => {
    const made = withTalks();
    await recordedNotNow(made, '12');
    const text = await startOf(made);
    heldBack(text, QUEUE);
    suggested(text, EXPORTS);
    // A later session still holds it.
    heldBack(await startOf(made), QUEUE);
  });

  /** What changes, how, and what stands on the ticket before the not now. */
  const changes: readonly (readonly [
    string,
    (made: BarkeeperSession) => string,
    ((made: BarkeeperSession) => void)?,
  ])[] = [
    [
      'title',
      (made) => {
        issueOf(made, 'acme/brewery', 12).title = 'Where the queue of mail lives';
        return 'Where the queue of mail lives';
      },
    ],
    [
      'text',
      (made) => {
        issueOf(made, 'acme/brewery', 12).body = 'A new question.';
        return QUEUE;
      },
    ],
    [
      'labels',
      (made) => {
        issueOf(made, 'acme/brewery', 12).labels = [FIRST, 'bug'];
        return QUEUE;
      },
    ],
    [
      'comments',
      (made) => {
        made.github.comments.set('acme/brewery#12', [{ id: 1, author: 'ann', body: 'News.' }]);
        return QUEUE;
      },
    ],
    [
      'comment text',
      (made) => {
        const edited = { id: 1, author: 'ann', body: 'Other news.' };
        made.github.comments.set('acme/brewery#12', [
          { ...edited, updated: '2027-02-01T00:00:00Z' },
        ]);
        return QUEUE;
      },
      (made) => {
        made.github.comments.set('acme/brewery#12', [{ id: 1, author: 'ann', body: 'News.' }]);
      },
    ],
  ];
  for (const [what, change, before] of changes) {
    it(`a not now ends once the ticket's ${what} changed`, async () => {
      const made = withTalks();
      before?.(made);
      await recordedNotNow(made, '12');
      heldBack(await startOf(made), QUEUE);
      const title = change(made);
      suggested(await startOf(made), title);
    });
  }

  it('not-now takes a ticket without the label discuss first too, and needs no right', async () => {
    const made = withTalks();
    await recordedNotNow(made, '13');
    heldBack(await startOf(made), 'A ticket with no label');
    assert.ok(!recorded(made).some(({ type }) => type === 'right.granted'));
  });

  for (const [what, issue, named] of [
    ['a closed ticket', '40', /\bclosed\b/],
    ['a ticket that is not there', '99', /\b99\b/],
    ['a repository the Brewery does not have', 'other#1', /\bother\b/],
  ] as const) {
    it(`not-now refuses ${what} and records nothing`, async () => {
      const made = talkBrewery({ issues: [ticket(40, { state: 'closed' })] });
      const result = await notNow(made, issue);
      assert.equal(result.exitCode, 1, result.stdout);
      assert.match(result.stderr, named);
      assert.deepEqual(recorded(made), []);
    });
  }

  it('the start text lists each not now that holds, and all of them unchecked when GitHub cannot be read', async () => {
    let down = false;
    const broke: Instead = { status: 502, body: { message: 'the server broke' } };
    const made = talkBrewery({
      issues: [labelled(12, QUEUE), ticket(13, { title: 'A ticket with no label' })],
      targets: { 'acme/web': [labelled(7, EXPORTS)] },
      instead: (method, url) =>
        down && method === 'GET' && url.pathname.includes('/issues') ? broke : undefined,
    });
    for (const issue of ['12', '13', 'web#7']) await recordedNotNow(made, issue);
    const held = await startOf(made);
    for (const title of [QUEUE, 'A ticket with no label', EXPORTS]) {
      heldBack(held, title);
      assert.ok(!outsideTags(held).includes(title), `${title} stands outside a tag`);
    }
    // One that changed is listed all the same, since nothing can tell.
    issueOf(made, 'acme/brewery', 12).body = 'A new question.';
    down = true;
    const unread = await startOf(made);
    for (const number of ['12', '13', '7']) {
      assert.ok(
        underNotNow(unread, `#${number}`).includes(true),
        `#${number} is not listed:\n${unread}`,
      );
    }
    assert.match(unread, /(could|can)(not| not)[^\n]*check|not[^\n]*checked/i);
  });

  it('a not now whose ticket alone cannot be read keeps it out of the talks to suggest', async () => {
    let down = false;
    const made = talkBrewery({
      issues: [labelled(12, QUEUE)],
      targets: { 'acme/web': [labelled(7, EXPORTS)] },
      // The ticket itself only: the lists of the tickets that wait for a talk still answer.
      instead: (method, url) =>
        down && method === 'GET' && url.pathname.endsWith('/issues/12')
          ? { status: 502, body: { message: 'the server broke' } }
          : undefined,
    });
    await recordedNotNow(made, '12');
    down = true;
    const text = await startOf(made);
    suggested(text, EXPORTS);
    assert.ok(underNotNow(text, '#12').includes(true), `#12 is not listed:\n${text}`);
    assert.ok(!text.includes(QUEUE), `#12 is still a talk to suggest:\n${text}`);
  });

  it('not-now without a ticket prints those that hold and records nothing', async () => {
    const made = withTalks();
    await recordedNotNow(made, '12');
    await recordedNotNow(made, '13');
    await recordedNotNow(made, 'web#7');
    issueOf(made, 'acme/brewery', 13).body = 'Changed since.';
    const before = recorded(made);
    const result = await notNow(made);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.match(result.stdout, /#12\b/);
    assert.match(result.stdout, /web#7\b/);
    assert.doesNotMatch(result.stdout, /#13\b/);
    assert.deepEqual(recorded(made), before);
  });
});
