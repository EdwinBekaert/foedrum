// How CI keeps the package of a commit of main: package.yml writes the commit into it and its Linux
// leg hands the tarball on, and a job of ci.yml after ci-ok keeps it 90 days; and how a person
// installs one. The workflows are read as text; no YAML runs. A condition is read as JavaScript,
// which the operators GitHub's expressions use here are too.

import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { runInNewContext } from 'node:vm';
import { commands } from '../../src/cli/commands.ts';

const root = join(import.meta.dirname, '..', '..');
const read = (...path: string[]): string =>
  readFileSync(join(root, ...path), 'utf8').replaceAll('\r\n', '\n');
const workflow = (name: string): string => read('.github', 'workflows', name);

/** The text of each job of a workflow, by its key. */
const jobsOf = (text: string): Map<string, string> => {
  const body = text.slice(text.indexOf('\njobs:\n'));
  const keys = [...body.matchAll(/^ {2}([a-z][\w-]*):\n/gm)];
  return new Map(keys.map((key, at) => [key[1] ?? '', body.slice(key.index, keys[at + 1]?.index)]));
};

/** The text of each step of a job, in order. */
const stepsOf = (job: string): string[] => job.split(/^(?= {6}- )/m).slice(1);

const jobOf = (text: string, name: string): string => {
  const job = jobsOf(text).get(name);
  assert.ok(job, `the workflow has no ${name} job`);
  return job;
};

/** The one step of the package job of package.yml that uses `action`. */
const stepUsing = (job: string, action: string): string => {
  const found = stepsOf(job).filter((step) => step.includes(`uses: actions/${action}@`));
  assert.equal(found.length, 1, `the job has ${found.length} steps that use ${action}`);
  return found[0] ?? '';
};

const uploadStep = (): string =>
  stepUsing(jobOf(workflow('package.yml'), 'package'), 'upload-artifact');

/** The one job of ci.yml that uploads an artifact: the one that keeps the package. */
const keeper = (): [string, string] => {
  const found = [...jobsOf(workflow('ci.yml'))].filter(([, job]) =>
    job.includes('uses: actions/upload-artifact@'),
  );
  assert.equal(found.length, 1, `ci.yml has ${found.length} jobs that upload an artifact`);
  return found[0] ?? ['', ''];
};

/** The value of the key `key` in `text`, with the more indented lines a folded one runs over. */
const keyValue = (text: string, key: string): string | undefined => {
  const found = new RegExp(`^( *)${key}:(.*(?:\\n\\1 .*)*)`, 'm').exec(text);
  return found?.[2]?.trim().replace(/^[>|][+-]?\s*/, '');
};

/** The value of the input `key` a step gives its action, never the step's own name. */
const inputOf = (step: string, key: string): string | undefined =>
  keyValue(step.slice(step.indexOf(' with:\n')), key);

/** What the expression `condition` gives with `context`. */
const evaluate = (condition: string, context: Record<string, unknown>): unknown => {
  const expression = condition
    .replace(/^\$\{\{([\s\S]*)\}\}$/, '$1')
    .replaceAll('needs.ci-ok', "needs['ci-ok']")
    .replaceAll('\n', ' ');
  return runInNewContext(expression, context);
};

const conditionOf = (text: string, indent: number): string => {
  const found = new RegExp(`^ {${indent}}(?:- )?if:(.*(?:\\n {${indent + 1},}.*)*)`, 'm').exec(
    text,
  );
  assert.ok(found, `no condition:\n${text}`);
  return (found[1] ?? '').trim().replace(/^[>|][+-]?\s*/, '');
};

/** Whether the upload step of package.yml runs on the leg `os` when its caller passed `upload`. */
const uploads = (os: string, upload: boolean): boolean => {
  // A step may start with its condition: the dash gives way to the indentation of its other keys.
  const condition = conditionOf(uploadStep().replace(/^ {6}- /, ' '.repeat(8)), 8);
  return Boolean(evaluate(condition, { inputs: { upload }, matrix: { os }, success: () => true }));
};

const PUSH = { event_name: 'push', ref: 'refs/heads/main', ref_name: 'main' };
const PULL_REQUEST = { event_name: 'pull_request', ref: 'refs/pull/7/merge', ref_name: '7/merge' };
// biome-ignore lint/suspicious/noTemplateCurlyInString: GitHub's expression, as a workflow has it.
const NAME = 'foedrum-${{ github.sha }}';

describe('package.yml and the commit of the package', () => {
  const steps = () => stepsOf(jobOf(workflow('package.yml'), 'package'));
  const indexOf = (text: string): number => steps().findIndex((step) => step.includes(text));

  it('writes the commit after npm run build and before npm pack', () => {
    const job = jobOf(workflow('package.yml'), 'package');
    const build = job.indexOf('run: npm run build');
    const write = job.indexOf('node scripts/package-commit.ts');
    const pack = job.indexOf('npm pack --');
    assert.ok(build >= 0 && pack >= 0, job);
    assert.ok(write > build && write < pack, 'no step writes the commit between build and pack');
  });

  it("fails unless the installed package's dist/commit.json names the run's commit", () => {
    const at = indexOf('foedrum/dist/commit.json');
    assert.ok(at >= indexOf('npm install --no-audit'), 'no step reads the installed commit file');
    const step = steps()[at] ?? '';
    // The whole line: the commit read from the installed file must equal the run's, and nothing
    // may stand before or after the comparison that would turn its failure into success.
    assert.match(
      step,
      /^ *(?:run: *)?test "\$\(node [^\n]*node_modules\/foedrum\/dist\/commit\.json'\)\.commit"\)" = "\$GITHUB_SHA"$/m,
    );
    assert.doesNotMatch(step, /continue-on-error/);
  });

  it('uploads the tarball after its install steps', () => {
    const upload = indexOf('uses: actions/upload-artifact@');
    assert.ok(upload > indexOf('npm install --no-audit'), 'no upload after the install');
    assert.ok(upload > indexOf('Import every installed module'), 'an upload before the imports');
    assert.ok(upload > indexOf('npx --yes --package'), 'an upload before the npx run');
    assert.equal(inputOf(uploadStep(), 'name'), NAME);
    assert.match(inputOf(uploadStep(), 'path') ?? '', /\$\{\{ env\.TARBALL \}\}/);
  });

  it('uploads only when its caller asks, which it does not by default', () => {
    const inputs = workflow('package.yml').split('\njobs:\n')[0] ?? '';
    assert.match(inputs, /^ {6}upload:\n {8}type: boolean\n {8}default: false$/m);
    assert.equal(uploads('ubuntu-latest', false), false);
    assert.equal(uploads('ubuntu-latest', true), true);
  });

  it('uploads on its Linux leg only, never on macOS or Windows', () => {
    assert.equal(uploads('ubuntu-latest', true), true);
    assert.equal(uploads('macos-latest', true), false);
    assert.equal(uploads('windows-latest', true), false);
  });

  it('keeps what a leg uploads for one day, since ci-ok has not passed yet', () => {
    assert.equal(inputOf(uploadStep(), 'retention-days'), '1');
  });

  it("is called by the release's workflow without the upload input", () => {
    const smoke = jobOf(workflow('release.yml'), 'smoke');
    assert.ok(smoke.includes('uses: ./.github/workflows/package.yml'), smoke);
    assert.doesNotMatch(smoke, /upload:/);
  });
});

describe('ci.yml and the package it keeps', () => {
  it('asks package.yml to upload for a push to main, and not for a pull request', () => {
    const upload = keyValue(jobOf(workflow('ci.yml'), 'package'), 'upload');
    assert.ok(upload, 'the package job passes no upload input');
    assert.equal(String(evaluate(upload, { github: PUSH })), 'true');
    assert.equal(String(evaluate(upload, { github: PULL_REQUEST })), 'false');
  });

  it("keeps the package in a job after ci-ok, only for a push to main whose ci-ok succeeded, whatever the run's result", () => {
    const [, job] = keeper();
    assert.match(keyValue(job, 'needs') ?? '', /\bci-ok\b/);
    const condition = conditionOf(job, 4);
    const runs = (github: Record<string, string>, result: string): boolean =>
      Boolean(
        evaluate(condition, {
          github,
          needs: { 'ci-ok': { result } },
          always: () => true,
          // As in a run that lost its macOS jobs: not every job before this one succeeded.
          success: () => false,
          failure: () => true,
          cancelled: () => false,
        }),
      );
    assert.equal(runs(PUSH, 'success'), true);
    assert.equal(runs(PUSH, 'failure'), false);
    assert.equal(runs(PUSH, 'skipped'), false);
    assert.equal(runs(PULL_REQUEST, 'success'), false);
    assert.equal(runs({ event_name: 'schedule', ref: PUSH.ref }, 'success'), false);
    assert.equal(runs({ event_name: 'workflow_dispatch', ref: PUSH.ref }, 'success'), false);
  });

  it('holds always() in the condition of the keeping job and of every job between package and it', () => {
    const jobs = jobsOf(workflow('ci.yml'));
    const [name] = keeper();
    const needs = (job: string): string[] =>
      keyValue(jobs.get(job) ?? '', 'needs')?.match(/[a-z][\w-]*/g) ?? [];
    const comesAfterPackage = (job: string): boolean =>
      needs(job).some((each) => each === 'package' || comesAfterPackage(each));
    const before = (job: string): string[] => [job, ...needs(job).flatMap(before)];
    const between = [...new Set(before(name))].filter(comesAfterPackage);
    assert.ok(between.includes(name) && between.includes('ci-ok'), between.join());
    for (const job of between) {
      assert.match(conditionOf(jobs.get(job) ?? '', 4), /always\(\)/, job);
    }
  });

  it('downloads the artifact in the keeping job under the very name package.yml uploads it with', () => {
    const [, job] = keeper();
    const downloaded = inputOf(stepUsing(job, 'download-artifact'), 'name');
    assert.equal(downloaded, inputOf(uploadStep(), 'name'));
  });

  it('uploads again what it downloaded, from the folder it downloaded it into', () => {
    const [, job] = keeper();
    const into = inputOf(stepUsing(job, 'download-artifact'), 'path')?.replace(/\/$/, '');
    assert.ok(into, 'the download names no folder');
    const from = inputOf(stepUsing(job, 'upload-artifact'), 'path') ?? '';
    assert.ok(from.startsWith(into), `it uploads ${from}, not what lies in ${into}`);
    // The folder, or the tarball in it: never another folder whose name only starts the same.
    assert.match(from.slice(into.length), /^(\/([^/]*(\*|\.tgz))?)?$/, from);
  });

  it('keeps the tarball as foedrum-<full sha> for 90 days', () => {
    const step = stepUsing(keeper()[1], 'upload-artifact');
    assert.equal(inputOf(step, 'name'), NAME);
    assert.equal(inputOf(step, 'retention-days'), '90');
  });

  it('can upload again when its jobs run again: both upload steps overwrite', () => {
    assert.equal(inputOf(uploadStep(), 'overwrite'), 'true');
    assert.equal(inputOf(stepUsing(keeper()[1], 'upload-artifact'), 'overwrite'), 'true');
  });
});

describe('installing a kept package', () => {
  const manifest = () => JSON.parse(read('package.json')) as Record<string, unknown>;

  it('is npm run install:package, which starts scripts/install-package.ts', () => {
    const scripts = manifest().scripts as Record<string, string>;
    assert.equal(scripts['install:package'], 'node scripts/install-package.ts');
    assert.ok(existsSync(join(root, 'scripts', 'install-package.ts')), 'no such script');
    const script = read('scripts', 'install-package.ts');
    // What the installer returns is the script's exit code, so a failed install fails the command.
    assert.match(
      script,
      /process\.exitCode\s*=\s*await installPackage\(\s*process\.argv\.slice\(2\)/,
    );
  });

  it('adds no foedrum command', () => {
    assert.deepEqual(manifest().bin, { foedrum: 'dist/cli/main.js' });
    assert.deepEqual(
      commands.filter(({ name }) => /install|package/.test(name)),
      [],
    );
  });
});
