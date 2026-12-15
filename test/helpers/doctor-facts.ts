// Facts `foedrum doctor` gathers, for its core and the CLI's snapshot tests: fixed paths and
// versions, so the reports are the same on every platform.

import type { DoctorFacts, GitHubFacts, ToolName, ToolRun } from '../../src/cli/doctor.ts';

export const ran = (path: string, output: string, exitCode: number | null = 0): ToolRun => ({
  path,
  exitCode,
  output,
});

const linuxTools: Record<ToolName, ToolRun | undefined> = {
  npm: ran('/usr/bin/npm', '11.6.2\n'),
  git: ran('/usr/bin/git', 'git version 2.47.1\n'),
  gh: ran(
    '/usr/bin/gh',
    'gh version 2.102.0 (2026-09-30)\nhttps://github.com/cli/cli/releases/tag/v2.102.0\n',
  ),
  claude: ran('/home/brewer/.local/bin/claude', '2.1.301 (Claude Code)\n'),
  bwrap: ran('/usr/bin/bwrap', 'bubblewrap 0.9.0\n'),
  socat: ran('/usr/bin/socat', 'socat by Gerhard Rieger\nsocat version 1.7.4.4 on Jan  1 2024\n'),
  // A Linux setup's network stack, as Ubuntu 24.04's slirp4netns prints its version.
  pasta: undefined,
  slirp4netns: ran(
    '/usr/bin/slirp4netns',
    'slirp4netns version 1.2.1\ncommit: 09e31e92fa3d2a1d3ca261adaf7a2c1d3a1b4c5d\nlibslirp: 4.7.0\nSLIRP_CONFIG_VERSION_MAX: 4\nlibseccomp: 2.5.5\n',
  ),
  'agent-browser': ran('/usr/local/bin/agent-browser', 'agent-browser 0.39.2\n'),
};

/**
 * gh logged in to `host` and set up as git's credential helper there (`gh auth setup-git`), as
 * gh 2.102.0 and git 2.56.0 print it; `helper` is gh's path in the helper.
 */
export const loggedIn = (host = 'github.com', helper = '/usr/bin/gh'): GitHubFacts => ({
  host,
  login: ran('', `${host}\n  ✓ Logged in to ${host} account brewer (keyring)\n`),
  credentials: ran(
    '',
    `credential.https://${host}.helper\n\0credential.https://${host}.helper\n!${helper} auth git-credential\0`,
  ),
});

/** Ubuntu with every tool doctor looks for except a container runtime; `tools` replaces some. */
export const linux = (tools: Partial<Record<ToolName, ToolRun | undefined>> = {}): DoctorFacts => ({
  platform: 'linux',
  kernelRelease: '6.8.0-45-generic',
  node: '24.20.0',
  tools: { ...linuxTools, ...tools },
  github: loggedIn(),
});

export const windows: DoctorFacts = {
  platform: 'win32',
  kernelRelease: '10.0.26200',
  node: '24.20.0',
  tools: {
    npm: ran('C:\\Program Files\\nodejs\\npm.cmd', '11.6.2\r\n'),
    git: ran('C:\\Program Files\\Git\\cmd\\git.exe', 'git version 2.47.1.windows.1\r\n'),
    gh: ran('C:\\Program Files\\GitHub CLI\\gh.exe', 'gh version 2.102.0 (2026-09-30)\r\n'),
    claude: ran('C:\\Users\\brewer\\.local\\bin\\claude.exe', '2.1.301 (Claude Code)\r\n'),
    bwrap: undefined,
    socat: undefined,
    pasta: undefined,
    slirp4netns: undefined,
    'agent-browser': ran(
      'C:\\Users\\brewer\\AppData\\Roaming\\npm\\agent-browser.cmd',
      '0.39.2\r\n',
    ),
  },
  jobObject: { exitCode: 0, output: '' },
  github: loggedIn('github.com', "'C:\\Program Files\\GitHub CLI\\gh.exe'"),
};

export const macos: DoctorFacts = {
  platform: 'darwin',
  kernelRelease: '24.6.0',
  node: '24.20.0',
  tools: { ...linuxTools, bwrap: undefined, socat: undefined, slirp4netns: undefined },
  github: loggedIn('github.com', '/opt/homebrew/bin/gh'),
};
