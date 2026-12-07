// The Job Object helper's command (ADR 0039) as plain data: how a command becomes the
// command line CreateProcess gets, how PowerShell is started with it, and the script it runs.
// Windows running the script is the operating system's part, which no test runs (ADR 1631).

import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve, win32 } from 'node:path';
import { describe, it } from 'node:test';
import { pathToFileURL } from 'node:url';
import {
  helperFile,
  jobObjectCommand,
  jobObjectLine,
  windowsArgument,
  windowsEnvironmentBlock,
} from '../../src/platform/job-object.ts';
import { spawnCommand } from '../../src/platform/processes.ts';

describe('windowsArgument', () => {
  // The quoting node's spawn uses (libuv), read back by CommandLineToArgvW and the C runtime.
  const cases: [string, string][] = [
    ['status', 'status'],
    ['', '""'],
    ['a b', '"a b"'],
    ['a\tb', '"a\tb"'],
    ['C:\\Program Files\\Git\\cmd\\git.exe', '"C:\\Program Files\\Git\\cmd\\git.exe"'],
    ['C:\\Git\\git.exe', 'C:\\Git\\git.exe'],
    ['c"d', '"c\\"d"'],
    ['a\\"b', '"a\\\\\\"b"'],
    ['dir with\\', '"dir with\\\\"'],
    ['dir with\\\\', '"dir with\\\\\\\\"'],
    ['a\\b c', '"a\\b c"'],
  ];
  for (const [argument, quoted] of cases) {
    it(`quotes ${JSON.stringify(argument)} as ${quoted}`, () => {
      assert.equal(windowsArgument(argument), quoted);
    });
  }
});

describe('jobObjectLine', () => {
  const env = { SystemRoot: 'C:\\Windows' };

  it('starts a program by its path, with every part quoted as node would', () => {
    const node = 'C:\\Program Files\\nodejs\\node.exe';
    assert.deepEqual(jobObjectLine(spawnCommand(node, ['-e', 'x()', 'a b', ''], 'win32', env)), {
      application: node,
      line: '"C:\\Program Files\\nodejs\\node.exe" -e x() "a b" ""',
    });
  });

  // As node starts a shell command: cmd.exe /d /s /c "<line>", the line checked by
  // windowsCommandLine.
  it('starts a .cmd file through cmd.exe by its full path', () => {
    const npm = 'C:\\Program Files\\nodejs\\npm.cmd';
    assert.deepEqual(jobObjectLine(spawnCommand(npm, ['--version'], 'win32', env)), {
      application: 'C:\\Windows\\System32\\cmd.exe',
      line: 'C:\\Windows\\System32\\cmd.exe /d /s /c ""C:\\Program Files\\nodejs\\npm.cmd" "--version""',
    });
  });
});

describe('jobObjectCommand', () => {
  const env = { PATH: 'C:\\nodejs', SystemRoot: 'D:\\WINDOWS' };
  const git = spawnCommand('C:\\Git\\cmd\\git.exe', ['status'], 'win32', env);
  const script = (args: readonly string[]): string =>
    Buffer.from(args.at(-1) ?? '', 'base64').toString('utf16le');
  const decoded = (value: string): string => Buffer.from(value, 'base64').toString('utf8');

  // Windows PowerShell by its full path, never through PATH or the working directory, as
  // cmd.exe and taskkill are.
  it('starts Windows PowerShell by its full path, without a shell', () => {
    const helper = jobObjectCommand(git, 'D:\\work\\tree');
    assert.equal(helper.file, 'D:\\WINDOWS\\System32\\WindowsPowerShell\\v1.0\\powershell.exe');
    assert.equal(helper.shell, false);
  });

  it('finds PowerShell in C:\\Windows when SystemRoot is not set, and reads it in any case', () => {
    const bare = spawnCommand('C:\\Git\\cmd\\git.exe', [], 'win32', {
      PATH: 'C:\\nodejs',
    });
    assert.equal(
      jobObjectCommand(bare, 'D:\\work').file,
      'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe',
    );
    const upper = spawnCommand('C:\\Git\\cmd\\git.exe', [], 'win32', {
      SYSTEMROOT: 'E:\\Win',
    });
    assert.equal(jobObjectCommand(upper, 'D:\\work').cwd, 'E:\\Win\\System32');
  });

  // No profile, no prompt, and the script as an encoded command, which no execution policy
  // blocks and no quoting can break.
  it('runs the helper script without a profile or a prompt, as an encoded command', () => {
    const { args } = jobObjectCommand(git, 'D:\\work\\tree');
    assert.deepEqual(args.slice(0, -1), [
      '-NoLogo',
      '-NoProfile',
      '-NonInteractive',
      '-EncodedCommand',
    ]);
    assert.match(script(args), /CreateProcessW/);
  });

  // The program gets the caller's environment as a block of its own (CREATE_UNICODE_ENVIRONMENT),
  // which reaches the helper in a variable of the helper's environment: on the command line it
  // would take about 3.6 characters of the 32,767 for each of its own.
  it("gives the helper the command's environment as a block, beside its own", () => {
    const helper = jobObjectCommand(git, 'D:\\work\\tree');
    const { FOEDRUM_JOB_ENVIRONMENT: block, ...rest } = helper.env;
    assert.deepEqual(rest, git.env);
    assert.equal(decoded(block ?? ''), windowsEnvironmentBlock(git.env));
  });

  it('keeps the command line as long, however large the environment', () => {
    const length = (command: typeof git): number => {
      const { file, args } = jobObjectCommand(command, 'D:\\work\\tree');
      return [file, ...args].join(' ').length;
    };
    const large = { ...git, env: { ...git.env, LARGE: 'x'.repeat(10_000) } };
    assert.equal(length(large), length(git));
  });

  // PowerShell runs in System32, so nothing in a repository's folder can take part in it; the
  // program runs where it was asked to.
  it('runs PowerShell in System32 and gives the helper the working directory', () => {
    const helper = jobObjectCommand(git, 'D:\\work\\tree');
    assert.equal(helper.cwd, 'D:\\WINDOWS\\System32');
    assert.match(script(helper.args), /^\$cwd = .*'(.+)'.*$/m);
    const [, cwd = ''] = /^\$cwd = .*'(.+)'.*$/m.exec(script(helper.args)) ?? [];
    assert.equal(decoded(cwd), 'D:\\work\\tree');
  });

  // Every value goes in as base64, so no quote, $ or backtick in a path or argument can change
  // the script.
  it('gives the helper the application and command line, whatever characters they hold', () => {
    const odd = spawnCommand(
      "C:\\it's $(here)\\tool.exe",
      ["'; Remove-Item C:\\ -Recurse #", '`$x', '\u2019'],
      'win32',
      env,
    );
    const text = script(jobObjectCommand(odd, 'D:\\work').args);
    const value = (name: string): string => {
      const [, base64 = ''] = new RegExp(`^\\$${name} = .*'(.+)'.*$`, 'm').exec(text) ?? [];
      return decoded(base64);
    };
    assert.deepEqual({ application: value('file'), line: value('line') }, jobObjectLine(odd));
  });

  // As node's spawn has it: a relative working directory against this process's, and a relative
  // program against the working directory, never against PowerShell's System32.
  it('resolves a relative working directory and program as node would', () => {
    const tool = spawnCommand('tools\\tool.exe', ['a'], 'win32', env);
    const text = script(jobObjectCommand(tool, 'work\\tree').args);
    const value = (name: string): string => {
      const [, base64 = ''] = new RegExp(`^\\$${name} = .*'(.+)'.*$`, 'm').exec(text) ?? [];
      return decoded(base64);
    };
    const cwd = win32.resolve('work\\tree');
    assert.deepEqual(
      { cwd: value('cwd'), file: value('file'), line: value('line') },
      { cwd, file: win32.join(cwd, 'tools\\tool.exe'), line: 'tools\\tool.exe a' },
    );
  });

  // BELOW_NORMAL_PRIORITY_CLASS (0x4000) at creation, beside CREATE_SUSPENDED and
  // CREATE_UNICODE_ENVIRONMENT (0x404): the program never runs at normal, and every process it
  // starts inherits the class.
  it('has the helper create the program below normal priority only when asked (ADR 0413)', () => {
    const flags = (options?: { belowNormal?: boolean }): string => {
      const text = script(jobObjectCommand(git, 'D:\\work\\tree', options).args);
      const [, base64 = ''] = /^\$flags = .*'(.+)'.*$/m.exec(text) ?? [];
      return decoded(base64);
    };
    assert.deepEqual(
      [flags({ belowNormal: true }), flags(), flags({ belowNormal: false })],
      [String(0x4404), String(0x404), String(0x404)],
    );
  });

  // Windows limits a command line to 32,767 characters; the helper must leave most of it to the
  // program's own arguments.
  it('leaves most of the command line to the program', () => {
    const { file, args } = jobObjectCommand(git, 'D:\\work\\tree');
    const length = [file, ...args].join(' ').length;
    assert.ok(length < 12_000, `the helper's command line takes ${length} characters`);
  });

  // With autoloading on, a cmdlet's first call scans every module on the module path, seconds on
  // each start, and a module there could run its own code in the helper (#177).
  it('hands PowerShell a script that turns module autoloading off first and names no Verb-Noun cmdlet, quoted or not, in any case', () => {
    const text = script(jobObjectCommand(git, 'D:\\work\\tree').args);
    assert.equal(text.split('\n')[0], "$PSModuleAutoLoadingPreference = 'None'");
    // PowerShell finds a command whatever its case.
    const own = [...text.matchAll(/^function ([\w-]+)/gm)].map(([, name = '']) =>
      name.toLowerCase(),
    );
    const cmdlets = [...text.matchAll(/(?<![\w$.:-])([A-Za-z]+-[A-Za-z]+)\b/g)]
      .map(([, name = '']) => name)
      .filter((name) => !own.includes(name.toLowerCase()));
    assert.deepEqual(cmdlets, []);
  });

  // Windows reports a crash as an exit code above 2^31: the helper passes the program's on whole.
  it('hands PowerShell a script that exits with the exit code the program ended with', () => {
    const text = script(jobObjectCommand(git, 'D:\\work\\tree').args);
    assert.match(text, /\$k::GetExitCodeProcess\(\$process, \[ref\]\$code\)\nexit \$code$/);
  });

  // Constrained Language Mode forbids the .NET calls that make the job: the helper refuses first.
  it('hands PowerShell a script that refuses another language mode before its inputs and its first kernel32 call', () => {
    const text = script(jobObjectCommand(git, 'D:\\work\\tree').args);
    const check = text.indexOf(
      "if ($ExecutionContext.SessionState.LanguageMode -ne 'FullLanguage') {\nFail ",
    );
    assert.ok(check > 0);
    assert.ok(check < text.indexOf('function Read-Input'));
    assert.ok(check < text.indexOf('$k::'));
  });

  // Windows ends whatever is in the job when its last handle closes, and nothing may leave it.
  it("hands PowerShell a script that makes a kill-on-close job, puts the program in it before it runs, and gives it the caller's block", () => {
    const text = script(jobObjectCommand(git, 'D:\\work\\tree').args);
    // KILL_ON_JOB_CLOSE (0x2000) and DIE_ON_UNHANDLED_EXCEPTION (0x400), and no BREAKAWAY_OK.
    assert.match(text, /\[BitConverter\]::GetBytes\(0x2400\)\.CopyTo\(\$limits, 16\)/);
    assert.match(text, /\$k::SetInformationJobObject\(\$job, 9, \$limits, /);
    assert.match(text, /\$block = \[Text\.Encoding\]::Unicode\.GetBytes\(\$environment\)/);
    assert.match(text, /\$k::CreateProcessW\(\$file, .*, \[int\]\$flags, \$block, \$cwd, /);
    const assigned = text.indexOf('$k::AssignProcessToJobObject($job, $process)');
    assert.ok(assigned > 0);
    assert.ok(assigned < text.indexOf('$k::ResumeThread($thread)'));
  });

  // A program created suspended and in no job would hold the output open: the helper ends it.
  it('hands PowerShell a script that ends a program it could not put in the job or let run, before it says so', () => {
    const text = script(jobObjectCommand(git, 'D:\\work\\tree').args);
    assert.match(
      text,
      /^function Abandon\(\$why\) \{ \[void\]\$k::TerminateProcess\(\$process, 1\); Fail \$why \}$/m,
    );
    assert.match(text, /\$k::AssignProcessToJobObject\(.*\n.*\{ Abandon /);
    assert.match(text, /\$k::ResumeThread\(.*\n.*\{ Abandon /);
    assert.match(
      text,
      /\} catch \{\nif \(\$process -ne \[IntPtr\]::Zero\) \{ \[void\]\$k::TerminateProcess\(\$process, 1\) \}\nFail /,
    );
  });
});

describe('windowsEnvironmentBlock', () => {
  // What CreateProcessW takes as lpEnvironment with CREATE_UNICODE_ENVIRONMENT: name=value
  // entries, sorted by name without regard to case, each ended by NUL, and one more NUL.
  it('lists every variable as name=value, sorted without regard to case, ended by two NULs', () => {
    assert.equal(
      windowsEnvironmentBlock({ b: '2', A: '1', Path: 'C:\\bin', c: 'x=y' }),
      'A=1\0b=2\0c=x=y\0Path=C:\\bin\0\0',
    );
  });

  it('leaves out a variable without a value', () => {
    assert.equal(windowsEnvironmentBlock({ A: '1', B: undefined }), 'A=1\0\0');
  });

  // A brewer's forced git settings are empty values (credential.helper, core.askPass,
  // http.cookieFile): dropped, the user's would come back.
  it('keeps a variable whose value is empty', () => {
    assert.equal(
      windowsEnvironmentBlock({ GIT_CONFIG_KEY_0: 'credential.helper', GIT_CONFIG_VALUE_0: '' }),
      'GIT_CONFIG_KEY_0=credential.helper\0GIT_CONFIG_VALUE_0=\0\0',
    );
  });

  // As node's spawn does on Windows, where names differ only in case: the first in sorted order.
  it('keeps one of the names that differ only in case, the first in sorted order', () => {
    assert.equal(windowsEnvironmentBlock({ Path: 'b', PATH: 'a' }), 'PATH=a\0\0');
  });

  it('is two NULs for an empty environment', () => {
    assert.equal(windowsEnvironmentBlock({}), '\0\0');
  });

  it('keeps every character of a value', () => {
    assert.equal(windowsEnvironmentBlock({ X: 'José ✓ "q"' }), 'X=José ✓ "q"\0\0');
  });
});

describe('helperFile (ADR 0377)', () => {
  it("is found from the emitted code: the package's src/platform/job-object.ps1, which the package ships", () => {
    const root = resolve('package-root');
    const module = pathToFileURL(join(root, 'dist', 'platform', 'job-object.js')).href;
    assert.equal(
      helperFile(module).href,
      pathToFileURL(join(root, 'src', 'platform', 'job-object.ps1')).href,
    );
    const pkg = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8'));
    assert.ok(pkg.files.includes('src/platform/job-object.ps1'), pkg.files.join(', '));
  });

  it('is the helper beside the module in the checkout', () => {
    const module = new URL('../../src/platform/job-object.ts', import.meta.url).href;
    assert.ok(existsSync(helperFile(module)));
  });
});
