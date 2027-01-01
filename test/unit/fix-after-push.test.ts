// What a pushed small fix leaves behind it: what the merge brief then says, which records of
// someone else's push still count, and a text of Foedrum's own that no fix may change.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { ServeShell } from '../../src/cli/serve.ts';
import { effectKey } from '../../src/engine/effect-key.ts';
import { fixChangeRefusal } from '../../src/engine/fix-change.ts';
import { fixKey } from '../../src/engine/fixes.ts';
import { type Batch, fold, type State } from '../../src/engine/fold.ts';
import { outdatedBriefs } from '../../src/engine/merge-brief.ts';
import { mergeBriefEffects } from '../../src/engine/merge-brief-post.ts';
import { someoneElsePushed } from '../../src/engine/pull-request.ts';
import type { Event } from '../../src/schemas/events.ts';
import { eventBuilders } from '../helpers/events.ts';
import { fakeRecipe, fakeRecipes } from '../helpers/fake-recipes.ts';
import { FIX, fixBrewery, SECOND_FIX, WHAT } from '../helpers/fix-fixture.ts';
import {
  checksFinished,
  firstHead,
  fixPullRequest,
  fixRound,
  openedOnTap,
  passedCheck,
  secondHead,
} from '../helpers/open-pull-request.ts';

const URL = 'https://github.com/acme/web/pull/1';
const OPENED = '12'.repeat(20);
const THEIRS = '56'.repeat(20);
const LATER = '78'.repeat(20);

describe('the merge brief after a small fix', () => {
  const fix = fixBrewery();
  const { w, shell, serve, ok, approve, ran } = fix;

  // The fake gives a comment no node id, so hiding the outdated brief would fail every pass: the
  // comment reads as deleted instead.
  const fetch: typeof globalThis.fetch = async (input, init) =>
    (init?.method ?? 'GET') === 'GET' && /\/repos\/acme\/web\/issues\/comments\/\d/.test(`${input}`)
      ? new Response('{"message":"Not Found"}', { status: 404 })
      : w.f.api.fetch(input, init);

  const brief = (): string =>
    w.comments().findLast((body) => body.includes('### Merge?')) ?? assert.fail('no brief');

  it('names the fix, and the sensitive files of the head it left', async () => {
    w.f.setup = {
      ...w.f.setup,
      repositories: w.f.setup.repositories.map((each) => ({
        ...each,
        sensitivePaths: ['src/**'],
      })),
    };
    fix.changed = [{ path: 'src/price.js', lines: 2 }];
    await ran();
    assert.doesNotMatch(brief(), /src\/price\.js/);
    ok(await approve());
    await serve();
    w.pushByHand(FIX);
    await w.serve({ ...shell(), fetch } as Partial<ServeShell>);

    const text = brief();
    assert.ok(text.includes('@ `1f1f1f1f`'), text);
    assert.ok(
      text.includes(`- A small fix, by scrivener-docs: ${WHAT}: it pushed \`1f1f1f1f\`.`),
      text,
    );
    assert.doesNotMatch(text, /- Nothing\./);
    assert.match(text, /src\/price\.js/);
  });
});

describe('the small fixes the merge brief lists under what changed', () => {
  /** The records of `count` small fixes pushed on the push of `round`. */
  const fixes = (round: number, count: number): Event[] =>
    Array.from({ length: count }, (_, at) => {
      const commit = at.toString(16).padStart(40, '1');
      const recorded = (what: string | undefined, result: unknown): Event =>
        eventBuilders['effect.applied']({
          key: effectKey.encode(fixKey('b1', at + 1, what)),
          result,
        });
      return [
        recorded(undefined, {
          pullRequest: fixPullRequest,
          head: secondHead,
          brewer: 'nipper',
          order: `word ${at + 1}`,
        }),
        recorded('change.1', { commit, patch: '+a word' }),
        recorded('answer.1', { commit }),
        recorded('end', { kind: 'pushed', repo: 'acme/api', round, commit }),
      ];
    }).flat();

  /** The brief of `events`, once the checks of `head` passed. */
  const briefOf = async (events: readonly Event[], head: string): Promise<string> => {
    const bodies: string[] = [];
    const effects = mergeBriefEffects({
      host: {
        find: async () => undefined,
        create: async (_repo, _number, body) => bodies.push(body),
        title: async () => 'Add a --json flag',
        hidden: async () => 'gone',
        hide: async () => 'gone',
      },
      recipes: fakeRecipes({ ale: fakeRecipe({ steps: ['plan'] }) }),
      redProof: () => undefined,
    });
    const state = fold([...events, checksFinished('b1', head, [passedCheck])]);
    for (const key of effects.due(state, 'b1')) {
      await effects.target.apply(effectKey.encode(key));
    }
    return bodies[0] ?? assert.fail('no brief');
  };

  it('stand under the round whose push they were pushed on', async () => {
    const events = [...openedOnTap(), ...fixRound('b1', firstHead, secondHead), ...fixes(2, 1)];

    const text = await briefOf(events, '0'.padStart(40, '1'));

    assert.match(text, /\n- Round 2: [^\n]*\n- A small fix, by nipper: word 1: /);
  });

  it('are counted past the thirtieth line', async () => {
    const text = await briefOf([...openedOnTap(), ...fixes(1, 31)], '1e'.padStart(40, '1'));

    assert.match(text, /: word 30: [^\n]*\n- and 1 more\n/);
    assert.doesNotMatch(text, /word 31/);
  });
});

describe('a record of someone else’s push, once small fixes followed it', () => {
  const recorded = (what: string | undefined, n: number, result: unknown): [string, unknown] => [
    effectKey.encode(fixKey('b1', n, what)),
    result,
  ];
  const pushedFix = (n: number, commit: string): [string, unknown][] => [
    recorded(undefined, n, { pullRequest: URL, head: THEIRS, brewer: 'nipper', order: 'a word' }),
    recorded('change.1', n, { commit, patch: '+a word' }),
    recorded('answer.1', n, { commit }),
    recorded('end', n, { kind: 'pushed', repo: 'acme/web', round: 1, commit }),
  ];
  const push = { branch: 'foedrum/b1/acme.web', commit: OPENED, from: 'attempt' };

  /** A batch with the fixes `pushed`, whose base check beside `head` found the branch moved. */
  const found = (head: string, pushed: readonly string[]) => {
    const effects = new Map<string, unknown>([
      [effectKey.encode({ batchId: 'b1', effect: 'push' }), push],
      ...pushed.flatMap((commit, at) => pushedFix(at + 1, commit)),
    ]);
    const batch = {
      id: 'b1',
      baseChecks: [{ pullRequest: URL, head, branchMoved: THEIRS }],
    } as unknown as Batch;
    return { effects, state: { effects, batches: new Map() } as unknown as State, batch };
  };
  const counts = (head: string, pushed: readonly string[]): boolean => {
    const { state, batch } = found(head, pushed);
    return someoneElsePushed(state, batch, URL);
  };

  it('counts while no fix was pushed', () => {
    assert.equal(counts(OPENED, []), true);
  });

  it('counts no more once a fix was pushed beside the head it was found at', () => {
    assert.equal(counts(OPENED, [FIX]), false);
  });

  it('counts no more when it was found beside an earlier fix than the latest', () => {
    assert.equal(counts(FIX, [FIX, SECOND_FIX]), false);
  });

  it('counts when it was found beside the latest fix, or a head pushed after it', () => {
    assert.equal(counts(SECOND_FIX, [FIX, SECOND_FIX]), true);
    assert.equal(counts(LATER, [FIX]), true);
  });

  it('leaves the merge brief of the fixed head in place', () => {
    const { effects, state, batch } = found(OPENED, [FIX]);
    effects.set(effectKey.encode({ batchId: 'b1', effect: 'brief.1' }), {
      comment: 1,
      pullRequest: URL,
      head: FIX,
      digest: '0'.repeat(16),
    });

    assert.deepEqual(outdatedBriefs(state, batch), []);
  });
});

describe('a small fix of a text of Foedrum’s own', () => {
  it('is refused for the guide the Barkeeper starts with, not for a file beside it', () => {
    const refusal = (path: string) => fixChangeRefusal([{ path, lines: 1 }], 50);

    assert.match(refusal('defaults/barkeeper/guide.md') ?? '', /send-back/);
    assert.equal(refusal('docs/defaults/barkeeper/guide.md'), undefined);
    assert.equal(refusal('defaults/barkeeper/guide.md.orig'), undefined);
  });
});
