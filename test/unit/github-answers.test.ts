// What every GitHub caller does with a repository it names and an answer it gets (ADR 0033): the
// repository checked before it is part of a URL, an answer checked against the fields used, a GraphQL
// error named, and a refusal named by its status and GitHub's message. Pure; no process starts
// (ADR 0021).

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  assigneeLogins,
  checked,
  GitHubRefusal,
  graphqlData,
  labelNames,
  refused,
  repoPath,
  saysDeleted,
} from '../../src/github/answers.ts';
import { z } from '../../src/schemas/zod.ts';

describe('repoPath', () => {
  it('is owner/name as path segments', () => {
    assert.equal(repoPath('acme/web'), 'acme/web');
    assert.equal(repoPath('Acme-Co/web.js_2'), 'Acme-Co/web.js_2');
    assert.equal(repoPath('a/.github'), 'a/.github');
  });

  it('refuses anything that is not owner/name, before it can become part of a URL', () => {
    for (const repo of [
      '',
      'acme',
      'acme/',
      '/web',
      'acme/web/extra',
      'acme/web?x=1',
      'acme/web#top',
      'acme/we b',
      'acme/web\n',
      '-acme/web',
      'acme/..',
      'acme/.',
      '../web',
      'acme/%2e%2e',
    ]) {
      assert.throws(() => repoPath(repo), {
        message: `The repository must be owner/name, got ${repo}`,
      });
    }
  });
});

describe('checked', () => {
  const Answer = z.object({ number: z.number() });

  it('is the body as the schema parses it, with the fields it does not know dropped', () => {
    assert.deepEqual(checked(Answer, { number: 4, extra: 'x' }, 'reading it'), { number: 4 });
  });

  it('refuses a body that is not what the schema says, naming what was asked and not the body', () => {
    const body = { number: 'leak-canary' };
    assert.throws(() => checked(Answer, body, 'reading issue 4'), {
      message: "GitHub's answer to reading issue 4 is not what it should be",
    });
  });

  it('refuses an answer that is not an object at all', () => {
    for (const body of [null, undefined, 'text', 4, []]) {
      assert.throws(() => checked(Answer, body, 'reading it'), /is not what it should be/);
    }
  });
});

describe('graphqlData', () => {
  it('is the data of an answer without errors', () => {
    assert.deepEqual(graphqlData({ data: { node: { id: 'x' } }, errors: [] }, 'reading it'), {
      node: { id: 'x' },
    });
  });

  it('is null data as it is', () => {
    assert.equal(graphqlData({ data: null, errors: [] }, 'reading it'), null);
  });

  it('refuses an answer with an error, naming each one', () => {
    assert.throws(
      () =>
        graphqlData(
          { data: { node: null }, errors: [{ message: 'Not found' }, { message: 'Rate' }] },
          'reading it',
        ),
      { message: 'GitHub refused reading it: Not found; Rate' },
    );
  });
});

describe('labelNames', () => {
  it('names labels given as names or as objects', () => {
    assert.deepEqual(labelNames(['a', { name: 'b' }, 'c']), ['a', 'b', 'c']);
  });

  it('is empty for no labels', () => {
    assert.deepEqual(labelNames([]), []);
  });
});

describe('assigneeLogins', () => {
  it('lists the logins in order', () => {
    assert.deepEqual(assigneeLogins([{ login: 'ann' }, { login: 'bob' }]), ['ann', 'bob']);
  });

  it('is empty for none, for null and for a missing list', () => {
    assert.deepEqual(assigneeLogins([]), []);
    assert.deepEqual(assigneeLogins(null), []);
    assert.deepEqual(assigneeLogins(undefined), []);
  });
});

describe('saysDeleted', () => {
  it('is true for a 410 whose message says the issue was deleted', () => {
    assert.ok(saysDeleted(410, { message: 'This issue was deleted' }));
    assert.ok(saysDeleted(410, { message: 'DELETED' }));
  });

  it('is false for the 410 of a repository with issues turned off (ADR 0144)', () => {
    assert.ok(!saysDeleted(410, { message: 'Issues are disabled for this repo' }));
  });

  it('is false for a word that only contains "deleted"', () => {
    assert.ok(!saysDeleted(410, { message: 'The issue was undeleted' }));
  });

  it('is false for another status, even with the same message', () => {
    for (const status of [200, 404, 409, 422]) {
      assert.ok(!saysDeleted(status, { message: 'This issue was deleted' }));
    }
  });

  it('is false for a 410 whose body is not GitHub’s error', () => {
    for (const body of [null, undefined, 'deleted', {}, { message: 4 }, ['deleted']]) {
      assert.ok(!saysDeleted(410, body));
    }
  });
});

describe('refused', () => {
  it('names the status, what was asked and GitHub’s message', () => {
    const error = refused(404, { message: 'Not Found' }, 'reading issue 4 of acme/web');
    assert.ok(error instanceof GitHubRefusal);
    assert.ok(error instanceof Error);
    assert.equal(error.message, 'GitHub answered 404 to reading issue 4 of acme/web: Not Found');
    assert.equal(error.deleted, false);
  });

  it('names no message when the body has none, whatever the body says', () => {
    for (const body of [null, 'plain text', { error: 'x' }, { message: 4 }]) {
      assert.equal(refused(500, body, 'reading it').message, 'GitHub answered 500 to reading it');
    }
  });

  it('says a person deleted the issue for a 410 that says so', () => {
    const error = refused(410, { message: 'This issue was deleted' }, 'reading it');
    assert.equal(error.message, 'GitHub answered 410 to reading it: This issue was deleted');
    assert.equal(error.deleted, true);
  });

  it('says no deletion for a 410 of a repository with issues turned off', () => {
    assert.equal(
      refused(410, { message: 'Issues are disabled for this repo' }, 'it').deleted,
      false,
    );
  });
});

describe('GitHubRefusal', () => {
  it('carries its message and whether it says a deletion', () => {
    const error = new GitHubRefusal('refused', true);
    assert.equal(error.message, 'refused');
    assert.equal(error.deleted, true);
  });
});
