// The shell of the Lab tech's proof branch beyond what a write does: how its worktree is
// opened, what rack deletes from it, how a Lab tech's files are read from the attempt's worktree
// before they are written, and how the driver's wiring puts these together. Played on a fake git
// and folders in the checkout: no git starts.

import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { attemptBrewers } from '../../src/cli/attempt-brewers.ts';
import { proofBranchUrl, proofWiring } from '../../src/cli/proof-wiring.ts';
import { effectKey } from '../../src/engine/effect-key.ts';
import { fold } from '../../src/engine/fold.ts';
import {
  LAB_BASE,
  LAB_FOLDER,
  MAX_PROOF_FILE_BYTES,
  type ProofFile,
  type ProofWritten,
  proofShelf,
  withProof,
  writeProof,
} from '../../src/engine/proof.ts';
import { loadRecipes } from '../../src/engine/recipe-files.ts';
import { archivedOn } from '../../src/engine/state-branch-git.ts';
import { type StatusComments, statusEffects } from '../../src/engine/status-comment.ts';
import type { Event } from '../../src/schemas/events.ts';
import { LabTechOutDoc } from '../../src/schemas/out-doc.ts';
import { type Answer, failed, fakeGit, ok, suiteFolders } from '../helpers/attempt-worktrees.ts';
import { brewerText, recipeText } from '../helpers/brewery-files.ts';
import { defaultLimits } from '../helpers/brewing.ts';
import { eventBuilders, recipeChosenBy } from '../helpers/events.ts';
import { behave, fakeBrewerRunner } from '../helpers/fake-brewer-runner.ts';
import { fakeRecipes } from '../helpers/fake-recipes.ts';
import { brewerStep } from '../helpers/recipe-steps.ts';

const folderOf = suiteFolders('proof-shell');
const png = Uint8Array.from([1, 2, 3]);
const shot: ProofFile = { file: 'shots/1-after.png', bytes: png };

/** The calls of `git` that name `subcommand`, each as the arguments after the folder. */
const callsOf = (calls: readonly string[][], subcommand: string): string[][] =>
  calls.filter(([, name]) => name === subcommand).map(([, ...args]) => args);

describe('the status comment effects link the proof folder when they have its branch (ADR 1879)', () => {
  const routeBy = '2026-10-17T13:00:00.000Z';
  const ref = { batchId: '7-1', stepId: 'verify', attempt: 1 };
  const events: Event[] = [
    eventBuilders['batch.ordered']({ batchId: '7-1', order: { issue: 7 }, routeBy }),
    recipeChosenBy.label({ batchId: '7-1', recipe: 'amber', reason: 'label' }),
    eventBuilders['step.scheduled']({ ...ref, deadlineAt: routeBy }),
    eventBuilders['step.started']({ ...ref, at: '2026-10-15T12:00:00.000Z' }),
    eventBuilders['step.finished']({
      ...ref,
      at: '2026-10-15T12:00:00.000Z',
      outcome: {
        kind: 'succeeded',
        output: {
          status: 'done',
          summary: 'Walked it through',
          assumptions: [],
          mode: 'text',
          claims: [{ claim: 'It prints json', verdict: 'seen', after: 'out/1-after.txt' }],
        },
      },
    }),
  ];

  const commentOf = async (proofUrl?: string): Promise<string> => {
    const created: string[] = [];
    const comments: StatusComments = {
      find: async () => undefined,
      read: async () => undefined,
      create: async (_repo, _issue, body) => created.push(body),
      edit: async () => 'gone',
    };
    const status = statusEffects({
      brewery: 'acme/brewery',
      comments,
      recipes: fakeRecipes({}),
      clock: () => new Date('2026-11-01T12:00:00.000Z'),
      stateBranchUrl: 'https://github.example/acme/brewery/blob/foedrum/state',
      ...(proofUrl === undefined ? {} : { proofUrl }),
    });
    const [key] = status.due(fold(events), '7-1');
    assert.ok(key !== undefined, 'a status revision is due');
    await status.target.apply(effectKey.encode(key));
    return created[0] ?? '';
  };

  it('shows the step’s proof as a link to its folder', async () => {
    const proofUrl = 'https://github.example/acme/brewery/blob/foedrum/proof';
    assert.match(
      await commentOf(proofUrl),
      /proof: \[1 claim\]\(<https:\/\/github\.example\/acme\/brewery\/blob\/foedrum\/proof\/7-1\/verify>\)/,
    );
  });

  it('shows no proof without the branch’s address', async () => {
    assert.doesNotMatch(await commentOf(), /proof: /);
  });
});

describe('opening the proof worktree at a write (ADR 1879)', () => {
  const write = async (answer: Answer, open = false) => {
    const root = folderOf();
    const worktree = join(root, 'proof');
    mkdirSync(open ? join(worktree, '.git') : worktree, { recursive: true });
    const fake = fakeGit(answer);
    const written = await writeProof({
      git: fake.git,
      clone: join(root, 'clone'),
      worktree,
      batchId: 'web-7',
      stepId: 'verify',
      files: [shot],
    });
    return { fake, written, worktree };
  };

  it('adds no worktree when the proof worktree is open already', async () => {
    const { fake, written } = await write(() => undefined, true);
    assert.equal(written.kind, 'pushed');
    assert.deepEqual(callsOf(fake.calls, 'worktree'), []);
    assert.deepEqual(callsOf(fake.calls, 'rev-parse'), []);
  });

  it('adds the worktree on the local branch when the clone has it', async () => {
    const { fake, worktree } = await write(() => undefined);
    assert.deepEqual(callsOf(fake.calls, 'worktree'), [
      ['worktree', 'add', worktree, 'foedrum/proof'],
    ]);
    assert.deepEqual(callsOf(fake.calls, 'fetch'), []);
  });

  it('makes the local branch from the remote’s first, when only the remote has it', async () => {
    let fetched = false;
    const answer: Answer = (_cwd, args) => {
      if (args[0] === 'fetch') fetched = true;
      return args[0] === 'rev-parse' && !fetched ? failed('') : undefined;
    };
    const { fake, worktree, written } = await write(answer);
    assert.equal(written.kind, 'pushed');
    assert.deepEqual(callsOf(fake.calls, 'fetch'), [
      ['fetch', '--no-tags', 'origin', 'refs/heads/foedrum/proof:refs/heads/foedrum/proof'],
    ]);
    assert.deepEqual(callsOf(fake.calls, 'worktree'), [
      ['worktree', 'add', worktree, 'foedrum/proof'],
    ]);
  });

  it('starts a branch with no history when neither the clone nor the remote has one', async () => {
    const answer: Answer = (_cwd, args) =>
      args[0] === 'rev-parse' || args[0] === 'fetch' ? failed('') : undefined;
    const { fake, worktree, written } = await write(answer);
    assert.equal(written.kind, 'pushed');
    assert.deepEqual(callsOf(fake.calls, 'worktree'), [
      ['worktree', 'add', '--orphan', '-b', 'foedrum/proof', worktree],
    ]);
  });

  it('fails the write with git’s reason when the worktree cannot be added', async () => {
    const answer: Answer = (_cwd, args) =>
      args[0] === 'worktree' ? failed('fatal: cannot add\n') : undefined;
    const { fake, written } = await write(answer);
    assert.equal(written.kind, 'failed');
    assert.ok(written.kind === 'failed' && written.reason.includes('cannot add'));
    assert.deepEqual(callsOf(fake.calls, 'push'), []);
  });
});

describe('what rack deletes from the proof branch (ADR 1879)', () => {
  const shelf = (batches: readonly string[], answer?: Answer) => {
    const root = folderOf();
    const worktree = join(root, 'proof');
    for (const id of ['web-7', 'web-8', 'web-9']) {
      mkdirSync(join(worktree, id, 'verify'), { recursive: true });
      writeFileSync(join(worktree, id, 'verify', 'a.png'), png);
    }
    const fake = fakeGit(answer);
    const asked: (readonly string[])[] = [];
    const ofShelf = proofShelf({
      git: fake.git,
      clone: join(root, 'clone'),
      worktree,
      batchesOf: (dates) => {
        asked.push(dates);
        return batches;
      },
    });
    return { fake, asked, ofShelf, worktree };
  };

  it('deletes the folders of the batches the dates hold, commits and pushes, and leaves the others', async () => {
    const { fake, asked, ofShelf, worktree } = shelf(['web-8', 'web-7']);
    await ofShelf.drop(['2026-05-14']);
    assert.deepEqual(asked, [['2026-05-14']]);
    assert.equal(existsSync(join(worktree, 'web-7')), false);
    assert.equal(existsSync(join(worktree, 'web-8')), false);
    assert.equal(existsSync(join(worktree, 'web-9', 'verify', 'a.png')), true);
    const steps = fake.calls.map(([, name]) => name);
    assert.ok(steps.indexOf('commit') < steps.indexOf('push'), steps.join(' '));
    assert.equal(callsOf(fake.calls, 'push').length, 1);
  });

  it('touches git not at all when the dates hold no batch', async () => {
    const { fake, ofShelf, worktree } = shelf([]);
    await ofShelf.drop(['2026-05-14']);
    assert.deepEqual(fake.calls, []);
    assert.equal(existsSync(join(worktree, 'web-7')), true);
  });

  it('refuses a name that is no batch folder, naming it, and pushes nothing', async () => {
    const { fake, ofShelf, worktree } = shelf(['web-7', '../web-8']);
    await assert.rejects(ofShelf.drop(['2026-05-14']), /\.\.\/web-8/);
    assert.deepEqual(callsOf(fake.calls, 'push'), []);
    assert.equal(existsSync(join(worktree, 'web-7')), true);
  });

  it('throws git’s reason when the push fails, so rack keeps the archive', async () => {
    // The fetch fails too, so the catch-up does not run: it would find the folder gone with nothing to push.
    const answer: Answer = (_cwd, args) => {
      if (args[0] === 'fetch') return failed('');
      return args[0] === 'push' ? failed('! [rejected] HEAD -> foedrum/proof\n') : undefined;
    };
    const { ofShelf } = shelf(['web-7'], answer);
    await assert.rejects(ofShelf.drop(['2026-05-14']), /rejected/);
  });
});

describe('a proof delete whose push failed', () => {
  const BRANCH_REF = 'refs/heads/foedrum/proof';
  const UNREACHABLE = 'fatal: unable to access the remote\n';
  const REFUSED = '! [remote rejected] HEAD -> foedrum/proof (pre-receive hook declined)\n';

  /**
   * The proof worktree, open and level with a remote that holds the proof of web-7 and web-8. The
   * fake git keeps the commits of both sides, so a test asks what the remote holds and not which
   * commands ran; `faults` holds what the remote answers, by subcommand, while it is out of order.
   */
  const shelfWithRemote = (batches: readonly string[]) => {
    const root = folderOf();
    const worktree = join(root, 'proof');
    mkdirSync(join(worktree, '.git'), { recursive: true });
    const onDisk = () => readdirSync(worktree).filter((name) => name.startsWith('web-'));
    const lay = (folders: readonly string[]) => {
      for (const id of onDisk()) rmSync(join(worktree, id), { recursive: true });
      for (const id of folders) {
        mkdirSync(join(worktree, id, 'verify'), { recursive: true });
        writeFileSync(join(worktree, id, 'verify', 'a.png'), png);
      }
    };
    lay(['web-7', 'web-8']);

    const first = '1'.repeat(40);
    const commits = new Map<string, { parent?: string; folders: string[] }>([
      [first, { folders: onDisk() }],
    ]);
    const local = new Map([[BRANCH_REF, first]]);
    let remote = first;
    const faults = new Map<string, string>();

    const shaOf = (name: string): string | undefined => {
      const [, base = '', back] = /^(.*?)(~1|\^)?$/.exec(name.replace('^{commit}', '')) ?? [];
      const at = ['HEAD', 'foedrum/proof'].includes(base) ? BRANCH_REF : base;
      const sha = commits.has(at) ? at : local.get(at);
      return back === undefined || sha === undefined ? sha : commits.get(sha)?.parent;
    };
    const historyOf = (name: string): string[] => {
      const history: string[] = [];
      for (let at = shaOf(name); at !== undefined; at = commits.get(at)?.parent) history.push(at);
      return history;
    };
    const answer: Answer = (_cwd, args) => {
      const fault = faults.get(args[0] ?? '');
      if (fault !== undefined) return failed(fault);
      const last = args.at(-1) ?? '';
      switch (args[0]) {
        case 'add':
          return ok();
        case 'commit': {
          const parent = shaOf('HEAD');
          const sha = String(commits.size + 1).repeat(40);
          commits.set(sha, { ...(parent === undefined ? {} : { parent }), folders: onDisk() });
          local.set(BRANCH_REF, sha);
          return ok();
        }
        case 'push': {
          const pushed = shaOf(last.split(':')[0] ?? '');
          if (pushed === undefined || !historyOf(pushed).includes(remote)) return failed(REFUSED);
          remote = pushed;
          return ok();
        }
        case 'fetch': {
          const into = last.split(':')[1];
          local.set('FETCH_HEAD', remote);
          if (into !== undefined) local.set(into, remote);
          return ok();
        }
        case 'reset': {
          const sha = shaOf(last);
          if (sha === undefined) return failed(`fatal: unknown revision ${last}\n`);
          local.set(BRANCH_REF, sha);
          lay(commits.get(sha)?.folders ?? []);
          return ok();
        }
        case 'rev-parse': {
          const sha = shaOf(last);
          return sha === undefined ? failed('') : ok(`${sha}\n`);
        }
        case 'ls-remote':
          return ok(`${remote}\t${BRANCH_REF}\n`);
        case 'rev-list': {
          const [from = '', to = ''] = last.split('..');
          const known = new Set(historyOf(from));
          const ahead = historyOf(to).filter((sha) => !known.has(sha));
          return ok(args.includes('--count') ? `${ahead.length}\n` : ahead.join('\n'));
        }
        case 'merge-base': {
          const ancestor = shaOf(args.at(-2) ?? '');
          return ancestor !== undefined && historyOf(last).includes(ancestor) ? ok() : failed('');
        }
        default:
          return failed(`fatal: this fake answers no git ${args[0]}\n`);
      }
    };
    const shelf = proofShelf({
      git: fakeGit(answer).git,
      clone: join(root, 'clone'),
      worktree,
      batchesOf: () => batches,
    });
    return { shelf, faults, onRemote: () => commits.get(remote)?.folders.toSorted() };
  };

  for (const { name, faulty, reason } of [
    { name: 'the remote cannot be reached', faulty: ['push', 'fetch'], reason: UNREACHABLE },
    { name: 'the remote refuses the push alone', faulty: ['push'], reason: REFUSED },
  ]) {
    it(`is pushed by the next drop, when ${name} at the first`, async () => {
      const { shelf, faults, onRemote } = shelfWithRemote(['web-7']);
      for (const subcommand of faulty) faults.set(subcommand, reason);
      await assert.rejects(shelf.drop(['2026-05-14']), /unable to access|remote rejected/);
      assert.deepEqual(onRemote(), ['web-7', 'web-8']);
      faults.clear();
      await shelf.drop(['2026-05-14']);
      assert.deepEqual(onRemote(), ['web-8']);
    });
  }

  it('throws again at the next drop while the remote still cannot be reached, so rack keeps the archive', async () => {
    const { shelf, faults, onRemote } = shelfWithRemote(['web-7']);
    // Every command that reaches the remote, whichever of them the next drop asks first.
    for (const subcommand of ['push', 'fetch', 'ls-remote']) faults.set(subcommand, UNREACHABLE);
    await assert.rejects(shelf.drop(['2026-05-14']), /unable to access/);
    await assert.rejects(shelf.drop(['2026-05-14']), /unable to access/);
    assert.deepEqual(onRemote(), ['web-7', 'web-8']);
  });

  it('regression test: a batch with no proof on the branch drops without an error, and the remote keeps the others', async () => {
    const { shelf, onRemote } = shelfWithRemote(['web-9']);
    await shelf.drop(['2026-05-14']);
    assert.deepEqual(onRemote(), ['web-7', 'web-8']);
  });
});

describe('the batches an archive date holds (ADR 1879)', () => {
  it('lists the folders of each date given, and nothing for a date that is no folder of the archive', () => {
    const worktree = folderOf();
    for (const path of [
      ['archive', '2026-05-14', 'web-7'],
      ['archive', '2026-05-15', 'web-8'],
      ['archive', '2026-05-15', 'web-9'],
      ['archive', '2026-05-16', 'web-10'],
      ['batches', 'web-11'],
    ]) {
      mkdirSync(join(worktree, ...path), { recursive: true });
    }
    assert.deepEqual(archivedOn(worktree, ['2026-05-15', '2026-05-14']).sort(), [
      'web-7',
      'web-8',
      'web-9',
    ]);
    assert.deepEqual(archivedOn(worktree, ['..', 'batches', '2026-05-20']), []);
  });
});

describe('the files of a Lab tech’s report are written before its step ends (ADR 1879)', () => {
  const output = {
    mode: 'browser',
    claims: [
      { claim: 'Saving shows a spinner', verdict: 'seen', before: 'b.png', after: 'a.png' },
      { claim: 'The error is red', verdict: 'not-seen', before: 'b.png' },
    ],
    video: { file: 'walkthrough.webm', seconds: 12 },
  };
  const limits = { ...defaultLimits, outDoc: { file: 'lab-tech.md', schema: LabTechOutDoc } };
  const attempt = { ref: { batchId: 'web-7', stepId: 'verify', attempt: 1 }, limits };

  const run = async (
    fields: Record<string, unknown>,
    options: {
      files?: Record<string, Uint8Array>;
      write?: (files: readonly ProofFile[]) => Promise<ProofWritten>;
      folder?: () => string;
    } = {},
  ) => {
    const folder = folderOf();
    for (const [name, bytes] of Object.entries(
      options.files ?? { 'b.png': png, 'a.png': png, 'walkthrough.webm': png },
    )) {
      writeFileSync(join(folder, name), bytes);
    }
    const written: (readonly ProofFile[])[] = [];
    const inner = fakeBrewerRunner({ verify: [behave.succeedWith(fields)] });
    const runner = withProof(inner, {
      folder: options.folder ?? (() => folder),
      write: async (_ref, files) => {
        written.push(files);
        return options.write?.(files) ?? { kind: 'pushed', paths: files.map(({ file }) => file) };
      },
    });
    const { ending } = await runner.start(attempt).ended;
    return { ending, written, folder };
  };

  it('writes each file the report names once, with the bytes the brewer wrote, and then ends as it did', async () => {
    const { ending, written } = await run(output);
    assert.equal(ending.kind, 'succeeded');
    assert.equal(written.length, 1);
    assert.deepEqual(written[0]?.map(({ file }) => file).sort(), [
      'a.png',
      'b.png',
      'walkthrough.webm',
    ]);
    assert.deepEqual([...(written[0]?.[0]?.bytes ?? [])], [...png]);
  });

  it('fails the attempt, retryably, with the reason when the files are refused or not pushed', async () => {
    for (const kind of ['refused', 'failed'] as const) {
      const { ending } = await run(output, {
        write: async () => ({ kind, reason: `${kind} why` }),
      });
      assert.equal(ending.kind, 'failed', kind);
      assert.ok(
        ending.kind === 'failed' &&
          ending.retryable === true &&
          ending.reason === `the proof was not written: ${kind} why`,
        JSON.stringify(ending),
      );
    }
  });

  it('fails the attempt naming the file when a file it names is not there', async () => {
    const { ending, written } = await run(output, { files: { 'b.png': png, 'a.png': png } });
    assert.equal(ending.kind, 'failed');
    assert.ok(ending.kind === 'failed' && ending.reason.includes('walkthrough.webm'));
    assert.deepEqual(written, []);
  });

  it('fails the attempt when the attempt has no worktree to read from', async () => {
    const { ending } = await run(output, {
      folder: () => {
        throw new Error('the attempt verify#1 has no worktree');
      },
    });
    assert.ok(ending.kind === 'failed' && ending.reason.includes('has no worktree'));
  });

  it('refuses a file of the size limit plus a byte, without writing', async () => {
    const big = new Uint8Array(MAX_PROOF_FILE_BYTES + 1);
    const { ending, written } = await run(output, {
      files: { 'b.png': png, 'a.png': png, 'walkthrough.webm': big },
    });
    assert.ok(
      ending.kind === 'failed' &&
        ending.reason.includes('walkthrough.webm') &&
        ending.reason.includes('bytes'),
      JSON.stringify(ending),
    );
    assert.deepEqual(written, []);
  });

  it('reads a file of exactly the size limit and writes it', async () => {
    const exact = new Uint8Array(MAX_PROOF_FILE_BYTES);
    const { ending, written } = await run(output, {
      files: { 'b.png': png, 'a.png': png, 'walkthrough.webm': exact },
    });
    assert.equal(ending.kind, 'succeeded');
    assert.equal(written.length, 1);
    const video = written[0]?.find(({ file }) => file === 'walkthrough.webm');
    assert.equal(video?.bytes.byteLength, MAX_PROOF_FILE_BYTES);
  });

  it('refuses a file that leads out of the worktree through a link, without writing', async () => {
    const outside = folderOf();
    writeFileSync(join(outside, 'secret.png'), png);
    const folder = folderOf();
    // A junction on Windows, so no privilege is needed; a link to a folder elsewhere.
    symlinkSync(outside, join(folder, 'shots'), 'junction');
    const written: (readonly ProofFile[])[] = [];
    const runner = withProof(fakeBrewerRunner({ verify: [behave.succeedWith(linked)] }), {
      folder: () => folder,
      write: async (_ref, files) => {
        written.push(files);
        return { kind: 'pushed', paths: [] };
      },
    });
    const { ending } = await runner.start(attempt).ended;
    assert.ok(
      ending.kind === 'failed' && ending.reason.includes('shots/secret.png'),
      JSON.stringify(ending),
    );
    assert.deepEqual(written, []);
  });

  it('leaves the end of any attempt that is no Lab tech’s report as it was', async () => {
    const inner = fakeBrewerRunner({
      done: [behave.succeed()],
      hung: [behave.fail(true)],
    });
    let writes = 0;
    const runner = withProof(inner, {
      folder: () => folderOf(),
      write: async () => {
        writes += 1;
        return { kind: 'pushed', paths: [] };
      },
    });
    const ended = async (stepId: string) =>
      (
        await runner.start({ ref: { batchId: 'web-7', stepId, attempt: 1 }, limits: defaultLimits })
          .ended
      ).ending.kind;
    assert.equal(await ended('done'), 'succeeded');
    assert.equal(await ended('hung'), 'failed');
    assert.equal(writes, 0);
  });

  it('reports the progress of the attempt and stops it as the runner under it does', async () => {
    const progress = { lastProgressAt: new Date(0), turnsWithoutProgress: 0 };
    const inner = fakeBrewerRunner({ verify: [behave.hang(progress)] });
    const runner = withProof(inner, {
      folder: () => folderOf(),
      write: async () => ({ kind: 'pushed', paths: [] }),
    });
    const running = runner.start(attempt);
    assert.deepEqual(runner.progress(attempt.ref), progress);
    running.stop();
    await running.ended;
    assert.equal(inner.stopped.length, 1);
  });
});

const linked = {
  mode: 'browser',
  claims: [{ claim: 'It is there', verdict: 'seen', after: 'shots/secret.png' }],
};

describe('the proof wiring of a driver (ADR 1879)', () => {
  const loaded = loadRecipes({
    recipes: [
      {
        path: 'recipes/probe.jsonc',
        text: recipeText('probe', [
          brewerStep('verify', 'lab-tech'),
          brewerStep('brew', 'builder'),
        ]),
      },
    ],
    brewers: [
      {
        path: 'brewers/lab-tech.md',
        text: brewerText('lab-tech', { output: { doc: 'lab-tech.md', schema: 'labTech' } }),
      },
      { path: 'brewers/builder.md', text: brewerText('builder', { access: 'write' }) },
    ],
  });
  assert.ok(loaded.valid, JSON.stringify(loaded));

  const ref = (stepId: string) => ({ batchId: '12-1', stepId, attempt: 1 });
  const started = (stepId: string, path: string): Event[] => [
    eventBuilders['step.scheduled']({
      ...ref(stepId),
      deadlineAt: '2026-10-17T14:00:00.000Z',
    }),
    eventBuilders['step.started']({
      ...ref(stepId),
      worktree: {
        repo: 'acme/web',
        path,
        branch: `foedrum/12-1/${stepId}/1`,
        commit: 'c'.repeat(40),
      },
    }),
  ];
  const events = (path: string): Event[] => [
    eventBuilders['batch.ordered']({
      batchId: '12-1',
      order: { issue: 12 },
      routeBy: '2026-10-17T13:00:00.000Z',
    }),
    recipeChosenBy.label({ batchId: '12-1', recipe: 'probe', reason: 'label' }),
    ...started('verify', path),
    ...started('brew', path),
  ];

  const wired = (path: string, found: (name: string) => string | undefined) => {
    const state = fold(events(path));
    const fake = fakeGit();
    const asked: string[] = [];
    const wiring = proofWiring({
      workRoot: folderOf(),
      clone: folderOf(),
      cloneOf: () => '/work/acme.web',
      stateWorktree: folderOf(),
      git: fake.git,
      state: () => state,
      labTech: (each) =>
        attemptBrewers({ state: () => state, brewers: loaded.brewers }).labTechs(each),
      resolve: (name) => {
        asked.push(name);
        return found(name);
      },
    });
    return { wiring, fake, asked };
  };
  const labTech = {
    ref: ref('verify'),
    limits: { ...defaultLimits, outDoc: { file: 'lab-tech.md', schema: LabTechOutDoc } },
  };

  it('names the proof branch on the code host', () => {
    assert.equal(
      proofBranchUrl('github.example', 'acme/brewery'),
      'https://github.example/acme/brewery/blob/foedrum/proof',
    );
  });

  it('knows a Lab tech’s attempt by its brewer’s out doc schema, and no other', () => {
    const state = fold(events(folderOf()));
    const brewers = attemptBrewers({ state: () => state, brewers: loaded.brewers });
    assert.equal(brewers.labTechs(ref('verify')), true);
    assert.equal(brewers.labTechs(ref('brew')), false);
  });

  it('stops a Lab tech’s step without agent-browser and starts no brewer, but lets another step run', async () => {
    const { wiring, asked } = wired(folderOf(), () => undefined);
    const inner = fakeBrewerRunner({ verify: [behave.succeed()], brew: [behave.succeed()] });
    const runner = wiring.runner(inner);
    const stopped = await runner.start(labTech).ended;
    assert.equal(stopped.ending.kind, 'failed');
    assert.deepEqual(asked, ['agent-browser']);
    const other = await runner.start({ ref: ref('brew'), limits: defaultLimits }).ended;
    assert.equal(other.ending.kind, 'succeeded');
    assert.deepEqual(
      inner.started.map(({ ref: each }) => each.stepId),
      ['brew'],
    );
  });

  it('writes a Lab tech’s files from the attempt’s own worktree, as it is in the state', async () => {
    const path = folderOf();
    writeFileSync(join(path, 'b.png'), png);
    writeFileSync(join(path, 'a.png'), png);
    const { wiring, fake } = wired(path, () => '/bin/agent-browser');
    const inner = fakeBrewerRunner({
      verify: [
        behave.succeedWith({
          mode: 'text',
          claims: [{ claim: 'It prints json', verdict: 'seen', before: 'b.png', after: 'a.png' }],
        }),
      ],
    });
    const { ending } = await wiring.runner(inner).start(labTech).ended;
    assert.equal(ending.kind, 'succeeded');
    assert.equal(callsOf(fake.calls, 'push').length, 1);
  });

  it('removes the Lab tech’s folder and the base worktree in it once its files are written', async () => {
    const path = folderOf();
    const base = join(path, LAB_FOLDER, LAB_BASE);
    mkdirSync(join(base, 'node_modules'), { recursive: true });
    mkdirSync(join(path, LAB_FOLDER, 'shots'), { recursive: true });
    writeFileSync(join(path, LAB_FOLDER, 'shots', 'a.png'), png);
    writeFileSync(join(path, 'lab-tech.md'), 'the out doc');
    const { wiring, fake } = wired(path, () => '/bin/agent-browser');
    const inner = fakeBrewerRunner({
      verify: [
        behave.succeedWith({
          mode: 'text',
          claims: [
            { claim: 'It prints json', verdict: 'seen', after: `${LAB_FOLDER}/shots/a.png` },
          ],
        }),
      ],
    });
    const { ending } = await wiring.runner(inner).start(labTech).ended;
    assert.equal(ending.kind, 'succeeded');
    assert.deepEqual(
      callsOf(fake.calls, 'worktree')
        .map((args) => args.join(' '))
        .filter((call) => call.startsWith('worktree remove')),
      [`worktree remove --force ${base}`],
    );
    assert.equal(existsSync(join(path, LAB_FOLDER)), false);
    assert.equal(existsSync(join(path, 'lab-tech.md')), true);
  });

  it('fails a Lab tech’s attempt that is not started in the state, since its files cannot be found', async () => {
    const { wiring } = wired(folderOf(), () => '/bin/agent-browser');
    const inner = fakeBrewerRunner({
      verify: [
        behave.succeedWith({
          mode: 'text',
          claims: [{ claim: 'It prints json', verdict: 'seen', after: 'a.png' }],
        }),
      ],
    });
    const lost = { ...labTech, ref: { ...labTech.ref, attempt: 2 } };
    const { ending } = await wiring.runner(inner).start(lost).ended;
    assert.ok(
      ending.kind === 'failed' && ending.reason.includes('has no worktree'),
      JSON.stringify(ending),
    );
  });

  it('shelves the proof of the batches its archive dates hold, found in the state worktree', async () => {
    const stateWorktree = folderOf();
    mkdirSync(join(stateWorktree, 'archive', '2026-05-14', 'web-7'), { recursive: true });
    const workRoot = folderOf();
    mkdirSync(join(workRoot, 'proof', 'web-7'), { recursive: true });
    const fake = fakeGit();
    const wiring = proofWiring({
      workRoot,
      clone: folderOf(),
      cloneOf: () => assert.fail('the shelf reads no attempt'),
      stateWorktree,
      git: fake.git,
      state: () => fold([]),
      labTech: () => false,
      resolve: () => undefined,
    });
    await wiring.shelf.drop(['2026-05-14']);
    assert.equal(callsOf(fake.calls, 'commit').length, 1);
    assert.equal(callsOf(fake.calls, 'push').length, 1);
  });
});
