// The testsUnchanged guard on git's own answers (#1306, ADR 0501), recorded once from real
// repositories in test/fixtures/git/tests-guard/ (ADR 0556): the first-parent listing, the merge
// base and the diffs come from git, whose diff aligns lines in order, never from a fake that counts
// them. A merge of the base that rewrote a line of the Gauger's, a merge the brewer made itself, and
// a copy of a line the Gauger and main both took out.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { guardOnRecording } from '../helpers/recorded-guard-git.ts';

const TESTS = 'api.test.mjs';
const STATUS = 'assert.equal(res.status, 200);';
const OK = 'assert.ok(res.body.ok);';
const refused = (line: string) => ({
  kind: 'failed',
  retryable: true,
  reason: `the guard testsUnchanged: the attempt changed or removed a line of the tests of step gauge, ${TESTS}: ${line}`,
});

describe('guardTests on recorded git after a merge of the base that rewrote a line of the Gauger (#1306, ADR 0501)', () => {
  it('passes an attempt that starts after green merged main, which rewrote a line, and changes no test', async () => {
    const { ending, outsideClone } = await guardOnRecording('base-merge-keep', 'merged');
    assert.equal(ending.kind, 'succeeded');
    assert.deepEqual(outsideClone, []);
  });

  it('refuses an attempt that drops its own copy of a line main rewrote, after green merged main', async () => {
    const { ending } = await guardOnRecording('base-merge-drop', 'merged');
    assert.deepEqual(ending, refused(STATUS));
  });
});

describe('guardTests on recorded git after a merge the brewer made itself (#1306, ADR 0501)', () => {
  it("refuses a Gauger line the brewer dropped on a branch of its own that it merged into the attempt's line", async () => {
    const { ending } = await guardOnRecording('own-merge-from-gauged', 'gauged');
    assert.deepEqual(ending, refused(STATUS));
  });

  it("refuses a Gauger line the brewer dropped on a branch it made from an earlier commit of the Gauger's", async () => {
    // The red commit holds the line; the map commit after it is the Gauger's tip.
    const { ending } = await guardOnRecording('own-merge-from-red', 'gauged');
    assert.deepEqual(ending, refused(STATUS));
  });
});

describe('guardTests on recorded git after a merge of main that took out a copy the Gauger moved (#1306, ADR 0501)', () => {
  it('passes an attempt that keeps the Gauger copy of the line', async () => {
    const { ending } = await guardOnRecording('shared-removal-keep', 'gauged');
    assert.equal(ending.kind, 'succeeded');
  });

  it("refuses an attempt that drops the Gauger's copy, though main took out the older one", async () => {
    const { ending } = await guardOnRecording('shared-removal-drop', 'gauged');
    assert.deepEqual(ending, refused(OK));
  });

  it("refuses a merge of main whose own resolution drops the Gauger's copy, though main took out the older one", async () => {
    const { ending } = await guardOnRecording('shared-removal-drop-in-merge', 'gauged');
    assert.deepEqual(ending, refused(OK));
  });
});
