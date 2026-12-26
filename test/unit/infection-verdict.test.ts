// The infection verdict: the out doc of a step that checks a bug report, which says it
// looks like a real bug (`done`) or stops with a verdict and its evidence for a person to close
// the report or brew it anyway, and the question the engine keeps from it. Pure: no process starts.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { attemptLimits } from '../../src/brewers/attempt-session.ts';
import { settleAttempt } from '../../src/engine/brewer-runner.ts';
import { BrewerFrontmatter } from '../../src/schemas/brewer.ts';
import { infectionVerdictOutDoc } from '../../src/schemas/infection-verdict.ts';
import { outDoc } from '../helpers/fake-brewer-runner.ts';

const verdicts = [
  'not_a_bug',
  'duplicate',
  'fixed_on_main',
  'fixed_in_pull_request',
  'not_reproducible',
];
const evidence = [
  'Brewery order #212 built the fix and its pull request merged',
  'src/engine/decide.ts:1919 refuses the input the report sends',
];
const asked = (fields: Record<string, unknown> = {}) => ({
  q: 'Close the report as fixed on main, or brew it anyway?',
  options: ['close', 'brew'],
  recommended: 'close',
  whyBlocking: 'Closing comments on the report in public, so a person decides',
  ...fields,
});
/** The out doc of a check that says the report does not stand. */
const stops = (fields: Record<string, unknown> = {}) => ({
  status: 'needs_input',
  summary: 'The report is fixed on main',
  verdict: 'fixed_on_main',
  evidence,
  questions: [asked()],
  ...fields,
});
const lines = (count: number, length = 20) =>
  Array.from(
    { length: count },
    (_, at) => `${String(at).padStart(2, '0')}${'x'.repeat(length - 2)}`,
  );

describe('infectionVerdictOutDoc: the out doc of a check of a bug report (ADR 1730)', () => {
  const schema = () => infectionVerdictOutDoc();
  const refuses = (doc: unknown, reason: RegExp) => {
    const read = schema().safeParse(doc);
    assert.equal(read.success, false, JSON.stringify(doc));
    assert.match(JSON.stringify(read.error?.issues), reason);
  };

  it('reads a done when the report looks like a real bug', () => {
    const read = schema().safeParse({
      status: 'done',
      summary: 'The report looks like a real bug',
    });
    assert.ok(read.success, JSON.stringify(read.error?.issues));
  });

  it('reads one question whose options are close and brew, with a verdict and its evidence', () => {
    const read = schema().safeParse(stops());
    assert.ok(read.success, JSON.stringify(read.error?.issues));
  });

  for (const verdict of verdicts) {
    it(`reads the verdict ${verdict}`, () => {
      const read = schema().safeParse(stops({ verdict }));
      assert.ok(read.success, JSON.stringify(read.error?.issues));
    });
  }

  it('reads one line of evidence, and ten lines of 300 characters', () => {
    for (const given of [lines(1), lines(10, 300)]) {
      const read = schema().safeParse(stops({ evidence: given }));
      assert.ok(read.success, `${given.length} lines: ${JSON.stringify(read.error?.issues)}`);
    }
  });

  it('reads blocked and failed as for any brewer', () => {
    for (const doc of [
      { status: 'blocked', summary: 'The report is gone', blockerKind: 'environment' },
      { status: 'failed', summary: 'Could not read the report' },
    ]) {
      assert.ok(schema().safeParse(doc).success, JSON.stringify(doc));
    }
  });

  it('refuses a stop without a verdict, naming it', () => {
    const { verdict: _, ...without } = stops();
    refuses(without, /verdict/);
  });

  it('refuses a verdict of no kind it has, naming it', () => {
    refuses(stops({ verdict: 'probably_fine' }), /verdict/);
  });

  it('refuses a stop without evidence, naming it', () => {
    const { evidence: _, ...without } = stops();
    refuses(without, /evidence/);
  });

  it('refuses no line of evidence, naming it', () => {
    refuses(stops({ evidence: [] }), /evidence/);
  });

  it('refuses eleven lines of evidence, naming it', () => {
    refuses(stops({ evidence: lines(11) }), /evidence/);
  });

  it('refuses a line of evidence of 301 characters, naming it', () => {
    refuses(stops({ evidence: [...lines(1), 'x'.repeat(301)] }), /evidence/);
  });

  it('refuses a line of evidence that is two lines, naming it', () => {
    refuses(stops({ evidence: ['src/a.ts:1\nsrc/b.ts:2'] }), /evidence/);
  });

  it('refuses a stop with a second question, naming that it asks one', () => {
    refuses(
      stops({ questions: [asked(), asked({ q: 'Close it with a comment?' })] }),
      /one question/,
    );
  });

  // The out doc contract already refuses an empty list, with its own words that never say "one
  // question": only the schema's own rule that a stop asks one does.
  it('refuses a stop with no question, naming that it asks one', () => {
    refuses(stops({ questions: [] }), /one question/);
  });

  for (const options of [
    ['close', 'stop'],
    ['brew', 'stop'],
    ['close', 'brew', 'stop'],
  ]) {
    it(`refuses the options ${options.join(', ')}, naming stop`, () => {
      refuses(stops({ questions: [asked({ options, recommended: options[0] })] }), /stop/);
    });
  }
});

describe("attemptLimits: a check's question (ADR 1730)", () => {
  const inspector = (): BrewerFrontmatter => {
    const read = BrewerFrontmatter.safeParse({
      name: 'inspector',
      description: 'Checks that a bug report stands.',
      version: 1,
      inputs: [{ name: 'order', from: 'order' }],
      output: { doc: 'check.md', schema: 'infectionVerdict' },
      produces: 'report',
      tools: { allow: ['read', 'search', 'find', 'edit(check.md)'] },
      access: 'read',
      tree: 'task',
      deadline: '10m',
      maxAttempts: 2,
    });
    assert.ok(read.success, JSON.stringify(read.error?.issues));
    return read.data;
  };
  const ended = (frontmatter: Record<string, unknown>) =>
    settleAttempt(
      {
        exit: { kind: 'exited', code: 0 },
        outDoc: outDoc(frontmatter),
        denials: 0,
        deniedTools: [],
        turns: 3,
      },
      attemptLimits({ brewer: inspector() }),
    );

  it('ends needing input with its question, which holds the verdict and the evidence', () => {
    assert.deepEqual(ended(stops()), {
      kind: 'needs_input',
      questions: [asked({ verdict: 'fixed_on_main', evidence })],
    });
  });

  it('ends succeeded for a done, a report that looks like a real bug', () => {
    const ending = ended({ status: 'done', summary: 'The report looks like a real bug' });
    assert.equal(ending.kind, 'succeeded', JSON.stringify(ending));
  });

  for (const [what, doc, reason] of [
    ['a stop without evidence', stops({ evidence: [] }), /evidence/],
    ['a stop of a verdict it has not', stops({ verdict: 'probably_fine' }), /verdict/],
    ['a stop of eleven lines of evidence', stops({ evidence: lines(11) }), /evidence/],
    [
      'a stop with the options close and stop',
      stops({ questions: [asked({ options: ['close', 'stop'] })] }),
      /stop/,
    ],
  ] as const) {
    it(`fails ${what} retryably, naming what is wrong`, () => {
      const ending = ended(doc);
      assert.ok(ending.kind === 'failed' && ending.retryable, JSON.stringify(ending));
      assert.match(ending.reason, /^the out doc check\.md is invalid: /);
      assert.match(ending.reason, reason);
    });
  }
});
