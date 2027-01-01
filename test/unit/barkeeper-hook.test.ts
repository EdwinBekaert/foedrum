// The PreToolUse hook of the Barkeeper's session: how the settings register it, what the command
// they name does with a tool call, and which shell commands it lets pass. The command's script
// runs in a worker thread with the call on its stdin, so no process starts.

import assert from 'node:assert/strict';
import { basename, join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { Worker } from 'node:worker_threads';
import { barkeeperHook } from '../../src/brewers/barkeeper-hook.ts';
import {
  type BarkeeperSession,
  barkeeperSession,
  type ClaudeStart,
  type HookEntry,
} from '../helpers/barkeeper-session.ts';

/** What claude writes on a PreToolUse hook's stdin before it runs `command`. */
const toolCall = (command: string) =>
  JSON.stringify({
    session_id: '6f1c2b9e-4d3a-4e8f-9a7b-1c2d3e4f5a6b',
    transcript_path: join('made-up', 'transcript.jsonl'),
    cwd: join('made-up', 'brewery'),
    permission_mode: 'default',
    hook_event_name: 'PreToolUse',
    tool_name: 'Bash',
    tool_input: { command, description: 'runs it' },
  });

const never = <T>() => new Promise<T>(() => {});

/** The hook's answer to the shell running `command`, with its time limit far off. */
const answer = (command: string) =>
  barkeeperHook({ input: async () => toolCall(command), wait: () => never() });

const refused = async (commands: readonly string[]): Promise<void> => {
  const passed: string[] = [];
  for (const command of commands) {
    const { exitCode, stderr } = await answer(command);
    if (exitCode !== 2 || stderr.trim() === '') passed.push(command);
  }
  assert.deepEqual(passed, [], 'not refused with exit 2 and a reason');
};

const passes = async (commands: readonly string[]): Promise<void> => {
  const held: string[] = [];
  for (const command of commands) {
    const { exitCode, stdout } = await answer(command);
    // No output is no decision: the settings' allow and ask rules take it from there.
    if (exitCode !== 0 || stdout !== '') held.push(`${command} (${exitCode}) ${stdout}`);
  }
  assert.deepEqual(held, []);
};

describe('which shell commands the hook lets pass', () => {
  it("lets Foedrum's own commands pass with no decision, so the settings' rules decide", async () => {
    await passes([
      'foedrum status',
      'foedrum stuck',
      'foedrum barkeeper --json',
      'foedrum send-back 12 "fix the check"',
      "foedrum retry 1211 --reason 'the check is flaky'",
      'foedrum once retry 1211 --reason "the engineer asked"',
      'foedrum answer web#12 pale --reason "is it small?"',
      'foedrum retry 12 --reason=flaky',
    ]);
  });

  it('lets a command pass whose quoted reason holds a semicolon, a pipe or an ampersand', async () => {
    await passes([
      'foedrum retry 12 --reason "flaky; run it again"',
      "foedrum retry 12 --reason 'flaky; run it again'",
      'foedrum retry 12 --reason "a | b"',
      "foedrum retry 12 --reason 'a | b'",
      'foedrum retry 12 --reason "R&D && QA"',
      "foedrum retry 12 --reason 'R&D && QA'",
    ]);
  });

  it('lets a command pass whose single quotes hold what the shell then leaves alone', async () => {
    await passes([
      "foedrum retry 12 --reason 'costs $5'",
      "foedrum retry 12 --reason 'the {a,b} *.ts case'",
    ]);
  });

  it("the hook reads '\\'' as an apostrophe of the same text", async () => {
    await passes([
      "foedrum talk comment 'it'\\''s done'",
      "foedrum talk comment ''\\''quoted'\\'''",
      "foedrum talk rewrite 'it'\\''s done' --title 'the queue'\\''s home'",
    ]);
  });

  it("the hook refuses any other backslash outside quotes, a second command after '\\'' and a second line", async () => {
    await refused([
      'foedrum talk comment a\\b',
      "foedrum talk comment 'a'\\b",
      "foedrum talk comment 'a'\\\\''",
      "foedrum talk comment \\'",
      "foedrum talk comment 'a'\\' ; ls",
      "foedrum talk comment 'a'\\''b' ; ls",
      "foedrum talk comment 'a'\\''b'\nls",
    ]);
  });

  it('refuses a command that is not foedrum', async () => {
    await refused(['ls', 'cat models.jsonc', 'foedrumx status', 'echo foedrum status', '']);
  });

  it('refuses a joined command', async () => {
    await refused([
      'foedrum status && rm -rf .',
      'foedrum status || ls',
      'foedrum status; ls',
      'foedrum status & ls',
      'foedrum status;ls',
    ]);
  });

  it('refuses a piped command', async () => {
    await refused(['foedrum status | sh', 'foedrum status |& sh']);
  });

  it('refuses a redirected command', async () => {
    await refused([
      'foedrum status > foedrum.jsonc',
      'foedrum status >> notes',
      'foedrum answer 12 < models.jsonc',
      'foedrum status 2>&1',
      'foedrum answer 12 <<< yes',
    ]);
  });

  it('refuses a substituted command', async () => {
    await refused([
      'foedrum status $(ls)',
      'foedrum status `ls`',
      'foedrum status <(ls)',
      '(foedrum status)',
    ]);
  });

  it('refuses a second line', async () => {
    await refused([
      'foedrum status\nls',
      'foedrum status\r\nls',
      'foedrum retry 12 # why\nls',
      // A line break inside quotes, or behind a backslash in them.
      "foedrum retry 12 --reason 'a\nb'",
      "foedrum retry 12 --reason 'a\rb'",
      'foedrum retry 12 --reason "a\nb"',
      'foedrum retry 12 --reason "a\rb"',
      'foedrum retry 12 --reason "a\\\nb"',
      'foedrum retry 12 --reason "a\\\rb"',
    ]);
  });

  it('refuses an unquoted ~, which the shell expands to a home folder', async () => {
    await refused([
      'foedrum status ~',
      'foedrum status ~root',
      'foedrum retry 12 --reason ~/notes',
    ]);
  });

  it("refuses a word that starts with =, which zsh expands to a program's path", async () => {
    await refused(['foedrum status =ls', 'foedrum retry 12 --reason =ls']);
  });

  it('refuses a quote that an escape or its absence closes before a joined command', async () => {
    await refused([
      // A backslash before a backslash, then the closing quote.
      'foedrum retry 12 --reason "a\\\\" ; ls',
      // Single quotes know no escape, so the second quote closes them.
      "foedrum retry 12 --reason 'a\\' ; ls",
    ]);
  });

  it('refuses a joined command behind an escaped quote or an escaped backslash', async () => {
    await refused([
      // Outside quotes a backslash makes the quote a plain character, so it opens no quoted text.
      "foedrum retry 12 \\' ; ls \\'",
      'foedrum retry 12 \\" ; ls \\"',
      // The first backslash escapes the second, so the semicolon still joins.
      'foedrum status \\\\; ls',
    ]);
  });

  it('refuses a variable set before foedrum', async () => {
    await refused([
      'FOEDRUM_SURFACE= foedrum retry 12',
      'X=1 foedrum status',
      'env FOEDRUM_SURFACE= foedrum retry 12',
    ]);
  });

  it('refuses foedrum started through npx, node or a path', async () => {
    await refused([
      'npx foedrum status',
      'node src/cli/main.ts status',
      'node_modules/.bin/foedrum status',
      './foedrum status',
    ]);
  });

  it('refuses any spelling of the word after foedrum but plain letters and hyphens after one space', async () => {
    await refused([
      'foedrum  once retry 12',
      'foedrum\tonce retry 12',
      'foedrum once\tretry 12',
      'foedrum "once" retry 12',
      "foedrum 'once' retry 12",
      "foedrum o''nce retry 12",
      'foedrum once"" retry 12',
      'foedrum o\\nce retry 12',
      'foedrum \\once retry 12',
    ]);
  });

  it('refuses every $, backtick, brace and glob the shell would expand', async () => {
    await refused([
      'foedrum {once,retry,1211}',
      'foedrum ${X:-once} retry 1211',
      'foedrum retry $ISSUE',
      // The first backslash escapes the second, so the variable still expands.
      'foedrum retry \\\\$HOME',
      "foedrum retry 12 --reason $'a'",
      'foedrum retry {12,13}',
      'foedrum retry {1..9}',
      'foedrum retry 12 --reason `id`',
      'foedrum status *',
      'foedrum retry 1?',
      'foedrum retry [0-9]',
    ]);
  });

  it('refuses a reason in double quotes that holds a $NAME or another substitution', async () => {
    await refused([
      'foedrum retry 12 --reason "the value is $GH_TOKEN"',
      'foedrum retry 12 --reason "$HOME"',
      'foedrum retry 12 --reason "in ${PATH}"',
      'foedrum retry 12 --reason "$(id)"',
      'foedrum retry 12 --reason "`id`"',
      // Two backslashes: the second is escaped, what follows them is not.
      'foedrum retry 12 --reason "a\\\\$HOME"',
      'foedrum retry 12 --reason "a\\\\`id`"',
    ]);
  });
});

/** `start` with a quoted reason that makes the command `length` characters long. */
const longCommand = (start: string, length: number): string => {
  const open = `${start} --reason '`;
  return `${open}${'a'.repeat(length - open.length - 1)}'`;
};

describe('how long a command the hook lets pass', () => {
  it('refuses a command over 10,000 characters and says to shorten it', async () => {
    for (const start of ['foedrum retry 12', 'foedrum once retry 12']) {
      const command = longCommand(start, 10_001);
      assert.equal(command.length, 10_001);
      const { exitCode, stdout, stderr } = await answer(command);
      assert.deepEqual([exitCode, stdout], [2, ''], start);
      assert.match(stderr, /10,?000 characters.*shorten/i);
    }
  });

  it('lets a command of 10,000 characters pass', async () => {
    const command = longCommand('foedrum once retry 12', 10_000);
    assert.equal(command.length, 10_000);
    await passes([command]);
  });
});

/** The command hooks the settings register for a tool. */
const hooksFor = ({ settings }: ClaudeStart, tool: string): HookEntry[] =>
  (settings.hooks?.PreToolUse ?? [])
    .filter(({ matcher = '' }) =>
      matcher === '' || matcher === '*' ? true : new RegExp(`^(?:${matcher})$`).test(tool),
    )
    .flatMap(({ hooks = [] }) => hooks);

/** A command line's words, quotes taken off, up to what would join another command. */
const words = (line: string): string[] => {
  const found: string[] = [];
  for (const [, double, single, plain, joins] of line.matchAll(
    /"([^"]*)"|'([^']*)'|([^\s"'|;&]+)|([|;&])/g,
  )) {
    if (joins !== undefined) break;
    found.push(double ?? single ?? plain ?? '');
  }
  return found;
};

/** How long a thread may run before it is stopped: only a guard against a hang. */
const HANG_MS = 30_000;

/** Makes the script's own time limit pass at once. */
const DUE = new URL('../helpers/barkeeper-hook-due.ts', import.meta.url).href;

/**
 * Runs the script the hook's command names with `input` on its stdin, in a thread of its own.
 * With `open`, the stdin is never ended.
 */
const runCommand = (
  { command, args }: HookEntry,
  input: string,
  env: NodeJS.ProcessEnv,
  { open = false, execArgv = [] as string[] } = {},
): Promise<{ exitCode: number; stdout: string; stderr: string }> => {
  const [program = '', ...rest] = args === undefined ? words(command) : [command, ...args];
  assert.match(basename(program), /^node(\.exe)?$/i, `the hook runs ${command}`);
  const at = rest.findIndex((word) => /\.(ts|js|mjs)$/.test(word));
  assert.notEqual(at, -1, `no script in ${command}`);
  return new Promise((resolve, reject) => {
    const worker = new Worker(rest[at] as string, {
      argv: rest.slice(at + 1),
      execArgv,
      env: env as Record<string, string>,
      stdin: true,
      stdout: true,
      stderr: true,
    });
    let stdout = '';
    let stderr = '';
    worker.stdout.on('data', (chunk) => {
      stdout += chunk;
    });
    worker.stderr.on('data', (chunk) => {
      stderr += chunk;
    });
    worker.on('error', reject);
    const guard = setTimeout(() => void worker.terminate(), HANG_MS);
    worker.on('exit', (exitCode) => {
      clearTimeout(guard);
      setImmediate(() => resolve({ exitCode, stdout, stderr }));
    });
    if (open) worker.stdin?.write(input);
    else worker.stdin?.end(input);
  });
};

describe("the hook in the Barkeeper session's settings", () => {
  let barkeeper: BarkeeperSession;
  let started: ClaudeStart | undefined;

  before(async () => {
    barkeeper = barkeeperSession();
    await barkeeper.run();
    [started] = barkeeper.starts;
  });
  after(() => barkeeper.remove());

  /** The one hook on the shell tool. */
  const hook = (): HookEntry => {
    assert.ok(started, 'claude was not started');
    const hooks = hooksFor(started, 'Bash');
    assert.equal(hooks.length, 1, JSON.stringify(started.settings.hooks));
    return hooks[0] as HookEntry;
  };
  const run = (input: string) => runCommand(hook(), input, (started as ClaudeStart).env);

  it('is registered on the shell tool and not on a read, and its command denies ls', async () => {
    assert.equal(hook().type, 'command');
    assert.deepEqual(hooksFor(started as ClaudeStart, 'Read'), []);
    const { exitCode, stderr } = await run(toolCall('ls'));
    assert.equal(exitCode, 2, stderr);
  });

  it('has a command that lets a foedrum command pass with no decision', async () => {
    const { exitCode, stdout, stderr } = await run(toolCall('foedrum status'));
    assert.deepEqual([exitCode, stdout], [0, ''], stderr);
  });

  it('has a command that refuses the call when it cannot read its input', async () => {
    const { exitCode, stderr } = await run('{"tool_name": "Bash", "tool_in');
    assert.equal(exitCode, 2, stderr);
  });

  // A program that cannot start gives no exit code of its own: claude must refuse for it.
  it('tells claude to refuse the call when its program is missing or fails', () => {
    assert.equal(hook().onFailure, 'block');
  });

  it('has a time limit of its own, shorter than the timeout claude gives it', async () => {
    const limits: number[] = [];
    await barkeeperHook({
      input: async () => toolCall('foedrum status'),
      wait: (ms) => {
        limits.push(ms);
        return never();
      },
    });
    const { timeout = 0 } = hook();
    assert.equal(limits.length, 1);
    assert.ok((limits[0] ?? 0) > 0, `limit ${limits[0]} ms`);
    assert.ok((limits[0] ?? 0) < timeout * 1000, `limit ${limits[0]} ms, timeout ${timeout} s`);
  });

  it('has a command that refuses the call when its time limit passes with its input still open', async () => {
    const { timeout = 0 } = hook();
    // Only a limit shorter than claude's passes at once.
    const env = { ...(started as ClaudeStart).env, HOOK_DUE_BELOW_MS: String(timeout * 1000) };
    const { exitCode, stderr } = await runCommand(hook(), '{"tool_name": "Bash", ', env, {
      open: true,
      execArgv: ['--import', DUE],
    });
    assert.equal(exitCode, 2, stderr);
    assert.notEqual(stderr.trim(), '');
  });
});

describe('the hook that fails', () => {
  it('refuses the call when its time limit passes', async () => {
    const { exitCode, stderr } = await barkeeperHook({
      input: () => never(),
      wait: async () => {},
    });
    assert.equal(exitCode, 2);
    assert.notEqual(stderr.trim(), '');
  });

  it('refuses the call when it crashes', async () => {
    const { exitCode } = await barkeeperHook({
      input: async () => toolCall('foedrum status'),
      wait: () => {
        throw new Error('the hook broke');
      },
    });
    assert.equal(exitCode, 2);
  });

  it('refuses the call when its input cannot be read', async () => {
    const { exitCode } = await barkeeperHook({
      input: async () => {
        throw new Error('EPIPE');
      },
      wait: () => never(),
    });
    assert.equal(exitCode, 2);
  });

  it('refuses a call that names no command', async () => {
    for (const input of ['null', '{}', '{"tool_name":"Bash","tool_input":{}}']) {
      const { exitCode } = await barkeeperHook({ input: async () => input, wait: () => never() });
      assert.equal(exitCode, 2, input);
    }
  });
});
