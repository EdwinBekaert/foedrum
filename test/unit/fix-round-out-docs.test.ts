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
import {
  foundFindingsAttempt,
  scheduledAttempt,
  startedAttempt,
  succeededAttempt,
} from '../helpers/commit-round-events.ts';
import { eventBuilders, recipeChosenBy } from '../helpers/events.ts';
import { outDoc } from '../helpers/fake-brewer-runner.ts';
import { stepLimits } from '../helpers/step-limits.ts';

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
      attemptLimits({ brewer: read.frontmatter }),
    );
    assert.ok(ending.kind === 'blocked', JSON.stringify(ending));
    assert.deepStrictEqual(ending.findings, findings);
  });

  it('keeps the finding of a blocked audit that lists exactly one, for a dismissal to match', () => {
    const read = readDoc(text, BrewerFrontmatter);
    assert.ok(read.valid, read.valid ? '' : read.reason);
    const findings = [
      {
        file: 'defaults/brewers/cellarman.md',
        line: 12,
        severity: 'major',
        why: 'The line names a file that does not exist.',
        introduced: true,
      },
    ];
    const ending = settleAttempt(
      {
        exit: { kind: 'exited', code: 0 },
        outDoc: outDoc({
          status: 'blocked',
          summary: 'The audit asks for one change',
          blockerKind: 'findings',
          findings,
        }),
        denials: 0,
        deniedTools: [],
        turns: 12,
      },
      attemptLimits({ brewer: read.frontmatter }),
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

describe("the prompt audit's earlier findings (#2157)", () => {
  const text = textOf('tallyman');

  it('is told to keep no finding again that the earlier findings show settled or ignored', () => {
    const rule = text
      .split('\n')
      .find((line) => line.includes('{earlierFindings}') && /do not keep|keep no/i.test(line));
    assert.ok(rule !== undefined, 'no line says what not to keep from {earlierFindings}');
    assert.match(rule, /\bdismissed\b/);
    assert.match(rule, /\bpre-existing\b/);
    assert.match(rule, /\bholds\b/);
    assert.match(rule, /\bignored\b/);
    // The sentence about the latest write round's dispositions is gone.
    assert.doesNotMatch(text, /`dispositions` in \{written\}/);
  });

  it('raises the version of the Tallyman for the new rule', () => {
    const read = readDoc(text, BrewerFrontmatter);
    assert.ok(read.valid, read.valid ? '' : read.reason);
    assert.ok(read.frontmatter.version > 5, `version ${read.frontmatter.version}`);
  });
});

describe('a fix round of the prompt audit that commits nothing (#2124)', () => {
  const FIRST = 'c'.repeat(40);
  const findings = [12, 30].map((line) => ({
    file: 'defaults/brewers/cellarman.md',
    line,
    severity: 'major' as const,
    why: 'The line names a record under docs/, which this batch cannot add.',
    introduced: true,
    confidence: 1,
  }));
  /** split-batch at the Scrivener's second round, which the audit's two findings sent back. */
  const sentBack = [
    eventBuilders['batch.ordered']({ batchId: 'b1', order: { issue: 12 } }),
    recipeChosenBy.label({ batchId: 'b1', recipe: 'split-batch', reason: 'label' }),
    scheduledAttempt('write', 1),
    startedAttempt('write', 1, 'a'.repeat(40)),
    succeededAttempt('write', 1, FIRST),
    scheduledAttempt('measure', 1),
    startedAttempt('measure', 1, FIRST),
    succeededAttempt('measure', 1),
    scheduledAttempt('audit', 1),
    startedAttempt('audit', 1, FIRST),
    foundFindingsAttempt('audit', 1, findings),
    scheduledAttempt('write', 2, { from: 'audit', why: 'findings' }),
    startedAttempt('write', 2, FIRST),
  ];

  it('stops when it dismisses only one of the two findings of the audit', () => {
    const limits = stepLimits(sentBack, 'write', 2);
    assert.equal(limits.findingsRoute?.findings.length, 2, 'the round answers both findings');
    const ending = settleAttempt(
      {
        exit: { kind: 'exited', code: 0 },
        outDoc: outDoc({
          status: 'done',
          summary: 'Dismissed',
          dispositions: [
            {
              disposition: 'dismissed',
              file: 'defaults/brewers/cellarman.md',
              line: 12,
              why: 'A batch of split-batch holds no file under docs/, so line 12 stays.',
            },
          ],
        }),
        denials: 0,
        deniedTools: [],
        turns: 3,
        commits: { kind: 'counted', count: 0 },
      },
      limits,
    );
    assert.deepStrictEqual(ending, {
      kind: 'blocked',
      blockerKind: 'divergence',
      summary: `the out doc says done, but the brewer made no commit since ${FIRST.slice(0, 7)}: Dismissed`,
    });
  });
});

describe('the key that asks for main (#2124)', () => {
  it('is named in the Cellarman’s prompt', () => {
    assert.match(textOf('cellarman'), /\bneedsBase\b/);
  });
});

describe("the Gauger's round that asked for main (#2148)", () => {
  const text = textOf('gauger');

  it('is told it ends done with no commit, once the merge is concluded, when its tests are right as they stand', () => {
    const rule = text.slice(
      text.indexOf('When the input does not say what to do'),
      text.indexOf('## Done when'),
    );
    assert.match(rule, /\bneedsBase\b/);
    assert.match(
      rule,
      /when your tests are right as they stand, end done with no commit of your own once the merge is concluded/,
    );
  });

  it('raises the version of the Gauger for the new rule', () => {
    const read = readDoc(text, BrewerFrontmatter);
    assert.ok(read.valid, read.valid ? '' : read.reason);
    assert.ok(read.frontmatter.version > 34, `version ${read.frontmatter.version}`);
  });
});
