// A finding's file, which a model wrote, is compared with the paths git names in one form: forward
// slashes, no leading `./`, and one case where the file system takes two cases
// for one file. Pure, and through the runner for the file system of the platform.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  gaugerFindings,
  type KeptTests,
  markGaugerFindings,
} from '../../src/checks/kept-findings.ts';
import type { AttemptEnd, AttemptStart } from '../../src/engine/brewer-runner.ts';
import { defaultLimits } from '../helpers/brewing.ts';

const found = (file: string, line = 1) => ({ file, line });
const kept: KeptTests = {
  files: new Set(['test/old.test.ts']),
  lines: new Map([['test/add.test.ts', new Set([2])]]),
};

describe('gaugerFindings of a path written another way (ADR 0528)', () => {
  it('finds a test file written with backslashes', () => {
    assert.deepEqual(gaugerFindings([found('test\\old.test.ts')], kept), [0]);
  });

  it('finds a test file written with a leading ./, once or twice', () => {
    assert.deepEqual(
      gaugerFindings([found('./test/old.test.ts'), found('././test/old.test.ts')], kept),
      [0, 1],
    );
  });

  it('finds a test file written with a leading .\\', () => {
    assert.deepEqual(gaugerFindings([found('.\\test\\old.test.ts')], kept), [0]);
  });

  it('finds a kept line of a file written another way, and not another line of it', () => {
    assert.deepEqual(
      gaugerFindings([found('.\\test\\add.test.ts', 2), found('./test/add.test.ts', 3)], kept),
      [0],
    );
  });

  it('keeps cases apart where the file system does', () => {
    assert.deepEqual(gaugerFindings([found('Test/Old.test.ts')], kept), []);
    assert.deepEqual(gaugerFindings([found('Test/Add.test.ts', 2)], kept), []);
  });

  it('takes two cases for one file where the file system does', () => {
    assert.deepEqual(gaugerFindings([found('Test/Old.test.ts')], kept, true), [0]);
    assert.deepEqual(gaugerFindings([found('Test/Add.test.ts', 2)], kept, true), [0]);
    const upper: KeptTests = { files: new Set(['Test/Old.test.ts']), lines: new Map() };
    assert.deepEqual(gaugerFindings([found('test/old.test.ts')], upper, true), [0]);
  });

  it('takes a path that only starts like a kept one, a folder beside it, for another file', () => {
    assert.deepEqual(
      gaugerFindings([found('x/test/old.test.ts'), found('test/old.test.tsx')], kept),
      [],
    );
  });
});

describe('markGaugerFindings on the file system of its platform (ADR 0528)', () => {
  const ref = { batchId: 'b-7', stepId: 'taste', attempt: 3 };
  const start: AttemptStart = { ref, limits: defaultLimits };
  const blocked: AttemptEnd = {
    ending: {
      kind: 'blocked',
      blockerKind: 'findings',
      summary: 'Changes asked for',
      findings: [
        {
          ...found('Test/Old.test.ts'),
          severity: 'major',
          why: 'cannot fail',
          introduced: true,
          confidence: 0.9,
        },
      ],
    },
  };
  const markedOn = async (platform: NodeJS.Platform) => {
    const runner = markGaugerFindings({
      runner: {
        start: () => ({ ended: Promise.resolve(blocked), stop: () => {} }),
        progress: () => undefined,
      },
      keptOf: async () => kept,
      platform,
    });
    return (await runner.start(start).ended).ending;
  };

  it('takes two cases for one file on Windows and macOS', async () => {
    for (const platform of ['win32', 'darwin'] as const) {
      assert.deepEqual(await markedOn(platform), { ...blocked.ending, ofGauger: [0] }, platform);
    }
  });

  it('keeps cases apart on Linux', async () => {
    assert.deepEqual(await markedOn('linux'), { ...blocked.ending, ofGauger: [] });
  });
});
