// A pilot batch's findings through wireDriver (#1981): the writeFindings step commits them to the
// Brewery's foedrum/pilot/<n>, pushes after the scan and comments on the Brewery issue <n>; where
// the shell gives no clone of the Brewery, the comment alone holds them. The Brewery's clone and the
// target repository's are fakes of their own, so a commit or push of the wrong one shows. The batch
// is played up to its writeFindings attempt by `decide`, so no brewer runs and no process starts.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { wireDriver } from '../../src/cli/driver-wiring.ts';
import type { ServeShell } from '../../src/cli/serve.ts';
import { type Command, type Context, decide } from '../../src/engine/decide.ts';
import { effectKey } from '../../src/engine/effect-key.ts';
import { fold } from '../../src/engine/fold.ts';
import { orderEffects } from '../../src/engine/issue-claims.ts';
import type { ChangedFile } from '../../src/engine/learning-changes.ts';
import type { LearningWorktree } from '../../src/engine/learning-pull-requests.ts';
import { loadRecipes } from '../../src/engine/recipe-files.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import type { Event } from '../../src/schemas/events.ts';
import { MAX_FINDING, PILOT_FINDINGS } from '../../src/schemas/pilot-findings.ts';
import { brewerText, recipeText } from '../helpers/brewery-files.ts';
import { eventBuilders, recipeChosenBy } from '../helpers/events.ts';
import { auditsScan } from '../helpers/fake-audits-scan.ts';
import { fakeBranchPush } from '../helpers/fake-branch-push.ts';
import { fakeGitHubApi } from '../helpers/fake-github-api.ts';
import { findingsDoc } from '../helpers/pilot-findings.ts';
import { scopeDoc } from '../helpers/pilot-scope.ts';
import { brewerStep } from '../helpers/recipe-steps.ts';
import { serveFixture, t0 } from '../helpers/serve-fixture.ts';

const FILE_COMMIT = '6'.repeat(40);
const BASE_TIP = 'b'.repeat(40);
const REMOTE_TIP = 'd'.repeat(40);
/** The most characters GitHub takes of a comment. */
const COMMENT_LIMIT = 65_536;

const brewer = (name: string, doc: string, schema: string) => ({
  path: `brewers/${name}.md`,
  text: brewerText(name, { output: { doc, schema } }),
});

/** The pilot recipe: scope, trial and the engine's writing of what the trial found. */
const pilotRecipes = () => {
  const loaded = loadRecipes({
    recipes: [
      {
        path: 'recipes/pilot.jsonc',
        text: recipeText('pilot', [
          brewerStep('formulate', 'scoper'),
          brewerStep('trial', 'prober'),
          { action: 'writeFindings' },
        ]),
      },
    ],
    brewers: [
      brewer('scoper', 'scope.md', 'pilotScope'),
      brewer('prober', 'findings.md', PILOT_FINDINGS),
    ],
  });
  assert.ok(loaded.valid, loaded.valid ? '' : loaded.problems.join('\n'));
  return loaded;
};

/** A scope of `count` points; point n is to measure the lookup of route n. */
const scopeFor = (count: number) =>
  scopeDoc(
    ...Array.from(
      { length: count },
      (_, i) => [`Measure the lookup of route ${i + 1}`, 'about 5k'] as const,
    ),
  );

type Finding = { point: number; text: string };

const found: readonly Finding[] = [
  { point: 1, text: 'FOUND-one the cache saves a third of the time' },
  { point: 2, text: 'FOUND-two the slowest query reads every row' },
  { point: 3, text: 'FOUND-three the index is never read' },
];

// Out of order and with gaps: no point's number is its finding's place, in the list or sorted.
const gapped: readonly Finding[] = [
  { point: 4, text: 'FOUND-four the cache saves a third of the time' },
  { point: 5, text: 'FOUND-five the slowest query reads every row' },
  { point: 2, text: 'FOUND-two the index is never read' },
];

/**
 * The number of the point last named before `text` in `shown`, as `point n` or by the scope's text
 * of the point, which names route n.
 */
const pointNamedBefore = (shown: string, text: string): number | undefined => {
  const at = shown.indexOf(text);
  assert.ok(at >= 0, `${text} is left out:\n${shown}`);
  const named = [...shown.slice(0, at).matchAll(/\b(?:point|route)\W{0,4}(\d+)/gi)].at(-1);
  return named === undefined ? undefined : Number(named[1]);
};

// What each session took, 111, 222 and 444 tokens: only all of them, every kind, make 777.
const usageOf = (
  inputTokens: number,
  outputTokens: number,
  cacheReadTokens: number,
  cacheWriteTokens: number,
) => ({ inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens });
const scopeUsage = usageOf(100, 8, 2, 1);
const firstUsage = usageOf(200, 16, 4, 2);
const lastUsage = usageOf(400, 32, 8, 4);
const receipt = { complete: true, turns: 1, edits: 0, toolErrors: [], denied: [] };

interface Played {
  /** A claimed issue of the target repository, or an order that is a Brewery issue of its own. */
  claimed?: boolean;
  findings?: readonly Finding[];
  /** The out doc of the trial that succeeded; by default a done one with `findings`. */
  trialOutput?: unknown;
  /** Whether a first attempt of the scope, or of the trial, ended blocked and was retried. */
  scopedTwice?: boolean;
  triedTwice?: boolean;
}

/**
 * The events of a pilot batch up to its running writeFindings attempt. A claimed one is issue 7 of
 * acme/web with the Brewery issue 12 as its order; the other is the Brewery issue 13.
 */
const played = (context: Context, options: Played) => {
  const { claimed = true, findings = found, scopedTwice = false, triedTwice = true } = options;
  const batchId = claimed ? 'web-7' : '13-1';
  const by = { by: 'ann', via: 'comment' } as const;
  const started = (stepId: string, attempt = 1) =>
    eventBuilders['step.started']({
      at: t0.toISOString(),
      batchId,
      stepId,
      attempt,
    });
  const events: Event[] = [
    eventBuilders['batch.ordered']({
      batchId,
      order: claimed ? { issue: 7, repo: 'acme/web' } : { issue: 13 },
      routeBy: '2026-12-31T00:00:00.000Z',
    }),
    recipeChosenBy.label({ batchId, recipe: 'pilot', reason: 'label' }),
    ...(claimed
      ? [
          eventBuilders['effect.applied']({
            key: effectKey.encode({ batchId, effect: orderEffects.open }),
            result: 12,
          }),
        ]
      : []),
    eventBuilders['step.scheduled']({
      batchId,
      stepId: 'formulate',
      attempt: 1,
      deadlineAt: '2026-10-17T12:30:00.000Z',
    }),
    started('formulate'),
  ];
  const run = (command: Command): void => {
    const decision = decide(fold([...events]), command, context);
    assert.ok(decision.kind === 'accepted', JSON.stringify(decision));
    events.push(...decision.events);
  };
  const finish = (
    stepId: string,
    attempt: number,
    output: unknown,
    usage: ReturnType<typeof usageOf>,
  ) =>
    run({
      kind: 'finish',
      batchId,
      stepId,
      attempt,
      ending: { kind: 'succeeded', output: output as null },
      usage,
      receipt,
    });
  const blockedThenRetried = (stepId: string, usage: ReturnType<typeof usageOf>) => {
    run({
      kind: 'finish',
      batchId,
      stepId,
      attempt: 1,
      ending: { kind: 'blocked', blockerKind: 'environment', summary: 'The registry was down' },
      usage,
      receipt,
    });
    run({ kind: 'retry', batchId, ...by });
    events.push(started(stepId, 2));
  };

  if (scopedTwice) blockedThenRetried('formulate', firstUsage);
  const scope = scopeFor(Math.max(...findings.map(({ point }) => point)));
  finish('formulate', scopedTwice ? 2 : 1, scope, scopeUsage);
  run({ kind: 'approve', batchId, ...by });
  events.push(started('trial'));
  if (triedTwice) blockedThenRetried('trial', firstUsage);
  finish('trial', triedTwice ? 2 : 1, options.trialOutput ?? findingsDoc(findings), lastUsage);
  events.push(started('write-findings'));
  return { batchId, events };
};

interface CloneOptions {
  /** The tip of every branch on the remote; none while the branch is not there. */
  tip?: string;
  /** What the scan answers instead of reading the commit. */
  scanFinds?: boolean;
  /** Why the remote refuses the push. */
  rejects?: string;
  /** Whether the first push lands and then throws, as for a run killed before it recorded it. */
  diesAfterPush?: boolean;
}

/** A clone with its worktrees and its push, noting what was done with it. */
const fakeClone = (options: CloneOptions = {}) => {
  const opened: string[] = [];
  const written: ChangedFile[] = [];
  const messages: string[] = [];
  const pushes: string[] = [];
  const replaces: string[] = [];
  /** `scan <from> <to>` and `push <commit>`, in the order they came. */
  const log: string[] = [];
  const remote = new Map<string, string>();
  let died = false;
  const worktree: LearningWorktree = {
    open: async (branch) => {
      opened.push(branch);
      return `/learning/${branch}`;
    },
    write: async (_path, files) => {
      written.push(...files);
    },
    read: async () => undefined,
    commit: async (_path, message) => {
      messages.push(message);
      // A commit made again has an id of its own, as git's has.
      return messages.length === 1 ? FILE_COMMIT : String(messages.length).repeat(40);
    },
  };
  const push = fakeBranchPush({
    remoteTip: async (branch) => remote.get(branch) ?? options.tip,
    secretScan: async (from, to) => {
      log.push(`scan ${from} ${to}`);
      if (options.scanFinds === true) {
        return [{ commit: to, place: 'the findings', kind: 'long hexadecimal string' }];
      }
      const files = Object.fromEntries(written.map(({ path, text }) => [path, text]));
      return auditsScan(to, messages.join('\n'), files);
    },
    push: async (commit, branch) => {
      log.push(`push ${commit}`);
      pushes.push(`${commit} ${branch}`);
      if (options.rejects !== undefined) return { rejected: options.rejects };
      remote.set(branch, commit);
      if (options.diesAfterPush === true && !died) {
        died = true;
        throw new Error('killed after the push landed');
      }
      return undefined;
    },
    replace: async (commit, branch) => {
      replaces.push(`${commit} ${branch}`);
    },
  });
  return { worktree, push, opened, written, messages, pushes, replaces, log };
};

describe('wireDriver: the writeFindings action of a pilot (#1981)', () => {
  const f = serveFixture();

  interface Brewed extends Played {
    /** Whether the shell gives a clone of the Brewery. */
    clone?: boolean;
    brewery?: CloneOptions;
    /** Whether GitHub makes the findings comment and its answer is then lost, once. */
    losesAnswer?: boolean;
  }

  /** The batch driven for eight ticks from its running writeFindings attempt. */
  const brewed = async (options: Brewed = {}) => {
    const { clone = true } = options;
    const loaded = pilotRecipes();
    const setup = { ...f.setup, recipes: loaded.recipes, brewers: loaded.brewers };
    const store = openSqliteEventStore(':memory:');
    const context: Context = {
      now: t0,
      reminderMs: 48 * 3_600_000,
      routingMs: 3_600_000,
      recipes: loaded.recipes,
    };
    const { batchId, events } = played(context, options);
    store.replay(events);

    const issue = (number: number) => ({
      number,
      labels: [],
      author: 'ann',
      title: 'Try a cache',
      body: 'Try a cache.',
    });
    const api = fakeGitHubApi({
      login: 'ann',
      issues: { 'acme/brewery': [issue(12), issue(13)], 'acme/web': [issue(7)] },
    });
    let lost = false;
    const fetch: typeof globalThis.fetch = async (input, init) => {
      const answer = await api.fetch(input, init);
      const url = String(input instanceof Request ? input.url : input);
      const posted = init?.method === 'POST' && url.endsWith('/comments');
      if (options.losesAnswer === true && !lost && posted) {
        if (String(init?.body).includes('write-findings')) {
          lost = true;
          throw new Error('the answer was lost');
        }
      }
      return answer;
    };

    const brewery = fakeClone(options.brewery);
    const target = fakeClone();
    const learning: Pick<ServeShell, 'learning'> = clone
      ? {
          learning: {
            brewery: () => ({ worktree: brewery.worktree, push: brewery.push, base: 'main' }),
            repository: () => ({ worktree: target.worktree, push: target.push }),
          },
        }
      : {};
    let minutes = 0;
    const shell = f.shell({
      fetch,
      clock: () => new Date(t0.getTime() + minutes * 60_000),
      openStore: () => store,
      push: () => target.push,
      ...learning,
    });
    const reports: unknown[] = [];
    const { driver } = await wireDriver(
      setup,
      shell,
      { lock: f.lock },
      { takes: () => true, say: () => {}, report: (each) => reports.push(each) },
    );
    for (; minutes < 8; minutes++) {
      await driver.tick();
      await driver.applyEffects();
    }

    const batch = driver.state().batches.get(batchId) ?? assert.fail(`no batch ${batchId}`);
    const attempt = batch.steps.get('write-findings')?.attempts.get(1);
    const commentsOn = (where: string) =>
      (api.comments.get(where) ?? []).map(({ body }) => body as string);
    const number = batchId === 'web-7' ? 12 : 13;
    const marker = `<!-- foedrum:["${batchId}","write-findings",1,`;
    const comments = commentsOn(`acme/brewery#${number}`).filter((body) => body.includes(marker));
    return {
      brewery,
      target,
      batch,
      outcome: attempt?.phase === 'finished' ? attempt.outcome : undefined,
      /** The findings comments on the Brewery issue. */
      comments,
      /** Whether the answer to a comment was in fact lost. */
      answerLost: lost,
      /** The one findings comment there is. */
      comment: () => {
        assert.equal(comments.length, 1, `${comments.length} findings comments: ${reports}`);
        return comments[0] ?? '';
      },
      onTarget: commentsOn('acme/web#7'),
    };
  };

  /** The one file written in the Brewery's clone. */
  const fileOf = ({ written }: ReturnType<typeof fakeClone>): ChangedFile => {
    assert.equal(written.length, 1, JSON.stringify(written.map(({ path }) => path)));
    return written[0] ?? assert.fail('no file was written');
  };

  const succeeded = (run: Awaited<ReturnType<typeof brewed>>): void => {
    assert.equal(run.outcome?.kind, 'succeeded', JSON.stringify(run.outcome));
    assert.ok(!['brewing', 'stuck'].includes(run.batch.lane.kind), run.batch.lane.kind);
  };

  it("commits and pushes in the Brewery's clone alone, to foedrum/pilot/ and the number of the Brewery issue", async () => {
    const run = await brewed();
    succeeded(run);
    assert.deepEqual(run.brewery.opened, ['foedrum/pilot/12']);
    assert.equal(run.brewery.messages.length, 1);
    assert.deepEqual(run.brewery.pushes, [`${FILE_COMMIT} foedrum/pilot/12`]);
    const { target } = run;
    assert.deepEqual(
      [target.opened, target.written, target.messages, target.pushes, target.replaces],
      [[], [], [], [], []],
    );
  });

  it('names the branch after a Brewery order by its own number', async () => {
    const run = await brewed({ claimed: false });
    succeeded(run);
    assert.deepEqual(run.brewery.pushes, [`${FILE_COMMIT} foedrum/pilot/13`]);
    assert.match(fileOf(run.brewery).path, /(?<!\d)13(?!\d)/);
  });

  it('writes every finding to one file whose path comes from the number', async () => {
    const { brewery } = await brewed();
    const { path, text } = fileOf(brewery);
    assert.match(path, /(?<!\d)12(?!\d)/);
    assert.doesNotMatch(path, /(?<!\d)7(?!\d)/);
    for (const finding of found) assert.ok(text.includes(finding.text), text);
  });

  it('names each finding by its own point in the file, for points out of order with gaps', async () => {
    const run = await brewed({ findings: gapped });
    succeeded(run);
    const { text } = fileOf(run.brewery);
    for (const finding of gapped) {
      assert.equal(pointNamedBefore(text, finding.text), finding.point, text);
    }
  });

  it('keeps each finding whole in the file, with a finding of the longest text for each of 20 points', async () => {
    const findings = Array.from({ length: 20 }, (_, i) => ({
      point: i + 1,
      text: `${'x'.repeat(MAX_FINDING - 8)} END-${String(i + 1).padStart(2, '0')}x`,
    }));
    const run = await brewed({ findings });
    succeeded(run);
    const { text } = fileOf(run.brewery);
    for (const finding of findings) {
      assert.ok(text.includes(finding.text), `point ${finding.point} is cut or left out`);
    }
    assert.ok(run.comment().length <= COMMENT_LIMIT, `${run.comment().length} characters`);
  });

  it('commits the findings with a message that names no tool or model as its author', async () => {
    const { brewery } = await brewed();
    const [message = ''] = brewery.messages;
    assert.match(message, /\S/);
    assert.doesNotMatch(message, /co-authored-by|generated with/i);
  });

  it('comments once on the Brewery issue with a link to the file at the pushed commit', async () => {
    const run = await brewed();
    const comment = run.comment();
    const { path } = fileOf(run.brewery);
    // By the commit, not the branch: a later pilot of the issue moves the branch on.
    assert.match(comment, /https:\/\/github\.com\/acme\/brewery\/blob\//i);
    assert.ok(comment.includes(`/blob/${FILE_COMMIT}/${path.replace(/^\//, '')}`), comment);
    assert.ok(!run.onTarget.some((body) => body.includes('FOUND-')), run.onTarget.join('\n'));
  });

  it("counts the trial's two attempts as 2 rounds, and the tokens of every session", async () => {
    const comment = (await brewed()).comment();
    assert.match(comment, /\b2 rounds\b|\brounds\W{1,4}2\b/i);
    assert.match(comment, /\b777 tokens\b|\btokens\W{1,4}777\b/i);
  });

  it('counts one round after one trial attempt, however many attempts the scope took', async () => {
    const comment = (await brewed({ scopedTwice: true, triedTwice: false })).comment();
    assert.match(comment, /\b1 round\b|\brounds\W{1,4}1\b/i);
    // The blocked first attempt of the scope spent its tokens too.
    assert.match(comment, /\b777 tokens\b|\btokens\W{1,4}777\b/i);
  });

  for (const [what, tip, from] of [
    ["from the base's tip while the branch is not on the remote", undefined, BASE_TIP],
    ["from the branch's tip on the remote", REMOTE_TIP, REMOTE_TIP],
  ] as const) {
    it(`scans what the push sends ${what}, then pushes, never by force`, async () => {
      const { brewery } = await brewed({ brewery: tip === undefined ? {} : { tip } });
      assert.deepEqual(brewery.log, [`scan ${from} ${FILE_COMMIT}`, `push ${FILE_COMMIT}`]);
      assert.deepEqual(brewery.replaces, []);
    });
  }

  /** What the batch waits on after a blocked ending: its blocker kind and summary. */
  const blockedOn = ({ batch }: Awaited<ReturnType<typeof brewed>>) => {
    const { lane } = batch;
    assert.ok(lane.kind === 'stuck' && lane.reason.kind === 'blocked', JSON.stringify(lane));
    return lane.reason;
  };

  it('pushes nothing, comments no findings and ends blocked when the scan finds something', async () => {
    const run = await brewed({ brewery: { scanFinds: true } });
    assert.deepEqual(run.brewery.pushes, []);
    assert.deepEqual(run.comments, []);
    assert.equal(blockedOn(run).blockerKind, 'environment');
  });

  it('comments no findings and ends blocked when the remote refuses the push', async () => {
    const run = await brewed({ brewery: { rejects: 'the branch is protected' } });
    assert.deepEqual(run.comments, []);
    const reason = blockedOn(run);
    assert.equal(reason.blockerKind, 'environment');
    assert.match(reason.summary, /the branch is protected/);
  });

  it('pushes once when the run stopped after the push landed and before it was recorded', async () => {
    const run = await brewed({ brewery: { diesAfterPush: true } });
    succeeded(run);
    assert.equal(run.brewery.messages.length, 1);
    assert.deepEqual(run.brewery.pushes, [`${FILE_COMMIT} foedrum/pilot/12`]);
    assert.equal(run.comments.length, 1);
  });

  it('comments once when the answer to its comment is lost', async () => {
    const run = await brewed({ losesAnswer: true });
    succeeded(run);
    assert.ok(run.answerLost, 'no answer was lost');
    assert.equal(run.brewery.pushes.length, 1);
    assert.equal(run.comments.length, 1);
  });

  const looksKey = ['ghp', 'B'.repeat(36)].join('_');
  const leaky: readonly Finding[] = [
    { point: 1, text: 'FOUND-one the cache saves a third of the time' },
    { point: 2, text: `FOUND-two the header carries ${looksKey}` },
    { point: 3, text: 'FOUND-three the index is never read' },
  ];

  it('leaves what looks like a secret out of the file and the comment, and still pushes', async () => {
    const run = await brewed({ findings: leaky });
    succeeded(run);
    const { text } = fileOf(run.brewery);
    // The finding goes whole: escaping would hide its key from a search for the key as written.
    assert.ok(!text.includes(looksKey) && !text.includes('FOUND-two'), text);
    assert.match(text, /left out/);
    assert.ok(text.includes('FOUND-one') && text.includes('FOUND-three'), text);
    const comment = run.comment();
    assert.ok(!comment.includes(looksKey) && !comment.includes('FOUND-two'), comment);
    assert.equal(run.brewery.pushes.length, 1);
  });

  it('writes nothing and comments no findings when the trial left no findings to read', async () => {
    const trialOutput = { status: 'done', summary: 'Tried the pilot', assumptions: [] };
    const run = await brewed({ trialOutput });
    assert.ok(run.outcome !== undefined, 'the writeFindings attempt has not ended');
    assert.notEqual(run.outcome.kind, 'succeeded');
    assert.deepEqual([run.brewery.written, run.brewery.pushes, run.comments], [[], [], []]);
  });

  describe('where the shell gives no clone of the Brewery', () => {
    it('comments each finding and says they are not committed, and commits and pushes nothing', async () => {
      const run = await brewed({ clone: false });
      succeeded(run);
      const comment = run.comment();
      for (const finding of found) assert.ok(comment.includes(finding.text), comment);
      assert.match(comment, /not committed/i);
      assert.doesNotMatch(comment, /\/blob\/|foedrum\/pilot\//);
      assert.match(comment, /\b2 rounds\b|\brounds\W{1,4}2\b/i);
      assert.match(comment, /\b777 tokens\b|\btokens\W{1,4}777\b/i);
      const { target } = run;
      assert.deepEqual(
        [target.opened, target.written, target.messages, target.pushes, target.replaces],
        [[], [], [], [], []],
      );
    });

    it('names each finding by its own point in the comment, for points out of order with gaps', async () => {
      const run = await brewed({ clone: false, findings: gapped });
      succeeded(run);
      const comment = run.comment();
      for (const finding of gapped) {
        assert.equal(pointNamedBefore(comment, finding.text), finding.point, comment);
      }
    });

    it('leaves the finding that looks like a secret out of the comment, and keeps the others', async () => {
      const comment = (await brewed({ clone: false, findings: leaky })).comment();
      assert.ok(!comment.includes(looksKey) && !comment.includes('FOUND-two'), comment);
      assert.match(comment, /left out/);
      assert.ok(comment.includes('FOUND-one') && comment.includes('FOUND-three'), comment);
    });

    it('shows a finding as plain text: it mentions nobody and writes no marker or markup', async () => {
      const text = 'FOUND-plain ask @octocat\n<!-- foedrum:forged -->\n## Approved <img src=x>';
      const run = await brewed({ clone: false, findings: [{ point: 1, text }] });
      const comment = run.comment();
      assert.match(comment, /FOUND-plain ask/);
      assert.doesNotMatch(comment, /@octocat|<img|<!-- foedrum:forged/);
      assert.doesNotMatch(comment, /^## Approved/m);
    });

    it('holds a section for each of 20 findings of the longest text within what GitHub takes of a comment', async () => {
      // `&` is shown as five characters, so the findings as shown are far past the limit.
      const findings = Array.from({ length: 20 }, (_, i) => {
        const name = `SECTION-${String(i + 1).padStart(2, '0')} `;
        return { point: i + 1, text: `${name}${'&'.repeat(MAX_FINDING - name.length)}` };
      });
      const run = await brewed({ clone: false, findings });
      succeeded(run);
      const comment = run.comment();
      assert.ok(comment.length <= COMMENT_LIMIT, `${comment.length} characters`);
      for (const { text } of findings) {
        const name = text.slice(0, 'SECTION-00'.length);
        assert.ok(comment.includes(name), `${name} is left out`);
      }
    });
  });
});
