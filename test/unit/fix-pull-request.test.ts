// `foedrum fix`: one small change a named brewer makes on the head of a pull request. Here: the
// order, what keeps the brewer's commit from being approved, and what the review message names.
// Through runServe and runCli on a fake GitHub.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { brewers, FIX, fixBrewery, SECOND_FIX, WHAT } from '../helpers/fix-fixture.ts';
import { handHead, webSetup } from '../helpers/review-verdict.ts';

describe('a small fix of a pull request', () => {
  const fix = fixBrewery();
  const { w, serve, ok, no, order, approve, show, ran, staysUnpushed } = fix;

  it("a fix runs the named brewer on the pull request's head with the text as its order", async () => {
    await ran('finer-fine');

    const asked = fix.asked[0];
    assert.equal(asked?.batchId, '12-1');
    assert.equal(asked?.pullRequest, `https://github.com/acme/web/pull/${w.number()}`);
    assert.equal(asked?.head, w.head());
    assert.equal(asked?.brewer, 'finer-fine');
    assert.equal(asked?.order, WHAT);
    assert.equal(asked?.refusedWhy, undefined);
  });

  it('a fix after someone else pushed starts from their head', async () => {
    await w.serve();
    w.pushByHand();
    await w.serve();
    ok(await order());
    await serve();

    assert.equal(fix.asked[0]?.head, handHead);
  });

  it('a brewer that is not on the list is refused with the list', async () => {
    await w.serve();
    const count = w.events();
    const answer = await order('cellarman');

    for (const name of brewers) no(answer, new RegExp(name));
    assert.equal(w.events(), count);
  });

  it('the setting fixBrewers replaces the list of brewers a fix can name', async () => {
    await w.serve();
    w.fields = { fixBrewers: ['nipper'] };

    no(await order('scrivener-docs'), /nipper/);
    ok(await order('nipper'));
  });

  it('the gauger adds a passing test for code that is there and changes no other file', async () => {
    fix.changed = [{ path: 'test/price.test.js', lines: 8 }];
    await ran('gauger');
    ok(await approve());
    await serve();

    assert.deepEqual(fix.pushed, [FIX]);
  });

  it('a fix of the gauger that changes a file of the code is not pushed', async () => {
    fix.changed = [
      { path: 'test/price.test.js', lines: 8 },
      { path: 'src/price.js', lines: 1 },
    ];
    await ran('gauger');

    assert.match(await show(), /src\/price\.js/);
    await staysUnpushed();
  });

  it('a test that shows a real mistake ends the fix unpushed and names the mistake', async () => {
    const mistake = 'an order of exactly 100 euro pays full price';
    fix.answers = [{ kind: 'mistake', mistake }];
    await ran('gauger');

    const shown = await show();
    assert.ok(shown.includes(mistake), shown);
    assert.match(shown, /nipper/);
    assert.match(shown, /send-back/);
    await staysUnpushed();
  });

  it('a fix that changes text a model reads is refused', async () => {
    fix.changed = [{ path: '.foedrum/house-yeast/short-names.md', lines: 1 }];
    await ran();

    assert.match(await show(), /send-back/);
    await staysUnpushed();
  });

  it('a fix above the limit of changed lines is refused and names send-back', async () => {
    fix.changed = [{ path: 'README.md', lines: 51 }];
    await ran();

    assert.match(await show(), /send-back/);
    await staysUnpushed();
  });

  it('the setting fixLines sets the limit of changed lines', async () => {
    w.f.setup = webSetup(w.f.dir.path, { fixLines: 1 });
    w.fields = { fixLines: 1 };
    await ran();

    assert.match(await show(), /send-back/);
    await staysUnpushed();
  });

  it('nothing is pushed before the approval', async () => {
    await ran();
    await serve();

    assert.deepEqual(fix.pushed, []);
    const shown = await show();
    assert.ok(shown.includes(FIX), shown);
    assert.ok(shown.includes('+The flag.'), shown);
    assert.ok(shown.includes('scrivener-docs'), shown);
  });

  it('the review message names each fix and its brewer', async () => {
    await ran();
    ok(await approve());
    await serve();
    w.pushByHand(FIX);
    await serve();
    ok(await order('finer-fine', 'one helper less'));
    await serve();
    ok(await approve(SECOND_FIX));
    await serve();
    w.pushByHand(SECOND_FIX);
    await serve();
    ok(await w.ready({ head: SECOND_FIX }));
    await serve();

    const message = w.verdicts().at(-1) ?? '';
    assert.ok(message.includes(`Fixed: ${WHAT}, by scrivener-docs`), message);
    assert.ok(message.includes('Fixed: one helper less, by finer-fine'), message);
  });

  it('the review message names no fix that was not pushed', async () => {
    fix.changed = [{ path: 'README.md', lines: 51 }];
    await ran();
    ok(await w.ready());
    await serve();

    const message = w.verdicts().at(-1) ?? '';
    assert.match(message, /ready to merge/);
    assert.doesNotMatch(message, /Fixed:/);
  });
});
