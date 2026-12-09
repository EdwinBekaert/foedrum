// The ci-ok job of the CI workflow grants the job what scripts/ci-ok.ts reads. The workflow is read
// as text; no YAML runs.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';

const file = join(import.meta.dirname, '..', '..', '.github', 'workflows', 'ci.yml');
const workflow = readFileSync(file, 'utf8').replaceAll('\r\n', '\n');

// The text of the `ci-ok` job: from its key to the next job's key at the same indentation.
const ciOkJob = (): string => {
  const match = /\n {2}ci-ok:\n([\s\S]*?)(?=\n {2}[a-z][\w-]*:\n|$)/.exec(workflow);
  assert.ok(match, 'ci.yml has no ci-ok job');
  return match[1] ?? '';
};

describe('the ci-ok job', () => {
  it('may read the check-run annotations of the run, which hold why a job was cancelled', () => {
    const permissions = /^ {4}permissions:\n((?: {6}.+\n)+)/m.exec(ciOkJob());
    assert.ok(permissions, 'the ci-ok job has no permissions block');
    assert.match(permissions[1] ?? '', /^ {6}checks: read$/m);
  });

  it('keeps reading the run, whose jobs it lists', () => {
    const permissions = /^ {4}permissions:\n((?: {6}.+\n)+)/m.exec(ciOkJob());
    assert.match(permissions?.[1] ?? '', /^ {6}actions: read$/m);
  });
});
