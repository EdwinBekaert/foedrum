// The older test files of a repository at a commit, read from git (#1612, #1749): which files git is
// asked for, how a repository whose test files pass git's output cap is read, and what the reader
// says when git or the test map cannot answer.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { olderTestsReader } from '../../src/brewers/older-tests-at.ts';
import { MAX_LISTED } from '../../src/checks/older-tests.ts';
import type { MapRead } from '../../src/checks/test-map.ts';
import type { TestMapModule } from '../../src/schemas/test-map.ts';
import type { Git, GitResult } from '../../src/workspace/git.ts';

const web: TestMapModule = {
  name: 'web',
  code: ['web/src/**'],
  tests: { paths: ['web/test/**'] },
  testReport: { format: 'junit', path: 'web/test-results.xml' },
  coverage: 'none',
};
const map: MapRead = {
  kind: 'map',
  map: {
    derivedFrom: { globs: ['web/package.json'], paths: ['web/package.json'] },
    modules: [web],
  },
};

const base = 'b'.repeat(40);
const blobOf = (digit: string) => digit.repeat(40);
const blobNumbered = (n: number) => n.toString(16).padStart(40, '0');

interface Stored {
  path: string;
  blob: string;
  text: string;
  /** A blob of this many bytes that is not UTF-8: git prints them raw, the runner decodes them. */
  rawBytes?: number;
}

/** The files of the commit: path, blob id and text. */
const files: Stored[] = [
  { path: 'web/src/api.ts', blob: blobOf('1'), text: "import './cli.ts';\n" },
  {
    path: 'web/test/api.test.ts',
    blob: blobOf('2'),
    text: "import { api } from '../src/api.ts';\n",
  },
  {
    path: 'web/test/cli.test.ts',
    blob: blobOf('3'),
    text: "import { cli } from '../src/cli.ts';\n",
  },
  { path: 'web/test/binary.test.ts', blob: blobOf('4'), text: "import '../src/api.ts'; �\n" },
];

const ok = (stdout: string): GitResult => ({ code: 0, stdout, stderr: '' });
const failed: GitResult = { code: 128, stdout: '', stderr: 'fatal: bad object' };

const MIB = 1024 * 1024;
/** The cap of the runner's output when a call gives none. */
const RUNNER_CAP = 4 * MIB;

interface Answers {
  listed?: GitResult;
  batch?: GitResult;
  read?: MapRead;
  /** Every `git cat-file` call from this one on fails, counting from 1. */
  failFrom?: number;
  say?: (message: string) => void;
}

/**
 * A git that holds `stored` and answers as git does: the listing with or without sizes, the blobs
 * printed from the ids on stdin, their sizes, and one blob; and that is killed, with its reason on
 * stderr, when what it would print passes the call's `maxOutputBytes`. The runner measures that
 * limit on stdout decoded as UTF-8, where each byte of a blob that is not UTF-8 becomes U+FFFD,
 * three bytes (src/platform/processes.ts), so a blob with `rawBytes` is printed as that many U+FFFD.
 */
const fakeGit = (
  stored: readonly Stored[],
  answers: Answers,
  calls: { args: readonly string[]; stdin: string | undefined; cwd: string }[],
): Git => {
  let catFiles = 0;
  return async (cwd, args, options) => {
    calls.push({ args, stdin: options?.stdin, cwd });
    const cap = options?.maxOutputBytes ?? RUNNER_CAP;
    const answer = (stdout: string): GitResult =>
      Buffer.byteLength(stdout) > cap
        ? {
            code: null,
            stdout: '',
            stderr: `git wrote more than ${cap} bytes of output`,
            killed: 'too-much-output',
          }
        : ok(stdout);
    const find = (id: string) => stored.find(({ blob }) => blob === id);
    const sizeOf = (file: Stored | undefined) =>
      file?.rawBytes ?? Buffer.byteLength(file?.text ?? '');
    const decoded = (file: Stored | undefined) =>
      file?.rawBytes === undefined ? (file?.text ?? '') : '�'.repeat(file.rawBytes);
    const [command, ...rest] = args;
    if (command === 'ls-tree') {
      if (answers.listed !== undefined) return answers.listed;
      const long = args.includes('-l') || args.includes('--long');
      return answer(
        stored
          .map(
            (file) =>
              `100644 blob ${file.blob}${long ? ` ${String(sizeOf(file)).padStart(7)}` : ''}\t${file.path}\0`,
          )
          .join(''),
      );
    }
    if (command === 'cat-file') {
      catFiles += 1;
      if (answers.batch !== undefined) return answers.batch;
      if (answers.failFrom !== undefined && catFiles >= answers.failFrom) return failed;
      if (rest[0] === 'blob') return answer(decoded(find(rest[1] ?? '')));
      const ids = (options?.stdin ?? '').split('\n').filter((id) => id !== '');
      if (rest[0] === '--batch-check') {
        return answer(ids.map((id) => `${id} blob ${sizeOf(find(id))}\n`).join(''));
      }
      return answer(
        ids.map((id) => `${id} blob ${sizeOf(find(id))}\n${decoded(find(id))}\n`).join(''),
      );
    }
    return failed;
  };
};

const reading = (answers: Answers = {}, stored: readonly Stored[] = files) => {
  const calls: { args: readonly string[]; stdin: string | undefined; cwd: string }[] = [];
  const reader = olderTestsReader({
    git: fakeGit(stored, answers, calls),
    clone: (repo) => `/clones/${repo}`,
    testMap: async () => answers.read ?? map,
    platform: 'linux',
    ...(answers.say === undefined ? {} : { say: answers.say }),
  });
  return { calls, reader };
};

/** The blob ids a call to `git cat-file` was given on stdin. */
const askedFor = (calls: readonly { args: readonly string[]; stdin: string | undefined }[]) =>
  calls
    .filter(({ args }) => args[0] === 'cat-file')
    .flatMap(({ args, stdin }) =>
      args[1] === 'blob' ? [args[2] ?? ''] : (stdin ?? '').split('\n').filter((id) => id !== ''),
    );

/** A reader's answer when the list could not be built: one line, with the reason. */
const assertUnbuilt = (lines: readonly string[], reason: RegExp | string) => {
  assert.equal(lines.length, 1, lines.join('\n'));
  const [line = ''] = lines;
  assert.doesNotMatch(line, /\n/);
  assert.match(line, /could not be built/);
  if (typeof reason === 'string') assert.ok(line.includes(reason), line);
  else assert.match(line, reason);
};

describe('olderTestsReader: the base’s test files a change reaches, read from git', () => {
  it('lists the test files that import a touched file, reading only the files of a test area: regression test', async () => {
    const { calls, reader } = reading();
    assert.deepEqual(await reader('acme/api', base, ['web/src/api.ts']), ['web/test/api.test.ts']);
    assert.ok(calls.every(({ cwd }) => cwd === '/clones/acme/api'));
    assert.equal(calls[0]?.args[0], 'ls-tree');
    // The code file's blob is never asked for; each test file's is.
    assert.deepEqual([...askedFor(calls)].sort(), [blobOf('2'), blobOf('3'), blobOf('4')]);
  });

  it('skips a test file that is not UTF-8 text, and lists the others: regression test', async () => {
    const { reader } = reading();
    // The binary file imports the touched file too, and is not listed.
    assert.deepEqual(await reader('acme/api', base, ['web/src/api.ts', 'web/src/cli.ts']), [
      'web/test/api.test.ts',
      'web/test/cli.test.ts',
    ]);
  });

  it('lists nothing for a change no test file reaches, which is not a failure: regression test', async () => {
    const { reader } = reading();
    assert.deepEqual(await reader('acme/api', base, ['web/src/unused.ts']), []);
  });
});

describe('olderTestsReader: a repository whose test files pass the output cap (#1749)', () => {
  // Four test files of 5 MiB each: git's output for all of them passes the 16 MiB the reader caps
  // a call at, and for any one of them it does not.
  const padding = `// ${'x'.repeat(5 * MIB)}\n`;
  const heavy = (n: number, imports: string): Stored => ({
    path: `web/test/heavy-${n}.test.ts`,
    blob: blobNumbered(n),
    text: `import { x } from '../src/${imports}.ts';\n${padding}`,
  });
  const stored: Stored[] = [
    { path: 'web/src/api.ts', blob: blobOf('1'), text: "import './cli.ts';\n" },
    heavy(1, 'api'),
    heavy(2, 'cli'),
    heavy(3, 'api'),
    heavy(4, 'other'),
  ];

  it('still gives the list, reading the test files in parts that each stay under the cap', async () => {
    const { calls, reader } = reading({}, stored);
    assert.deepEqual(await reader('acme/api', base, ['web/src/api.ts']), [
      'web/test/heavy-1.test.ts',
      'web/test/heavy-3.test.ts',
    ]);
    // Every test file was read, and more than one call read them.
    assert.deepEqual([...askedFor(calls)].sort(), [1, 2, 3, 4].map(blobNumbered));
    assert.ok(calls.filter(({ args }) => args[0] === 'cat-file').length > 1);
  });

  it('still gives the list when test files that are not UTF-8 pass the cap once the runner has decoded them', async () => {
    // Three blobs of 5 MiB each: 15 MiB of raw bytes fit under the 16 MiB cap together, but each
    // byte decodes to three, so any two of them print more than the cap, and one alone does not.
    const images: Stored[] = [1, 2, 3].map((n) => ({
      path: `web/test/fixture-${n}.test.ts`,
      blob: blobNumbered(100 + n),
      text: '',
      rawBytes: 5 * MIB,
    }));
    const withImages: Stored[] = [
      { path: 'web/src/api.ts', blob: blobOf('1'), text: '' },
      { path: 'web/test/api.test.ts', blob: blobOf('2'), text: "import '../src/api.ts';\n" },
      ...images,
    ];
    const { calls, reader } = reading({}, withImages);
    assert.deepEqual(await reader('acme/api', base, ['web/src/api.ts']), ['web/test/api.test.ts']);
    assert.ok(calls.filter(({ args }) => args[0] === 'cat-file').length > 1);
  });

  it('fills a part up to the cap: two files whose output is exactly the cap are read in one call', async () => {
    const cap = 16 * MIB;
    const importLine = "import { x } from '../src/api.ts';\n";
    // A test file of `size` bytes, as git prints it: its id, its size, the bytes and a newline.
    const ofSize = (n: number, size: number): Stored => ({
      path: `web/test/fill-${n}.test.ts`,
      blob: blobNumbered(200 + n),
      text: `${importLine}// ${'x'.repeat(size - Buffer.byteLength(importLine) - 4)}\n`,
    });
    const printed = ({ blob, text }: Stored) => {
      const size = Buffer.byteLength(text);
      return Buffer.byteLength(`${blob} blob ${size}\n`) + size + 1;
    };
    const first = ofSize(1, 8 * MIB);
    // What is left of the cap, less the second file's own id and size line (40 + 6 + 7 digits + 1)
    // and its newline.
    const second = ofSize(2, cap - printed(first) - 55);
    assert.equal(printed(first) + printed(second), cap);
    const small: Stored = {
      path: 'web/test/fill-3.test.ts',
      blob: blobNumbered(203),
      text: importLine,
    };
    const filled: Stored[] = [
      { path: 'web/src/api.ts', blob: blobOf('1'), text: '' },
      first,
      second,
      small,
    ];
    const { calls, reader } = reading({}, filled);
    assert.deepEqual(await reader('acme/api', base, ['web/src/api.ts']), [
      first.path,
      second.path,
      small.path,
    ]);
    // The third file does not fit after the first two; the first two fit together exactly.
    const together = calls
      .filter(({ args }) => args[0] === 'cat-file' && args.includes('--batch'))
      .map(({ stdin }) => (stdin ?? '').split('\n').filter((id) => id !== ''))
      .some((ids) => ids.includes(first.blob) && ids.includes(second.blob));
    assert.ok(together, JSON.stringify(calls.map(({ args, stdin }) => [args, stdin])));
  });

  it('gives no list, and says why in one line, when a part fails', async () => {
    const { reader } = reading({ failFrom: 2 }, stored);
    assertUnbuilt(await reader('acme/api', base, ['web/src/api.ts']), 'fatal: bad object');
  });
});

describe('olderTestsReader: the cap on the list (#1749)', () => {
  const many = Array.from(
    { length: MAX_LISTED + 5 },
    (_, i): Stored => ({
      path: `web/test/t-${String(i).padStart(2, '0')}.test.ts`,
      blob: blobNumbered(i + 1),
      text: "import { api } from '../src/api.ts';\n",
    }),
  );

  it('names at most the cap, in rank order, and ends with a line that says how many were left out', async () => {
    const { reader } = reading({}, many);
    const lines = await reader('acme/api', base, ['web/src/api.ts']);
    assert.equal(lines.length, MAX_LISTED + 1);
    assert.deepEqual(
      lines.slice(0, MAX_LISTED),
      many.slice(0, MAX_LISTED).map(({ path }) => path),
    );
    assert.match(lines.at(-1) ?? '', /(^|\D)5 more(\D|$)/);
    assert.match(lines.at(-1) ?? '', /\bsearch\b.*\bfinds them\b/);
  });

  it('names every file and adds no line when the files reached are as many as the cap', async () => {
    const { reader } = reading({}, many.slice(0, MAX_LISTED));
    const lines = await reader('acme/api', base, ['web/src/api.ts']);
    assert.deepEqual(
      lines,
      many.slice(0, MAX_LISTED).map(({ path }) => path),
    );
  });
});

describe('olderTestsReader: when the list cannot be built (#1749)', () => {
  it('says so in one line with the reason, and asks git for nothing, where the repository has no test map', async () => {
    const { calls, reader } = reading({ read: { kind: 'none' } });
    assertUnbuilt(await reader('acme/api', base, ['web/src/api.ts']), /test map/);
    assert.deepEqual(calls, []);
  });

  it('says so in one line with the reason when the test map cannot be read', async () => {
    const { calls, reader } = reading({
      read: { kind: 'unreadable', reason: 'git could not read it: the object is corrupt' },
    });
    assertUnbuilt(
      await reader('acme/api', base, ['web/src/api.ts']),
      'git could not read it: the object is corrupt',
    );
    assert.deepEqual(calls, []);
  });

  it('says so in one line with git’s reason when git cannot list the files', async () => {
    const { reader } = reading({ listed: failed });
    assertUnbuilt(await reader('acme/api', base, ['web/src/api.ts']), 'fatal: bad object');
  });

  it('says so in one line with git’s reason when git cannot print the files', async () => {
    const { reader } = reading({ batch: failed });
    assertUnbuilt(await reader('acme/api', base, ['web/src/api.ts']), 'fatal: bad object');
  });

  it('says so in one line when git prints something other than the files asked for', async () => {
    const { reader } = reading({ batch: ok('no such blob\n') });
    assertUnbuilt(await reader('acme/api', base, ['web/src/api.ts']), /./);
  });

  it('says so in one line with the output limit git was killed at', async () => {
    const { reader } = reading({
      batch: {
        code: null,
        stdout: '',
        stderr: 'git wrote more than 16 MiB of output',
        killed: 'too-much-output',
      },
    });
    assertUnbuilt(await reader('acme/api', base, ['web/src/api.ts']), 'wrote more than 16 MiB');
  });
});

describe('olderTestsReader: saying why a list could not be built, once (#1749)', () => {
  it('says it once for a repository and a reason, however many lists are asked for', async () => {
    const said: string[] = [];
    const { reader } = reading({ listed: failed, say: (message) => said.push(message) });
    await reader('acme/api', base, ['web/src/api.ts']);
    await reader('acme/api', base, ['web/src/cli.ts']);
    assert.equal(said.length, 1, said.join('\n'));
    assert.ok(said[0]?.includes('acme/api'), said[0]);
    assert.ok(said[0]?.includes('fatal: bad object'), said[0]);
  });

  it('says it again when the same repository fails for another reason', async () => {
    const said: string[] = [];
    const answers: Answers = { listed: failed, say: (message) => said.push(message) };
    const { reader } = reading(answers);
    await reader('acme/api', base, ['web/src/api.ts']);
    answers.listed = { code: 128, stdout: '', stderr: 'fatal: not a git repository' };
    await reader('acme/api', base, ['web/src/api.ts']);
    assert.equal(said.length, 2, said.join('\n'));
    assert.ok(said[0]?.includes('fatal: bad object'), said[0]);
    assert.ok(said[1]?.includes('fatal: not a git repository'), said[1]);
  });

  it('says it for each repository whose list cannot be built', async () => {
    const said: string[] = [];
    const { reader } = reading({ listed: failed, say: (message) => said.push(message) });
    await reader('acme/api', base, ['web/src/api.ts']);
    await reader('acme/web', base, ['web/src/api.ts']);
    assert.equal(said.length, 2, said.join('\n'));
    assert.ok(said[1]?.includes('acme/web'), said[1]);
  });

  it('says nothing when the list is built', async () => {
    const said: string[] = [];
    const { reader } = reading({ say: (message) => said.push(message) });
    await reader('acme/api', base, ['web/src/api.ts']);
    assert.deepEqual(said, []);
  });
});
