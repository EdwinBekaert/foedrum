// The recipe split-batch brewed through runBrew: the Scrivener writes, the measuring step
// measures the old and the new text on a fake tasting comparison, the cases the new text still
// misses go back to the Scrivener once and only they are measured again, and the pull request opens with
// the report. serve's shell with an in-memory store, fake worktrees, a fake GitHub and the scripted
// runner; no process starts.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { textMeasureOf } from '../../src/checks/text-comparison.ts';
import { runTextMeasure } from '../../src/checks/text-measure.ts';
import { runBrew } from '../../src/cli/brew.ts';
import type { ServeShell } from '../../src/cli/serve.ts';
import { serveSetup } from '../../src/cli/serve-config.ts';
import { readBreweryFiles } from '../../src/engine/brewery-files.ts';
import { brewFixture, request } from '../helpers/brew-fixture.ts';
import { behave, fakeBrewerRunner, outDoc } from '../helpers/fake-brewer-runner.ts';
import { fakeGitHubApi } from '../helpers/fake-github-api.ts';
import { local, serveInputs } from '../helpers/serve-brewery.ts';
import {
  ACCEPTANCE,
  CORRECTNESS,
  fake,
  IMPROVED,
  KEYS,
  type Script,
} from '../helpers/text-comparison.ts';
import { defaultInputs, ownCopy, readySetup } from '../helpers/turned-off.ts';

describe('runBrew of the recipe split-batch', () => {
  const f = brewFixture();

  /** The Brewery with Foedrum's defaults, and an order for split-batch. */
  const ordered = () => {
    const inputs = serveInputs();
    const { defaults = {} } = readBreweryFiles(join(f.dir.path, 'no-brewery'));
    const result = serveSetup({
      ...inputs,
      files: {
        ...inputs.files,
        local: local({ workRoot: f.dir.path }),
        brewery: { ...inputs.files.brewery, defaults },
      },
    });
    f.setup = result.kind === 'ready' ? result.setup : assert.fail(JSON.stringify(result));
    f.api = fakeGitHubApi({
      login: 'ann',
      issues: {
        'acme/brewery': [
          {
            number: 12,
            labels: ['recipe:split-batch'],
            author: 'ann',
            title: 'Make the correctness and acceptance lenses better',
            body: 'Change defaults/lenses/diff/correctness.md and acceptance.md, evaluate and improve.',
          },
        ],
      },
    });
  };

  /** Brews it with the fake comparison `script` plays; what each step started and was measured. */
  const brewed = async (script: Script, changed: readonly string[] = [CORRECTNESS, ACCEPTANCE]) => {
    ordered();
    const comparison = fake(script);
    const befores: boolean[] = [];
    const runner = fakeBrewerRunner((attempt) =>
      attempt.ref.stepId === 'taste'
        ? behave.succeedWith({ verdict: 'approve', findings: [] }, 'Nothing here')
        : behave.succeed('Done'),
    );
    const shell: ServeShell = {
      ...f.shell(behave.succeed()),
      runner: () => runner,
      textMeasure: async (_worktree, before) => {
        befores.push(before !== undefined);
        return runTextMeasure(
          {
            changed: async () => changed,
            keys: async () => KEYS,
            compare: comparison.compare,
            runs: 3,
          },
          before === undefined ? {} : { before },
        );
      },
    };
    const code = await runBrew(f.setup, shell, request);
    return {
      code,
      steps: runner.started.map(({ ref }) => `${ref.stepId}#${ref.attempt}`),
      calls: comparison.calls,
      befores,
    };
  };

  it('measures both versions, sends the missed case back once, measures only it again, and opens the pull request with the report', async () => {
    const { code, steps, calls, befores } = await brewed(IMPROVED);
    assert.equal(code, 0, f.lines.join('\n'));
    // The Scrivener writes, the measuring misses answer-refusal, the Scrivener writes again, and then
    // the prompt audit, the Taster and the pull request follow.
    assert.deepEqual(steps, ['write#1', 'write#2', 'audit#1', 'taste#1']);
    assert.deepEqual(befores, [false, true]);
    assert.deepEqual(
      calls.map(({ version, cases }) => [version, cases.join(',')]),
      [
        ['old', 'stale-list,answer-refusal'],
        ['new', 'stale-list,answer-refusal'],
        ['new', 'answer-refusal'],
      ],
    );
    const [pull] = f.api.pulls;
    assert.ok(pull !== undefined, f.lines.join('\n'));
    assert.match(pull.body, /old: found 1, 1, 0 of 3 defects/);
    assert.match(pull.body, /new: found 2, 1, 2 of 3 defects/);
    assert.match(pull.body, /No run of the new text found every defect of: answer-refusal\./);
  });

  it('skips the measuring for text with no case, and still audits, tastes and opens the pull request', async () => {
    const { code, steps, calls } = await brewed(IMPROVED, ['defaults/brewers/cellarman.md']);
    assert.equal(code, 0, f.lines.join('\n'));
    assert.deepEqual(steps, ['write#1', 'audit#1', 'taste#1']);
    assert.deepEqual(calls, []);
    assert.match(f.api.pulls[0]?.body ?? '', /no cases: the changed text steers no escaped case/);
  });

  /** Two findings of the prompt audit, as its out doc lists them in its frontmatter. */
  const AUDITED = [12, 30].map((line) => ({
    file: 'defaults/brewers/cellarman.md',
    line,
    severity: 'major',
    why: 'The line names a record under docs/, which this batch cannot add.',
    introduced: true,
  }));
  const DISMISSED = AUDITED.map(({ file, line }) => ({
    disposition: 'dismissed',
    file,
    line,
    why: `A batch of split-batch holds no file under docs/, so line ${line} stays.`,
  }));

  /**
   * Brews it with an audit that asks for changes once, at AUDITED, and a Scrivener that answers
   * with `dispositions` and no commit.
   */
  const audited = async (dispositions: readonly Record<string, unknown>[]) => {
    ordered();
    const comparison = fake(IMPROVED);
    const runner = fakeBrewerRunner(({ ref }) => {
      switch (`${ref.stepId}#${ref.attempt}`) {
        case 'audit#1':
          return behave.writes(
            outDoc({
              status: 'blocked',
              summary: 'The audit asks for changes',
              blockerKind: 'findings',
              findings: AUDITED,
            }),
          );
        case 'write#2':
          return {
            kind: 'settle',
            facts: {
              exit: { kind: 'exited', code: 0 },
              outDoc: outDoc({ status: 'done', summary: 'Dismissed', dispositions }),
              denials: 0,
              deniedTools: [],
              turns: 3,
              commits: { kind: 'counted', count: 0 },
            },
          };
        default:
          return ref.stepId === 'taste'
            ? behave.succeedWith({ verdict: 'approve', findings: [] }, 'Nothing here')
            : behave.succeed('Done');
      }
    });
    const shell: ServeShell = {
      ...f.shell(behave.succeed()),
      runner: () => runner,
      // Text with no escaped case, so the measuring passes at once.
      textMeasure: async () =>
        runTextMeasure(
          {
            changed: async () => ['defaults/brewers/cellarman.md'],
            keys: async () => KEYS,
            compare: comparison.compare,
            runs: 3,
          },
          {},
        ),
    };
    const code = await runBrew(f.setup, shell, request);
    return { code, steps: runner.started.map(({ ref }) => `${ref.stepId}#${ref.attempt}`) };
  };

  it('goes on when a round dismisses every finding of the audit with no commit', async () => {
    const { code, steps } = await audited(DISMISSED);
    assert.equal(code, 0, f.lines.join('\n'));
    assert.deepEqual(steps.slice(0, 3), ['write#1', 'audit#1', 'write#2']);
    assert.equal(steps.at(-1), 'taste#1');
    assert.equal(f.api.pulls.length, 1);
  });

  it('lists each dismissed finding of the audit in the pull request, with its reason', async () => {
    await audited(DISMISSED);
    const body = f.api.pulls[0]?.body ?? '';
    for (const line of [12, 30]) {
      assert.ok(
        body.includes(
          `write: dismissed at defaults/brewers/cellarman.md:${line}: A batch of split-batch holds no file under docs/, so line ${line} stays.`,
        ),
        `${body}\n${f.lines.join('\n')}`,
      );
    }
  });

  it('names the recipe evaluationRecipe names in the stop of a change that holds code', async () => {
    const inputs = defaultInputs(
      { evaluationRecipe: 'house-split' },
      { recipes: [ownCopy('recipes', 'split-batch', 'house-split')] },
    );
    const files = { ...inputs.files, local: local({ workRoot: f.dir.path }) };
    f.setup = readySetup({ ...inputs, files });
    f.api = fakeGitHubApi({
      login: 'ann',
      issues: {
        'acme/brewery': [
          {
            number: 12,
            labels: ['recipe:house-split'],
            author: 'ann',
            title: 'Better lens',
            body: 'Change the correctness lens, evaluate and improve.',
          },
        ],
      },
    });
    // The real measuring step over a fake git and no files: it stops before it reads a case.
    const changed = `${CORRECTNESS}\0src/engine/route.ts\0`;
    const shell: ServeShell = {
      ...f.shell(behave.succeed()),
      textMeasure: textMeasureOf({
        exec: () => Promise.reject(new Error('nothing is measured')),
        gitOf: () => async (_cwd, args) => ({
          code: 0,
          stdout: args[0] === 'diff' ? changed : `${'a'.repeat(40)}\n`,
          stderr: '',
        }),
        checkout: join(f.dir.path, 'checkout'),
        files: {
          folders: () => [],
          read: (path) => readFileSync(join(f.dir.path, 'no-files', path), 'utf8'),
          write: () => assert.fail('nothing is written'),
          remove: () => {},
        },
      }),
    };
    assert.notEqual(await runBrew(f.setup, shell, request), 0, f.lines.join('\n'));
    const lane = f.log().state().batches.get('12-1')?.lane;
    assert.ok(lane?.kind === 'stuck', f.lines.join('\n'));
    const said = JSON.stringify(lane.reason);
    assert.match(said, /no text a model reads.*src\/engine\/route\.ts/);
    assert.match(said, /\bhouse-split\b/);
    assert.doesNotMatch(said, /split-batch/);
  });

  it('stops before the pull request when the batch changed code, and measures nothing', async () => {
    const { code, steps, calls } = await brewed(IMPROVED, [CORRECTNESS, 'src/engine/route.ts']);
    assert.notEqual(code, 0, f.lines.join('\n'));
    assert.deepEqual(steps, ['write#1']);
    assert.deepEqual(calls, []);
    assert.deepEqual(f.api.pulls, []);
    const lane = f.log().state().batches.get('12-1')?.lane;
    assert.equal(lane?.kind, 'stuck', f.lines.join('\n'));
  });
});
