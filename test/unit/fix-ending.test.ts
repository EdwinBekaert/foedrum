// `foedrum fix`: the other ways a fix ends, who is refused one, what the log records, and the
// secret lines it leaves out. Through runServe and runCli on a fake GitHub.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { FixRequest } from '../../src/engine/fix-session.ts';
import { append, BARKEEPER, REASON } from '../helpers/barkeeper.ts';
import { eventBuilders } from '../helpers/events.ts';
import { fakeSettings } from '../helpers/fake-settings.ts';
import { FIX, fixBrewery, SECOND_FIX, WHAT } from '../helpers/fix-fixture.ts';
import { t0 } from '../helpers/serve-fixture.ts';

describe('a small fix of a pull request', () => {
  const fix = fixBrewery();
  const { w, shell, serve, cli, ok, no, order, approve, refuse, show, ran } = fix;

  it('records the order, the brewer, the commit, the refusal, the approval and who gave them', async () => {
    await w.serve();
    ok(await order('scrivener-docs', WHAT, { user: () => 'cas' }));
    await serve();
    ok(await cli(['fix', w.target(), '--refuse', 'the flag is --as-json'], { user: () => 'dee' }));
    await serve();
    ok(await approve(SECOND_FIX, { user: () => 'bea' }));
    await serve();

    const by = (name: string): string =>
      fix
        .events()
        .filter((event) => 'by' in event && event.by === name)
        .map((event) => JSON.stringify(event))
        .join('\n');
    assert.ok(by('cas').includes(WHAT), fix.logged());
    assert.ok(by('cas').includes('scrivener-docs'), fix.logged());
    assert.ok(by('dee').includes('the flag is --as-json'), fix.logged());
    assert.ok(by('bea').includes(SECOND_FIX), fix.logged());
  });

  it('a line of an order that looks like a secret reaches neither the brewer nor the log', async () => {
    const key = ['ghp', 'a1B2'.repeat(9)].join('_');
    await w.serve();
    ok(await order('scrivener-docs', `${WHAT}\n${key}`));
    await serve();

    assert.ok(fix.asked[0]?.order.includes(WHAT), fix.asked[0]?.order);
    assert.ok(!fix.asked[0]?.order.includes(key));
    assert.ok(!fix.logged().includes(key));
  });

  it('a line of a refusal that looks like a secret reaches neither the brewer nor the log', async () => {
    const key = ['ghp', 'c3D4'.repeat(9)].join('_');
    await ran();
    ok(await refuse(`the flag is wrong\n${key}`));
    await serve();

    assert.match(fix.asked[1]?.refusedWhy ?? '', /the flag is wrong/);
    assert.ok(!fix.asked[1]?.refusedWhy?.includes(key));
    assert.ok(!fix.logged().includes(key));
  });

  it('a secret in the mistake the gauger names is left out of the log', async () => {
    const key = ['ghp', 'e5F6'.repeat(9)].join('_');
    fix.answers = [{ kind: 'mistake', mistake: `the total is wrong\n${key}` }];
    await ran('gauger');

    assert.match(await show(), /the total is wrong/);
    assert.ok(!fix.logged().includes(key));
  });

  it('an order longer than a pull request can take is refused', async () => {
    await w.serve();
    const count = w.events();

    no(await order('scrivener-docs', 'word '.repeat(20_000)), /characters|longer/i);
    assert.equal(w.events(), count);
  });

  it('a second fix of a pull request waits until the first one ended', async () => {
    await ran();
    no(await order('nipper', 'another change'), /fix/i);
    ok(await approve());
    await serve();
    w.pushByHand(FIX);
    await serve();

    ok(await order('nipper', 'another change'));
  });

  it('a fix that changes nothing ends without a commit to approve', async () => {
    fix.answers = [{ kind: 'unchanged' }];
    await ran();

    assert.match(await show(), /no change|changed nothing|nothing changed/i);
    ok(await order());
  });

  it('a fix whose session fails ends with its reason', async () => {
    fix.answers = [{ kind: 'failed', reason: 'the model was overloaded' }];
    await ran();
    await serve();

    assert.equal(fix.asked.length, 1);
    assert.match(await show(), /the model was overloaded/);
    ok(await order());
  });

  it("hands a fix ordered while serve runs the repository's tools as foedrum.jsonc has them now", async () => {
    await w.serve();
    const watched = fakeSettings(w.f.setup.files);
    const config = JSON.parse(w.f.setup.files.config ?? '');
    config.repositories['acme/web'].tools = ['run(npm run fresh)'];

    let tick = 0;
    await w.serve(
      { ...shell(), settings: watched.settings },
      {
        each: async () => {
          tick++;
          if (tick === 1) watched.write({ config: JSON.stringify(config) });
          // Well past the quiet time the files are read after.
          if (tick === 5) ok(await order());
        },
      },
    );

    const asked = fix.asked[0]?.settings?.repositories.find(({ repo }) => repo === 'acme/web');
    assert.equal(fix.asked.length, 1, w.f.lines.join('\n'));
    assert.deepEqual(asked?.tools, ['run(npm run fresh)']);
  });

  it('a fix that serve was stopped in is not started again', async () => {
    await w.serve();
    ok(await order());
    const held: FixRequest[] = [];
    await w.serve({
      ...shell(),
      fixSession: (request, signal) => {
        held.push(request);
        return new Promise((resolve) => {
          signal.addEventListener('abort', () => resolve({ kind: 'failed', reason: 'aborted' }), {
            once: true,
          });
        });
      },
    });
    await serve();

    assert.equal(held.length, 1, w.f.lines.join('\n'));
    assert.deepEqual(fix.asked, []);
    assert.match(await show(), /stopped/i);
    ok(await order());
  });

  it('the Barkeeper approves no fix after a person took the batch over', async () => {
    await w.serve();
    const barkeeper = { surface: BARKEEPER };
    ok(await cli(['grant', 'fix']));
    ok(await cli(['fix', w.target(), 'nipper', WHAT, '--reason', REASON], barkeeper));
    await serve();
    append(w.f.store, [eventBuilders['batch.taken_over']({ batchId: '12-1', by: 'bea' })]);

    no(
      await cli(['fix', w.target(), '--approve', FIX, '--reason', REASON], barkeeper),
      /\bbea\b.*(took|taken|takeover)/i,
    );
    await serve();
    assert.deepEqual(fix.pushed, []);
  });

  it('a fix is refused for a pull request the Brewery did not open', async () => {
    await w.serve();
    const count = w.events();

    no(await cli(['fix', 'web#99', 'nipper', WHAT]), /no pull request the Brewery opened/);
    assert.equal(w.events(), count);
  });

  it('a fix is refused for a pull request that merged', async () => {
    await w.serve();
    w.f.api.merge('acme/web', w.number(), { sha: 'f'.repeat(40), at: t0.toISOString() });
    await w.serve();

    no(await order(), /merged/);
  });

  it('a fix whose pull request merged before its approval cannot be approved', async () => {
    await ran();
    w.f.api.merge('acme/web', w.number(), { sha: 'f'.repeat(40), at: t0.toISOString() });
    await serve();

    no(await approve(), /merged/);
    await serve();
    assert.deepEqual(fix.pushed, []);
  });

  it('the Barkeeper orders a fix only with the right fix or after the engineer confirms', async () => {
    await w.serve();
    const barkeeper = { surface: BARKEEPER };
    const typed = ['fix', w.target(), 'scrivener-docs', WHAT, '--reason', REASON];

    no(await cli(typed, barkeeper), /right|foedrum once|grant/i);
    await serve();
    assert.deepEqual(fix.asked, []);

    ok(await cli(['once', ...typed], barkeeper));
    await serve();
    assert.equal(fix.asked.length, 1, w.f.lines.join('\n'));
    ok(await approve());
    await serve();
    w.pushByHand(FIX);
    await serve();

    ok(await cli(['grant', 'fix']));
    ok(await cli(typed, barkeeper));
  });

  it('the Barkeeper approves no fix once the right fix is taken back', async () => {
    await w.serve();
    const barkeeper = { surface: BARKEEPER };
    ok(await cli(['grant', 'fix']));
    ok(await cli(['fix', w.target(), 'nipper', WHAT, '--reason', REASON], barkeeper));
    await serve();
    ok(await cli(['revoke', 'fix']));
    const typed = ['fix', w.target(), '--approve', FIX, '--reason', REASON];

    no(await cli(typed, barkeeper), /right|foedrum once|grant/i);
    await serve();
    assert.deepEqual(fix.pushed, []);
    ok(await cli(['grant', 'fix']));
    ok(await cli(typed, barkeeper));
    await serve();
    assert.deepEqual(fix.pushed, [FIX]);
  });
});
