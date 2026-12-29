// `foedrum fix`: one small change a named brewer makes on the head of a pull request, pushed only
// after whoever ordered it approved the exact commit. Through runServe and runCli on a fake GitHub,
// with a fake fix session and a fake push; no process starts.

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { beforeEach, describe, it } from 'node:test';
import type { CliContext, CliResult } from '../../src/cli/run.ts';
import type { ServeShell } from '../../src/cli/serve.ts';
import type { AttemptEnd } from '../../src/engine/brewer-runner.ts';
import { FOEDRUM_DEFAULTS } from '../../src/engine/brewery-files.ts';
import { createCommandLog } from '../../src/engine/command-log.ts';
import type { FixRequest, FixResult, FixSession } from '../../src/engine/fix-session.ts';
import { pushedByBatch } from '../../src/engine/pull-request.ts';
import type { ScanFinding } from '../../src/schemas/store.ts';
import { append, BARKEEPER, REASON } from '../helpers/barkeeper.ts';
import { eventBuilders } from '../helpers/events.ts';
import { fakeBranchPush } from '../helpers/fake-branch-push.ts';
import { handHead, heldReviews, verdictBrewery, webSetup } from '../helpers/review-verdict.ts';
import { t0 } from '../helpers/serve-fixture.ts';

const FIX = '1f'.repeat(20);
const SECOND_FIX = '2e'.repeat(20);
const WHAT = 'one sentence in the help text';
const PATCH = [
  'diff --git a/README.md b/README.md',
  '--- a/README.md',
  '+++ b/README.md',
  '@@ -1 +1 @@',
  '-Teh flag.',
  '+The flag.',
  '',
].join('\n');
const TEST_MAP = JSON.stringify({
  modules: [
    {
      name: 'app',
      code: ['src/**'],
      tests: { paths: ['test/**'] },
      testReport: { format: 'tap', path: 'report.tap' },
      coverage: 'none',
    },
  ],
});

const brewers = ['scrivener-docs', 'nipper', 'gauger', 'finer-fine'];

const done = (commit = FIX): FixResult => ({ kind: 'done', commit, patch: PATCH });

describe('a small fix of a pull request', () => {
  const w = verdictBrewery();

  /** What the change touches, the scan's findings, and what the pushes did. */
  let changed: { path: string; lines: number }[];
  let findings: ScanFinding[];
  let scanned: [string, string][];
  let pushed: string[];
  let rejected: string | undefined;
  let tip: string | undefined;
  let asked: FixRequest[];
  let answers: FixResult[];

  beforeEach(() => {
    changed = [{ path: 'README.md', lines: 2 }];
    findings = [];
    scanned = [];
    pushed = [];
    rejected = undefined;
    tip = undefined;
    asked = [];
    answers = [];
  });

  const fixSession: FixSession = async (request) => {
    asked.push(request);
    return answers.shift() ?? done(asked.length === 1 ? FIX : SECOND_FIX);
  };

  const shell = () => ({
    fixSession,
    push: () =>
      fakeBranchPush({
        push: async (commit: string) => {
          if (rejected !== undefined) return { rejected };
          // As the real push: a commit that does not sit on the branch's tip is no fast-forward.
          if ((tip ?? w.head()) !== asked.at(-1)?.head) return { rejected: 'non-fast-forward' };
          pushed.push(commit);
          tip = commit;
          return undefined;
        },
        remoteTip: async () => tip ?? w.head(),
        secretScan: async (base: string, commit: string) => {
          scanned.push([base, commit]);
          return findings;
        },
        changedLines: async () => changed,
        touchedFiles: async () => changed.map(({ path }) => path),
        fileAt: async (_commit: string, path: string) =>
          path === '.foedrum/test-map.jsonc' ? { text: TEST_MAP } : undefined,
      }),
  });
  const serve = (): Promise<void> => w.serve(shell());

  const cli = (argv: string[], overrides: Partial<CliContext> = {}): Promise<CliResult> =>
    w.cli(argv, {
      brewers: () => ({
        brewers: brewers.map((name) => ({
          name,
          path: join(FOEDRUM_DEFAULTS, 'brewers', `${name}.md`),
        })),
        step: () => undefined,
      }),
      ...overrides,
    });
  const ok = (result: CliResult): void => assert.equal(result.exitCode, 0, result.stderr);
  const no = (result: CliResult, why: RegExp): void => {
    assert.notEqual(result.exitCode, 0, result.stdout);
    assert.match(result.stderr, why);
  };

  const order = (brewer = 'scrivener-docs', what = WHAT, overrides: Partial<CliContext> = {}) =>
    cli(['fix', w.target(), brewer, what], overrides);
  const approve = (commit = FIX, overrides: Partial<CliContext> = {}) =>
    cli(['fix', w.target(), '--approve', commit], overrides);
  const refuse = (why: string) => cli(['fix', w.target(), '--refuse', why]);
  const show = async (): Promise<string> => {
    const shown = await cli(['fix', w.target(), '--show']);
    ok(shown);
    return shown.stdout;
  };

  /** Serve has brewed the pull request, and the fix ordered on it has run. */
  const ran = async (brewer = 'scrivener-docs'): Promise<void> => {
    await w.serve();
    ok(await order(brewer));
    await serve();
    assert.equal(asked.length, 1, w.f.lines.join('\n'));
  };

  const events = () => w.f.store.eventsAfter(0).map(({ event }) => event);
  const logged = (): string =>
    events()
      .map((event) => JSON.stringify(event))
      .join('\n');
  const state = () => createCommandLog({ store: w.f.store, recipes: w.f.setup.recipes }).state();
  const url = (): string => `https://github.com/acme/web/pull/${w.number()}`;

  /** The approval of `commit` is refused, and serve pushes nothing. */
  const staysUnpushed = async (commit = FIX): Promise<void> => {
    const answer = await approve(commit);
    assert.notEqual(answer.exitCode, 0, answer.stdout);
    await serve();
    assert.deepEqual(pushed, []);
  };

  it("a fix runs the named brewer on the pull request's head with the text as its order", async () => {
    await ran('finer-fine');

    assert.equal(asked[0]?.batchId, '12-1');
    assert.equal(asked[0]?.pullRequest, url());
    assert.equal(asked[0]?.head, w.head());
    assert.equal(asked[0]?.brewer, 'finer-fine');
    assert.equal(asked[0]?.order, WHAT);
    assert.equal(asked[0]?.refusedWhy, undefined);
  });

  it('a fix after someone else pushed starts from their head', async () => {
    await w.serve();
    w.pushByHand();
    await w.serve();
    ok(await order());
    await serve();

    assert.equal(asked[0]?.head, handHead);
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
    changed = [{ path: 'test/price.test.js', lines: 8 }];
    await ran('gauger');
    ok(await approve());
    await serve();

    assert.deepEqual(pushed, [FIX]);
  });

  it('a fix of the gauger that changes a file of the code is not pushed', async () => {
    changed = [
      { path: 'test/price.test.js', lines: 8 },
      { path: 'src/price.js', lines: 1 },
    ];
    await ran('gauger');

    assert.match(await show(), /src\/price\.js/);
    await staysUnpushed();
  });

  it('a test that shows a real mistake ends the fix unpushed and names the mistake', async () => {
    const mistake = 'an order of exactly 100 euro pays full price';
    answers = [{ kind: 'mistake', mistake }];
    await ran('gauger');

    const shown = await show();
    assert.ok(shown.includes(mistake), shown);
    assert.match(shown, /nipper/);
    assert.match(shown, /send-back/);
    await staysUnpushed();
  });

  it('a fix that changes text a model reads is refused', async () => {
    changed = [{ path: '.foedrum/house-yeast/short-names.md', lines: 1 }];
    await ran();

    assert.match(await show(), /send-back/);
    await staysUnpushed();
  });

  it('a fix above the limit of changed lines is refused and names send-back', async () => {
    changed = [{ path: 'README.md', lines: 51 }];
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

    assert.deepEqual(pushed, []);
    const shown = await show();
    assert.ok(shown.includes(FIX), shown);
    assert.ok(shown.includes('+The flag.'), shown);
    assert.ok(shown.includes('scrivener-docs'), shown);
  });

  it('an approval of another commit is refused', async () => {
    await ran();

    no(await approve(SECOND_FIX), new RegExp(SECOND_FIX.slice(0, 7)));
    await serve();
    assert.deepEqual(pushed, []);
  });

  it('a change approved and not yet pushed takes no second answer', async () => {
    await ran();
    ok(await approve());

    no(await refuse('too late'), /waits for an answer/);
    await serve();
    assert.deepEqual(pushed, [FIX]);
  });

  it('a refused fix is tried once more with the reason, then ends with nothing on the branch', async () => {
    await ran();
    ok(await refuse('the flag is --as-json'));
    await serve();
    assert.equal(asked.length, 2, w.f.lines.join('\n'));
    assert.equal(asked[1]?.refusedWhy, 'the flag is --as-json');
    assert.equal(asked[1]?.order, WHAT);

    ok(await refuse('still wrong'));
    await serve();
    assert.equal(asked.length, 2);
    await staysUnpushed(SECOND_FIX);
    ok(await order());
  });

  it('an approved fix that holds a secret is not pushed', async () => {
    await ran();
    findings = [{ commit: FIX, place: 'README.md', line: 1, kind: 'GitHub token' }];
    const head = w.head();
    ok(await approve());
    await serve();

    assert.deepEqual(scanned.at(-1), [head, FIX]);
    assert.deepEqual(pushed, []);
    assert.match(await show(), /secret|GitHub token/i);
  });

  it("an approved fix is pushed as the batch's own and ends the verdict given before", async () => {
    await w.serve();
    ok(await w.ready());
    await w.serve();
    assert.equal(w.draft(), false, w.f.lines.join('\n'));
    ok(await order());
    await serve();
    ok(await approve());
    await serve();

    assert.deepEqual(pushed, [FIX]);
    assert.equal(pushedByBatch(state(), '12-1', FIX), true);
    w.pushByHand(FIX);
    await serve();
    assert.equal(w.draft(), true, w.f.lines.join('\n'));
    assert.equal(w.verdicts().length, 1);
    ok(await w.ready({ head: FIX, reviewed: 'the fix' }));
    await serve();
    assert.equal(w.draft(), false, w.f.lines.join('\n'));
  });

  it('a head that moved ends the fix unpushed', async () => {
    await ran();
    w.pushByHand();
    await serve();
    tip = handHead;
    await approve();
    await serve();

    assert.deepEqual(pushed, []);
    assert.match(await show(), /moved|another head/i);
  });

  it('a head that moved after the approval, which the log has not read, ends the fix', async () => {
    await ran();
    ok(await approve());
    tip = handHead;
    await serve();

    assert.deepEqual(pushed, []);
    assert.match(await show(), /moved|another head/i);
  });

  it('a push the remote rejects ends the fix unpushed, with what the remote said', async () => {
    await ran();
    rejected = 'the branch is not a fast-forward';
    ok(await approve());
    await serve();

    assert.deepEqual(pushed, []);
    assert.match(await show(), /not a fast-forward/);
    ok(await order());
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
    changed = [{ path: 'README.md', lines: 51 }];
    await ran();
    ok(await w.ready());
    await serve();

    const message = w.verdicts().at(-1) ?? '';
    assert.match(message, /ready to merge/);
    assert.doesNotMatch(message, /Fixed:/);
  });

  it('records the order, the brewer, the commit, the refusal, the approval and who gave them', async () => {
    await w.serve();
    ok(await order('scrivener-docs', WHAT, { user: () => 'cas' }));
    await serve();
    ok(await cli(['fix', w.target(), '--refuse', 'the flag is --as-json'], { user: () => 'dee' }));
    await serve();
    ok(await approve(SECOND_FIX, { user: () => 'bea' }));
    await serve();

    const by = (name: string): string =>
      events()
        .filter((event) => 'by' in event && event.by === name)
        .map((event) => JSON.stringify(event))
        .join('\n');
    assert.ok(by('cas').includes(WHAT), logged());
    assert.ok(by('cas').includes('scrivener-docs'), logged());
    assert.ok(by('dee').includes('the flag is --as-json'), logged());
    assert.ok(by('bea').includes(SECOND_FIX), logged());
  });

  it('a line of an order that looks like a secret reaches neither the brewer nor the log', async () => {
    const key = ['ghp', 'a1B2'.repeat(9)].join('_');
    await w.serve();
    ok(await order('scrivener-docs', `${WHAT}\n${key}`));
    await serve();

    assert.ok(asked[0]?.order.includes(WHAT), asked[0]?.order);
    assert.ok(!asked[0]?.order.includes(key));
    assert.ok(!logged().includes(key));
  });

  it('a line of a refusal that looks like a secret reaches neither the brewer nor the log', async () => {
    const key = ['ghp', 'c3D4'.repeat(9)].join('_');
    await ran();
    ok(await refuse(`the flag is wrong\n${key}`));
    await serve();

    assert.match(asked[1]?.refusedWhy ?? '', /the flag is wrong/);
    assert.ok(!asked[1]?.refusedWhy?.includes(key));
    assert.ok(!logged().includes(key));
  });

  it('a secret in the mistake the gauger names is left out of the log', async () => {
    const key = ['ghp', 'e5F6'.repeat(9)].join('_');
    answers = [{ kind: 'mistake', mistake: `the total is wrong\n${key}` }];
    await ran('gauger');

    assert.match(await show(), /the total is wrong/);
    assert.ok(!logged().includes(key));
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
    answers = [{ kind: 'unchanged' }];
    await ran();

    assert.match(await show(), /no change|changed nothing|nothing changed/i);
    ok(await order());
  });

  it('a fix whose session fails ends with its reason', async () => {
    answers = [{ kind: 'failed', reason: 'the model was overloaded' }];
    await ran();
    await serve();

    assert.equal(asked.length, 1);
    assert.match(await show(), /the model was overloaded/);
    ok(await order());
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
    assert.deepEqual(asked, []);
    assert.match(await show(), /stopped/i);
    ok(await order());
  });

  it('a fix waits at the limit it shares with the review sessions', async () => {
    w.f.setup = webSetup(w.f.dir.path, { reviewConcurrency: 1 });
    const reviews = heldReviews();
    await w.serve();
    await w.review();
    let tick = 0;
    let atLimit: number | undefined;
    await w.serve(
      { ...shell(), reviewSession: reviews.reviewSession },
      {
        each: async () => {
          tick++;
          if (tick === 3) ok(await order());
          if (tick === 9) {
            atLimit = asked.length;
            reviews.end(0);
          }
        },
      },
    );

    assert.equal(reviews.asked.length, 1);
    assert.equal(atLimit, 0, w.f.lines.join('\n'));
    assert.equal(asked.length, 1, w.f.lines.join('\n'));
  });

  it('a review waits while a fix fills the limit they share', async () => {
    w.f.setup = webSetup(w.f.dir.path, { reviewConcurrency: 1 });
    const reviews = heldReviews();
    let endFix: (result: FixResult) => void = () => {};
    const held: FixRequest[] = [];
    await w.serve();
    ok(await order());
    let tick = 0;
    let whileFixing: number | undefined;
    await w.serve(
      {
        ...shell(),
        reviewSession: reviews.reviewSession,
        fixSession: (request) => {
          held.push(request);
          return new Promise((resolve) => {
            endFix = resolve;
          });
        },
      },
      {
        each: async () => {
          tick++;
          if (tick === 3) await w.review();
          if (tick === 9) {
            whileFixing = reviews.asked.length;
            endFix({ kind: 'unchanged' });
          }
        },
      },
    );

    assert.equal(held.length, 1, w.f.lines.join('\n'));
    assert.equal(whileFixing, 0, w.f.lines.join('\n'));
    assert.equal(reviews.asked.length, 1, w.f.lines.join('\n'));
  });

  it('a fix takes no brewing slot', async () => {
    await w.serve();
    w.order(13);
    // The brewer of 13-1 runs until serve stops, so the one brewing slot stays taken.
    const busy: ServeShell['runner'] = () => ({
      start: () => {
        let stop: () => void = () => {};
        const ended = new Promise<AttemptEnd>((resolve) => {
          stop = () =>
            resolve({ ending: { kind: 'failed', retryable: false, reason: 'serve stopped' } });
        });
        return { ended, stop: () => stop() };
      },
      progress: () => undefined,
    });
    ok(await order());
    let brewing: string | undefined;
    await w.serve(
      {
        ...shell(),
        runner: busy,
        fixSession: (request, signal) => {
          brewing = state().batches.get('13-1')?.lane.kind;
          return fixSession(request, signal);
        },
      },
      {},
    );

    assert.equal(asked.length, 1, w.f.lines.join('\n'));
    assert.equal(brewing, 'brewing', w.f.lines.join('\n'));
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
    assert.deepEqual(pushed, []);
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
    assert.deepEqual(pushed, []);
  });

  it('the Barkeeper orders a fix only with the right fix or after the engineer confirms', async () => {
    await w.serve();
    const barkeeper = { surface: BARKEEPER };
    const typed = ['fix', w.target(), 'scrivener-docs', WHAT, '--reason', REASON];

    no(await cli(typed, barkeeper), /right|foedrum once|grant/i);
    await serve();
    assert.deepEqual(asked, []);

    ok(await cli(['once', ...typed], barkeeper));
    await serve();
    assert.equal(asked.length, 1, w.f.lines.join('\n'));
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
    assert.deepEqual(pushed, []);
    ok(await cli(['grant', 'fix']));
    ok(await cli(typed, barkeeper));
    await serve();
    assert.deepEqual(pushed, [FIX]);
  });
});
