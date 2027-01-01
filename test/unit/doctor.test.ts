// `foedrum doctor`'s core with plain facts: which tools are there, the effective isolation level
// and what is missing. The report's text is in cli.test.ts.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { assembleBrewerPrompt } from '../../src/brewers/prompt.ts';
import {
  credentialHelpersFor,
  type DoctorFacts,
  diagnose,
  formatDiagnosis,
  githubHostOfConfig,
} from '../../src/cli/doctor.ts';
import { NAME_THE_BREWERY, serveSetup } from '../../src/cli/serve-config.ts';
import {
  type BreweryFile,
  type BreweryFiles,
  INVALID_RECIPES,
  invalidRecipes,
} from '../../src/engine/recipe-files.ts';
import type { ModelUsed } from '../../src/engine/tasting-suggestions.ts';
import { BrewerFrontmatter } from '../../src/schemas/brewer.ts';
import { readDoc } from '../../src/schemas/read.ts';
import { breweryConfig, repositoryChecks, repositoryConfig } from '../helpers/brewery-config.ts';
import { brewerText, recipeFile, recipeText } from '../helpers/brewery-files.ts';
import { linux, loggedIn, macos, ran, windows } from '../helpers/doctor-facts.ts';
import { modelUsed } from '../helpers/model-used.ts';
import { agentsFile } from '../helpers/models.ts';
import { brewerStep, checkStep } from '../helpers/recipe-steps.ts';
import { config, models, serveInputs } from '../helpers/serve-brewery.ts';
import { assertLine, defaultInputs } from '../helpers/turned-off.ts';

const required = (facts: DoctorFacts) =>
  diagnose(facts)
    .problems.filter((problem) => problem.required)
    .map((problem) => problem.what);

describe('diagnose: tools', () => {
  it('reads each version from what the tool printed, and keeps its path', () => {
    assert.deepEqual(diagnose(linux()).tools, [
      { name: 'node', version: '24.20.0', path: undefined },
      { name: 'npm', version: '11.6.2', path: '/usr/bin/npm' },
      { name: 'git', version: '2.47.1', path: '/usr/bin/git' },
      { name: 'gh', version: '2.102.0', path: '/usr/bin/gh' },
      { name: 'claude', version: '2.1.301', path: '/home/brewer/.local/bin/claude' },
      { name: 'bwrap', version: '0.9.0', path: '/usr/bin/bwrap' },
      { name: 'socat', version: '1.7.4.4', path: '/usr/bin/socat' },
      { name: 'slirp4netns', version: '1.2.1', path: '/usr/bin/slirp4netns' },
    ]);
  });

  it('lists bubblewrap, socat and the network stack on Linux only', () => {
    assert.deepEqual(
      diagnose(linux()).tools.map((tool) => tool.name),
      ['node', 'npm', 'git', 'gh', 'claude', 'bwrap', 'socat', 'slirp4netns'],
    );
    assert.deepEqual(
      diagnose(windows).tools.map((tool) => tool.name),
      ['node', 'npm', 'git', 'gh', 'claude'],
    );
    assert.deepEqual(
      diagnose(macos).tools.map((tool) => tool.name),
      ['node', 'npm', 'git', 'gh', 'claude'],
    );
  });

  // A Linux setup's network namespace gets the network from slirp4netns, or pasta.
  it('lists pasta where slirp4netns is not there, and slirp4netns as missing where neither is', () => {
    const pasta = (said: string) =>
      linux({ slirp4netns: undefined, pasta: ran('/usr/bin/pasta', said) });
    assert.deepEqual(
      diagnose(pasta('pasta 2024_09_06.6b38f07\nCopyright Red Hat\n')).tools.at(-1),
      {
        name: 'pasta',
        version: '2024_09_06.6b38f07',
        path: '/usr/bin/pasta',
      },
    );
    // Ubuntu 24.04's pasta does not know its version.
    assert.deepEqual(diagnose(pasta('pasta unknown version\n')).tools.at(-1), {
      name: 'pasta',
      version: undefined,
      path: '/usr/bin/pasta',
    });
    assert.deepEqual(diagnose(linux({ slirp4netns: undefined })).tools.at(-1), {
      name: 'slirp4netns',
      version: undefined,
      path: undefined,
    });
  });

  it('lists slirp4netns when pasta is there too', () => {
    const both = linux({ pasta: ran('/usr/bin/pasta', 'pasta 2024_09_06.6b38f07\n') });
    assert.equal(diagnose(both).tools.at(-1)?.name, 'slirp4netns');
  });

  it('reads the version out of a Windows build string', () => {
    assert.equal(diagnose(windows).tools.find((tool) => tool.name === 'git')?.version, '2.47.1');
  });

  it('has no version for a tool whose version command failed, and keeps its path', () => {
    const facts = linux({ npm: ran('/usr/bin/npm', '11.6.2\n', 1) });
    assert.deepEqual(diagnose(facts).tools[1], {
      name: 'npm',
      version: undefined,
      path: '/usr/bin/npm',
    });
  });

  it('is ok with every required tool there', () => {
    const diagnosis = diagnose(linux());
    assert.equal(diagnosis.ok, true);
    assert.deepEqual(diagnosis.problems, []);
  });
});

// Foedrum reaches GitHub only through gh's own login, for the API and as git's credential helper.
describe('diagnose: gh and its login (ADR 0073)', () => {
  const problems = (facts: DoctorFacts) =>
    diagnose(facts).problems.map(({ required, what, fix }) => ({ required, what, fix }));
  const github = (facts: DoctorFacts) => ({
    ...(facts.github ?? loggedIn()),
  });

  it('is not ok without gh, and says where to get it and to log in', () => {
    assert.deepEqual(problems(linux({ gh: undefined })), [
      {
        required: true,
        what: 'gh not found',
        fix: 'install the GitHub CLI 2.97.0 or later, https://cli.github.com, then run gh auth login',
      },
    ]);
    assert.equal(diagnose(linux({ gh: undefined })).ok, false);
  });

  it('is not ok with a gh older than 2.97.0, which cannot print a job log with escape sequences (ADR 0228)', () => {
    for (const version of ['2.25.1', '2.26.0', '2.96.9']) {
      assert.deepEqual(
        required(linux({ gh: ran('/usr/bin/gh', `gh version ${version} (2026-01-01)\n`) })),
        [`gh ${version} is too old`],
      );
    }
    for (const version of ['2.97.0', '2.97.1', '2.102.0', '3.0.0']) {
      const facts = linux({ gh: ran('/usr/bin/gh', `gh version ${version} (2026-01-01)\n`) });
      assert.equal(diagnose(facts).ok, true, version);
    }
  });

  it('is not ok with a git older than 2.38.0, which has no merge-tree --write-tree (ADR 0200)', () => {
    for (const version of ['2.37.9', '2.31.0']) {
      assert.deepEqual(
        problems(linux({ git: ran('/usr/bin/git', `git version ${version}\n`) })),
        [
          {
            required: true,
            what: `git ${version} is too old`,
            fix: 'install git 2.38.0 or later, https://git-scm.com/downloads',
          },
        ],
        version,
      );
    }
    for (const version of ['2.38.0', '2.47.1.windows.1', '3.0.0']) {
      const facts = linux({ git: ran('/usr/bin/git', `git version ${version}\n`) });
      assert.deepEqual(diagnose(facts).problems, [], version);
    }
  });

  it('is not ok when gh does not answer its version', () => {
    assert.deepEqual(required(linux({ gh: ran('/usr/bin/gh', 'boom\n', 1) })), [
      'gh at /usr/bin/gh did not report a version',
    ]);
  });

  // gh auth status fails for more than a missing login: a token gh can no longer use, no network.
  it("says what gh said when its login check failed, after the host's own line", () => {
    const facts = linux();
    facts.github = {
      ...loggedIn(),
      login: ran(
        '',
        'github.com\n  X Timeout trying to log in to github.com account brewer (keyring)\n  - Active account: true\n',
        1,
      ),
    };
    assert.deepEqual(problems(facts), [
      {
        required: true,
        what: 'gh is not logged in to github.com (X Timeout trying to log in to github.com account brewer (keyring))',
        fix: 'run gh auth login --hostname github.com',
      },
    ]);
  });

  // A report is pasted into issues: gh's token line, masked or not, never goes into it.
  it("never quotes gh's token line, or a line that holds a token, as what gh said", () => {
    const facts = linux();
    facts.github = {
      ...loggedIn(),
      login: ran(
        '',
        'github.com\n  - Token: gho_************************************\n  - see ghp_abcdefghijklmnopqrstuvwxyz0123456789\n  X Failed to log in to github.com account brewer (keyring)\n',
        1,
      ),
    };
    assert.deepEqual(
      problems(facts).map(({ what }) => what),
      [
        'gh is not logged in to github.com (X Failed to log in to github.com account brewer (keyring))',
      ],
    );
  });

  it('reports a gh auth status that did not answer apart, with what the runner said', () => {
    const facts = linux();
    facts.github = { ...loggedIn(), login: ran('', 'timed out after 10 s\n', null) };
    assert.deepEqual(problems(facts), [
      {
        required: true,
        what: 'gh auth status --hostname github.com did not answer (timed out after 10 s)',
        fix: 'check that gh auth status --hostname github.com works',
      },
    ]);
  });

  it("is not ok when gh has no login for the Brewery's host, and names the login to make", () => {
    const facts = linux();
    facts.github = {
      ...loggedIn('ghe.example'),
      login: ran(
        '',
        'You are not logged into any GitHub hosts. To log in, run: gh auth login\n',
        1,
      ),
    };
    assert.deepEqual(problems(facts), [
      {
        required: true,
        what: 'gh is not logged in to ghe.example',
        fix: 'run gh auth login --hostname ghe.example',
      },
    ]);
  });

  it('advises gh auth setup-git when git asks another helper first, naming it', () => {
    const facts = linux();
    facts.github = {
      ...github(facts),
      credentials: ran(
        '',
        'credential.helper\nmanager\0credential.https://github.com.helper\n!/usr/bin/gh auth git-credential\0',
      ),
    };
    assert.deepEqual(problems(facts), [
      {
        required: false,
        what: 'git asks manager for https://github.com credentials, not gh',
        fix: "run gh auth setup-git --hostname github.com, so git pushes with gh's login",
      },
    ]);
    assert.equal(diagnose(facts).ok, true);
  });

  it('does not take a helper whose name only ends or starts like gh for gh', () => {
    for (const helper of ['!/usr/bin/sigh auth git-credential', '!gh auth git-credential-store']) {
      const facts = linux();
      facts.github = {
        ...loggedIn(),
        credentials: ran('', `credential.https://github.com.helper\n${helper}\0`),
      };
      assert.deepEqual(
        problems(facts).map(({ what }) => what),
        [`git asks ${helper} for https://github.com credentials, not gh`],
        helper,
      );
    }
  });

  // Only git's exit 1 means that no setting matched; anything else is git failing to say.
  it('says git config did not answer, instead of no helper, when it failed or was killed', () => {
    for (const [output, code, because] of [
      ['timed out after 10 s\n', null, ' (timed out after 10 s)'],
      ['', 128, ''],
    ] as const) {
      const facts = linux();
      facts.github = { ...loggedIn(), credentials: ran('', output, code) };
      assert.deepEqual(problems(facts), [
        {
          required: false,
          what: `git config did not list its credential helpers${because}`,
          fix: 'check that git config --get-regexp ^credential\\. works in this folder',
        },
      ]);
    }
  });

  it('quotes the first line that is not blank of what git printed, trimmed: regression test', () => {
    const facts = linux();
    const output = '\n  \n  fatal: bad config line 3 \nfatal: more\n';
    facts.github = { ...loggedIn(), credentials: ran('', output, 128) };
    assert.deepEqual(
      problems(facts).map(({ what }) => what),
      ['git config did not list its credential helpers (fatal: bad config line 3)'],
    );
  });

  it('advises gh auth setup-git when git has no credential helper for the host', () => {
    const facts = linux();
    // git config --get-regexp exits 1 when nothing matches.
    facts.github = { ...github(facts), credentials: ran('', '', 1) };
    assert.deepEqual(problems(facts), [
      {
        required: false,
        what: 'git has no credential helper for https://github.com',
        fix: "run gh auth setup-git --hostname github.com, so git pushes with gh's login",
      },
    ]);
  });

  it("is content with the helper gh auth setup-git writes, Windows' path included", () => {
    for (const facts of [linux(), windows, macos]) {
      assert.deepEqual(problems(facts), [], facts.platform);
    }
    const facts = linux();
    facts.github = {
      ...github(facts),
      // Git for Windows' system configuration, then the user's, as git 2.56.0 printed it.
      credentials: ran(
        '',
        "credential.helper\nmanager\0credential.https://github.com.helper\n\0credential.https://github.com.helper\n!'C:\\Program Files\\GitHub CLI\\gh.exe' auth git-credential\0credential.https://gist.github.com.helper\n\0",
      ),
    };
    assert.deepEqual(problems(facts), []);
  });

  it('asks nothing of the login and the helpers when it has no facts about them', () => {
    const facts = linux();
    facts.github = { host: 'github.com', login: undefined, credentials: undefined };
    assert.deepEqual(problems(facts), []);
  });
});

describe('credentialHelpersFor', () => {
  const listed = (entries: [string, string][]) =>
    entries.map(([key, value]) => `${key}\n${value}\0`).join('');

  it("lists the helpers in git's order, the general ones and those of a URL that covers the host", () => {
    const config = listed([
      ['credential.helper', 'cache'],
      ['credential.https://github.com.helper', 'gh-one'],
      ['credential.https://github.com/.helper', 'gh-two'],
      ['credential.https://ghe.example.helper', 'other-host'],
      ['credential.http://github.com.helper', 'plain-http'],
      ['credential.https://github.com/acme.helper', 'one-path'],
      ['credential.https://me@github.com.helper', 'one-user'],
      ['credential.https://github.com:8443.helper', 'other-port'],
      ['credential.https://github.com.username', 'me'],
    ]);
    assert.deepEqual(credentialHelpersFor('github.com', config), ['cache', 'gh-one', 'gh-two']);
    assert.deepEqual(credentialHelpersFor('ghe.example', config), ['cache', 'other-host']);
  });

  it('clears the list at an empty value, as git does', () => {
    const config = listed([
      ['credential.helper', 'manager'],
      ['credential.https://github.com.helper', ''],
      ['credential.https://github.com.helper', 'gh'],
    ]);
    assert.deepEqual(credentialHelpersFor('github.com', config), ['gh']);
    assert.deepEqual(credentialHelpersFor('ghe.example', config), ['manager']);
  });

  it('reads a key without a value as empty, and nothing as no helper', () => {
    assert.deepEqual(credentialHelpersFor('github.com', 'credential.helper\0'), []);
    assert.deepEqual(credentialHelpersFor('github.com', ''), []);
  });

  it('compares the host as git does, without regard to case', () => {
    const config = listed([['credential.https://GitHub.com.helper', 'gh']]);
    assert.deepEqual(credentialHelpersFor('github.com', config), ['gh']);
  });
});

describe('diagnose: agent-browser, which the Lab tech needs (ADR 1879)', () => {
  const aboutIt = (facts: DoctorFacts) =>
    diagnose(facts).problems.filter(({ what }) => what.includes('agent-browser'));

  it('says an optional problem when agent-browser is not found, with its install on one line', () => {
    const [problem, ...more] = aboutIt(linux({ 'agent-browser': undefined }));
    assert.equal(more.length, 0);
    assert.equal(problem?.required, false);
    assert.match(problem?.what ?? '', /^agent-browser not found/);
    assert.match(problem?.fix ?? '', /^install .*agent-browser/);
    assert.doesNotMatch(problem?.fix ?? '', /\n/);
  });

  it('says it on Windows and macOS too', () => {
    const noBrowser = { 'agent-browser': undefined };
    assert.equal(aboutIt({ ...windows, tools: { ...windows.tools, ...noBrowser } }).length, 1);
    assert.equal(aboutIt({ ...macos, tools: { ...macos.tools, ...noBrowser } }).length, 1);
  });

  it('says nothing about agent-browser when it is there', () => {
    assert.deepEqual(aboutIt(linux()), []);
  });

  it('stays ok without agent-browser: only a Lab tech step needs it', () => {
    const facts = linux({ 'agent-browser': undefined });
    assert.equal(diagnose(facts).ok, true);
    assert.deepEqual(required(facts), []);
  });
});

describe('githubHostOfConfig', () => {
  it("names the host of foedrum.jsonc's githubApi, else github.com", () => {
    const config = (githubApi?: string) =>
      JSON.stringify(
        breweryConfig({ repositories: {}, ...(githubApi === undefined ? {} : { githubApi }) }),
      );
    assert.equal(githubHostOfConfig(undefined), 'github.com');
    assert.equal(githubHostOfConfig(config()), 'github.com');
    assert.equal(githubHostOfConfig(config('https://ghe.example/api/v3')), 'ghe.example');
    assert.equal(githubHostOfConfig(config('http://api.github.localhost')), 'github.localhost');
    assert.equal(githubHostOfConfig('{ not jsonc'), 'github.com');
  });
});

describe('diagnose: required tools', () => {
  it('is not ok without git or claude', () => {
    const facts = linux({ git: undefined, claude: undefined });
    assert.equal(diagnose(facts).ok, false);
    assert.deepEqual(required(facts), ['git not found', 'claude not found']);
  });

  it('is not ok when git or claude is there but does not answer its version command', () => {
    const facts = linux({ claude: ran('/home/brewer/.local/bin/claude', 'segfault', null) });
    assert.equal(diagnose(facts).ok, false);
    assert.deepEqual(required(facts), [
      'claude at /home/brewer/.local/bin/claude did not report a version',
    ]);
  });

  it('says why the version command failed, from the first line it or the runner printed', () => {
    const path = 'C:\\Users\\R&D\\AppData\\Roaming\\npm\\claude.cmd';
    const refused = `the file "${path}" cannot go through the Windows shell: only letters, digits`;
    const facts = {
      ...windows,
      tools: { ...windows.tools, claude: ran(path, `${refused}\n`, null) },
    };
    const [problem] = diagnose(facts).problems;
    assert.equal(problem?.fix, `\`claude --version\` failed: ${refused}`);
  });

  it('asks to check the version command when it failed without a word', () => {
    const facts = linux({ git: ran('/usr/bin/git', '\n', 1) });
    const [problem] = diagnose(facts).problems;
    assert.equal(problem?.fix, 'check that `git --version` works');
  });

  // Brewers run only in a Job Object on Windows; where PowerShell may not create one (Constrained
  // Language Mode), WSL2 is the way to run them.
  it('is not ok on Windows when no process can be held in a Job Object, and recommends WSL2', () => {
    const said =
      'node.exe: cannot run in a Job Object: PowerShell runs in ConstrainedLanguage mode';
    const facts = { ...windows, jobObject: { exitCode: null, output: `${said}\n` } };
    assert.equal(diagnose(facts).ok, false);
    assert.deepEqual(diagnose(facts).problems, [
      {
        required: true,
        what: `Windows cannot hold a brewer's processes in a Job Object (${said})`,
        fix: 'Foedrum needs PowerShell in Full Language mode to stop every process a brewer starts; where a policy keeps it in Constrained Language Mode, run Foedrum inside WSL2',
      },
    ]);
  });

  it('is ok on Windows when a process held in a Job Object answered', () => {
    assert.equal(diagnose(windows).ok, true);
    assert.deepEqual(diagnose(windows).problems, []);
  });

  it('is not ok on Windows when the Job Object probe failed without a word', () => {
    const facts = { ...windows, jobObject: { exitCode: 1, output: '' } };
    assert.deepEqual(required(facts), ["Windows cannot hold a brewer's processes in a Job Object"]);
  });

  it('is not ok on a Node older than 24.15', () => {
    assert.deepEqual(required({ ...linux(), node: '24.14.9' }), ['node 24.14.9 is too old']);
    assert.deepEqual(required({ ...linux(), node: '22.20.0' }), ['node 22.20.0 is too old']);
    assert.deepEqual(required({ ...linux(), node: '24.15.0' }), []);
    assert.deepEqual(required({ ...linux(), node: '25.0.0' }), []);
  });

  it('reports a missing npm without failing: Foedrum runs without it', () => {
    const diagnosis = diagnose(linux({ npm: undefined }));
    assert.equal(diagnosis.ok, true);
    assert.deepEqual(
      diagnosis.problems.map(({ required, what }) => ({ required, what })),
      [{ required: false, what: 'npm not found' }],
    );
  });
});

describe('diagnose: isolation (ADR 0010)', () => {
  it('is sandboxed on macOS', () => {
    assert.equal(diagnose(macos).isolation.level, 'sandboxed');
  });

  it('is sandboxed on Linux with bubblewrap and socat', () => {
    assert.equal(diagnose(linux()).isolation.level, 'sandboxed');
  });

  it('is sandboxed on WSL2 with bubblewrap and socat', () => {
    const wsl2 = { ...linux(), kernelRelease: '5.15.153.1-microsoft-standard-WSL2' };
    assert.equal(diagnose(wsl2).isolation.level, 'sandboxed');
    assert.deepEqual(
      diagnose(wsl2).advice.filter((line) => /WSL2/.test(line)),
      [],
    );
  });

  it('is sandboxed on a WSL 2 kernel from before the WSL2 suffix', () => {
    const wsl2 = { ...linux(), kernelRelease: '4.19.128-microsoft-standard' };
    assert.equal(diagnose(wsl2).isolation.level, 'sandboxed');
    assert.deepEqual(
      diagnose(wsl2).advice.filter((line) => /WSL2/.test(line)),
      [],
    );
  });

  it('is permissions only on Linux without bubblewrap or socat, which it reports as missing', () => {
    for (const missing of ['bwrap', 'socat'] as const) {
      const diagnosis = diagnose(linux({ [missing]: undefined }));
      assert.equal(diagnosis.isolation.level, 'permissions only');
      assert.equal(diagnosis.ok, true, 'the sandbox is not required');
      assert.equal(diagnosis.problems.length, 1);
      assert.equal(diagnosis.problems[0]?.required, false);
      assert.match(diagnosis.problems[0]?.what ?? '', new RegExp(`\\b${missing}\\b`));
    }
  });

  // A setup does not start without one, and a Brewery without one needs neither.
  it('reports a missing network stack on Linux as a problem that is not required, and keeps the level', () => {
    const diagnosis = diagnose(linux({ slirp4netns: undefined }));
    assert.equal(diagnosis.isolation.level, 'sandboxed');
    assert.equal(diagnosis.ok, true);
    assert.deepEqual(diagnosis.problems, [
      {
        required: false,
        what: 'slirp4netns or pasta (passt) not found',
        fix: "a repository's setup does not start without it; install slirp4netns (Debian and Ubuntu: sudo apt install slirp4netns; Fedora and Arch usually have slirp4netns or passt with Podman)",
      },
    ]);
    const pasta = linux({
      slirp4netns: undefined,
      pasta: ran('/usr/bin/pasta', 'pasta unknown version\n'),
    });
    assert.deepEqual(diagnose(pasta).problems, []);
    assert.deepEqual(diagnose(linux()).problems, []);
    assert.deepEqual(diagnose(macos).problems, []);
    assert.deepEqual(diagnose(windows).problems, []);
  });

  // pasta joins a setup's namespace on Ubuntu too, under passt's AppArmor profile, so doctor says
  // nothing against it.
  it('gives no advice against pasta where only pasta is there, also where AppArmor restricts user namespaces', () => {
    const advised = (facts: DoctorFacts) =>
      diagnose(facts).advice.filter((line) => /pasta/.test(line));
    const onlyPasta = linux({
      slirp4netns: undefined,
      pasta: ran('/usr/bin/pasta', 'pasta unknown version\n'),
    });
    assert.deepEqual(advised({ ...onlyPasta, restrictsUserns: true }), []);
    assert.deepEqual(advised({ ...onlyPasta, restrictsUserns: false }), []);
  });

  it('is permissions only on native Windows, and recommends WSL2', () => {
    const diagnosis = diagnose(windows);
    assert.equal(diagnosis.isolation.level, 'permissions only');
    assert.equal(diagnosis.ok, true);
    assert.equal(diagnosis.advice.length, 2, 'WSL2, and what the level leaves open (ADR 0082)');
    assert.match(diagnosis.advice[0] ?? '', /WSL2/);
  });

  it('is permissions only on WSL 1, and recommends WSL2', () => {
    const wsl1 = { ...linux(), kernelRelease: '4.4.0-19041-Microsoft' };
    const diagnosis = diagnose(wsl1);
    assert.equal(diagnosis.isolation.level, 'permissions only');
    assert.match(diagnosis.advice[0] ?? '', /WSL2/);
  });

  it('is permissions only on an operating system without a sandbox', () => {
    const freebsd: DoctorFacts = { ...macos, platform: 'freebsd' };
    assert.equal(diagnose(freebsd).isolation.level, 'permissions only');
  });
});

// A brewer or a check step runs as the maintainer's OS user, so on the permissions-only level it
// can still read gh's login; the line says what each other level keeps from it. What Claude Code's
// sandbox hides is its docs' to say, so the line points to them and names no place.
describe("diagnose: what each isolation level keeps from gh's login (ADR 0082, #229)", () => {
  // The level's line: the one that names the push scan's record, as every level's does.
  const keyring = (facts: DoctorFacts) =>
    diagnose(facts).advice.filter((line) => /stopped at the push/.test(line));
  const wsl1 = { ...linux(), kernelRelease: '4.4.0-19041-Microsoft' };
  const wsl2 = { ...linux(), kernelRelease: '5.15.153.1-microsoft-standard-WSL2' };
  const freebsd = { ...macos, platform: 'freebsd' as const };
  const sandboxed = [macos, linux(), wsl2];
  const permissionsOnly = [windows, wsl1, linux({ bwrap: undefined }), freebsd];

  const SANDBOX_DOCS =
    "Claude Code's sandbox limits what a brewer's commands read: see its sandboxing docs, https://code.claude.com/docs/en/sandboxing.";

  it('says on every permissions-only level that a brewer, and on native Windows a check step, can read the keyring or the hosts file', () => {
    for (const facts of permissionsOnly) {
      const [line, ...more] = keyring(facts);
      assert.deepEqual(more, []);
      const who = facts === windows ? 'A brewer or a check step runs' : 'A brewer runs';
      assert.ok(
        (line ?? '').startsWith(
          `${who} as you here, so it can still read gh's login from the OS keyring or its hosts file.`,
        ),
        line,
      );
    }
  });

  it('says on native Windows and WSL 1 what WSL2 hides, and names no container level', () => {
    for (const facts of [windows, wsl1]) {
      const [line = ''] = keyring(facts);
      assert.ok(line.includes(`In WSL2, on the sandboxed level, ${SANDBOX_DOCS}`), line);
      assert.doesNotMatch(line, /container/i);
    }
  });

  it('names bubblewrap and socat for the sandboxed level on Linux without them', () => {
    const [line = ''] = keyring(linux({ bwrap: undefined }));
    assert.ok(
      line.includes(`On the sandboxed level (bubblewrap and socat), ${SANDBOX_DOCS}`),
      line,
    );
    assert.doesNotMatch(line, /container/i);
    assert.doesNotMatch(line, /WSL2/);
  });

  it('names no other level on an operating system without a sandbox', () => {
    const [line = ''] = keyring(freebsd);
    assert.ok(
      line.startsWith(
        "A brewer runs as you here, so it can still read gh's login from the OS keyring or its hosts file. A login a brewer did read",
      ),
      line,
    );
    assert.doesNotMatch(line, /container|WSL2|sandboxed level/i);
  });

  // The container level is not built, so no advice points a person at it.
  it('names no container level in the advice on any permissions-only level', () => {
    for (const facts of permissionsOnly) {
      const { advice } = diagnose(facts);
      assert.equal(keyring(facts).length, 1, 'the advice says what can read the login');
      for (const line of advice) assert.doesNotMatch(line, /container/i);
    }
  });

  it("says on the sandboxed level that Claude Code's sandbox limits what a brewer's commands read", () => {
    for (const facts of sandboxed) {
      const [line = '', ...more] = keyring(facts);
      assert.deepEqual(more, []);
      assert.deepEqual(diagnose(facts).advice, [line], 'no other advice on the sandboxed level');
      assert.ok(line.startsWith(`${SANDBOX_DOCS} A login a brewer did read`), line);
    }
  });

  it("points to Claude Code's sandboxing docs on every level that runs or advises its sandbox", () => {
    for (const facts of [...sandboxed, windows, wsl1, linux({ bwrap: undefined })]) {
      assert.ok((keyring(facts)[0] ?? '').includes(SANDBOX_DOCS), facts.platform);
    }
    assert.ok(!(keyring(freebsd)[0] ?? '').includes(SANDBOX_DOCS));
  });

  it('names no place the sandbox hides on any level', () => {
    const wsl2WithoutBwrap = { ...linux({ bwrap: undefined }), kernelRelease: wsl2.kernelRelease };
    for (const facts of [...sandboxed, ...permissionsOnly, wsl2WithoutBwrap]) {
      for (const line of diagnose(facts).advice) {
        assert.doesNotMatch(
          line,
          /hides your home folder|GH_CONFIG_DIR|XDG_CONFIG_HOME|token variables|\/mnt|toolchain folders|docs don't say/,
        );
      }
    }
  });

  // A login a brewer did read can still be written into a commit or an out doc.
  it('names ADR 0079 for a login in a commit and ADR 0088 for one in out doc text on every level', () => {
    for (const facts of [...sandboxed, ...permissionsOnly]) {
      const [line = ''] = keyring(facts);
      assert.match(
        line,
        /A login a brewer did read is stopped at the push and left out of the pull request and the status comment when it looks like one\./,
      );
    }
  });

  // Check steps run in an OS sandbox of Foedrum's own outside native Windows; each level names
  // only what it has.
  it('says where check steps run on every level, and nothing of #190', () => {
    const last = (facts: DoctorFacts) => keyring(facts)[0] ?? '';
    for (const facts of sandboxed) {
      assert.match(
        last(facts),
        /Check steps run in an OS sandbox of their own, with no network and the home folder hidden, so they can't read gh's login\.$/,
      );
    }
    assert.match(
      last(windows),
      /On native Windows, check steps run outside any sandbox, so they can still read gh's login\.$/,
    );
    for (const facts of [wsl1, linux({ bwrap: undefined }), freebsd]) {
      assert.match(
        last(facts),
        /Check steps run only in bubblewrap's sandbox, with no network and the home folder hidden; where it cannot start, they do not run\.$/,
      );
    }
    for (const facts of [...sandboxed, ...permissionsOnly]) {
      assert.doesNotMatch(last(facts), /#190/);
    }
  });
});

// Ubuntu 24.04 and later: AppArmor keeps bwrap from making the user namespaces the sandbox needs
// (Claude Code's sandbox docs, "Ubuntu 24.04 and later: allow bubblewrap to create user
// namespaces").
describe("diagnose: AppArmor's limit on user namespaces (ADR 0076)", () => {
  const userns = (facts: DoctorFacts) =>
    diagnose(facts).advice.filter((line) => /apparmor_restrict_unprivileged_userns/.test(line));

  it('says on Linux what to do when AppArmor restricts user namespaces', () => {
    const [line = '', ...more] = userns({ ...linux(), restrictsUserns: true });
    assert.deepEqual(more, []);
    assert.match(line, /kernel\.apparmor_restrict_unprivileged_userns is 1/);
    assert.match(line, /bwrap/);
    assert.match(line, /https:\/\/code\.claude\.com\/docs\/en\/sandboxing/);
    assert.match(line, /sudo systemctl reload apparmor/);
  });

  it('says nothing of it where AppArmor does not, or off Linux', () => {
    assert.deepEqual(userns({ ...linux(), restrictsUserns: false }), []);
    assert.deepEqual(userns(linux()), []);
    assert.deepEqual(userns({ ...macos, restrictsUserns: true }), []);
  });
});

describe('diagnose: the Brewery config (ADR 0043)', () => {
  const config = (web: string, api: string): string =>
    `// foedrum.jsonc\n${JSON.stringify(
      breweryConfig({
        brewery: 'acme/brewery',
        users: ['ann'],
        repositories: {
          'acme/web': repositoryConfig({ alias: web }),
          'acme/api': repositoryConfig({ alias: api }),
        },
      }),
    )}\n`;

  it('is not ok when foedrum.jsonc gives two repositories one alias, and names both', () => {
    const diagnosis = diagnose({ ...linux(), config: config('app', 'app') });
    assert.equal(diagnosis.ok, false);
    const problem = diagnosis.problems.find(({ what }) => /foedrum\.jsonc/.test(what));
    assert.deepEqual(
      { required: problem?.required, what: problem?.what },
      { required: true, what: 'foedrum.jsonc is not valid' },
    );
    assert.match(problem?.fix ?? '', /The alias app is already the alias of acme\/web/);
    assert.match(problem?.fix ?? '', /repositories\["acme\/api"\]\.alias/);
    assert.doesNotMatch(problem?.fix ?? '', /\n/, 'one line in the report');
  });

  it('says why foedrum.jsonc is not valid on one line, joined by one space: regression test', () => {
    const broken = JSON.stringify({ ...breweryConfig({ repositories: {} }), openOrders: 0 });
    const problem = diagnose({ ...linux(), config: broken }).problems.find(({ what }) =>
      what.startsWith('foedrum.jsonc'),
    );
    assert.equal(problem?.fix, '✖ Too small: expected number to be >=1 → at openOrders');
  });

  it('is not ok when foedrum.jsonc is no JSONC at all', () => {
    const diagnosis = diagnose({ ...linux(), config: '{ "repositories": ' });
    assert.equal(diagnosis.ok, false);
    assert.ok(diagnosis.problems.some(({ what }) => what === 'foedrum.jsonc is not valid'));
  });

  it('is ok with a valid foedrum.jsonc, and without one', () => {
    for (const facts of [{ ...linux(), config: config('web', 'api') }, linux()]) {
      const diagnosis = diagnose(facts);
      assert.equal(diagnosis.ok, true);
      assert.deepEqual(diagnosis.problems, []);
    }
  });

  it('is not ok when foedrum.jsonc cannot be read, and says why', () => {
    const diagnosis = diagnose({ ...linux(), configUnreadable: 'EACCES: permission denied' });
    assert.equal(diagnosis.ok, false);
    assert.deepEqual(
      diagnosis.problems.find(({ what }) => /foedrum.jsonc/.test(what)),
      { required: true, what: 'foedrum.jsonc cannot be read', fix: 'EACCES: permission denied' },
    );
  });
});

// The Brewery-file checks the setup of serve, brew and resume makes are doctor's too: each
// problem it refuses with is a required problem of doctor's, in the same words, where doctor has
// a foedrum.jsonc to read the Brewery by.
describe('diagnose: the Brewery files the brew setup refuses (#1163)', () => {
  const served = serveInputs().files;
  type Files = typeof served;
  const brewery = (changes: Partial<Files> = {}): Files => ({ ...served, ...changes });
  const factsOf = (files: Files, more: Partial<DoctorFacts> = {}): DoctorFacts => ({
    ...linux(),
    config: files.config,
    models: files.models,
    brewery: files.brewery,
    ...more,
  });
  // Each required problem as `what: fix`, the line a refused command prints for it.
  const doctorLines = (facts: DoctorFacts): string[] =>
    diagnose(facts)
      .problems.filter(({ required }) => required)
      .map(({ what, fix }) => `${what}: ${fix}`)
      .sort();
  // What the setup refuses the same files with.
  const setupLines = (files: Files): string[] => {
    const result = serveSetup(serveInputs({ files }));
    assert.equal(result.kind, 'refused', 'the setup refuses these files');
    return result.kind === 'refused' ? [...result.problems].sort() : [];
  };
  // The old form: a claude block, which names no kind.
  const unrecognized = '{ "claude": { "models": { "standard": "claude-sonnet-5-5" } } }';
  const at = new Date('2026-11-30T12:00:00.000Z');

  it('is ok with a Brewery the setup accepts', () => {
    const diagnosis = diagnose(factsOf(brewery()));
    assert.equal(diagnosis.ok, true);
    assert.deepEqual(doctorLines(factsOf(brewery())), []);
    assert.match(formatDiagnosis(diagnosis), /Foedrum has everything it needs\./);
  });

  it('lists what the Brewery turned off, and has no such line when it turned nothing off', () => {
    const report = (turnedOff?: Record<string, string[]>) =>
      formatDiagnosis(
        diagnose(factsOf(defaultInputs(turnedOff === undefined ? {} : { turnedOff }).files)),
      );
    const listed = report({
      recipes: ['dry-hop', 'deep-mash'],
      brewers: ['lab-tech'],
      lenses: ['plan/security'],
    });
    for (const name of ['dry-hop', 'deep-mash', 'lab-tech', 'plan/security']) {
      assert.match(listed, new RegExp(`^Turned off\\b.*\\b${name}\\b`, 'im'));
    }
    assert.doesNotMatch(report(), /^Turned off\b/im);
  });

  it('prints the refusal of a brewer turned off while in use, with its fix, in the setup’s words', () => {
    const { files } = defaultInputs({ turnedOff: { brewers: ['cellarman'] } });
    const lines = setupLines(files);
    assertLine(lines, /\bcellarman\b/, /\bstout\b/, /\bturnedOff\b/);
    assert.deepEqual(doctorLines(factsOf(files)), lines);
    const diagnosis = diagnose(factsOf(files));
    assert.equal(diagnosis.ok, false);
    const report = formatDiagnosis(diagnosis);
    for (const { what, fix } of diagnosis.problems.filter(({ required }) => required)) {
      assert.ok(report.includes(what) && report.includes(fix), report);
    }
  });

  it('reports a models.jsonc of the old form with the setup’s line, and does not end well', () => {
    const files = brewery({ models: unrecognized });
    const [line = ''] = setupLines(files);
    assert.match(line, /^models\.jsonc: .*at claude\.kind/);
    assert.deepEqual(doctorLines(factsOf(files)), [line]);
    const diagnosis = diagnose(factsOf(files));
    assert.equal(diagnosis.ok, false);
    const report = formatDiagnosis(diagnosis);
    assert.match(report, /at claude\.kind/);
    assert.doesNotMatch(report, /Foedrum has everything it needs\./);
    assert.match(report, /Foedrum cannot run brewers until the required problems are fixed\./);
  });

  it('reports a Foedrum default models.jsonc that does not load, by its defaults/ path', () => {
    const defaults = { models: { path: 'defaults/models.jsonc', text: '{' } };
    const files = brewery({ brewery: { ...served.brewery, defaults } });
    const lines = setupLines(files);
    assert.ok(
      lines.some((line) => line.startsWith('defaults/models.jsonc: ')),
      lines.join('\n'),
    );
    assert.deepEqual(doctorLines(factsOf(files)), lines);
  });

  it('reports a step whose level models.jsonc does not map, as the setup does', () => {
    const files = brewery({ models: models('strong') });
    const lines = setupLines(files);
    assert.equal(lines.length, 2, lines.join('\n'));
    assert.match(
      lines.join('\n'),
      /names the level "light", which the agent "claude_sub" in models\.jsonc has no model for/,
    );
    assert.deepEqual(doctorLines(factsOf(files)), lines);
  });

  it('reports an agent foedrum.jsonc names that models.jsonc does not define, as the setup does (ADR 1597)', () => {
    const files = brewery({ config: config({ agent: 'claude_api' }) });
    const lines = setupLines(files);
    assert.equal(lines.length, 1, lines.join('\n'));
    assert.match(lines[0] ?? '', /^foedrum\.jsonc: .*"claude_api".*claude_sub/);
    assert.deepEqual(doctorLines(factsOf(files)), lines);
  });

  it('reports a barkeeper agent models.jsonc does not define, as the setup does', () => {
    const files = brewery({ config: config({ barkeeper: { agent: 'nobody' } }) });
    const lines = setupLines(files);
    assert.match(lines.join('\n'), /^foedrum\.jsonc: .*"nobody"/);
    assert.deepEqual(doctorLines(factsOf(files)), lines);
  });

  it('reports a step whose level only another agent maps, as the setup does (ADR 1597)', () => {
    const mapped = { models: { light: 'claude-haiku-5-5' }, efforts: { small: 'low' } };
    const files = brewery({
      config: config({ agent: 'claude_api' }),
      models: agentsFile({ claude_sub: mapped, claude_api: { models: { strong: 'opus' } } }),
    });
    const lines = setupLines(files);
    assert.equal(lines.length, 4, lines.join('\n'));
    assert.match(
      lines.join('\n'),
      /names the level "light", which the agent "claude_api" in models\.jsonc has no model for/,
    );
    assert.match(
      lines.join('\n'),
      /names the effort "small", which the agent "claude_api" in models\.jsonc has no effort for/,
    );
    assert.deepEqual(doctorLines(factsOf(files)), lines);
  });

  it('reports a foedrum.jsonc that lists no repository', () => {
    const files = brewery({ config: config({ repositories: {} }) });
    const lines = setupLines(files);
    assert.match(lines.join('\n'), /list at least one repository/);
    assert.deepEqual(doctorLines(factsOf(files)), lines);
  });

  it('reports a foedrum.jsonc that does not name the Brewery', () => {
    const files = brewery({ config: config({ brewery: undefined }) });
    const lines = setupLines(files);
    assert.deepEqual(lines, [NAME_THE_BREWERY]);
    assert.deepEqual(doctorLines(factsOf(files)), lines);
  });

  it('reports a foedrum.jsonc that lists no user who may order work', () => {
    const files = brewery({ config: config({ users: [] }) });
    const lines = setupLines(files);
    assert.match(lines.join('\n'), /list the GitHub users who may order work/);
    assert.deepEqual(doctorLines(factsOf(files)), lines);
  });

  it('reports every problem at once, each once, as the setup does', () => {
    const files = brewery({
      config: config({ users: [] }),
      models: unrecognized,
      brewery: { recipes: [{ path: 'recipes/stout.jsonc', text: '{' }], brewers: [] },
    });
    const lines = setupLines(files);
    assert.equal(lines.length, 3, lines.join('\n'));
    assert.deepEqual(doctorLines(factsOf(files)), lines);
  });

  it('reports a models.jsonc the setup refuses beside an event log in an older format', () => {
    const files = brewery({ models: unrecognized });
    const tasting = { used: [], at, olderSchema: 4 };
    assert.deepEqual(doctorLines(factsOf(files, { tasting })), setupLines(files));
    assert.equal(diagnose(factsOf(files, { tasting })).ok, false);
  });

  it('reports a models.jsonc the setup refuses beside an event log that cannot be read', () => {
    const files = brewery({ models: unrecognized });
    const tasting = { used: [], at, unreadable: 'file is not a database' };
    assert.deepEqual(doctorLines(factsOf(files, { tasting })), setupLines(files));
    assert.equal(diagnose(factsOf(files, { tasting })).ok, false);
  });

  // A models.jsonc that is a folder, or that no permission reads: `foedrum serve` then throws EISDIR.
  describe('a models.jsonc that cannot be read (#1753)', () => {
    const why = 'EISDIR: illegal operation on a directory, read';
    const unreadable = (tasting?: DoctorFacts['tasting']) =>
      factsOf(brewery(), { models: undefined, modelsUnreadable: why, tasting });
    const problem = (facts: DoctorFacts) =>
      diagnose(facts).problems.find(({ what }) => what.startsWith('models.jsonc'));

    it('is a required problem that says why, beside an event log doctor could read', () => {
      const facts = unreadable({ used: [], at });
      assert.equal(problem(facts)?.required, true);
      assert.match(problem(facts)?.fix ?? '', /EISDIR/);
      assert.equal(diagnose(facts).ok, false);
    });

    it('is a required problem beside an event log in an older format', () => {
      const facts = unreadable({ used: [], at, olderSchema: 4 });
      assert.equal(problem(facts)?.required, true);
      assert.equal(diagnose(facts).ok, false);
    });

    it('is a required problem beside an event log that cannot be read', () => {
      const facts = unreadable({ used: [], at, unreadable: 'file is not a database' });
      assert.equal(problem(facts)?.required, true);
      assert.equal(diagnose(facts).ok, false);
    });

    it('is a required problem where doctor read no event log', () => {
      const facts = unreadable();
      assert.equal(problem(facts)?.required, true);
      assert.doesNotMatch(formatDiagnosis(diagnose(facts)), /Foedrum has everything it needs\./);
    });
  });

  it('reports recipe files that do not load with the setup’s line, as before: regression test', () => {
    const files = brewery({
      brewery: { recipes: [{ path: 'recipes/stout.jsonc', text: '{' }], brewers: [] },
    });
    const lines = setupLines(files);
    assert.equal(lines.length, 1);
    assert.match(lines[0] ?? '', /^the Brewery's recipes are not valid: recipes\/stout\.jsonc: /);
    assert.deepEqual(doctorLines(factsOf(files)), lines);
  });

  it('reports a defaultRecipe that is not of type mash with the setup’s line, as before: regression test', () => {
    const files = brewery({ config: config({ defaultRecipe: 'stout' }) });
    const lines = setupLines(files);
    assert.match(lines.join('\n'), /defaultRecipe names stout, of type brew/);
    assert.deepEqual(doctorLines(factsOf(files)), lines);
  });

  it('reports a foedrum.jsonc that does not pass its schema once, not by both checks: regression test', () => {
    const files = brewery({ config: config({ repositories: 1 }) });
    const named = diagnose(factsOf(files)).problems.filter(({ what }) =>
      what.startsWith('foedrum.jsonc'),
    );
    assert.equal(named.length, 1, JSON.stringify(named));
    assert.equal(named[0]?.required, true);
  });

  it('says nothing of the Brewery files without a foedrum.jsonc to read them by: regression test', () => {
    // A models.jsonc of the old form and levels it does not map, in a folder with no foedrum.jsonc.
    const facts: DoctorFacts = {
      ...linux(),
      models: unrecognized,
      brewery: served.brewery,
    };
    const diagnosis = diagnose(facts);
    assert.deepEqual(diagnosis.problems, []);
    assert.equal(diagnosis.ok, true);
    assert.match(formatDiagnosis(diagnosis), /Foedrum has everything it needs\./);
  });
});

describe("diagnose: the Brewery's recipes (ADR 0053)", () => {
  const brewer = { path: 'brewers/maltster.md', text: brewerText('maltster') };
  const pale = {
    path: 'recipes/pale.jsonc',
    text: recipeText('pale', [brewerStep(undefined, 'maltster'), { id: 'split', fanOut: {} }]),
  };

  it('is not ok on a lens directly in lenses/, with the line that says where it belongs (ADR 0143)', () => {
    const diagnosis = diagnose({
      ...linux(),
      brewery: { recipes: [], brewers: [], lenses: [{ path: 'lenses/security.md', text: 'x' }] },
    });
    assert.deepEqual(diagnosis.problems, [
      {
        required: true,
        what: INVALID_RECIPES,
        fix: 'lenses/security.md: a lens belongs in lenses/diff/, to review a diff, or lenses/plan/, to review a plan',
      },
    ]);
  });

  it('is not ok when a recipe file is not valid, with the line a refused command gives, and ok when they are valid', () => {
    const diagnosis = diagnose({ ...linux(), brewery: { recipes: [pale], brewers: [brewer] } });
    assert.equal(diagnosis.ok, false);
    const problem = diagnosis.problems.find(({ what }) => what === INVALID_RECIPES);
    const line =
      'recipes/pale.jsonc: step "split" is a fanOut step, which the engine does not brew yet';
    assert.deepEqual(problem, { required: true, what: INVALID_RECIPES, fix: line });
    assert.equal(`${problem?.what}: ${problem?.fix}`, invalidRecipes([line]));
    // Valid recipe files, none, or none read: no problem.
    const valid = { ...pale, text: recipeText('pale', [brewerStep(undefined, 'maltster')]) };
    for (const brewery of [
      { recipes: [valid], brewers: [brewer] },
      { recipes: [], brewers: [] },
    ]) {
      assert.deepEqual(diagnose({ ...linux(), brewery }).problems, []);
    }
    assert.deepEqual(diagnose(linux()).problems, []);
  });

  it("names a brewer file and a foedrum.jsonc still written in claude's rule words, each with the rule", () => {
    const old = brewerText('maltster', { tools: { allow: ['Bash(npm test)'] } });
    const diagnosis = diagnose({
      ...linux(),
      config: JSON.stringify(
        breweryConfig({
          repositories: { 'acme/web': repositoryConfig({ tools: ['Bash(npm run lint)'] }) },
        }),
      ),
      brewery: { recipes: [], brewers: [{ path: 'brewers/maltster.md', text: old }] },
    });
    const fixOf = (named: string): string =>
      diagnosis.problems.find(({ what }) => what === named)?.fix ?? '';
    assert.match(
      fixOf(INVALID_RECIPES),
      /brewers\/maltster\.md.*"Bash\(npm test\)" is no rule: use /,
    );
    assert.match(fixOf('foedrum.jsonc is not valid'), /"Bash\(npm run lint\)" is no rule: use /);
  });

  const surveying = (fields: unknown) => ({
    recipes: [
      { path: 'recipes/pale.jsonc', text: recipeText('pale', [brewerStep(undefined, 'surveyor')]) },
    ],
    brewers: [
      {
        path: 'brewers/surveyor.md',
        text: brewerText('surveyor', {
          output: { doc: 'survey.md', schema: 'depthReview', fields },
        }),
      },
    ],
  });

  it('is ok for a brewer file whose output.fields declaration is well formed (#1927)', () => {
    const depth = { type: 'enum', values: ['quick', 'detailed'], default: 'quick' };
    assert.deepEqual(diagnose({ ...linux(), brewery: surveying({ depth }) }).problems, []);
  });

  it('is not ok for a brewer file whose output.fields declaration is malformed, naming the file and the field (#1927)', () => {
    const diagnosis = diagnose({
      ...linux(),
      brewery: surveying({ depth: { type: 'enum', values: ['quick'], default: 'deep' } }),
    });
    assert.equal(diagnosis.ok, false);
    const problem = diagnosis.problems.find(({ what }) => what === INVALID_RECIPES);
    assert.match(problem?.fix ?? '', /brewers\/surveyor\.md/);
    assert.match(problem?.fix ?? '', /output\.fields\.depth/);
  });
});

describe("formatDiagnosis: the local gate's denylist (ADR 0114)", () => {
  const path = '/home/ada/.config/foedrum/denylist.txt';
  const lines: [DoctorFacts['denylist'], RegExp][] = [
    [
      { kind: 'set', path },
      /\nDenylist: \/home\/ada\/\.config\/foedrum\/denylist\.txt \(the local gate blocks its words in what git push and gh send\)\n/,
    ],
    [
      { kind: 'none', path },
      /\nDenylist: none \(optional; the local gate reads FOEDRUM_DENYLIST or \/home\/ada\/\.config\/foedrum\/denylist\.txt\)\n/,
    ],
    [
      { kind: 'unreadable', path, why: 'EACCES' },
      /\nDenylist: \/home\/ada\/\.config\/foedrum\/denylist\.txt cannot be read \(EACCES\); the local gate blocks every push and every gh text until it can\n/,
    ],
  ];
  for (const [denylist, line] of lines) {
    it(`says the denylist is ${denylist?.kind} in one line`, () => {
      const report = formatDiagnosis(diagnose({ ...linux(), denylist }));
      assert.match(report, line);
      assert.equal(report.match(/Denylist/g)?.length, 1);
    });
  }

  it('says nothing of a denylist it did not look for', () => {
    assert.doesNotMatch(formatDiagnosis(diagnose(linux())), /Denylist/);
  });
});

describe("formatDiagnosis: Foedrum's defaults in use (ADR 0098)", () => {
  const lens = { path: 'defaults/lenses/diff/security.md', text: 'Look for secrets.' };
  const replaced = { path: 'defaults/lenses/diff/correctness.md', text: 'Look for bugs.' };

  it('names the defaults the Brewery has no file of its own for', () => {
    const report = formatDiagnosis(
      diagnose({
        ...linux(),
        brewery: {
          recipes: [],
          brewers: [],
          lenses: [{ path: 'lenses/diff/correctness.md', text: 'Our bugs.' }],
          defaults: { lenses: [replaced, lens] },
        },
      }),
    );
    assert.match(
      report,
      /\nDefaults in use: defaults\/lenses\/diff\/security\.md \(a Brewery file of the same name replaces one\)\n/,
    );
  });

  it('says none are in use when the Brewery replaces every default, and nothing when it read no Brewery', () => {
    const replacing = formatDiagnosis(
      diagnose({
        ...linux(),
        brewery: {
          recipes: [],
          brewers: [],
          lenses: [{ path: 'lenses/diff/correctness.md', text: 'Our bugs.' }],
          defaults: { lenses: [replaced] },
        },
      }),
    );
    assert.match(replacing, /\nDefaults in use: none\n/);
    assert.doesNotMatch(formatDiagnosis(diagnose(linux())), /Defaults in use/);
  });

  // Its models always apply under the Brewery's, so a Brewery file never replaces it.
  it('lists defaults/models.jsonc after the lenses, without loading it (ADR 0153, ADR 0063)', () => {
    const models = { path: 'defaults/models.jsonc', text: '{ this is not even json' };
    const brewery = (defaults: NonNullable<BreweryFiles['defaults']>): BreweryFiles => ({
      recipes: [],
      brewers: [],
      lenses: [{ path: 'lenses/diff/correctness.md', text: 'Our bugs.' }],
      defaults,
    });
    const listed = diagnose({ ...linux(), brewery: brewery({ lenses: [replaced, lens], models }) });
    assert.match(
      formatDiagnosis(listed),
      /\nDefaults in use: defaults\/lenses\/diff\/security\.md, defaults\/models\.jsonc \(/,
    );
    // It is listed, not checked: no problem, and the same ones as without it.
    const without = diagnose({ ...linux(), brewery: brewery({ lenses: [replaced, lens] }) });
    assert.deepEqual(listed.problems, without.problems);
    assert.doesNotMatch(formatDiagnosis(without), /defaults\/models\.jsonc/);
  });

  it('lists defaults/models.jsonc even when the Brewery replaces every other default', () => {
    const report = formatDiagnosis(
      diagnose({
        ...linux(),
        brewery: {
          recipes: [],
          brewers: [],
          lenses: [{ path: 'lenses/diff/correctness.md', text: 'Our bugs.' }],
          defaults: {
            lenses: [replaced],
            models: {
              path: 'defaults/models.jsonc',
              text: '{ "claude_sub": { "kind": "claude", "models": { "standard": "sonnet" } } }',
            },
          },
        },
      }),
    );
    assert.match(report, /\nDefaults in use: defaults\/models\.jsonc \(/);
    assert.doesNotMatch(report, /Defaults in use: none/);
  });

  it("says the Brewery's models.jsonc merges over defaults/models.jsonc rather than replacing it (ADR 0153)", () => {
    const brewery = (defaults: NonNullable<BreweryFiles['defaults']>): BreweryFiles => ({
      recipes: [],
      brewers: [],
      lenses: [{ path: 'lenses/diff/correctness.md', text: 'Our bugs.' }],
      defaults,
    });
    const models = {
      path: 'defaults/models.jsonc',
      text: '{ "claude_sub": { "kind": "claude", "models": { "standard": "sonnet" } } }',
    };
    assert.match(
      formatDiagnosis(
        diagnose({ ...linux(), brewery: brewery({ lenses: [replaced, lens], models }) }),
      ),
      /\nDefaults in use: defaults\/lenses\/diff\/security\.md, defaults\/models\.jsonc \(a Brewery file of the same name replaces one; models\.jsonc merges over defaults\/models\.jsonc entry by entry\)\n/,
    );
    assert.match(
      formatDiagnosis(diagnose({ ...linux(), brewery: brewery({ lenses: [replaced, lens] }) })),
      /\nDefaults in use: defaults\/lenses\/diff\/security\.md \(a Brewery file of the same name replaces one\)\n/,
    );
  });

  it("says nothing of the defaults when the Brewery's files do not load", () => {
    const diagnosis = diagnose({
      ...linux(),
      brewery: {
        recipes: [{ path: 'recipes/pale.jsonc', text: '{' }],
        brewers: [],
        defaults: { lenses: [lens] },
      },
    });
    assert.ok(diagnosis.problems.some(({ what }) => what === INVALID_RECIPES));
    assert.doesNotMatch(formatDiagnosis(diagnosis), /Defaults in use/);
  });
});

describe("diagnose: notices about the Brewery's files (ADR 0141)", () => {
  // A brewer file whose body is `body`, and that body as the loader reads it.
  const brewerWith = (name: string, body: string, fields: Record<string, unknown> = {}) =>
    brewerText(name, fields).replace(`Do the work of the ${name}.\n`, body);
  const bodyOf = (text: string): string => {
    const doc = readDoc(text, BrewerFrontmatter);
    assert.ok(doc.valid);
    return doc.body;
  };
  const style = { path: 'lenses/diff/style.md', text: '# Style\n\nLook at the names.\n' };
  const taster = {
    path: 'brewers/taster.md',
    text: brewerText('taster', {
      inputs: [
        { name: 'order', from: 'order' },
        { name: 'styleLens', from: 'lens:diff/style' },
      ],
    }),
  };
  const maltster = { path: 'brewers/maltster.md', text: brewerText('maltster') };
  const pale = {
    path: 'recipes/pale.jsonc',
    text: recipeText('pale', [brewerStep(undefined, 'maltster'), brewerStep(undefined, 'taster')]),
  };

  it("measures each brewer's prompt, built from its instructions and lens inputs, in bytes and tokens", () => {
    const diagnosis = diagnose({
      ...linux(),
      brewery: { recipes: [pale], brewers: [maltster, taster], lenses: [style] },
    });
    const assembled = assembleBrewerPrompt(bodyOf(taster.text), [
      {
        name: 'styleLens',
        source: { kind: 'lens', lens: 'diff/style', path: 'lenses/diff/style.md' },
        text: style.text,
      },
    ]);
    assert.equal(assembled.kind, 'assembled');
    const tasterBytes = Buffer.byteLength(assembled.prompt, 'utf8');
    const maltsterBytes = Buffer.byteLength(bodyOf(maltster.text), 'utf8');
    assert.deepEqual(diagnosis.prompts, [
      {
        brewer: 'maltster',
        path: 'brewers/maltster.md',
        bytes: maltsterBytes,
        tokens: Math.ceil(maltsterBytes / 4),
      },
      {
        brewer: 'taster',
        path: 'brewers/taster.md',
        bytes: tasterBytes,
        tokens: Math.ceil(tasterBytes / 4),
      },
    ]);
    const report = formatDiagnosis(diagnosis);
    assert.match(report, /\nBrewer prompts \(instructions and lens inputs\):\n/);
    assert.match(
      report,
      new RegExp(
        `\n  taster +brewers/taster.md +${tasterBytes} bytes +~${Math.ceil(tasterBytes / 4)} tokens\n`,
      ),
    );
    assert.deepEqual(diagnosis.notices, []);
    assert.doesNotMatch(report, /Notices/);
  });

  it('gives a notice for a prompt above 8000 tokens, and none at 8000', () => {
    const sized = (name: string, bytes: number) => {
      const probe = bodyOf(brewerWith(name, 'x'));
      return {
        path: `brewers/${name}.md`,
        text: brewerWith(name, 'x'.repeat(bytes - probe.length + 1)),
      };
    };
    const at = sized('brewer-at', 32_000);
    const above = sized('brewer-above', 32_001);
    assert.equal(Buffer.byteLength(bodyOf(at.text)), 32_000);
    const diagnosis = diagnose({
      ...linux(),
      brewery: {
        recipes: [
          {
            path: 'recipes/big.jsonc',
            text: recipeText('big', [
              brewerStep(undefined, 'brewer-at'),
              brewerStep(undefined, 'brewer-above'),
            ]),
          },
        ],
        brewers: [at, above],
      },
    });
    assert.deepEqual(diagnosis.notices, [
      'brewers/brewer-above.md: the brewer "brewer-above" has a prompt of about 8001 tokens before its other inputs, above 8000',
    ]);
    assert.equal(diagnosis.ok, true);
    assert.deepEqual(diagnosis.problems, []);
  });

  it("names the Brewery's brewers no recipe names and lenses no brewer reads, never a default's", () => {
    const diagnosis = diagnose({
      ...linux(),
      brewery: {
        recipes: [pale],
        brewers: [maltster, taster, { path: 'brewers/spare.md', text: brewerText('spare') }],
        lenses: [style, { path: 'lenses/diff/old.md', text: 'Old rules.' }],
        defaults: {
          brewers: [{ path: 'defaults/brewers/idle.md', text: brewerText('idle') }],
          lenses: [{ path: 'defaults/lenses/diff/security.md', text: 'Look for secrets.' }],
        },
      },
    });
    assert.deepEqual(diagnosis.notices, [
      'brewers/spare.md: no recipe names the brewer "spare"',
      'lenses/diff/old.md: no recipe step or brewer names the lens "diff/old"',
    ]);
    assert.equal(diagnosis.ok, true);
    const report = formatDiagnosis(diagnosis);
    assert.match(
      report,
      /\nNotices:\n {2}brewers\/spare\.md: no recipe names the brewer "spare"\n {2}lenses\/diff\/old\.md: no recipe step or brewer names the lens "diff\/old"\n\nFoedrum has everything it needs\.\n$/,
    );
  });

  const gauger = [
    '---',
    '{}',
    '---',
    '# Gauger',
    '',
    'Write the failing tests.',
    '',
    '- **Stubs throw `not implemented`.** Never a stub that returns a value.',
    '',
    '## How to work',
    '',
    '**Red for the right reason.** Every new test fails.',
    '',
    '```sh',
    '# not a heading',
    '**not marked**',
    '```',
    '',
  ].join('\n');

  it('names a Brewery file that replaces a default, with the headings and marked lines it drops', () => {
    const copy = [
      '# GAUGER',
      '',
      '1. **stubs   throw `not implemented`.** Reworded.',
      '',
      '```',
      '## How to work',
      '```',
      '',
    ].join('\n');
    const diagnosis = diagnose({
      ...linux(),
      brewery: {
        recipes: [{ path: 'recipes/nip.jsonc', text: '{' }],
        brewers: [{ path: 'brewers/gauger.md', text: copy }],
        lenses: [{ path: 'lenses/diff/style.md', text: gauger }],
        defaults: {
          recipes: [{ path: 'defaults/recipes/nip.jsonc', text: '{}' }],
          brewers: [{ path: 'defaults/brewers/gauger.md', text: gauger }],
          lenses: [
            { path: 'defaults/lenses/diff/style.md', text: gauger },
            { path: 'defaults/lenses/diff/security.md', text: '## Look for' },
          ],
        },
      },
    });
    // The files do not load, and the replacements are still named.
    assert.equal(diagnosis.ok, false);
    assert.equal(diagnosis.prompts, undefined);
    assert.deepEqual(diagnosis.notices, [
      'recipes/nip.jsonc replaces defaults/recipes/nip.jsonc',
      'brewers/gauger.md replaces defaults/brewers/gauger.md and drops: heading "How to work", marked line "Red for the right reason."',
      'lenses/diff/style.md replaces defaults/lenses/diff/style.md and keeps every heading and marked line of it',
    ]);
  });

  it('says nothing of notices when it read no Brewery', () => {
    const diagnosis = diagnose(linux());
    assert.equal(diagnosis.notices, undefined);
    assert.equal(diagnosis.prompts, undefined);
    assert.doesNotMatch(formatDiagnosis(diagnosis), /Notices|Brewer prompts/);
  });
});

describe('diagnose: the headings and marked lines a Brewery file drops from its default (ADR 0141)', () => {
  // The notice for a Brewery lens `copy` that replaces a default lens `original`.
  const replacing = (original: string, copy: string | BreweryFile) => {
    const own: BreweryFile =
      typeof copy === 'string' ? { path: 'lenses/diff/style.md', text: copy } : copy;
    const { notices = [] } = diagnose({
      ...linux(),
      brewery: {
        recipes: [],
        brewers: [],
        lenses: [own],
        defaults: { lenses: [{ path: 'defaults/lenses/diff/style.md', text: original }] },
      },
    });
    return notices.filter((notice) => notice.includes(' replaces '));
  };
  const drops = (what: string) =>
    `lenses/diff/style.md replaces defaults/lenses/diff/style.md and drops: ${what}`;

  it('closes a fence only with the same character, at least as long, and opens none on inline code', () => {
    const original = [
      '````md',
      '```',
      '# Inside the long fence',
      '```',
      '````',
      '# After',
      '~~~',
      '# Inside the tilde fence',
      '```',
      '~~~',
      '```npm test``` runs the tests',
      '**Rule.** Keep it.',
      '',
    ].join('\n');
    assert.deepEqual(replacing(original, 'Nothing.\n'), [
      drops('heading "After", marked line "Rule."'),
    ]);
  });

  it('gives no notice for a Brewery lens of another folder than the default of its file name (ADR 0143)', () => {
    const own = { path: 'lenses/plan/style.md', text: '# Style\n' };
    assert.deepEqual(replacing('# Style\n', own), []);
  });

  it('names only the replacement when the Brewery file cannot be read', () => {
    const unreadable = { path: 'lenses/diff/style.md', unreadable: 'EACCES: permission denied' };
    assert.deepEqual(replacing('# Style\n\n**Rule.** Keep it.\n', unreadable), [
      'lenses/diff/style.md replaces defaults/lenses/diff/style.md',
    ]);
  });

  it('reads a heading on the first line after a byte order mark', () => {
    const bom = String.fromCodePoint(0xfeff);
    assert.deepEqual(replacing('# Style\n', `${bom}# Style\n`), [
      'lenses/diff/style.md replaces defaults/lenses/diff/style.md and keeps every heading and marked line of it',
    ]);
  });

  it('reads a long heading line in time linear in its length', () => {
    const line = `# a${' '.repeat(20_000)}x\n`;
    const before = process.cpuUsage();
    const notices = replacing(line, line);
    const used = process.cpuUsage(before);
    assert.deepEqual(notices, [
      'lenses/diff/style.md replaces defaults/lenses/diff/style.md and keeps every heading and marked line of it',
    ]);
    // About 900 ms of CPU with a regular expression that backtracks over the spaces.
    assert.ok((used.user + used.system) / 1000 < 100, `${used.user + used.system} µs`);
  });

  const plain = 'lenses/diff/style.md replaces defaults/lenses/diff/style.md';
  const keeps =
    'lenses/diff/style.md replaces defaults/lenses/diff/style.md and keeps every heading and marked line of it';
  // Each rule of a copy's marks, and its near miss: the default's text, the copy's, the notice.
  const rows: [string, string, string, string][] = [
    ['six #s are a heading', '###### Six', '', drops('heading "Six"')],
    ['seven #s are no heading', '####### Seven', '', plain],
    ['a heading needs white space after its #s', '#Tag', '', plain],
    ['a heading may be three spaces in', '   # Three', '', drops('heading "Three"')],
    ['four spaces in is code, not a heading', '    # Code', '', plain],
    ['an empty heading is none', '# ###', '', plain],
    ['closing #s are not part of the heading', '## Closed ##', '# closed', keeps],
    ['a # inside the text stays', '# C#', '# C', drops('heading "C#"')],
    ['a line that starts bold is marked', '**Bold.** Rest.', '', drops('marked line "Bold."')],
    ['a - item is marked', '- **Dash.** Rest.', '', drops('marked line "Dash."')],
    ['a * item is marked', '* **Star.** Rest.', '', drops('marked line "Star."')],
    ['a + item is marked', '+ **Plus.** Rest.', '', drops('marked line "Plus."')],
    ['a 1. item is marked', '1. **Dot.** Rest.', '', drops('marked line "Dot."')],
    ['a 1) item is marked', '1) **Paren.** Rest.', '', drops('marked line "Paren."')],
    ['bold later in the line is not marked', 'See **this**.', '', plain],
    ['four spaces in is code, not marked', '    **Code.**', '', plain],
    ['a ~~~ fence hides a heading', '~~~\n# In\n~~~\n# Out', '', drops('heading "Out"')],
    [
      "a dropped heading inside the copy's fence counts",
      '# Kept',
      '```\n# Kept\n```',
      drops('heading "Kept"'),
    ],
    [
      'a closing line with text after its run does not close a fence',
      '```\n# In\n```js\n# Still in\n```\n# Out',
      '',
      drops('heading "Out"'),
    ],
    ['four spaces in opens no fence', '    ```\n# Seen', '', drops('heading "Seen"')],
    ['a list item needs white space before its bold', '-**Dash.**', '', plain],
    ['CRLF line endings close a fence', '```\r\n# In\r\n```\r\n# Out', '', drops('heading "Out"')],
  ];
  for (const [rule, original, copy, notice] of rows) {
    it(`reads the marks so that ${rule}`, () => {
      assert.deepEqual(replacing(`${original}\n`, `${copy}\n`), [notice]);
    });
  }

  it('compares a copy with a default that cannot be read as with one that has no marks', () => {
    const { notices = [] } = diagnose({
      ...linux(),
      brewery: {
        recipes: [],
        brewers: [],
        lenses: [{ path: 'lenses/diff/style.md', text: '# Style\n' }],
        defaults: { lenses: [{ path: 'defaults/lenses/diff/style.md', unreadable: 'EACCES' }] },
      },
    });
    assert.ok(notices.includes(plain));
  });
});

describe('diagnose: notices when the files load (ADR 0141)', () => {
  it('counts a Brewery lens a default brewer reads as used, and gives the unused files before the replacements', () => {
    const diagnosis = diagnose({
      ...linux(),
      brewery: {
        recipes: [
          {
            path: 'recipes/read.jsonc',
            text: recipeText('read', [brewerStep(undefined, 'reader')]),
          },
        ],
        brewers: [{ path: 'brewers/spare.md', text: brewerText('spare') }],
        lenses: [{ path: 'lenses/diff/style.md', text: '# Style\n' }],
        defaults: {
          brewers: [
            {
              path: 'defaults/brewers/reader.md',
              text: brewerText('reader', { inputs: [{ name: 'style', from: 'lens:diff/style' }] }),
            },
          ],
          lenses: [{ path: 'defaults/lenses/diff/style.md', text: '# Style\n' }],
        },
      },
    });
    assert.equal(diagnosis.ok, true);
    assert.deepEqual(diagnosis.notices, [
      'brewers/spare.md: no recipe names the brewer "spare"',
      'lenses/diff/style.md replaces defaults/lenses/diff/style.md and keeps every heading and marked line of it',
    ]);
  });
});

describe('diagnose: what keeps a file in use and a mark of a default (ADR 0141)', () => {
  it('names a Brewery lens that only a brewer no recipe names reads', () => {
    const diagnosis = diagnose({
      ...linux(),
      brewery: {
        recipes: [],
        brewers: [
          {
            path: 'brewers/spare.md',
            text: brewerText('spare', { inputs: [{ name: 'old', from: 'lens:diff/old' }] }),
          },
        ],
        lenses: [{ path: 'lenses/diff/old.md', text: 'Old rules.' }],
      },
    });
    assert.deepEqual(diagnosis.notices, [
      'brewers/spare.md: no recipe names the brewer "spare"',
      'lenses/diff/old.md: no recipe step or brewer names the lens "diff/old"',
    ]);
  });

  it('keeps a heading only by a heading, and a marked line only by a marked line', () => {
    const { notices = [] } = diagnose({
      ...linux(),
      brewery: {
        recipes: [],
        brewers: [],
        lenses: [{ path: 'lenses/diff/style.md', text: '**Same words**\n\n## Other words\n' }],
        defaults: {
          lenses: [
            { path: 'defaults/lenses/diff/style.md', text: '## Same words\n\n**Other words**\n' },
          ],
        },
      },
    });
    assert.deepEqual(
      notices.filter((notice) => notice.includes(' replaces ')),
      [
        'lenses/diff/style.md replaces defaults/lenses/diff/style.md and drops: heading "Same words", marked line "Other words"',
      ],
    );
  });
});

describe('formatDiagnosis: the cap on check steps (ADR 0526)', () => {
  it('names the setting and how many check steps run at once', () => {
    const report = formatDiagnosis(
      diagnose({ ...linux(), config: config({ checkConcurrency: 2 }) }),
    );
    assert.match(report, /\nCheck steps at once: at most 2 \(checkConcurrency\)\n/);
  });

  it('says there is no cap when the Brewery sets none', () => {
    const report = formatDiagnosis(diagnose({ ...linux(), config: config() }));
    assert.match(report, /\nCheck steps at once: no cap \(checkConcurrency unset\)\n/);
  });
});

describe('formatDiagnosis: keeping the machine awake (ADR 0195)', () => {
  const report = (keepAwake: DoctorFacts['keepAwake']) =>
    formatDiagnosis(diagnose({ ...linux(), keepAwake }));

  it('names the mechanism this machine keeps itself awake by while an attempt runs, and its program', () => {
    assert.match(
      report({
        kind: 'systemd-inhibit',
        program: '/usr/bin/systemd-inhibit',
        tail: '/usr/bin/tail',
      }),
      /\nKeep awake: systemd-inhibit at \/usr\/bin\/systemd-inhibit while an attempt runs \(keepAwake: false turns it off\)\n/,
    );
    assert.match(
      report({ kind: 'caffeinate', program: '/usr/bin/caffeinate' }),
      /\nKeep awake: caffeinate at \/usr\/bin\/caffeinate while an attempt runs/,
    );
    assert.match(
      report({
        kind: 'SetThreadExecutionState',
        program: 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe',
      }),
      /\nKeep awake: SetThreadExecutionState through C:\\Windows\\System32\\WindowsPowerShell\\v1\.0\\powershell\.exe while an attempt runs/,
    );
  });

  it('says there is none, and why, without a problem', () => {
    const facts: DoctorFacts = {
      ...linux(),
      keepAwake: { kind: 'none', why: 'no systemd-inhibit on PATH' },
    };
    assert.match(
      formatDiagnosis(diagnose(facts)),
      /\nKeep awake: none \(no systemd-inhibit on PATH\); the machine may sleep while an attempt runs\n/,
    );
    assert.deepStrictEqual(diagnose(facts).problems, diagnose(linux()).problems);
  });
});

describe("diagnose: whether a test-first recipe's test line saves a report (ADR 0376)", () => {
  const gauger = {
    path: 'brewers/gauger.md',
    text: brewerText('gauger', {
      access: 'write',
      git: { commit: true },
      produces: 'commits',
    }),
  };
  /** A recipe whose gauge step a red proof proves: test-first, as by default. */
  const recipe = (name: string, fields = {}) => ({
    path: `recipes/${name}.jsonc`,
    text: recipeText(
      name,
      [
        brewerStep('gauge', 'gauger'),
        checkStep('red', 'test', { expect: 'fail', of: 'gauge' }),
        { action: 'openPullRequest' },
      ],
      fields,
    ),
  });
  const config = (test: unknown) =>
    JSON.stringify(
      breweryConfig({
        brewery: 'acme/brewery',
        users: ['ann'],
        repositories: {
          'acme/web': repositoryConfig({ alias: 'web', checks: repositoryChecks({ test }) }),
        },
      }),
    );
  // The recipes' steps are on standard at moderate, which the Brewery's models.jsonc maps.
  const models = agentsFile({
    claude_sub: { models: { standard: 'sonnet' }, efforts: { moderate: 'medium' } },
  });
  const facts = (test: unknown, recipes = [recipe('nip')]) => ({
    ...linux(),
    config: config(test),
    models,
    brewery: { recipes, brewers: [gauger] },
  });
  const about = (diagnosis: ReturnType<typeof diagnose>) => ({
    problems: diagnosis.problems.filter(({ what }) => /test line/.test(what)),
    notices: (diagnosis.notices ?? []).filter((notice) => /test line/.test(notice)),
  });

  it("foedrum doctor warns when a test-first recipe's test line saves no report", () => {
    const diagnosis = diagnose(facts('node --test test/'));
    assert.deepEqual(about(diagnosis).problems, [
      {
        required: false,
        what: 'the test line of acme/web saves no test report, which recipe nip proves its tests with',
        fix: 'use the test line "node --test --experimental-test-coverage --test-reporter=spec --test-reporter-destination=stdout --test-reporter=junit --test-reporter-destination=junit.xml --test-reporter=lcov --test-reporter-destination=lcov.info test/"',
      },
    ]);
    // An optional problem: Foedrum runs, and doctor no longer says it has everything it needs.
    assert.equal(diagnosis.ok, true);
    assert.match(formatDiagnosis(diagnosis), /Foedrum can run; the problems above are optional\./);
    // A line that saves one, or a Brewery with no test-first recipe, gets no warning.
    assert.deepEqual(about(diagnose(facts('pytest --junit-xml=junit.xml'))).problems, []);
    const off = diagnose(facts('node --test test/', [recipe('nip', { testFirst: false })]));
    assert.deepEqual(about(off).problems, []);
  });

  it("foedrum doctor names the packages a dotnet test line's report needs", () => {
    assert.deepEqual(about(diagnose(facts('dotnet test Svc.sln'))).problems, [
      {
        required: false,
        what: 'the test line of acme/web saves no test report, which recipe nip proves its tests with',
        fix: 'for a test report Foedrum reads, add JunitXml.TestLogger to each test project, then --logger:"junit;LogFilePath=TestResults/{assembly}.junit.xml" to the test line; for coverage, add coverlet.collector to each test project (dotnet\'s test templates have it), then --collect:"XPlat Code Coverage" to the test line; until then the Maltster maps it with "coverage": "none"',
      },
    ]);
  });

  it('foedrum doctor says it cannot tell for a test runner it does not know', () => {
    const diagnosis = diagnose(facts('npm test'));
    assert.deepEqual(about(diagnosis), {
      problems: [],
      notices: [
        'the test line of acme/web (npm test): Foedrum does not know its test runner, so it cannot tell whether it saves a test report; the survey of the first test-first order checks it',
      ],
    });
    assert.match(formatDiagnosis(diagnosis), /Foedrum has everything it needs\./);
  });

  it('says nothing of a repository with no test check', () => {
    assert.deepEqual(about(diagnose(facts(null))), { problems: [], notices: [] });
  });

  it('names every test-first recipe of the Brewery', () => {
    const both = diagnose(facts('pytest', [recipe('nip'), recipe('stout')]));
    assert.deepEqual(
      about(both).problems.map(({ what }) => what),
      [
        'the test line of acme/web saves no test report, which recipes nip, stout prove their tests with',
      ],
    );
  });

  it("reads a test check given per platform on doctor's own platform", () => {
    const test = { run: 'make test', windows: 'pytest' };
    assert.deepEqual(about(diagnose({ ...facts(test), ...windows })).problems, [
      {
        required: false,
        what: 'the test line of acme/web saves no test report, which recipe nip proves its tests with',
        fix: 'use the test line "pytest --junit-xml=junit.xml"; for coverage, add pytest-cov to the repository, then --cov --cov-report=lcov:lcov.info to the test line; until then the Maltster maps it with "coverage": "none"',
      },
    ]);
    assert.match(
      about(diagnose(facts(test))).notices.join(),
      /\(make test\): Foedrum does not know/,
    );
  });
});

describe('diagnose: which test the check step runs and what the full gate is (ADR 0242)', () => {
  const config = JSON.stringify(
    breweryConfig({
      // The testChanged line is a command the brewers' shell may run: the ceiling covers it (#1957).
      permissionCeiling: ['run(vitest run *)'],
      repositories: {
        'acme/web': repositoryConfig({
          checks: repositoryChecks({
            test: 'npm test',
            testChanged: 'vitest run --changed {base}',
          }),
        }),
        'acme/api': repositoryConfig({ checks: repositoryChecks({ test: 'dotnet test' }) }),
      },
    }),
  );

  it('foedrum doctor lists, per repository, the test the check step runs and the full gate', () => {
    const diagnosis = diagnose({ ...linux(), config });
    assert.match(
      formatDiagnosis(diagnosis),
      new RegExp(
        [
          'Tests \\(the check step and the full gate\\):',
          "- acme/web: the check step runs only testChanged \\(vitest run --changed \\{base\\}\\); your pull request's CI must run the full test \\(npm test\\)",
          '- acme/api: the check step runs the full test \\(dotnet test\\)',
        ].join('\n'),
      ),
    );
  });

  it('foedrum doctor lists no tests of a foedrum.jsonc that does not pass its schema: regression test (ADR 0242)', () => {
    const broken = config.replace('{base}', '');
    const report = formatDiagnosis(diagnose({ ...linux(), config: broken }));
    assert.match(report, /foedrum\.jsonc is not valid \(required\)/);
    assert.doesNotMatch(report, /^Tests /m);
  });

  it('foedrum doctor lists no tests without a foedrum.jsonc: regression test (ADR 0242)', () => {
    assert.doesNotMatch(formatDiagnosis(diagnose(linux())), /^Tests /m);
  });
});

// pasta isolates itself, where its resolver works; slirp4netns keeps the home folder and /run/user
// in reach.
describe("diagnose: the setup's network stack", () => {
  const pasta = ran('/usr/bin/pasta', 'pasta 2024_09_06.6b38f07\n');
  const lan = 'nameserver 192.168.1.1\n';
  const stub = 'nameserver 127.0.0.53\n';

  it('names pasta, isolated, when its resolver works, also beside slirp4netns', () => {
    const diagnosis = diagnose({ ...linux({ pasta }), resolvConf: lan });
    assert.equal(diagnosis.tools.at(-1)?.name, 'pasta');
    assert.equal(
      diagnosis.setupNetwork,
      'Setup network: pasta, isolated (a mount namespace of its own on an empty root)',
    );
  });

  // The line that passes pasta over: the stack, why, and the fix that keeps the setup isolated.
  const passedOver =
    "Setup network: slirp4netns, not isolated: a taken-over slirp4netns reaches the home folder and /run/user; pasta is here, but /etc/resolv.conf's first nameserver 127.0.0.53 is a loopback address";
  const fix = 'sudo ln -sf /run/systemd/resolve/resolv.conf /etc/resolv.conf';

  it('names slirp4netns, not isolated, and why pasta was passed over, with the link that keeps the setup isolated named after it', () => {
    const diagnosis = diagnose({ ...linux({ pasta }), resolvConf: stub });
    assert.equal(diagnosis.tools.at(-1)?.name, 'slirp4netns');
    const line = diagnosis.setupNetwork ?? '';
    assert.ok(line.startsWith(passedOver), line);
    assert.ok(line.indexOf(fix) > line.indexOf('pasta is here, but'), line);
  });

  it('names slirp4netns, not isolated, where pasta is not there', () => {
    assert.equal(
      diagnose({ ...linux(), resolvConf: lan }).setupNetwork,
      'Setup network: slirp4netns, not isolated: a taken-over slirp4netns reaches the home folder and /run/user',
    );
  });

  // Where neither file names a usable server: the fix that keeps the setup isolated comes first,
  // slirp4netns after it as the fallback that is not.
  const gapLine =
    /^Setup network: pasta, isolated, but \/etc\/resolv\.conf's first nameserver 127\.0\.0\.53 is a loopback address: a setup cannot look names up; /;

  it("names pasta with its resolver gap where slirp4netns is not there, and the link to systemd-resolved's file first, slirp4netns after it as the fallback that is not isolated", () => {
    const only = linux({ pasta, slirp4netns: undefined });
    const line = diagnose({ ...only, resolvConf: stub }).setupNetwork ?? '';
    assert.match(line, gapLine);
    const fixAt = line.indexOf(fix);
    const slirpAt = line.indexOf('slirp4netns');
    assert.notEqual(fixAt, -1);
    assert.notEqual(slirpAt, -1);
    assert.ok(fixAt < slirpAt, line);
    assert.match(line.slice(slirpAt), /not isolated/);
  });

  it("names the same advice when systemd-resolved's file names only loopback servers", () => {
    const only = linux({ pasta, slirp4netns: undefined });
    const facts = { ...only, resolvConf: stub, systemdResolvConf: 'nameserver 127.0.0.1\n' };
    const line = diagnose(facts).setupNetwork ?? '';
    assert.match(line, gapLine);
    assert.ok(line.includes(fix), line);
    assert.ok(line.indexOf(fix) < line.indexOf('slirp4netns'), line);
  });

  it("names pasta, isolated, with systemd-resolved's upstream server behind the stub, also beside slirp4netns", () => {
    const facts = {
      ...linux({ pasta }),
      resolvConf: stub,
      systemdResolvConf: lan,
      pastaDnsHost: true,
    };
    const diagnosis = diagnose(facts);
    assert.equal(diagnosis.tools.at(-1)?.name, 'pasta');
    assert.match(
      diagnosis.setupNetwork ?? '',
      /^Setup network: pasta, isolated \(.*; names looked up through systemd-resolved's upstream 192\.168\.1\.1\)$/,
    );
  });

  it('names pasta, isolated, with the upstream server where slirp4netns is not there, and no gap or advice', () => {
    const only = linux({ pasta, slirp4netns: undefined });
    const facts = { ...only, resolvConf: stub, systemdResolvConf: lan, pastaDnsHost: true };
    const line = diagnose(facts).setupNetwork ?? '';
    assert.match(
      line,
      /^Setup network: pasta, isolated \(.*; names looked up through systemd-resolved's upstream 192\.168\.1\.1\)$/,
    );
    assert.doesNotMatch(line, /cannot look names up|ln -sf|install slirp4netns/);
  });

  it("names the first upstream server off the loopback that systemd-resolved's file lists", () => {
    const text = 'nameserver 127.0.0.1\nnameserver 10.1.1.1\nnameserver 192.168.1.1\n';
    const facts = {
      ...linux({ pasta }),
      resolvConf: stub,
      systemdResolvConf: text,
      pastaDnsHost: true,
    };
    assert.match(diagnose(facts).setupNetwork ?? '', /upstream 10\.1\.1\.1\)$/);
  });

  it("names slirp4netns, not isolated, as before when systemd-resolved's file names only loopback servers (regression test)", () => {
    const facts = {
      ...linux({ pasta }),
      resolvConf: stub,
      systemdResolvConf: 'nameserver 127.0.0.1\n',
      pastaDnsHost: true,
    };
    const diagnosis = diagnose(facts);
    assert.equal(diagnosis.tools.at(-1)?.name, 'slirp4netns');
    assert.ok(diagnosis.setupNetwork?.startsWith(passedOver), diagnosis.setupNetwork);
  });

  it("names the link that keeps the setup isolated before the fallback when systemd-resolved's file names only loopback servers", () => {
    const facts = {
      ...linux({ pasta }),
      resolvConf: stub,
      systemdResolvConf: 'nameserver 127.0.0.1\n',
      pastaDnsHost: true,
    };
    const line = diagnose(facts).setupNetwork ?? '';
    assert.ok(line.indexOf(fix) > line.indexOf('pasta is here, but'), line);
  });

  // pasta takes the option only from its snapshot of 2024-10-30: a setup started with it on an
  // older pasta would stop, so the stack is chosen as where no upstream server is named.
  it("names slirp4netns, not isolated, with the link named, where pasta does not take --dns-host, though systemd-resolved's file names an upstream server", () => {
    const facts = {
      ...linux({ pasta }),
      resolvConf: stub,
      systemdResolvConf: lan,
      pastaDnsHost: false,
    };
    const diagnosis = diagnose(facts);
    assert.equal(diagnosis.tools.at(-1)?.name, 'slirp4netns');
    const line = diagnosis.setupNetwork ?? '';
    assert.ok(line.startsWith(passedOver), line);
    assert.ok(line.indexOf(fix) > line.indexOf('pasta is here, but'), line);
    assert.doesNotMatch(line, /names looked up through/);
  });

  it("names pasta with its resolver gap and the link first where pasta does not take --dns-host and slirp4netns is not there, though systemd-resolved's file names an upstream server", () => {
    const only = linux({ pasta, slirp4netns: undefined });
    const facts = { ...only, resolvConf: stub, systemdResolvConf: lan, pastaDnsHost: false };
    const line = diagnose(facts).setupNetwork ?? '';
    assert.match(line, gapLine);
    assert.ok(line.indexOf(fix) < line.indexOf('slirp4netns'), line);
    assert.doesNotMatch(line, /names looked up through/);
  });

  it("names slirp4netns, not isolated, where doctor did not ask pasta about --dns-host, though systemd-resolved's file names an upstream server", () => {
    const facts = { ...linux({ pasta }), resolvConf: stub, systemdResolvConf: lan };
    const diagnosis = diagnose(facts);
    assert.equal(diagnosis.tools.at(-1)?.name, 'slirp4netns');
    assert.ok(diagnosis.setupNetwork?.startsWith(passedOver), diagnosis.setupNetwork);
  });

  it("names a plain /etc/resolv.conf's pasta as before, whatever systemd-resolved's file says (regression test)", () => {
    const facts = {
      ...linux({ pasta }),
      resolvConf: lan,
      systemdResolvConf: 'nameserver 10.1.1.1\n',
    };
    assert.equal(
      diagnose(facts).setupNetwork,
      'Setup network: pasta, isolated (a mount namespace of its own on an empty root)',
    );
  });

  it("names slirp4netns as before when a file names a loopback server first and another after it, whatever systemd-resolved's file says (regression test)", () => {
    const mixed = 'nameserver 127.0.0.53\nnameserver 192.168.1.1\n';
    const facts = {
      ...linux({ pasta }),
      resolvConf: mixed,
      systemdResolvConf: 'nameserver 10.1.1.1\n',
    };
    assert.match(
      diagnose(facts).setupNetwork ?? '',
      /^Setup network: slirp4netns, not isolated: .*; pasta is here, but \/etc\/resolv\.conf's first nameserver 127\.0\.0\.53 is a loopback address/,
    );
  });

  // Linking systemd-resolved's file replaces such a file too, so the advice is the same.
  it('names the link that keeps the setup isolated where a file names a loopback server first and another after it', () => {
    const mixed = 'nameserver 127.0.0.53\nnameserver 192.168.1.1\n';
    const facts = {
      ...linux({ pasta }),
      resolvConf: mixed,
      systemdResolvConf: 'nameserver 10.1.1.1\n',
    };
    const line = diagnose(facts).setupNetwork ?? '';
    assert.ok(line.indexOf(fix) > line.indexOf('pasta is here, but'), line);
  });

  it("names no upstream server off Linux, where systemd-resolved's file is not read (regression test)", () => {
    const mac = {
      ...macos,
      tools: { ...macos.tools, pasta },
      resolvConf: stub,
      systemdResolvConf: lan,
    };
    assert.equal(diagnose(mac).setupNetwork, undefined);
  });

  it('says nothing of a setup network with neither stack', () => {
    const neither = linux({ slirp4netns: undefined });
    assert.equal(diagnose({ ...neither, resolvConf: lan }).setupNetwork, undefined);
  });

  it('says nothing of a setup network off Linux, where a setup has no stack', () => {
    const mac = { ...macos, tools: { ...macos.tools, pasta }, resolvConf: lan };
    assert.equal(diagnose(mac).setupNetwork, undefined);
  });

  it('prints the line before the isolation level', () => {
    const report = formatDiagnosis(diagnose({ ...linux({ pasta }), resolvConf: lan }));
    assert.match(
      report,
      /\n\nSetup network: pasta, isolated \(a mount namespace of its own on an empty root\)\nIsolation: /,
    );
  });
});

describe("formatDiagnosis: where brewers' model traffic goes (ADR 0063, ADR 0087)", () => {
  const light = { models: { light: 'claude-haiku-5-5' }, efforts: { small: 'low' } };
  /** An agent's block whose settings send its model traffic to `address`. */
  const sentTo = (address: string) => ({
    ...light,
    settings: { env: { ANTHROPIC_BASE_URL: address } },
  });
  /** The facts of a Brewery whose models.jsonc holds `agents`, and whose agent is `agent`. */
  const factsOf = (agents: Parameters<typeof agentsFile>[0], agent?: string) => ({
    ...linux(),
    config: config(agent === undefined ? {} : { agent }),
    models: agentsFile(agents),
    brewery: serveInputs().files.brewery,
  });
  const report = (address: string) =>
    formatDiagnosis(diagnose(factsOf({ claude_sub: sentTo(address) })));
  const trafficOf = (text: string): string =>
    text.split('\n').find((line) => line.startsWith('Model traffic: ')) ?? '';
  const goesTo = (text: string, origin: string) => {
    const line = trafficOf(text);
    assert.ok(line.startsWith(`Model traffic: ${origin} `), line);
  };
  const unreadable = (text: string) => assert.match(trafficOf(text), /\bnot\b.*\bhttp\b/);

  it('names the address brewers send their model traffic to, under the tools', () => {
    const shown = report('https://gateway.example.com/v1');
    goesTo(shown, 'https://gateway.example.com');
    assert.match(trafficOf(shown), /\bclaude_sub\b/);
    assert.match(shown, /\nModel traffic: [^\n]*\n(?:Agent: [^\n]*\n)?Isolation: /);
  });

  it('leaves the user name and password out of the address', () => {
    const shown = report('https://gw-user:gw-pass@gateway.example.com/v1');
    goesTo(shown, 'https://gateway.example.com');
    assert.doesNotMatch(shown, /gw-user|gw-pass/);
  });

  it('leaves the query and the fragment out of the address', () => {
    const shown = report('https://gateway.example.com/v1?key=gw-key#gw-frag');
    goesTo(shown, 'https://gateway.example.com');
    assert.doesNotMatch(shown, /gw-key|gw-frag/);
  });

  it('leaves the path out of the address, where a gateway may keep a key', () => {
    const shown = report('https://gateway.example.com/k/gw-path-key/v1');
    goesTo(shown, 'https://gateway.example.com');
    assert.doesNotMatch(shown, /gw-path-key/);
  });

  it('says the variable is set without quoting an address that does not parse', () => {
    const shown = report('gw-pass at the gateway');
    unreadable(shown);
    assert.doesNotMatch(shown, /gw-pass/);
  });

  it('says the variable is set without quoting an address of another scheme', () => {
    const shown = report('socks5://gw-user:gw-pass@proxy.example.com:1080');
    unreadable(shown);
    assert.doesNotMatch(shown, /gw-user|gw-pass|proxy\.example/);
  });

  it('is no problem and leaves doctor ok, with the line shown', () => {
    // Only an origin: an address with a path may hold a key, which is an optional problem.
    const address = 'https://gateway.example.com';
    const diagnosis = diagnose(factsOf({ claude_sub: sentTo(address) }));
    goesTo(formatDiagnosis(diagnosis), 'https://gateway.example.com');
    assert.equal(diagnosis.ok, true);
    assert.deepStrictEqual(diagnosis.problems, diagnose(factsOf({ claude_sub: light })).problems);
  });

  it("names the agent in use and its address, not another agent's", () => {
    const agents = {
      claude_sub: sentTo('https://sub.example.com'),
      claude_api: sentTo('https://api.example.com'),
    };
    const shown = formatDiagnosis(diagnose(factsOf(agents, 'claude_api')));
    goesTo(shown, 'https://api.example.com');
    assert.match(trafficOf(shown), /\bclaude_api\b/);
    assert.doesNotMatch(shown, /sub\.example/);
  });

  it("reads the address from the merged agent's settings, those of Foedrum's default among them", () => {
    const defaults = agentsFile({ claude_api: sentTo('https://default.example.com') });
    const facts = factsOf({ claude_api: { models: { light: 'claude-sonnet-5-5' } } }, 'claude_api');
    const brewery = {
      ...facts.brewery,
      defaults: { brewers: [], models: { path: 'defaults/models.jsonc', text: defaults } },
    };
    goesTo(formatDiagnosis(diagnose({ ...facts, brewery })), 'https://default.example.com');
  });

  it("gives no line for another agent's address: regression test", () => {
    const agents = { claude_sub: light, claude_api: sentTo('https://api.example.com') };
    const shown = formatDiagnosis(diagnose(factsOf(agents)));
    assert.match(shown, /^Agent: claude_sub\b/m);
    assert.doesNotMatch(shown, /Model traffic|api\.example/);
  });
});

describe('formatDiagnosis: the agent in use (ADR 1597)', () => {
  const light = { models: { light: 'claude-haiku-5-5' }, efforts: { small: 'low' } };
  const agents = agentsFile({ claude_sub: light, claude_api: light });
  const report = (agent?: string) =>
    formatDiagnosis(
      diagnose({
        ...linux(),
        config: config(agent === undefined ? {} : { agent }),
        models: agents,
        brewery: serveInputs().files.brewery,
      }),
    );
  const lineOf = (text: string): string | undefined =>
    text.split('\n').find((line) => line.startsWith('Agent:'));

  it('names the agent foedrum.jsonc names', () => {
    assert.match(lineOf(report('claude_api')) ?? '', /^Agent: claude_api\b/);
  });

  it('names claude_sub when foedrum.jsonc names no agent', () => {
    assert.match(lineOf(report()) ?? '', /^Agent: claude_sub\b/);
  });

  it('names no agent where there is no foedrum.jsonc to read it from: regression test', () => {
    assert.equal(lineOf(formatDiagnosis(diagnose(linux()))), undefined);
  });

  it('is no problem: the report still has everything it needs', () => {
    assert.match(report('claude_api'), /Foedrum has everything it needs\./);
  });
});

describe("formatDiagnosis: each brewer step's agent", () => {
  const agents = agentsFile({
    claude_sub: {
      models: { light: 'sub-light', standard: 'sub-standard' },
      efforts: { small: 'low', moderate: 'medium' },
    },
    claude_api: {
      models: { light: 'api-light', standard: 'api-standard' },
      efforts: { small: 'low', moderate: 'medium' },
    },
  });
  const light = { model: 'light', effort: 'small' } as const;
  const recipeOf = (name: string, ...steps: readonly unknown[]) =>
    recipeFile(name, [...steps, { action: 'openPullRequest' }], { testFirst: false });
  /** The report's lines where the Brewery's agent is `agent`, and `stout`'s first step `named`. */
  const report = (agent: string, named: string): string[] =>
    formatDiagnosis(
      diagnose({
        ...linux(),
        config: config({ agent }),
        models: agents,
        brewery: {
          ...serveInputs().files.brewery,
          recipes: [
            recipeOf(
              'stout',
              brewerStep('first', 'cellarman', { ...light, agent: named }),
              brewerStep('second', 'cellarman', { model: 'standard', effort: 'moderate' }),
            ),
            recipeOf('porter', brewerStep('first', 'cellarman', { ...light, agent: 'claude_api' })),
          ],
        },
      }),
    ).split('\n');
  /** The one line about the step `step` of `recipe`. */
  const stepLine = (lines: readonly string[], recipe: string, step: string): string => {
    const found = lines.filter(
      (line) => new RegExp(`\\b${recipe}\\b`).test(line) && new RegExp(`\\b${step}\\b`).test(line),
    );
    assert.equal(found.length, 1, `one line for ${recipe} ${step}:\n${lines.join('\n')}`);
    return found[0] ?? '';
  };
  const says = (line: string, agent: string, model: string, source: 'default' | 'recipe') => {
    assert.match(line, new RegExp(`\\b${agent}\\b`));
    assert.match(line, new RegExp(`\\b${model}\\b`));
    // After the model: the word "recipe" also introduces the recipe's name.
    assert.match(line, new RegExp(`\\b${model}\\b.*\\b${source}\\b`));
    if (source === 'recipe') assert.doesNotMatch(line, /\bdefault\b/);
  };

  it('lists a step that names no agent with the default agent, its model and that the default said so', () => {
    const lines = report('claude_api', 'claude_sub');

    says(stepLine(lines, 'stout', 'second'), 'claude_api', 'api-standard', 'default');
  });

  it('lists a step that names an agent with it and that the recipe said so, also when it is the default', () => {
    const lines = report('claude_api', 'claude_sub');

    says(stepLine(lines, 'stout', 'first'), 'claude_sub', 'sub-light', 'recipe');
    says(stepLine(lines, 'porter', 'first'), 'claude_api', 'api-light', 'recipe');
  });

  it('does not say every brewer step runs on the default agent when a step names another', () => {
    const line = report('claude_sub', 'claude_api').find((each) => each.startsWith('Agent:'));

    assert.match(line ?? '', /^Agent: claude_sub\b/);
    assert.doesNotMatch(line ?? '', /every brewer step runs on it/);
  });

  it('says every brewer step runs on the default agent when the steps that name one name it', () => {
    const line = report('claude_api', 'claude_api').find((each) => each.startsWith('Agent:'));

    assert.equal(
      line,
      'Agent: claude_api (every brewer step runs on it; its tasted list is the one below)',
    );
  });
});

// The Agent line ends with the agent of the last run the event log holds: its session's agent, never
// the run's login, and judges no fit. Foedrum handles no billing.
describe('formatDiagnosis: the agent of the last run (ADR 1671d, ADR 1597)', () => {
  const light = { models: { light: 'claude-haiku-5-5' }, efforts: { small: 'low' } };
  const agents = agentsFile({
    claude_sub: light,
    claude_api: { ...light, settings: { apiKeyHelper: 'node key-helper.mjs' } },
  });
  const at = new Date('2026-11-30T12:00:00.000Z');
  const ran = (agent: string) => modelUsed({ model: 'claude-haiku-5-5', agent });
  const diagnosis = (agent: string, ...runs: string[]) =>
    diagnose({
      ...linux(),
      config: config({ agent }),
      models: agents,
      brewery: serveInputs().files.brewery,
      ...(runs.length === 0 ? {} : { tasting: { used: runs.map(ran), at } }),
    });
  const lineOf = (agent: string, ...runs: string[]): string =>
    formatDiagnosis(diagnosis(agent, ...runs))
      .split('\n')
      .find((line) => line.startsWith('Agent:')) ?? '';

  const bare = (agent: string) =>
    `Agent: ${agent} (every brewer step runs on it; its tasted list is the one below)`;

  it('ends with the last run’s agent, claude_api', () => {
    assert.equal(lineOf('claude_api', 'claude_api'), `${bare('claude_api')}; last run: claude_api`);
  });

  it('ends with the last run’s agent, claude_sub', () => {
    assert.equal(lineOf('claude_sub', 'claude_sub'), `${bare('claude_sub')}; last run: claude_sub`);
  });

  it('names the last run’s agent when it is not the agent foedrum.jsonc names now', () => {
    assert.equal(lineOf('claude_api', 'claude_sub'), `${bare('claude_api')}; last run: claude_sub`);
  });

  it('names the agent of the last run the event log holds, not of an earlier one', () => {
    assert.equal(
      lineOf('claude_api', 'claude_sub', 'claude_api'),
      `${bare('claude_api')}; last run: claude_api`,
    );
    assert.equal(
      lineOf('claude_api', 'claude_api', 'claude_sub'),
      `${bare('claude_api')}; last run: claude_sub`,
    );
  });

  // Foedrum stores no key and checks nothing about billing: a mismatch is for the engineer to read.
  it('is no problem when the last run’s agent is not the one foedrum.jsonc names: regression test', () => {
    const fits = diagnosis('claude_api', 'claude_api');
    const misfits = diagnosis('claude_api', 'claude_sub');
    assert.equal(misfits.ok, true);
    assert.deepStrictEqual(misfits.problems, fits.problems);
  });

  const before =
    'Agent: claude_api (every brewer step runs on it; its tasted list is the one below)';

  it('keeps the Agent line as it was when doctor read no event log: regression test', () => {
    assert.equal(lineOf('claude_api'), before);
  });

  it('keeps the Agent line as it was when the event log holds no run: regression test', () => {
    const empty = formatDiagnosis(
      diagnose({
        ...linux(),
        config: config({ agent: 'claude_api' }),
        models: agents,
        brewery: serveInputs().files.brewery,
        tasting: { used: [], at },
      }),
    );
    assert.equal(
      empty.split('\n').find((line) => line.startsWith('Agent:')),
      before,
    );
  });
});

describe('diagnose: what could be tasted next (ADR 0419)', () => {
  const at = new Date('2026-11-30T12:00:00.000Z');
  // A Brewery has no docs/ of Foedrum's, so the page is named by its address.
  const EVALUATION_PAGE =
    'https://github.com/EdwinBekaert/foedrum/blob/main/docs/design/evaluation.md';
  const brewers = ['cellarman', 'gauger', 'maltster'].map((name) => ({
    path: `brewers/${name}.md`,
    text: brewerText(name),
  }));
  const nip = {
    path: 'recipes/nip.jsonc',
    text: recipeText('nip', [
      brewerStep(undefined, 'maltster'),
      brewerStep(undefined, 'gauger', { model: 'strong', effort: 'larger' }),
      brewerStep(undefined, 'cellarman'),
    ]),
  };
  const brewery: BreweryFiles = { recipes: [nip], brewers };
  const used = (stepId: string, model: string): ModelUsed => modelUsed({ stepId, model });
  const tasted = (brewer: string, model: string, level = 'standard', effort = 'moderate') => ({
    brewer,
    recipe: 'nip',
    level,
    effort,
    model,
    passed: 9,
    runs: 10,
    baseline: { passed: 8, runs: 10, model: 'claude-opus-5-5' },
    tokensPerOrder: 412000,
    tokensPerOrderSplit: { output: 12000, cacheRead: 380000, cacheWrite: 19000, input: 1000 },
    date: '2026-11-20',
  });
  const models = (...entries: unknown[]) => agentsFile({ claude_sub: { tasted: entries } });
  const lineOf = (facts: Partial<DoctorFacts>): string | undefined =>
    formatDiagnosis(diagnose({ ...linux(), brewery, ...facts }))
      .split('\n')
      .find((line) => line.startsWith('Tasting:'));

  it('names the one model in use no tasted entry covers, and its brewer', () => {
    const tasting = { used: [used('cellarman', 'claude-opus-5-6')], at };
    assert.equal(
      lineOf({ tasting }),
      `Tasting: 1 model in use was never tasted (claude-opus-5-6 for cellarman); ${EVALUATION_PAGE} says how a Flight tastes it.`,
    );
  });

  it('names the evaluation page by its GitHub address, and by no path of Foedrum’s own checkout (#1753)', () => {
    const tasting = { used: [used('cellarman', 'claude-opus-5-6')], at };
    const line = lineOf({ tasting }) ?? '';
    assert.ok(line.includes(`; ${EVALUATION_PAGE} says how a Flight tastes it.`), line);
    assert.doesNotMatch(line, /(?<!\/blob\/main\/)docs\/design\/evaluation\.md/);
  });

  it('names every untasted model with its brewers, and the steps a cheaper level may do for', () => {
    const tasting = {
      used: [
        used('maltster', 'claude-sonnet-5-6'),
        used('gauger', 'claude-opus-5-6'),
        used('cellarman', 'claude-opus-5-6'),
        used('gauger', 'claude-opus-5-7'),
      ],
      at,
    };
    assert.equal(
      lineOf({ tasting, models: models(tasted('gauger', 'claude-opus-5-7', 'strong', 'larger')) }),
      `Tasting: 2 models in use were never tasted (claude-opus-5-6 for cellarman and gauger, claude-sonnet-5-6 for maltster) and 1 step may do on a cheaper level (gauger in nip on standard); ${EVALUATION_PAGE} says how a Flight tastes them.`,
    );
  });

  it('reads the tasted list of the agent foedrum.jsonc names, never another agent’s (ADR 1597)', () => {
    const tasting = { used: [used('gauger', 'claude-opus-5-7')], at };
    const entry = tasted('gauger', 'claude-opus-5-7', 'strong', 'larger');
    const light = { models: { light: 'claude-haiku-5-5' }, efforts: { small: 'low' } };
    const both = agentsFile({
      claude_sub: { ...light, tasted: [entry] },
      claude_api: { ...light, tasted: [] },
    });
    const on = (agent: string) =>
      lineOf({ tasting, models: both, config: config({ agent }), brewery });
    assert.equal(
      on('claude_sub'),
      `Tasting: 1 step may do on a cheaper level (gauger in nip on standard); ${EVALUATION_PAGE} says how a Flight tastes it.`,
    );
    assert.equal(
      on('claude_api'),
      `Tasting: 1 model in use was never tasted (claude-opus-5-7 for gauger); ${EVALUATION_PAGE} says how a Flight tastes it.`,
    );
  });

  it('names a step a cheaper level may do for when every model in use was tasted', () => {
    const tasting = { used: [used('gauger', 'claude-opus-5-7')], at };
    assert.equal(
      lineOf({ tasting, models: models(tasted('gauger', 'claude-opus-5-7', 'strong', 'larger')) }),
      `Tasting: 1 step may do on a cheaper level (gauger in nip on standard); ${EVALUATION_PAGE} says how a Flight tastes it.`,
    );
  });

  it('says so when every model in use was tasted, reading the Brewery’s own tasted list', () => {
    const tasting = { used: [used('cellarman', 'claude-sonnet-5-6')], at };
    assert.equal(
      lineOf({ tasting }),
      `Tasting: 1 model in use was never tasted (claude-sonnet-5-6 for cellarman); ${EVALUATION_PAGE} says how a Flight tastes it.`,
    );
    assert.equal(
      // Tasted at another effort than its step's: it covers the model and offers no cheaper level.
      lineOf({
        tasting,
        models: models(tasted('cellarman', 'claude-sonnet-5-6', 'standard', 'full')),
      }),
      'Tasting: every model in use in the last 30 days was tasted, and no step has a cheaper level to taste.',
    );
  });

  it('says there is nothing to read when no brewer attempt of the last 30 days reported a model', () => {
    assert.equal(
      lineOf({ tasting: { used: [], at } }),
      'Tasting: no brewer attempt in the last 30 days to read.',
    );
  });

  it('keeps a model id that holds a line break on its line', () => {
    const tasting = { used: [used('cellarman', 'claude\nFoedrum has everything it needs.')], at };
    assert.equal(
      lineOf({ tasting }),
      String.raw`Tasting: 1 model in use was never tasted (claude\u000aFoedrum has everything it needs. for cellarman); ${EVALUATION_PAGE} says how a Flight tastes it.`,
    );
  });

  it('names the models.jsonc problem in place of suggestions when the file does not load', () => {
    const tasting = { used: [used('cellarman', 'claude-opus-5-6')], at };
    const line = lineOf({
      tasting,
      models: '{ "claude_sub": { "kind": "claude", "tasted": [{}] } }',
    });
    assert.match(line ?? '', /^Tasting: models\.jsonc: /);
  });

  it('says models.jsonc cannot be read in place of suggestions', () => {
    const tasting = { used: [used('cellarman', 'claude-opus-5-6')], at };
    assert.equal(
      lineOf({ tasting, modelsUnreadable: 'EACCES: permission denied, open' }),
      'Tasting: models.jsonc cannot be read (EACCES: permission denied, open).',
    );
  });

  it('keeps a models.jsonc read error that holds a line break and a control character on its line', () => {
    const tasting = { used: [used('cellarman', 'claude-opus-5-6')], at };
    const why = `EACCES\nFoedrum has everything it needs.${String.fromCodePoint(0x1b)}[2J`;
    assert.equal(
      lineOf({ tasting, modelsUnreadable: why }),
      String.raw`Tasting: models.jsonc cannot be read (EACCES\u000aFoedrum has everything it needs.\u001b[2J).`,
    );
  });

  it('says the event log cannot be read in place of suggestions', () => {
    const tasting = { used: [], at, unreadable: 'file is not a database' };
    assert.equal(
      lineOf({ tasting }),
      'Tasting: the event log cannot be read (file is not a database).',
    );
  });

  it('says an event log in an older format is upgraded by the next brew or serve, and is no problem (#1163)', () => {
    const tasting = { used: [], at, olderSchema: 4 };
    assert.equal(
      lineOf({ tasting }),
      'Tasting: the event log is in an older format (schema version 4); the next `foedrum brew` or `foedrum serve` upgrades it.',
    );
    const diagnosis = diagnose({ ...linux(), brewery, tasting });
    assert.equal(diagnosis.ok, true);
    assert.deepEqual(diagnosis.problems, diagnose({ ...linux(), brewery }).problems);
    assert.match(formatDiagnosis(diagnosis), /Foedrum has everything it needs\./);
  });

  it('keeps an event log whose read failed with the same words as unreadable, whatever its message says: regression test (#1163)', () => {
    const unreadable = 'The event store has schema version 4; this Foedrum reads version 5 only';
    assert.equal(
      lineOf({ tasting: { used: [], at, unreadable } }),
      `Tasting: the event log cannot be read (${unreadable}).`,
    );
  });

  it('says there is nothing to read when every attempt is older than 30 days', () => {
    const old = { ...used('cellarman', 'claude-opus-5-6'), deadlineAt: new Date('2026-10-01') };
    assert.equal(
      lineOf({ tasting: { used: [old], at } }),
      'Tasting: no brewer attempt in the last 30 days to read.',
    );
  });

  it('reads Foedrum’s default tasted list under the Brewery’s', () => {
    const tasting = { used: [used('cellarman', 'claude-sonnet-5-6')], at };
    const defaults = {
      models: {
        path: 'defaults/models.jsonc',
        text: models(tasted('cellarman', 'claude-sonnet-5-6', 'standard', 'full')),
      },
    };
    assert.equal(
      lineOf({ tasting, brewery: { ...brewery, defaults } }),
      'Tasting: every model in use in the last 30 days was tasted, and no step has a cheaper level to taste.',
    );
  });

  it('prints no tasting line when the recipes do not load', () => {
    const tasting = { used: [used('cellarman', 'claude-opus-5-6')], at };
    const broken = { recipes: [{ path: 'recipes/nip.jsonc', text: '{}' }], brewers };
    const diagnosis = diagnose({ ...linux(), brewery: broken, tasting });
    assert.ok(diagnosis.problems.some(({ what }) => what === INVALID_RECIPES));
    assert.equal(diagnosis.tasting, undefined);
  });

  it('says there is nothing to read when no recent attempt ran a step today’s recipes have', () => {
    const tasting = { used: [used('gone', 'claude-opus-5-6')], at };
    assert.equal(lineOf({ tasting }), 'Tasting: no brewer attempt in the last 30 days to read.');
  });
});

describe('formatDiagnosis: the last serve loop that took long (#1566)', () => {
  const slowLoop = {
    at: new Date('2026-12-06T15:26:40.000Z'),
    ms: 61_000,
    slowest: [
      { part: 'tick' as const, ms: 61_000 },
      { part: 'drive' as const, batchId: '12-1', ms: 60_000 },
    ],
  };
  const lineOf = (facts: Partial<DoctorFacts>): string | undefined =>
    formatDiagnosis(diagnose({ ...linux(), ...facts }))
      .split('\n')
      .find((line) => line.startsWith('Serve:'));

  it('says when it ended, how long it took and its slowest parts with their batch, and is no problem', () => {
    assert.equal(
      lineOf({ slowLoop }),
      'Serve: the last slow loop of serve ended 2026-12-06 15:26 UTC and took 61 s; slowest: tick 61 s, drive 12-1 60 s',
    );
    const diagnosis = diagnose({ ...linux(), slowLoop });
    assert.equal(diagnosis.ok, true);
    assert.match(formatDiagnosis(diagnosis), /Foedrum has everything it needs\./);
  });

  it('prints no serve line where no loop was recorded: regression test', () => {
    assert.equal(lineOf({}), undefined);
    assert.match(formatDiagnosis(diagnose({ ...linux() })), /Foedrum has everything it needs\./);
  });
});
