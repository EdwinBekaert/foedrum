// What the default brewers say in their out docs so a fix round can act on it (#2124): the prompt
// audit lists its findings in the frontmatter, where a dismissal can match them, and the Cellarman
// is told the key that asks for main. The default brewer files and settleAttempt; no process
// starts.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { attemptLimits } from '../../src/brewers/attempt-session.ts';
import { settleAttempt } from '../../src/engine/brewer-runner.ts';
import { FOEDRUM_DEFAULTS } from '../../src/engine/brewery-files.ts';
import { BrewerFrontmatter } from '../../src/schemas/brewer.ts';
import { readDoc } from '../../src/schemas/read.ts';
import { outDoc } from '../helpers/fake-brewer-runner.ts';

const textOf = (brewer: string): string =>
  readFileSync(join(FOEDRUM_DEFAULTS, 'brewers', `${brewer}.md`), 'utf8');

describe("the prompt audit's findings (#2124)", () => {
  const text = textOf('tallyman');

  it('keeps every finding of a blocked audit, however many it lists', () => {
    const read = readDoc(text, BrewerFrontmatter);
    assert.ok(read.valid, read.valid ? '' : read.reason);
    // One more than the engine records of a round, so the out doc itself has no cap below it.
    const findings = Array.from({ length: 101 }, (_, at) => ({
      file: 'defaults/brewers/cellarman.md',
      line: at + 1,
      severity: 'major',
      why: 'The line names a file that does not exist.',
      introduced: true,
    }));
    const ending = settleAttempt(
      {
        exit: { kind: 'exited', code: 0 },
        outDoc: outDoc({
          status: 'blocked',
          summary: 'The audit asks for changes',
          blockerKind: 'findings',
          findings,
        }),
        denials: 0,
        deniedTools: [],
        turns: 12,
      },
      attemptLimits(read.frontmatter),
    );
    assert.ok(ending.kind === 'blocked', JSON.stringify(ending));
    assert.deepStrictEqual(ending.findings, findings);
  });

  it('is asked of the Tallyman in the frontmatter of its out doc', () => {
    const section = text.slice(text.indexOf('## Out doc'), text.indexOf('## Your handover'));
    assert.match(section, /frontmatter/);
    assert.match(section, /`findings`|"findings": \[/);
    assert.match(section, /\bseverity\b/);
    assert.match(section, /\bintroduced\b/);
  });
});

describe('the key that asks for main (#2124)', () => {
  it('is named in the Cellarman’s prompt', () => {
    assert.match(textOf('cellarman'), /\bneedsBase\b/);
  });
});
