// The level claude's sandbox holds a brewer to on this machine, and what doctor advises there. The
// rules are docs/design/platform/isolation.md's.

import type { AgentIsolation, IsolationMachine } from '../agent.ts';

const SANDBOX_TOOLS = 'bubblewrap and socat';
const WSL2_ADVICE =
  'For untrusted repositories, run Foedrum inside WSL2, where shell commands are sandboxed.';
/**
 * What each level keeps from gh's login. What Claude Code's sandbox hides is its docs' to say, so
 * the advice points to them and names no place. Check steps run in an OS sandbox of Foedrum's own
 * with no network, outside one only on native Windows.
 */
const SANDBOX_DOCS =
  "Claude Code's sandbox limits what a brewer's commands read: see its sandboxing docs, https://code.claude.com/docs/en/sandboxing.";
const WRITTEN_DOWN =
  'A login a brewer did read is stopped at the push and left out of the pull request and the status comment when it looks like one.';
/** Where check steps run: bwrap or sandbox-exec, and outside one on native Windows. */
const CHECKS_SANDBOXED =
  "Check steps run in an OS sandbox of their own, with no network and the home folder hidden, so they can't read gh's login.";
const CHECKS_IN_BUBBLEWRAP =
  "Check steps run only in bubblewrap's sandbox, with no network and the home folder hidden; where it cannot start, they do not run.";
const CHECKS_ON_WINDOWS =
  "On native Windows, check steps run outside any sandbox, so they can still read gh's login.";
const permissionsOnlyAdvice = (sandbox: string | undefined, windows = false) =>
  [
    `${windows ? 'A brewer or a check step runs' : 'A brewer runs'} as you here, so it can still read gh's login from the OS keyring or its hosts file.`,
    ...(sandbox === undefined ? [] : [`${sandbox}, ${SANDBOX_DOCS}`]),
    WRITTEN_DOWN,
    windows ? CHECKS_ON_WINDOWS : CHECKS_IN_BUBBLEWRAP,
  ].join(' ');
const SANDBOXED_ADVICE = `${SANDBOX_DOCS} ${WRITTEN_DOWN} ${CHECKS_SANDBOXED}`;
const wsl2Sandbox = (windows: boolean) =>
  permissionsOnlyAdvice('In WSL2, on the sandboxed level', windows);

/** The effective isolation level and what to do about it. */
export const claudeIsolation = ({
  platform,
  kernelRelease,
  tools,
}: IsolationMachine): AgentIsolation => {
  const level = (
    isolation: AgentIsolation['isolation'],
    advice: string[] = [],
    problems: AgentIsolation['problems'] = [],
  ): AgentIsolation => ({
    isolation,
    advice,
    problems,
  });
  switch (platform) {
    case 'darwin':
      return level({ level: 'sandboxed', why: 'macOS Seatbelt' }, [SANDBOXED_ADVICE]);
    case 'win32':
      return level(
        { level: 'permissions only', why: 'native Windows has no sandbox for shell commands' },
        [WSL2_ADVICE, wsl2Sandbox(true)],
      );
    case 'linux': {
      // WSL 1 runs Linux programs on the Windows kernel, which has no bubblewrap; WSL 2 has. WSL 1
      // reports a release such as 4.4.0-19041-Microsoft; WSL 2 kernels say microsoft-standard,
      // and later also WSL2.
      const wsl = /microsoft/i.test(kernelRelease);
      if (wsl && !/microsoft-standard|wsl2/i.test(kernelRelease)) {
        return level({ level: 'permissions only', why: 'WSL 1 has no sandbox' }, [
          WSL2_ADVICE,
          wsl2Sandbox(false),
        ]);
      }
      const missing: AgentIsolation['problems'][number][] = [];
      if (tools.bwrap === undefined) {
        missing.push({
          required: false,
          what: 'bubblewrap (bwrap) not found',
          fix: 'install bubblewrap for the sandboxed level',
        });
      }
      if (tools.socat === undefined) {
        missing.push({
          required: false,
          what: 'socat not found',
          fix: 'install socat for the sandboxed level',
        });
      }
      if (missing.length > 0) {
        return level(
          { level: 'permissions only', why: `the sandbox needs ${SANDBOX_TOOLS}` },
          [permissionsOnlyAdvice(`On the sandboxed level (${SANDBOX_TOOLS})`)],
          missing,
        );
      }
      return level({ level: 'sandboxed', why: wsl ? `WSL2, ${SANDBOX_TOOLS}` : SANDBOX_TOOLS }, [
        SANDBOXED_ADVICE,
      ]);
    }
    default:
      return level({ level: 'permissions only', why: `no sandbox on ${platform}` }, [
        permissionsOnlyAdvice(undefined),
      ]);
  }
};
