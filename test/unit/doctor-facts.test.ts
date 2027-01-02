// `foedrum doctor`'s shell with a fake PATH and a fake process runner, which answers with plain
// data and, at the end, with what the real tools printed, recorded once.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { z } from 'zod';
import { diagnose, formatDiagnosis } from '../../src/cli/doctor.ts';
import { type DoctorShell, gatherDoctorFacts } from '../../src/cli/doctor-facts.ts';
import type { ExecOptions, ExecProcess, ExecResult } from '../../src/platform/processes.ts';
import { breweryConfig } from '../helpers/brewery-config.ts';
import { GH_LOGGED_IN_ANSWER, MADE_UP_HOST } from '../helpers/canned-gh.ts';

const onPath: Record<string, string> = {
  npm: '/usr/bin/npm',
  git: '/usr/bin/git',
  claude: '/home/brewer/.local/bin/claude',
  socat: '/usr/bin/socat',
  slirp4netns: '/usr/bin/slirp4netns',
  'agent-browser': '/usr/local/bin/agent-browser',
};

const answers: Record<string, ExecResult> = {
  '/usr/bin/npm': { exitCode: 0, stdout: '11.6.2\n', stderr: '', output: '11.6.2\n' },
  '/usr/bin/git': {
    exitCode: 0,
    stdout: 'git version 2.47.1\n',
    stderr: '',
    output: 'git version 2.47.1\n',
  },
  '/home/brewer/.local/bin/claude': {
    exitCode: null,
    stdout: '',
    stderr: '',
    output: '',
    killed: 'timed-out',
  },
  '/usr/bin/socat': {
    exitCode: 0,
    stdout: 'socat version 1.7.4.4\n',
    stderr: '',
    output: 'socat version 1.7.4.4\n',
  },
  '/usr/bin/slirp4netns': {
    exitCode: 0,
    stdout: 'slirp4netns version 1.2.1\n',
    stderr: '',
    output: 'slirp4netns version 1.2.1\n',
  },
  '/usr/local/bin/agent-browser': {
    exitCode: 0,
    stdout: 'agent-browser 0.39.2\n',
    stderr: '',
    output: 'agent-browser 0.39.2\n',
  },
  // git config exits 1 when no setting matches.
  '/usr/bin/git config --null --get-regexp ^credential\\.': {
    exitCode: 1,
    stdout: '',
    stderr: '',
    output: '',
  },
};

// The call doctor makes to read git's credential helpers.
const CREDENTIALS = ['config', '--null', '--get-regexp', '^credential\\.'];

// What a fake shell finds on PATH and answers besides the tools above.
interface Extra {
  onPath: Record<string, string>;
  answers: Record<string, ExecResult>;
}

const fakeShell = (extra: Extra = { onPath: {}, answers: {} }) => {
  const calls: { file: string; args: readonly string[]; options: ExecOptions }[] = [];
  const exec: ExecProcess = async (file, args, options) => {
    calls.push({ file, args, options });
    // By the whole command first, then by the program alone.
    const command = [file, ...args].join(' ');
    const answer =
      extra.answers[command] ?? answers[command] ?? extra.answers[file] ?? answers[file];
    if (answer === undefined) throw new Error(`unexpected ${file}`);
    return answer;
  };
  const shell: DoctorShell = {
    exec,
    resolve: (name) => extra.onPath[name] ?? onPath[name],
    platform: 'linux',
    kernelRelease: '6.8.0-45-generic',
    node: '24.20.0',
    execPath: '/usr/bin/node',
    cwd: '/work/brewery',
  };
  return { calls, shell };
};

describe('gatherDoctorFacts', () => {
  it('passes the platform, kernel release and Node version on', async () => {
    const { shell } = fakeShell();
    const facts = await gatherDoctorFacts(shell);
    assert.equal(facts.platform, 'linux');
    assert.equal(facts.kernelRelease, '6.8.0-45-generic');
    assert.equal(facts.node, '24.20.0');
  });

  it('runs the version command of each tool on PATH, by its resolved path', async () => {
    const { calls, shell } = fakeShell();
    await gatherDoctorFacts(shell);
    // The login checks are not version commands.
    const versions = calls.filter(({ args }) => args[0] !== 'auth');
    assert.deepEqual(
      versions.map(({ file, args }) => [file, args]).sort(),
      [
        ['/home/brewer/.local/bin/claude', ['--version']],
        ['/usr/bin/git', ['--version']],
        ['/usr/bin/git', CREDENTIALS],
        ['/usr/bin/npm', ['--version']],
        // socat has no --version.
        ['/usr/bin/socat', ['-V']],
        ['/usr/bin/slirp4netns', ['--version']],
        ['/usr/local/bin/agent-browser', ['--version']],
      ].sort(),
    );
  });

  it('runs every version command in the working directory with a deadline', async () => {
    const { calls, shell } = fakeShell();
    await gatherDoctorFacts(shell);
    for (const { options } of calls) {
      assert.equal(options.cwd, '/work/brewery');
      assert.equal(options.timeoutMs, 10_000);
    }
  });

  it('records each tool with its path and answer, and the tools not on PATH as undefined', async () => {
    const { shell } = fakeShell();
    assert.deepEqual((await gatherDoctorFacts(shell)).tools, {
      npm: { path: '/usr/bin/npm', exitCode: 0, output: '11.6.2\n' },
      git: { path: '/usr/bin/git', exitCode: 0, output: 'git version 2.47.1\n' },
      gh: undefined,
      // A command the runner killed at its deadline says so first, so doctor can show why.
      claude: {
        path: '/home/brewer/.local/bin/claude',
        exitCode: null,
        output: 'timed out after 10 s\n',
      },
      bwrap: undefined,
      socat: { path: '/usr/bin/socat', exitCode: 0, output: 'socat version 1.7.4.4\n' },
      pasta: undefined,
      slirp4netns: {
        path: '/usr/bin/slirp4netns',
        exitCode: 0,
        output: 'slirp4netns version 1.2.1\n',
      },
      'agent-browser': {
        path: '/usr/local/bin/agent-browser',
        exitCode: 0,
        output: 'agent-browser 0.39.2\n',
      },
    });
  });

  it('records agent-browser as undefined when it is not on PATH, and never runs it', async () => {
    const { calls, shell } = fakeShell();
    const without: DoctorShell = {
      ...shell,
      resolve: (name) => (name === 'agent-browser' ? undefined : shell.resolve(name)),
    };
    const facts = await gatherDoctorFacts(without);
    assert.equal(facts.tools['agent-browser'], undefined);
    assert.ok(!calls.some(({ file }) => file.includes('agent-browser')));
  });

  /** Doctor's report where `.foedrum/local.jsonc` reads as `machine` does. */
  const reportWith = async (machine: () => string): Promise<string> => {
    const { shell } = fakeShell();
    const path = join('/work/brewery', '.foedrum', 'local.jsonc');
    const readFile = (read: string) => (read === path ? machine() : undefined);
    return formatDiagnosis(diagnose(await gatherDoctorFacts({ ...shell, readFile })));
  };

  it('says whether .foedrum/local.jsonc has a notify command (#1062)', async () => {
    const set = await reportWith(() => '// This machine.\n{ "notify": "send" }');
    assert.match(set, /^Notify: set\b/m);
    assert.match(await reportWith(() => '{}'), /^Notify: not set\b/m);
  });

  it('says it cannot tell of the notify command when local.jsonc cannot be read (#1062)', async () => {
    const report = await reportWith(() => {
      throw new Error('EACCES: permission denied');
    });
    assert.match(report, /^Notify: .*cannot be read/m);
  });

  // Whether pasta can forward a setup's resolver.
  it("reads the host's /etc/resolv.conf on Linux, and nothing for it elsewhere", async () => {
    const { shell } = fakeShell();
    const read: string[] = [];
    const readFile = (path: string) => {
      read.push(path);
      return path === '/etc/resolv.conf' ? 'nameserver 127.0.0.53\n' : undefined;
    };
    const facts = await gatherDoctorFacts({ ...shell, readFile });
    assert.equal(facts.resolvConf, 'nameserver 127.0.0.53\n');
    read.length = 0;
    const mac = await gatherDoctorFacts({ ...shell, platform: 'darwin', readFile });
    assert.equal(mac.resolvConf, undefined);
    assert.ok(!read.includes('/etc/resolv.conf'));
  });

  it('reads no /etc/resolv.conf when it cannot be read', async () => {
    const { shell } = fakeShell();
    const readFile = (path: string) => {
      if (path === '/etc/resolv.conf') throw new Error('EACCES: permission denied');
      return undefined;
    };
    assert.equal((await gatherDoctorFacts({ ...shell, readFile })).resolvConf, undefined);
  });

  // The upstream servers pasta forwards to behind the stub.
  it("reads systemd-resolved's /run/systemd/resolve/resolv.conf on Linux, and nothing for it elsewhere", async () => {
    const { shell } = fakeShell();
    const read: string[] = [];
    const readFile = (path: string) => {
      read.push(path);
      return path === '/run/systemd/resolve/resolv.conf' ? 'nameserver 192.168.1.1\n' : undefined;
    };
    const facts = await gatherDoctorFacts({ ...shell, readFile });
    assert.equal(facts.systemdResolvConf, 'nameserver 192.168.1.1\n');
    read.length = 0;
    const mac = await gatherDoctorFacts({ ...shell, platform: 'darwin', readFile });
    assert.equal(mac.systemdResolvConf, undefined);
    assert.ok(!read.includes('/run/systemd/resolve/resolv.conf'));
  });

  it("keeps an unreadable /etc/resolv.conf from hiding systemd-resolved's file", async () => {
    const { shell } = fakeShell();
    const readFile = (path: string) => {
      if (path === '/etc/resolv.conf') throw new Error('EACCES: permission denied');
      return path === '/run/systemd/resolve/resolv.conf' ? 'nameserver 192.168.1.1\n' : undefined;
    };
    const facts = await gatherDoctorFacts({ ...shell, readFile });
    assert.equal(facts.resolvConf, undefined);
    assert.equal(facts.systemdResolvConf, 'nameserver 192.168.1.1\n');
  });

  // pasta takes the upstream server through --dns-host only from its snapshot of 2024-10-30: doctor
  // asks pasta's own help, where behind the stub an upstream server would be used.
  describe('whether pasta takes --dns-host', () => {
    const stubText = 'nameserver 127.0.0.53\noptions edns0 trust-ad\n';
    const PASTA_VERSION: ExecResult = {
      exitCode: 0,
      stdout: 'pasta 2024_11_07.b3b3a8c\n',
      stderr: '',
      output: 'pasta 2024_11_07.b3b3a8c\n',
    };
    const WITH_DNS_HOST = [
      'Usage: pasta [OPTION]... [COMMAND] [ARGS]...',
      '  --dns-forward ADDR\tForward DNS queries sent to ADDR',
      '  --dns-host ADDR\tHost nameserver to direct queries to',
      '  --dns-search LIST\tSearch domains to announce',
      '',
    ].join('\n');
    // The same help from before the option: its neighbours there, never itself.
    const WITHOUT_DNS_HOST = WITH_DNS_HOST.split('\n')
      .filter((text) => !text.includes('--dns-host'))
      .join('\n');
    const helped = (stdout: string, more: Partial<ExecResult> = {}): ExecResult => ({
      exitCode: 0,
      stdout,
      stderr: '',
      output: stdout,
      ...more,
    });
    const pastaShell = (help: ExecResult) =>
      fakeShell({
        onPath: { pasta: '/usr/bin/pasta' },
        answers: { '/usr/bin/pasta --version': PASTA_VERSION, '/usr/bin/pasta --help': help },
      });
    const reads =
      (resolv: string | undefined, systemd: string | undefined) =>
      (path: string): string | undefined =>
        path === '/etc/resolv.conf'
          ? resolv
          : path === '/run/systemd/resolve/resolv.conf'
            ? systemd
            : undefined;
    const helpCalls = <T extends { args: readonly string[] }>(calls: readonly T[]) =>
      calls.filter(({ args }) => args.includes('--help'));

    it("asks pasta's own help once, in the working directory with a deadline, behind the stub where systemd-resolved's file names an upstream server", async () => {
      const { calls, shell } = pastaShell(helped(WITH_DNS_HOST));
      const readFile = reads(stubText, 'nameserver 192.168.1.1\n');
      await gatherDoctorFacts({ ...shell, readFile });
      const asked = helpCalls(calls);
      assert.equal(asked.length, 1);
      assert.deepEqual(asked[0]?.args, ['--help']);
      assert.equal(asked[0]?.options.cwd, '/work/brewery');
      assert.equal(asked[0]?.options.timeoutMs, 10_000);
    });

    it("records that pasta takes --dns-host when its help names the option, and doctor names the setup's upstream server", async () => {
      const { shell } = pastaShell(helped(WITH_DNS_HOST));
      const readFile = reads(stubText, 'nameserver 192.168.1.1\n');
      const facts = await gatherDoctorFacts({ ...shell, readFile });
      assert.equal(facts.pastaDnsHost, true);
      assert.match(
        diagnose(facts).setupNetwork ?? '',
        /^Setup network: pasta, isolated \(.*; names looked up through systemd-resolved's upstream 192\.168\.1\.1\)$/,
      );
    });

    it('records that pasta takes --dns-host when its help is printed on stderr, as older pasta prints it', async () => {
      const { shell } = pastaShell(
        helped('', { stderr: WITH_DNS_HOST, output: WITH_DNS_HOST, exitCode: 1 }),
      );
      const readFile = reads(stubText, 'nameserver 192.168.1.1\n');
      assert.equal((await gatherDoctorFacts({ ...shell, readFile })).pastaDnsHost, true);
    });

    it("records that pasta does not take --dns-host when its help names only the options beside it, and doctor passes over pasta's upstream", async () => {
      const { shell } = pastaShell(helped(WITHOUT_DNS_HOST));
      const readFile = reads(stubText, 'nameserver 192.168.1.1\n');
      const facts = await gatherDoctorFacts({ ...shell, readFile });
      assert.equal(facts.pastaDnsHost, false);
      assert.match(
        diagnose(facts).setupNetwork ?? '',
        /^Setup network: slirp4netns, not isolated: .*; pasta is here, but \/etc\/resolv\.conf's first nameserver 127\.0\.0\.53 is a loopback address/,
      );
    });

    it('records that pasta does not take --dns-host when its help was killed at the deadline', async () => {
      const killed = helped('', { exitCode: null, killed: 'timed-out' });
      const { shell } = pastaShell(killed);
      const readFile = reads(stubText, 'nameserver 192.168.1.1\n');
      assert.equal((await gatherDoctorFacts({ ...shell, readFile })).pastaDnsHost, false);
    });

    // Behind no stub pasta needs no upstream server, so doctor asks it nothing.
    it('asks pasta no help for a plain /etc/resolv.conf, whatever systemd-resolved lists (regression test)', async () => {
      const { calls, shell } = pastaShell(helped(WITH_DNS_HOST));
      const readFile = reads('nameserver 192.168.1.1\n', 'nameserver 10.1.1.1\n');
      await gatherDoctorFacts({ ...shell, readFile });
      assert.deepEqual(helpCalls(calls), []);
    });

    it("asks pasta no help behind the stub when systemd-resolved's file names only loopback servers (regression test)", async () => {
      const { calls, shell } = pastaShell(helped(WITH_DNS_HOST));
      await gatherDoctorFacts({ ...shell, readFile: reads(stubText, 'nameserver 127.0.0.1\n') });
      assert.deepEqual(helpCalls(calls), []);
    });

    it("asks pasta no help behind the stub when systemd-resolved's file cannot be read (regression test)", async () => {
      const { calls, shell } = pastaShell(helped(WITH_DNS_HOST));
      await gatherDoctorFacts({ ...shell, readFile: reads(stubText, undefined) });
      assert.deepEqual(helpCalls(calls), []);
    });

    it('asks no help where pasta is not on PATH, though the files name an upstream server (regression test)', async () => {
      const { calls, shell } = fakeShell();
      const readFile = reads(stubText, 'nameserver 192.168.1.1\n');
      await gatherDoctorFacts({ ...shell, readFile });
      assert.deepEqual(helpCalls(calls), []);
    });

    it('asks pasta no help off Linux, where no resolver file is read (regression test)', async () => {
      const { calls, shell } = pastaShell(helped(WITH_DNS_HOST));
      const readFile = reads(stubText, 'nameserver 192.168.1.1\n');
      await gatherDoctorFacts({ ...shell, platform: 'darwin', readFile });
      assert.deepEqual(helpCalls(calls), []);
    });
  });

  // Brewers run only in a Job Object on Windows, so doctor tries one: node, doing
  // nothing, held in a job by the runner.
  it('on Windows, holds node in a Job Object and records how it answered', async () => {
    const said =
      'node.exe: cannot run in a Job Object: PowerShell runs in ConstrainedLanguage mode';
    const refused: ExecResult = { exitCode: null, stdout: '', stderr: said, output: said };
    const { calls, shell } = fakeShell({ onPath: {}, answers: { '/usr/bin/node': refused } });
    const facts = await gatherDoctorFacts({ ...shell, platform: 'win32' });
    const held = calls.filter(({ options }) => options.jobObject === true);
    assert.deepEqual(
      held.map(({ file, args, options }) => [file, args, options.cwd, options.timeoutMs]),
      [['/usr/bin/node', ['-e', ''], '/work/brewery', 10_000]],
    );
    assert.deepEqual(facts.jobObject, { exitCode: null, output: said });
  });

  it('holds nothing in a Job Object elsewhere', async () => {
    const { calls, shell } = fakeShell();
    const facts = await gatherDoctorFacts(shell);
    assert.equal(facts.jobObject, undefined);
    assert.ok(calls.every(({ options }) => options.jobObject !== true));
  });

  const timedOut: ExecResult = {
    exitCode: null,
    stdout: '',
    stderr: '',
    output: '',
    killed: 'timed-out',
  };

  it('says first that the Job Object probe was killed at its deadline', async () => {
    const { shell } = fakeShell({ onPath: {}, answers: { '/usr/bin/node': timedOut } });
    const facts = await gatherDoctorFacts({ ...shell, platform: 'win32' });
    assert.deepEqual(facts.jobObject, { exitCode: null, output: 'timed out after 10 s\n' });
  });
});

// Foedrum reaches GitHub only through gh's own login.
describe("gatherDoctorFacts: gh's login and git's credential helpers", () => {
  const out = (stdout: string, exitCode = 0, stderr = ''): ExecResult => ({
    exitCode,
    stdout,
    stderr,
    output: `${stdout}${stderr}`,
  });
  const withGh: Extra = {
    onPath: { gh: '/usr/bin/gh' },
    answers: {
      '/usr/bin/gh': out('gh version 2.102.0 (2026-09-30)\n'),
      '/usr/bin/gh auth status --hostname ghe.example': out(
        'ghe.example\n  ✓ Logged in to ghe.example account brewer (keyring)\n',
      ),
      '/usr/bin/gh auth status --hostname github.com': out(
        '',
        1,
        'You are not logged into any GitHub hosts. To log in, run: gh auth login\n',
      ),
      // A warning on stderr stays out of the listing, which is NUL-separated stdout only.
      '/usr/bin/git config --null --get-regexp ^credential\\.': out(
        'credential.https://ghe.example.helper\n!/usr/bin/gh auth git-credential\0',
        0,
        'warning: unable to access /home/brewer/.config/git/attributes\n',
      ),
    },
  };
  const ghe = JSON.stringify(
    breweryConfig({ repositories: {}, githubApi: 'https://ghe.example/api/v3' }),
  );

  it('asks gh about the host foedrum.jsonc names, and git for its credential settings', async () => {
    const { calls, shell } = fakeShell(withGh);
    const facts = await gatherDoctorFacts({ ...shell, readFile: () => ghe });
    assert.deepEqual(facts.github, {
      host: 'ghe.example',
      login: {
        exitCode: 0,
        output: 'ghe.example\n  ✓ Logged in to ghe.example account brewer (keyring)\n',
      },
      credentials: {
        exitCode: 0,
        output: 'credential.https://ghe.example.helper\n!/usr/bin/gh auth git-credential\0',
      },
    });
    const asked = calls.filter(
      ({ file, args }) => file !== onPath.claude && (args[0] === 'auth' || args[0] === 'config'),
    );
    assert.deepEqual(
      asked.map(({ file, args, options }) => [file, args, options.cwd, options.timeoutMs]),
      [
        ['/usr/bin/gh', ['auth', 'status', '--hostname', 'ghe.example'], '/work/brewery', 10_000],
        ['/usr/bin/git', CREDENTIALS, '/work/brewery', 10_000],
      ],
    );
  });

  // What git 2.56.0 printed for a system helper, then the helpers gh auth setup-git writes: an
  // empty one, which clears those before it, then gh's.
  it('is content with the helper gh auth setup-git writes, as git listed it', async () => {
    const reportFor = async (listed: string) => {
      const { shell } = fakeShell({
        onPath: withGh.onPath,
        answers: { ...withGh.answers, [`/usr/bin/git ${CREDENTIALS.join(' ')}`]: out(listed) },
      });
      const facts = await gatherDoctorFacts({ ...shell, readFile: () => ghe });
      return formatDiagnosis(diagnose(facts));
    };
    const cleared = 'credential.helper\nmanager\0credential.https://ghe.example.helper\n\0';
    const report = await reportFor(
      `${cleared}credential.https://ghe.example.helper\n!gh auth git-credential\0`,
    );
    assert.doesNotMatch(report, /credential helper|credentials, not gh/);
    assert.match(
      await reportFor(cleared),
      /git has no credential helper for https:\/\/ghe\.example/,
    );
  });

  it('asks gh without the token variables, which gh would take for a login', async () => {
    const { calls, shell } = fakeShell(withGh);
    await gatherDoctorFacts({
      ...shell,
      env: { PATH: '/usr/bin', GH_TOKEN: 'a', GITHUB_TOKEN: 'b', GH_ENTERPRISE_TOKEN: 'c' },
    });
    const status = calls.find(({ file, args }) => file === '/usr/bin/gh' && args[0] === 'auth');
    assert.deepEqual(status?.options.env, { PATH: '/usr/bin' });
  });

  it('keeps what gh said when it has no login, from stderr too', async () => {
    const { shell } = fakeShell(withGh);
    const facts = await gatherDoctorFacts(shell);
    assert.deepEqual(facts.github?.login, {
      exitCode: 1,
      output: 'You are not logged into any GitHub hosts. To log in, run: gh auth login\n',
    });
    // No foedrum.jsonc: github.com.
    assert.equal(facts.github?.host, 'github.com');
  });

  it('asks about the host the shell names, before the one foedrum.jsonc names', async () => {
    const { calls, shell } = fakeShell(withGh);
    const facts = await gatherDoctorFacts({ ...shell, githubHost: 'github.com' });
    assert.equal(facts.github?.host, 'github.com');
    assert.ok(calls.some(({ args }) => args.join(' ') === 'auth status --hostname github.com'));
  });

  it('has no login without gh, and no helpers without git', async () => {
    const { shell } = fakeShell();
    assert.equal((await gatherDoctorFacts(shell)).github?.login, undefined);
    const noGit = fakeShell(withGh);
    const facts = await gatherDoctorFacts({
      ...noGit.shell,
      resolve: (name) => (name === 'git' ? undefined : noGit.shell.resolve(name)),
    });
    assert.equal(facts.github?.credentials, undefined);
    assert.equal(facts.github?.login?.exitCode, 1);
  });

  it('says first that gh was killed at its deadline', async () => {
    const killed: ExecResult = { ...out(''), exitCode: null, killed: 'timed-out' };
    const { shell } = fakeShell({
      onPath: withGh.onPath,
      answers: { ...withGh.answers, '/usr/bin/gh auth status --hostname github.com': killed },
    });
    const facts = await gatherDoctorFacts(shell);
    assert.deepEqual(facts.github?.login, { exitCode: null, output: 'timed out after 10 s\n' });
  });
});

describe("gatherDoctorFacts: AppArmor's limit on user namespaces (ADR 0076)", () => {
  it('records whether AppArmor restricts unprivileged user namespaces, when the shell can tell', async () => {
    const { shell } = fakeShell();
    for (const restricted of [true, false]) {
      const facts = await gatherDoctorFacts({ ...shell, restrictsUserns: () => restricted });
      assert.equal(facts.restrictsUserns, restricted);
    }
    const unknown = await gatherDoctorFacts({ ...shell, restrictsUserns: () => undefined });
    assert.equal('restrictsUserns' in unknown, false);
    assert.equal('restrictsUserns' in (await gatherDoctorFacts(shell)), false);
  });
});

describe('gatherDoctorFacts: the Brewery config', () => {
  it('reads foedrum.jsonc in the working directory', async () => {
    const { shell } = fakeShell();
    const read: string[] = [];
    const config = JSON.stringify(breweryConfig({ repositories: {} }));
    const facts = await gatherDoctorFacts({
      ...shell,
      readFile: (path) => {
        read.push(path);
        return config;
      },
    });
    // And on Linux the host's resolver's file and systemd-resolved's, for pasta, the Brewery's
    // models.jsonc, for its tasted list, and this machine's local.jsonc, for its notify command.
    assert.deepEqual(read, [
      join('/work/brewery', 'foedrum.jsonc'),
      '/etc/resolv.conf',
      '/run/systemd/resolve/resolv.conf',
      join('/work/brewery', 'models.jsonc'),
      join('/work/brewery', '.foedrum', 'local.jsonc'),
    ]);
    assert.equal(facts.config, config);
  });

  it('reads the Brewery’s models.jsonc in the working directory (ADR 0419)', async () => {
    const { shell } = fakeShell();
    const models = '{ "claude": { "tasted": [] } }';
    const facts = await gatherDoctorFacts({
      ...shell,
      readFile: (path) => (path === join('/work/brewery', 'models.jsonc') ? models : undefined),
    });
    assert.equal(facts.models, models);
  });

  it('keeps a models.jsonc it cannot read as the reason, instead of failing (ADR 0419)', async () => {
    const { shell } = fakeShell();
    const facts = await gatherDoctorFacts({
      ...shell,
      readFile: (path) => {
        if (path === join('/work/brewery', 'models.jsonc')) {
          throw new Error('EACCES: permission denied, open');
        }
        return undefined;
      },
    });
    assert.equal(facts.modelsUnreadable, 'EACCES: permission denied, open');
    assert.equal('models' in facts, false);
  });

  /** The claude commands doctor asks for its login, where models.jsonc reads as `models` does. */
  const loginsAsked = async (models: () => string | undefined) => {
    const claude = '/home/brewer/.local/bin/claude';
    const loggedIn = { exitCode: 0, stdout: '', stderr: '', output: '' };
    const { calls, shell } = fakeShell({
      onPath: {},
      answers: { [`${claude} auth status`]: loggedIn },
    });
    const agents = JSON.stringify({ claude_sub: { kind: 'claude', models: {}, efforts: {} } });
    await gatherDoctorFacts({
      ...shell,
      readFile: (path) => {
        if (path === join('/work/brewery', 'foedrum.jsonc')) return '{ "repositories": {} }';
        return path === join('/work/brewery', 'models.jsonc') ? models() : undefined;
      },
      readBrewery: () => ({
        recipes: [],
        brewers: [],
        defaults: {
          recipes: [],
          brewers: [],
          models: { path: 'defaults/models.jsonc', text: agents },
        },
      }),
    });
    return calls.filter(({ file, args }) => file === claude && args[0] === 'auth');
  };

  it('asks claude auth status where there is no models.jsonc', async () => {
    assert.equal((await loginsAsked(() => undefined)).length, 1);
  });

  it('asks no claude auth status where models.jsonc cannot be read, as it may hold a login of the agent', async () => {
    const asked = await loginsAsked(() => {
      throw new Error('EACCES: permission denied, open');
    });
    assert.deepEqual(asked, []);
  });

  it('passes on the brewer attempts the shell read from the event log (ADR 0419)', async () => {
    const { shell } = fakeShell();
    const tasting = {
      used: [
        {
          recipe: 'nip',
          stepId: 'brew',
          model: 'claude-opus-5-6',
          agent: 'claude_sub',
          deadlineAt: new Date('2026-11-29T12:00:00.000Z'),
        },
      ],
      at: new Date('2026-11-30T12:00:00.000Z'),
    };
    const facts = await gatherDoctorFacts({ ...shell, tasting: () => tasting });
    assert.deepEqual(facts.tasting, tasting);
  });

  it('has no config where there is no foedrum.jsonc', async () => {
    const { shell } = fakeShell();
    const facts = await gatherDoctorFacts({ ...shell, readFile: () => undefined });
    assert.equal('config' in facts, false);
  });

  it('keeps a foedrum.jsonc it cannot read as the reason, instead of failing', async () => {
    const { shell } = fakeShell();
    let facts: Awaited<ReturnType<typeof gatherDoctorFacts>> | undefined;
    await assert.doesNotReject(async () => {
      facts = await gatherDoctorFacts({
        ...shell,
        readFile: () => {
          throw new Error('EISDIR: illegal operation on a directory, read');
        },
      });
    });
    assert.equal(facts?.configUnreadable, 'EISDIR: illegal operation on a directory, read');
    assert.equal(facts !== undefined && 'config' in facts, false);
  });
});

describe("gatherDoctorFacts: the local gate's denylist (ADR 0114)", () => {
  it('keeps where the list is and whether it is set, never its text', async () => {
    const { shell } = fakeShell();
    const path = '/home/ada/.config/foedrum/denylist.txt';
    const facts = await gatherDoctorFacts({
      ...shell,
      denylist: () => ({ kind: 'set', path, text: 'examplecorp\n' }),
    });
    assert.deepEqual(facts.denylist, { kind: 'set', path });
    assert.doesNotMatch(JSON.stringify(facts), /examplecorp/);
    const unreadable = await gatherDoctorFacts({
      ...shell,
      denylist: () => ({ kind: 'unreadable', path, why: 'EACCES' }),
    });
    assert.deepEqual(unreadable.denylist, { kind: 'unreadable', path, why: 'EACCES' });
    // Without a way to look, it has none.
    assert.equal('denylist' in (await gatherDoctorFacts(shell)), false);
  });
});

describe('gatherDoctorFacts: the recipe files (ADR 0053)', () => {
  it("keeps the Brewery's recipe and brewer files, when it can read them", async () => {
    const { shell } = fakeShell();
    const brewery = {
      recipes: [{ path: 'recipes/pale.jsonc', text: '{}' }],
      brewers: [{ path: 'brewers/maltster.md', unreadable: 'EACCES' }],
    };
    const facts = await gatherDoctorFacts({ ...shell, readBrewery: () => brewery });
    assert.deepEqual(facts.brewery, brewery);
    // Without a way to read them, it has none.
    assert.equal('brewery' in (await gatherDoctorFacts(shell)), false);
  });
});

describe('gatherDoctorFacts: keeping the machine awake (ADR 0195)', () => {
  it("records this machine's mechanism, found on PATH, running nothing for it", async () => {
    const { calls, shell } = fakeShell({
      onPath: { 'systemd-inhibit': '/usr/bin/systemd-inhibit', tail: '/usr/bin/tail' },
      answers: {},
    });
    const facts = await gatherDoctorFacts({
      ...shell,
      exists: (path) => path === '/run/systemd/system',
    });
    assert.deepStrictEqual(facts.keepAwake, {
      kind: 'systemd-inhibit',
      program: '/usr/bin/systemd-inhibit',
      tail: '/usr/bin/tail',
    });
    assert.ok(calls.every(({ file }) => !file.endsWith('systemd-inhibit')));
  });

  it('records none, with why, where the machine has none', async () => {
    const { shell } = fakeShell();
    assert.deepStrictEqual((await gatherDoctorFacts(shell)).keepAwake, {
      kind: 'none',
      why: 'no systemd-inhibit on PATH',
    });
  });
});

describe('gatherDoctorFacts: systemd that is not running (ADR 0195)', () => {
  it('records none when systemd is not running, though its programs are on PATH', async () => {
    const { shell } = fakeShell({
      onPath: { 'systemd-inhibit': '/usr/bin/systemd-inhibit', tail: '/usr/bin/tail' },
      answers: {},
    });
    const facts = await gatherDoctorFacts({ ...shell, exists: () => false });
    assert.deepStrictEqual(facts.keepAwake, { kind: 'none', why: 'systemd is not running' });
  });
});

describe("gatherDoctorFacts: the machine's ANTHROPIC_* variables, which brewers do not get", () => {
  const diagnosisOf = async (shell: DoctorShell) => diagnose(await gatherDoctorFacts(shell));
  const report = async (env: NodeJS.ProcessEnv) =>
    formatDiagnosis(await diagnosisOf({ ...fakeShell().shell, env }));
  /** The one line of `text` that names `name`, in any case; empty when not exactly one does. */
  const lineNaming = (text: string, name: string): string => {
    const lines = text.split('\n').filter((line) => line.toUpperCase().includes(name));
    return lines.length === 1 ? (lines[0] ?? '') : '';
  };
  const set = {
    PATH: '/usr/bin',
    ANTHROPIC_API_KEY: 'key-of-the-machine',
    ANTHROPIC_AUTH_TOKEN: 'bearer of the machine',
  };

  it('gives no Model traffic line for an ANTHROPIC_BASE_URL in the environment alone', async () => {
    const text = await report({
      PATH: '/usr/bin',
      ANTHROPIC_BASE_URL: 'https://gateway.example.com/v1',
    });
    assert.match(text, /^Setup network: /m);
    assert.doesNotMatch(text, /Model traffic|gateway\.example/);
    // Not set, or set to nothing: no line at all where a model traffic line would go.
    for (const env of [{ PATH: '/usr/bin' }, { PATH: '/usr/bin', ANTHROPIC_BASE_URL: '' }]) {
      const without = await report(env);
      assert.doesNotMatch(without, /Model traffic/);
      assert.match(without, /^Setup network: .*\nIsolation: /m);
    }
  });

  it("shows an escape in an ignored variable's name escaped", async () => {
    const text = await report({ PATH: '/usr/bin', 'ANTHROPIC_\u001b[2J': 'a value' });
    assert.match(text, /ANTHROPIC_\\u001b\[2J/);
    assert.equal(text.includes('\u001b'), false);
  });

  it('keeps the ignored variables sorted, whatever order the environment gives them in', async () => {
    const env = {
      ANTHROPIC_MODEL: 'a-model',
      ANTHROPIC_API_KEY: 'a value',
      ANTHROPIC_PROFILE: 'a profile',
      ANTHROPIC_AUTH_TOKEN: 'a bearer of the machine',
    };
    const { ignoredVariables } = await gatherDoctorFacts({ ...fakeShell().shell, env });
    assert.deepStrictEqual(ignoredVariables, [
      'ANTHROPIC_API_KEY',
      'ANTHROPIC_AUTH_TOKEN',
      'ANTHROPIC_MODEL',
      'ANTHROPIC_PROFILE',
    ]);
  });

  it('doctor names an ignored variable and never prints its value', async () => {
    const text = await report({ ...set, MY_ANTHROPIC_KEY: 'a value of its own' });
    assert.notEqual(lineNaming(text, 'ANTHROPIC_API_KEY'), '');
    assert.notEqual(lineNaming(text, 'ANTHROPIC_AUTH_TOKEN'), '');
    assert.doesNotMatch(text, /key-of-the-machine|bearer of the machine|MY_ANTHROPIC_KEY/);
  });

  it("says the variables are ignored and a login belongs in an apiKeyHelper in the agent's settings", async () => {
    const line = lineNaming(await report(set), 'ANTHROPIC_API_KEY');
    assert.match(line, /\bapiKeyHelper\b/);
    assert.match(line, /\bignore[sd]?\b/i);
    assert.match(line, /\bsettings\b/);
    assert.match(line, /models\.jsonc/);
  });

  it("says ANTHROPIC_MODEL belongs in the agent's models", async () => {
    const env = { PATH: '/usr/bin', ANTHROPIC_MODEL: 'a-model-of-the-machine' };
    const text = await report(env);
    assert.match(lineNaming(text, 'ANTHROPIC_MODEL'), /\bmodels\b(?!\.jsonc)/);
    assert.doesNotMatch(text, /a-model-of-the-machine/);
  });

  it('does not name a variable set to nothing, beside one that is set', async () => {
    const text = await report({ ...set, ANTHROPIC_API_KEY: '' });
    assert.notEqual(lineNaming(text, 'ANTHROPIC_AUTH_TOKEN'), '');
    assert.doesNotMatch(text, /ANTHROPIC_API_KEY/);
  });

  it('prints no line about ignored variables when none is set: regression test', async () => {
    const text = await report({ PATH: '/usr/bin' });
    assert.match(text, /^Isolation: /m);
    assert.doesNotMatch(text, /ANTHROPIC_|\bignored\b/i);
  });

  it('prints no line about ignored variables when the only one is set to nothing: regression test', async () => {
    const text = await report({ PATH: '/usr/bin', ANTHROPIC_API_KEY: '' });
    assert.match(text, /^Isolation: /m);
    assert.doesNotMatch(text, /ANTHROPIC_|\bignored\b/i);
  });

  it('changes neither ok nor the problems, with the line shown', async () => {
    const without = await diagnosisOf({ ...fakeShell().shell, env: { PATH: '/usr/bin' } });
    const given = await diagnosisOf({ ...fakeShell().shell, env: set });
    assert.notEqual(lineNaming(formatDiagnosis(given), 'ANTHROPIC_API_KEY'), '');
    assert.equal(given.ok, without.ok);
    assert.deepStrictEqual(given.problems, without.problems);
  });

  it('names an ignored variable on Windows whatever the case of its name', async () => {
    const node: ExecResult = { exitCode: 0, stdout: '', stderr: '', output: '' };
    const { shell } = fakeShell({ onPath: {}, answers: { '/usr/bin/node': node } });
    const env = { Path: 'C:\\Windows', anthropic_api_key: 'key-of-the-machine' };
    const text = formatDiagnosis(await diagnosisOf({ ...shell, platform: 'win32', env }));
    assert.notEqual(lineNaming(text, 'ANTHROPIC_API_KEY'), '');
    assert.doesNotMatch(text, /key-of-the-machine/);
  });

  it("says a lower-case anthropic_model on Windows belongs in the agent's models", async () => {
    const node: ExecResult = { exitCode: 0, stdout: '', stderr: '', output: '' };
    const { shell } = fakeShell({ onPath: {}, answers: { '/usr/bin/node': node } });
    const env = { Path: 'C:\\Windows', anthropic_model: 'a-model-of-the-machine' };
    const text = formatDiagnosis(await diagnosisOf({ ...shell, platform: 'win32', env }));
    assert.match(lineNaming(text, 'ANTHROPIC_MODEL'), /\bmodels\b(?!\.jsonc)/);
    assert.doesNotMatch(text, /a-model-of-the-machine/);
  });

  it("names an ignored variable of this process's environment when given none, as foedrum doctor runs", async () => {
    const name = 'ANTHROPIC_MADE_UP_FOR_DOCTOR';
    process.env[name] = 'a value of this process';
    try {
      const text = formatDiagnosis(await diagnosisOf(fakeShell().shell));
      assert.notEqual(lineNaming(text, name), '');
      assert.doesNotMatch(text, /a value of this process/);
    } finally {
      delete process.env[name];
    }
  });
});

// What the real tools printed for doctor's calls, recorded once by hand in
// test/fixtures/doctor/answers.json, which says with which version, on which platform and how to
// record them again; gh's login is canned-gh.ts's capture. No tool starts.
const Recorded = z.object({
  answers: z.array(
    z.object({
      tool: z.string(),
      args: z.array(z.string()),
      gitconfig: z.string().optional(),
      exitCode: z.number(),
      stdout: z.string(),
      stderr: z.string(),
    }),
  ),
});
const recorded = Recorded.parse(
  JSON.parse(
    readFileSync(join(import.meta.dirname, '..', 'fixtures', 'doctor', 'answers.json'), 'utf8'),
  ),
).answers;

describe('gatherDoctorFacts on what the real tools answered', () => {
  const bin = '/usr/local/bin';
  // git's credential listing for the global configuration that holds `helpers`, the only one git read.
  const doctorWith = async (helpers: string) => {
    const gitconfig = `[credential "https://${MADE_UP_HOST}"]\n${helpers}`;
    const exec: ExecProcess = async (file, args) => {
      const tool = file.slice(bin.length + 1);
      if (tool === 'gh' && args[0] === 'auth') {
        const said = GH_LOGGED_IN_ANSWER;
        return { exitCode: 0, stdout: said, stderr: '', output: said };
      }
      const answer = recorded.find(
        (each) =>
          each.tool === tool &&
          each.args.join(' ') === args.join(' ') &&
          (each.gitconfig === undefined || each.gitconfig === gitconfig),
      );
      if (answer === undefined) throw new Error(`no recorded answer to ${tool} ${args.join(' ')}`);
      const { exitCode, stdout, stderr } = answer;
      return { exitCode, stdout, stderr, output: `${stdout}${stderr}` };
    };
    const onPath = ['npm', 'git', 'gh', 'claude', 'bwrap', 'socat'];
    return diagnose(
      await gatherDoctorFacts({
        exec,
        resolve: (name) => (onPath.includes(name) ? `${bin}/${name}` : undefined),
        platform: 'linux',
        kernelRelease: '6.8.0-45-generic',
        node: '24.20.0',
        execPath: '/usr/bin/node',
        cwd: '/work/brewery',
        githubHost: MADE_UP_HOST,
        env: { PATH: bin },
      }),
    );
  };
  const ghHelper = '\thelper =\n\thelper = !gh auth git-credential\n';

  it("reads each tool's version from what it printed, with its path, and is ok", async () => {
    const diagnosis = await doctorWith(ghHelper);
    assert.deepEqual(diagnosis.tools, [
      { name: 'node', version: '24.20.0', path: undefined },
      { name: 'npm', version: '11.19.0', path: '/usr/local/bin/npm' },
      { name: 'git', version: '2.56.0', path: '/usr/local/bin/git' },
      { name: 'gh', version: '2.102.0', path: '/usr/local/bin/gh' },
      { name: 'claude', version: '2.1.310', path: '/usr/local/bin/claude' },
      { name: 'bwrap', version: '0.9.0', path: '/usr/local/bin/bwrap' },
      { name: 'socat', version: '1.7.4.4', path: '/usr/local/bin/socat' },
      { name: 'slirp4netns', version: undefined, path: undefined },
    ]);
    // gh is logged in and git's helper for the host is gh's: only agent-browser, which no
    // recorded answer covers, and the network stack are missing, and neither is required.
    assert.deepEqual(
      diagnosis.problems.map(({ required, what }) => ({ required, what })),
      [
        { required: false, what: 'agent-browser not found' },
        { required: false, what: 'slirp4netns or pasta (passt) not found' },
      ],
    );
    assert.equal(diagnosis.ok, true);
  });

  it('names the helper git listed first when it is not gh, and says when git listed none', async () => {
    const credentialProblems = async (helpers: string) =>
      (await doctorWith(helpers)).problems
        .map(({ what }) => what)
        .filter((what) => /credential/.test(what));
    assert.deepEqual(
      await credentialProblems('\thelper = store\n\thelper = !gh auth git-credential\n'),
      [`git asks store for https://${MADE_UP_HOST} credentials, not gh`],
    );
    // git config exits 1 when no setting matches.
    assert.deepEqual(await credentialProblems(''), [
      `git has no credential helper for https://${MADE_UP_HOST}`,
    ]);
    assert.deepEqual(await credentialProblems(ghHelper), []);
  });
});
