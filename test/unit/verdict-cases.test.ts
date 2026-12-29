// The cases of the verdict beside its main ways: what `foedrum ready` takes and refuses, what the
// pull request and the status say while one is awaited, and how the draft state holds across briefs.
// Through runServe and runCli on a fake GitHub; no process starts.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { BARKEEPER } from '../helpers/barkeeper.ts';
import { handHead, verdictBrewery } from '../helpers/review-verdict.ts';

describe('the cases of a verdict', () => {
  const w = verdictBrewery();

  const ok = (result: { exitCode: number; stderr: string }): void =>
    assert.equal(result.exitCode, 0, result.stderr);
  const lines = (): string => w.f.lines.join('\n');
  const url = (): string => `https://github.com/acme/web/pull/${w.number()}`;

  /** Refused, saying `saying`, with nothing recorded. */
  const refuses = async (
    argv: string[],
    saying: RegExp,
    overrides: Parameters<typeof w.cli>[1] = {},
  ): Promise<void> => {
    const count = w.events();
    const result = await w.cli(argv, overrides);
    assert.notEqual(result.exitCode, 0, result.stdout);
    assert.match(result.stderr, saying);
    assert.equal(w.events(), count);
  };
  const ready = (...more: string[]): string[] => ['ready', w.target(), '--head', w.head(), ...more];

  it('the pull request says it is a draft until its head has a verdict', async () => {
    await w.serve();
    const body = w.f.api.pulls[0]?.body ?? '';

    assert.match(body, /once its head has a verdict and every check on it passed\./);
    assert.doesNotMatch(body, /once its merge brief is posted/);
  });

  it('takes the head written as --head=<sha> from the Barkeeper', async () => {
    await w.serve();
    ok(
      await w.cli(['ready', w.target(), `--head=${w.head()}`, '--reviewed', 'all of it'], {
        surface: BARKEEPER,
      }),
    );
  });

  it('takes the pull request by its URL', async () => {
    await w.serve();
    ok(await w.cli(['ready', url(), '--head', w.head(), '--reviewed', 'all of it']));
  });

  it('refuses a repository foedrum.jsonc does not know, and a longer text than a message holds', async () => {
    await w.serve();
    await refuses(['ready', 'nope#1', '--head', w.head(), '--reviewed', 'all'], /nope/);
    await refuses(['review', 'nope#1', '--show'], /nope/);
    await refuses(['review', 'nope#1'], /nope/);
    const long = 'word '.repeat(500);
    await refuses(ready('--reviewed', long), /at most 2000 characters/);
    await refuses(ready('--reviewed', 'all', '--left-out', long), /at most 2000 characters/);
  });

  it('takes what was reviewed and left out at the longest a message holds', async () => {
    await w.serve();
    const longest = `${'word '.repeat(399)}words`;
    assert.equal(longest.length, 2_000);
    ok(await w.cli(ready('--reviewed', longest, '--left-out', longest)));

    const given = w.f.store.eventsAfter(0).at(-1)?.event;
    assert.ok(given?.type === 'pull_request.verdict_given', given?.type);
    assert.deepEqual([given.reviewed, given.leftOut], [longest, longest]);
  });

  it('refuses a name it cannot post, and a verdict the log would not take', async () => {
    await w.serve();
    await refuses(ready('--reviewed', 'all', '--as', 'two words'), /--as/);
    await refuses(ready('--reviewed', 'all'), /^foedrum ready: /, { user: () => ' ' });
    await refuses(['review', w.target()], /^foedrum review: /, { user: () => ' ' });
  });

  it('refuses --files with no file, and a file without --files', async () => {
    await w.serve();
    await refuses(['review', w.target(), '--files'], /--files/);
    await refuses(['review', w.target(), 'src/price.js'], /--files/);
  });

  it('asks for every file named, after one --files or each after its own', async () => {
    await w.serve();
    const files = ['a.js', 'b.js', '--files', 'c.js'];
    ok(await w.cli(['review', w.target(), '--files', ...files]));

    const asked = w.f.store.eventsAfter(0).at(-1)?.event;
    assert.ok(asked?.type === 'pull_request.review_asked', asked?.type);
    assert.deepEqual(asked.files, ['a.js', 'c.js', 'b.js']);
  });

  it('posts no line of what was left out when --left-out says nothing', async () => {
    await w.serve();
    ok(await w.ready({ leftOut: '  ' }));
    await w.serve();

    const [verdict = assert.fail(lines())] = w.verdicts();
    assert.doesNotMatch(verdict, /Not reviewed:/);
  });

  it('says in the status that a pull request waits for the review', async () => {
    await w.serve();

    assert.match(w.status(), /waits for the Barkeeper's review/);
    assert.match(w.status(), /^Next: wait for the Barkeeper's review of </m);
    const status = await w.cli(['status']);
    ok(status);
    assert.match(status.stdout, /a pull request waits for the Barkeeper's review/);
  });

  it('briefs a head that has its verdict already as one with a verdict', async () => {
    w.checks = 'pending';
    await w.serve();
    ok(await w.ready());
    w.checks = 'passed';
    await w.serve();

    assert.match(w.comments().join('\n'), /\*\*Checks passed, with a verdict\.\*\*/);
    assert.doesNotMatch(w.comments().join('\n'), /waits for the Barkeeper's review\.\*\*/);
  });

  it('keeps a pull request a draft that a person turned back into one after a later brief', async () => {
    await w.serve();
    ok(await w.ready());
    await w.serve();
    assert.equal(w.draft(), false, lines());

    // A second check on the same head: another record, so another brief.
    const pull = w.f.api.pulls[0] ?? assert.fail('no pull request');
    const each = async () => {
      pull.checks = {
        [w.head()]: {
          runs: [
            { name: 'ci', conclusion: 'success' },
            { name: 'lint', conclusion: 'success' },
          ],
        },
      };
    };
    await w.serve({}, { each });
    assert.equal(w.comments().filter((body) => body.includes('### Merge?')).length, 2, lines());

    pull.draft = true;
    await w.serve({}, { each });
    await w.serve({}, { each });
    assert.equal(w.draft(), true, lines());
    assert.doesNotMatch(w.status(), /is ready to merge/);
  });

  it('keeps a head pushed by hand whose checks failed a draft, verdict or not', async () => {
    w.checks = 'pending';
    await w.serve({}, { base: true });
    w.pushByHand();
    w.moveBase();
    w.checks = 'failed';
    await w.serve({}, { base: true });
    ok(await w.ready({ head: handHead }));
    await w.serve({}, { base: true });

    assert.equal(w.draft(), true, lines());
    assert.deepEqual(w.verdicts(), []);
  });

  it('makes a head pushed by hand ready that no brief was ever posted for', async () => {
    w.checks = 'pending';
    await w.serve({}, { base: true });
    w.pushByHand();
    w.moveBase();
    await w.serve({}, { base: true });
    w.checks = 'passed';
    await w.serve({}, { base: true });
    assert.equal(w.draft(), true, lines());
    assert.deepEqual(
      w.comments().filter((body) => body.includes('### Merge?')),
      [],
    );

    ok(await w.ready({ head: handHead }));
    await w.serve({}, { base: true });
    assert.equal(w.draft(), false, lines());
    assert.equal(w.verdicts().length, 1, w.comments().join('\n'));
  });
});
