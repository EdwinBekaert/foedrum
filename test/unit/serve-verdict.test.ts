// Who has the last word on "ready to merge": while `barkeeperDecidesReady` is on, a pull request
// Foedrum opened stays a draft until `foedrum ready` gave a verdict on its head and every check on
// that head passed. Through runServe and runCli on a fake GitHub; no process starts.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { ran, recordingRunner } from '../helpers/notify.ts';
import {
  handHead,
  outsideCode,
  verdictBrewery,
  webCliConfig,
  webSetup,
} from '../helpers/review-verdict.ts';
import { t0 } from '../helpers/serve-fixture.ts';

const WAITS = "Checks passed, waits for the Barkeeper's review";
const AWAITING_MERGE = 'foedrum:awaiting-merge';

describe('the verdict that a pull request is ready to merge', () => {
  const w = verdictBrewery();

  const ok = (result: { exitCode: number; stderr: string }): void =>
    assert.equal(result.exitCode, 0, result.stderr);
  const lines = (): string => w.f.lines.join('\n');

  /** Refused, saying `saying`, with nothing recorded. */
  const refuses = async (
    ready: () => Promise<{ exitCode: number; stderr: string }>,
    saying: RegExp,
  ): Promise<void> => {
    const count = w.events();
    const result = await ready();
    assert.notEqual(result.exitCode, 0);
    assert.match(result.stderr, saying);
    assert.equal(w.events(), count);
  };

  /** Turns the notify command on; what it sends is kept. */
  const notified = () => {
    w.f.setup = { ...w.f.setup, notify: { command: 'send' } };
    return recordingRunner(async () => ran());
  };

  it('by default a pull request whose checks passed stays a draft and is not named as one to merge', async () => {
    const { sent, exec } = notified();
    await w.serve({ notify: exec });

    assert.equal(w.draft(), true, lines());
    const posted = w.comments().join('\n');
    assert.ok(posted.includes(WAITS), posted);
    assert.doesNotMatch(posted, /Ready to merge/);
    assert.doesNotMatch(w.status(), /is ready to merge/);
    assert.ok(!w.labels().includes(AWAITING_MERGE), `${w.labels()}`);
    assert.doesNotMatch(sent.join('\n'), /merge a pull request/);
    const status = await w.cli(['status']);
    ok(status);
    assert.doesNotMatch(status.stdout, /merge a pull request/);
  });

  it('with the setting off a pull request is marked ready as before', async () => {
    w.f.setup = webSetup(w.f.dir.path, { barkeeperDecidesReady: false });
    const { sent, exec } = notified();
    await w.serve({ notify: exec });

    assert.equal(w.draft(), false, lines());
    assert.match(w.comments().join('\n'), /\*\*Ready to merge\.\*\*/);
    assert.match(w.status(), /is ready to merge/);
    assert.ok(w.labels().includes(AWAITING_MERGE), `${w.labels()}`);
    assert.match(sent.join('\n'), /merge a pull request/);
  });

  it('after an upgrade, a pull request already marked ready waits for a verdict as a draft', async () => {
    const on = w.f.setup;
    w.f.setup = { ...on, barkeeperDecidesReady: false };
    await w.serve();
    assert.equal(w.draft(), false, lines());

    w.f.setup = on;
    await w.serve();
    assert.equal(w.draft(), true, lines());
  });

  it('a pull request that waits for its review says how the Barkeeper is opened and how a person gives the verdict', async () => {
    await w.serve();
    const posted = w.comments().find((body) => body.includes(WAITS));
    assert.ok(posted, w.comments().join('\n'));
    assert.match(posted, /foedrum barkeeper/);
    assert.match(posted, /foedrum ready \S+ --head \S+ --reviewed/);
  });

  it('a verdict given while the checks run marks the pull request ready only once they passed', async () => {
    const { sent, exec } = notified();
    w.checks = 'pending';
    await w.serve({ notify: exec });
    ok(
      await w.ready({
        reviewed: 'the two changed files',
        leftOut: 'three design pages, wording only',
      }),
    );
    await w.serve({ notify: exec });
    assert.equal(w.draft(), true, lines());
    assert.deepEqual(w.verdicts(), []);
    assert.doesNotMatch(sent.join('\n'), /merge a pull request/);

    w.checks = 'passed';
    await w.serve({ notify: exec });
    await w.serve({ notify: exec });
    assert.equal(w.draft(), false, lines());
    const [verdict, ...others] = w.verdicts();
    assert.deepEqual(others, []);
    assert.ok(verdict, w.comments().join('\n'));
    assert.match(verdict, /Reviewed: [^\n]*the two changed files/);
    assert.match(verdict, /Not reviewed: [^\n]*three design pages, wording only/);
    assert.match(w.status(), /is ready to merge/);
    assert.ok(w.labels().includes(AWAITING_MERGE), `${w.labels()}`);
    assert.match(sent.join('\n'), /merge a pull request/);
  });

  it('a verdict on a head whose check failed leaves the pull request a draft', async () => {
    w.checks = 'pending';
    await w.serve();
    ok(await w.ready());
    w.checks = 'failed';
    await w.serve();
    assert.equal(w.draft(), true, lines());
    assert.deepEqual(w.verdicts(), []);
  });

  it('a verdict on another head is refused', async () => {
    await w.serve();
    await refuses(() => w.ready({ head: handHead }), /head/i);
    await w.serve();
    assert.equal(w.draft(), true, lines());

    ok(await w.ready());
  });

  it('a verdict that does not say what was reviewed is refused', async () => {
    await w.serve();
    const bare = ['ready', w.target(), '--head', w.head()];
    await refuses(() => w.cli(bare), /--reviewed/);
    await refuses(() => w.ready({ reviewed: '   ' }), /--reviewed/);
    await refuses(() => w.cli(['ready', w.target(), '--reviewed', 'all of it']), /--head/);

    ok(await w.ready());
  });

  it('a verdict is refused for a pull request Foedrum did not open', async () => {
    await w.serve();
    const argv = ['ready', 'web#99', '--head', w.head(), '--reviewed', 'all of it'];
    await refuses(() => w.cli(argv), /did not open|not opened|no pull request/i);
  });

  it('a verdict is refused for a pull request that ended', async () => {
    await w.serve();
    w.f.api.merge('acme/web', w.number(), { sha: 'f'.repeat(40), at: t0.toISOString() });
    await w.serve();
    await refuses(() => w.ready(), /merged|ended|closed/i);
  });

  it('a verdict on a head pushed by hand makes the pull request ready once its checks passed', async () => {
    await w.serve({}, { base: true });
    w.checks = 'pending';
    w.pushByHand();
    w.moveBase();
    await w.serve({}, { base: true });
    ok(await w.ready({ head: handHead, reviewed: 'the hand-made fix' }));
    await w.serve({}, { base: true });
    assert.equal(w.draft(), true, lines());

    w.checks = 'passed';
    await w.serve({}, { base: true });
    assert.equal(w.draft(), false, lines());
    assert.match(w.verdicts().join('\n'), /the hand-made fix/);
  });

  it('the verdict is posted under the name of who gave it', async () => {
    await w.serve();
    ok(await w.ready({ as: 'Assistant', surface: 'terminal' }));
    await w.serve();

    assert.equal(w.draft(), false, lines());
    assert.equal(w.verdicts('Assistant').length, 1, w.comments().join('\n'));
    assert.deepEqual(w.verdicts('Barkeeper'), []);
    // Never the computer user's name.
    assert.doesNotMatch(w.verdicts('Assistant').join('\n'), /\bada\b/);
  });

  it('a line of what was reviewed or left out that looks like a secret reaches neither the log nor a comment', async () => {
    const secret = ['ghp', 'A'.repeat(36)].join('_');
    await w.serve();
    ok(
      await w.ready({
        reviewed: `the two changed files\nsent ${secret}`,
        leftOut: `three design pages\nlogged ${secret}`,
        surface: 'terminal',
      }),
    );
    await w.serve();

    const [verdict = assert.fail(w.comments().join('\n'))] = w.verdicts();
    assert.match(verdict, /Reviewed: [^\n]*the two changed files/);
    assert.match(verdict, /Not reviewed: [^\n]*three design pages/);
    assert.ok(!w.comments().join('\n').includes(secret), verdict);
    assert.ok(!JSON.stringify(w.f.store.eventsAfter(0)).includes(secret), 'the log keeps it');
  });

  it('a name that would mention someone is not posted as a mention', async () => {
    await w.serve();
    const given = await w.ready({ as: '@acme/team', surface: 'terminal' });
    await w.serve();

    // Refused for its name, or taken and posted harmless.
    if (given.exitCode !== 0) assert.match(given.stderr, /--as/);
    else assert.equal(w.draft(), false, lines());
    assert.doesNotMatch(outsideCode(w.comments().join('\n')), /@acme\/team/);
  });

  it('a new head, a merge of main included, turns the pull request back into a draft until the next verdict', async () => {
    await w.serve();
    ok(await w.ready({ reviewed: 'every changed file' }));
    await w.serve();
    assert.equal(w.draft(), false, lines());

    const next = 'd'.repeat(40);
    w.pushAgain(next, { mergingMain: true });
    await w.serve();
    assert.equal(w.draft(), true, lines());
    assert.equal(w.verdicts().length, 1, w.comments().join('\n'));

    ok(await w.ready({ head: next, reviewed: 'only the merge of main' }));
    await w.serve();
    assert.equal(w.draft(), false, lines());
    assert.equal(w.verdicts().length, 2, w.comments().join('\n'));
    assert.match(w.verdicts().at(-1) ?? '', /only the merge of main/);
  });

  it('a pull request a person turns back into a draft after the verdict stays one', async () => {
    const { exec } = notified();
    await w.serve({ notify: exec });
    ok(await w.ready());
    await w.serve({ notify: exec });
    assert.equal(w.draft(), false, lines());

    const pull = w.f.api.pulls[0] ?? assert.fail('no pull request');
    pull.draft = true;
    await w.serve({ notify: exec });
    await w.serve({ notify: exec });

    assert.equal(w.draft(), true, lines());
    assert.ok(!w.labels().includes(AWAITING_MERGE), `${w.labels()}`);
    assert.doesNotMatch(w.status(), /is ready to merge/);
    const status = await w.cli(['status']);
    ok(status);
    assert.doesNotMatch(status.stdout, /merge a pull request/);
  });

  it('a head pushed by hand after the verdict turns the pull request back into a draft', async () => {
    await w.serve();
    ok(await w.ready());
    await w.serve();
    assert.equal(w.draft(), false, lines());

    w.pushByHand();
    await w.serve();
    assert.equal(w.draft(), true, lines());
  });

  it('the Barkeeper gives a verdict while the setting is on and is refused while it is off', async () => {
    await w.serve();
    w.fields = { barkeeperDecidesReady: false };
    webCliConfig(w.fields);
    await refuses(() => w.ready(), /barkeeperDecidesReady/);

    w.fields = { barkeeperDecidesReady: true };
    ok(await w.ready());
    await w.serve();
    assert.equal(w.verdicts('Barkeeper').length, 1, w.comments().join('\n'));
  });
});
