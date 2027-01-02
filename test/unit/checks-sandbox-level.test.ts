// A claimed pull request's check step takes the machine's sandboxed level, not the level of the
// agent in use: what doctor reads of the machine and what serve's setup carries of it.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { diagnose } from '../../src/cli/doctor.ts';
import { type ServeInputs, serveSetup } from '../../src/cli/serve-config.ts';
import { linux, macos, windows } from '../helpers/doctor-facts.ts';
import { serveInputs } from '../helpers/serve-brewery.ts';

describe("the machine's sandboxed level", () => {
  it('is macOS, or Linux outside WSL 1 with bubblewrap and socat', () => {
    const wsl = (kernelRelease: string) => ({ ...linux(), kernelRelease });
    const machines = {
      macos,
      linux: linux(),
      wsl2: wsl('5.15.153.1-microsoft-standard-WSL2'),
      // A WSL 2 kernel that says WSL2 alone.
      wsl2Suffix: wsl('5.15.153.1-microsoft-WSL2'),
      wsl1: wsl('4.4.0-19041-Microsoft'),
      noBubblewrap: linux({ bwrap: undefined }),
      noSocat: linux({ socat: undefined }),
      windows,
      // Another platform, with both tools.
      freebsd: { ...linux(), platform: 'freebsd' as const },
    };
    assert.deepEqual(
      Object.entries(machines)
        .filter(([, facts]) => diagnose(facts).sandboxedMachine)
        .map(([name]) => name),
      ['macos', 'linux', 'wsl2', 'wsl2Suffix'],
    );
  });
});

describe("the check steps' level in serve's setup", () => {
  const levels = (diagnosis: ServeInputs['diagnosis']) => {
    const result = serveSetup(serveInputs({ diagnosis }));
    if (result.kind !== 'ready') assert.fail(result.problems.join('\n'));
    const { sandbox, checksSandbox } = result.setup;
    return { sandbox, checksSandbox };
  };
  const own = { level: 'sandboxed', why: 'its own sandbox' } as const;

  it("is the machine's where the agent's own sandbox reaches higher", () => {
    const short = diagnose(linux({ socat: undefined }));
    assert.deepEqual(levels({ ...short, isolation: own }), {
      sandbox: true,
      checksSandbox: false,
    });
  });

  it("is not named apart where it is the brewers' level", () => {
    assert.deepEqual(levels(diagnose(linux())), { sandbox: true, checksSandbox: undefined });
  });

  it("is the brewers' level for a diagnosis that says nothing of the machine", () => {
    const { tools, problems } = diagnose(linux());
    assert.deepEqual(levels({ tools, problems, isolation: own }), {
      sandbox: true,
      checksSandbox: undefined,
    });
  });
});
