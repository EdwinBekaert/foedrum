import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  dispositionsOf,
  lensOfFinding,
  MAX_DISPOSITION_FILE,
  MAX_DISPOSITION_WHY,
  MAX_RISK_LEFT,
  MOST_DISPOSITIONS,
  MOST_RISKS_LEFT,
  OutDocFrontmatter,
  outDocFrontmatter,
  PullRequestOutDoc,
  readOutDoc,
  TastingOutDoc,
  tastingOf,
  tastingOutDocOf,
} from '../../src/schemas/out-doc.ts';
import { z } from '../../src/schemas/zod.ts';

const question = {
  q: 'Keep the v1 endpoint?',
  options: ['keep', 'remove'],
  recommended: 'keep',
  whyBlocking: 'Removing it breaks the mobile app',
};

const outDoc = (frontmatter: unknown, body = '# Report\n'): string =>
  `---\n${JSON.stringify(frontmatter, null, 2)}\n---\n${body}`;

describe('OutDocFrontmatter', () => {
  // Typed as a record so that adding or removing a status fails the typecheck until this list follows.
  const valid: Record<OutDocFrontmatter['status'], OutDocFrontmatter> = {
    done: { status: 'done', summary: 'Added the retry cap', assumptions: ['Cap of 5 tries'] },
    needs_input: {
      status: 'needs_input',
      summary: 'Unsure about the v1 endpoint',
      assumptions: [],
      questions: [question],
    },
    blocked: {
      status: 'blocked',
      summary: 'Tests cannot start: no database',
      assumptions: [],
      blockerKind: 'environment',
    },
    failed: { status: 'failed', summary: 'Could not reproduce the bug', assumptions: [] },
  };
  for (const [status, frontmatter] of Object.entries(valid)) {
    it(`accepts ${status}`, () => {
      assert.deepEqual(OutDocFrontmatter.parse(frontmatter), frontmatter);
    });
  }

  it('defaults assumptions to an empty list', () => {
    assert.deepEqual(OutDocFrontmatter.parse({ status: 'done', summary: 'No change needed' }), {
      status: 'done',
      summary: 'No change needed',
      assumptions: [],
    });
  });

  it('accepts every blocker kind', () => {
    for (const blockerKind of ['findings', 'environment', 'divergence', 'unchanged']) {
      const frontmatter = { status: 'blocked', summary: 'Blocked', blockerKind };
      assert.equal(OutDocFrontmatter.safeParse(frontmatter).success, true, blockerKind);
    }
  });

  const invalid: [string, unknown][] = [
    ['an unknown status', { status: 'partial', summary: 'Half done' }],
    ['no status', { summary: 'Done' }],
    ['no summary', { status: 'done' }],
    ['an empty summary', { status: 'done', summary: ' ' }],
    ['a summary of more than one line', { status: 'done', summary: 'One\nTwo' }],
    ['an empty assumption', { status: 'done', summary: 'Done', assumptions: [''] }],
    ['questions with done', { status: 'done', summary: 'Done', questions: [question] }],
    ['blockerKind with done', { status: 'done', summary: 'Done', blockerKind: 'findings' }],
    ['needs_input without questions', { status: 'needs_input', summary: 'Asking' }],
    ['needs_input with no questions', { status: 'needs_input', summary: 'Asking', questions: [] }],
    [
      'blockerKind with needs_input',
      { status: 'needs_input', summary: 'x', questions: [question], blockerKind: 'findings' },
    ],
    ['blocked without blockerKind', { status: 'blocked', summary: 'Blocked' }],
    ['an unknown blockerKind', { status: 'blocked', summary: 'Blocked', blockerKind: 'weather' }],
    [
      'questions with blocked',
      { status: 'blocked', summary: 'x', blockerKind: 'findings', questions: [question] },
    ],
    ['questions with failed', { status: 'failed', summary: 'Failed', questions: [question] }],
    ['an unknown field', { status: 'done', summary: 'Done', verdict: 'approve' }],
    ['an array', [{ status: 'done', summary: 'Done' }]],
  ];
  for (const [name, value] of invalid) {
    it(`rejects ${name}`, () => {
      assert.equal(OutDocFrontmatter.safeParse(value).success, false);
    });
  }
});

describe('outDocFrontmatter with brewer-specific fields', () => {
  const Review = outDocFrontmatter({ verdict: z.enum(['approve', 'changes']).optional() });

  it('accepts the brewer-specific fields with every status', () => {
    assert.deepEqual(Review.parse({ status: 'done', summary: 'Looks good', verdict: 'approve' }), {
      status: 'done',
      summary: 'Looks good',
      assumptions: [],
      verdict: 'approve',
    });
    const blocked = {
      status: 'blocked',
      summary: 'x',
      blockerKind: 'findings',
      verdict: 'changes',
    };
    assert.equal(Review.safeParse(blocked).success, true);
  });

  it('validates the brewer-specific fields', () => {
    assert.equal(
      Review.safeParse({ status: 'done', summary: 'x', verdict: 'maybe' }).success,
      false,
    );
  });

  it('still enforces the shared contract', () => {
    assert.equal(
      Review.safeParse({ status: 'blocked', summary: 'x', verdict: 'changes' }).success,
      false,
    );
  });

  for (const field of ['status', 'summary', 'assumptions', 'questions', 'blockerKind']) {
    it(`refuses a brewer-specific field that replaces ${field}`, () => {
      assert.throws(() => outDocFrontmatter({ [field]: z.string().optional() }), {
        message: new RegExp(field),
      });
    });
  }
});

describe('readOutDoc', () => {
  it('returns the validated frontmatter and the body', () => {
    const text = outDoc({ status: 'done', summary: 'Added the cap' }, '# Report\n\nDetails\n');
    assert.deepEqual(readOutDoc(text, OutDocFrontmatter), {
      valid: true,
      frontmatter: { status: 'done', summary: 'Added the cap', assumptions: [] },
      body: '# Report\n\nDetails\n',
    });
  });

  it('accepts comments and trailing commas in the frontmatter (ADR 0020)', () => {
    const text =
      '---\n{\n  // written by a model\n  "status": "done",\n  "summary": "Done",\n}\n---\n';
    const result = readOutDoc(text, OutDocFrontmatter);
    assert.equal(result.valid, true);
  });

  it('validates against a brewer-specific schema', () => {
    const Review = outDocFrontmatter({ verdict: z.enum(['approve', 'changes']) });
    const result = readOutDoc(outDoc({ status: 'done', summary: 'x', verdict: 'approve' }), Review);
    assert.deepEqual(result.valid && result.frontmatter.verdict, 'approve');
  });

  const invalid: [string, string, RegExp][] = [
    ['no frontmatter', '# Report\n', /line 1, column 1/],
    ['malformed JSON', '---\n{"status": "done",, }\n---\n', /line 2/],
    [
      'a frontmatter that breaks the contract',
      outDoc({ status: 'blocked', summary: 'x' }),
      /blockerKind/,
    ],
    ['a frontmatter with an unknown status', outDoc({ status: 'partial', summary: 'x' }), /status/],
  ];
  for (const [name, text, reason] of invalid) {
    it(`is invalid, with a reason, for ${name}`, () => {
      const result = readOutDoc(text, OutDocFrontmatter);
      assert.equal(result.valid, false);
      assert.match(result.valid ? '' : result.reason, reason);
    });
  }
});

describe('dispositions (ADR 0191)', () => {
  const done = { status: 'done', summary: 'Fixed what round 1 found' } as const;
  const fixed = { file: 'src/a.ts', line: 12, disposition: 'fixed' } as const;
  const dismissed = { file: 'src/b.ts', disposition: 'dismissed', why: 'The cap is the spec' };
  const preExisting = { disposition: 'pre-existing', why: 'The retry loop was there before' };

  it('accepts each disposition with every status, in the contract and a brewer schema', () => {
    const dispositions = [fixed, dismissed, preExisting];
    for (const status of ['done', 'failed'] as const) {
      const doc = { status, summary: 'x', dispositions };
      assert.deepEqual(OutDocFrontmatter.parse(doc), { ...doc, assumptions: [] }, status);
    }
    const blocked = { status: 'blocked', summary: 'x', blockerKind: 'findings', dispositions };
    assert.deepEqual(PullRequestOutDoc.parse(blocked), {
      ...blocked,
      assumptions: [],
      beforeAfter: [],
    });
  });

  it('takes a not-this-changes disposition for a failing check with its why, and only with one (#1177)', () => {
    const judged = {
      disposition: 'not-this-changes',
      why: 'test/unit/mash.test.ts used 5.15 s of CPU, over its 5 s budget',
    };
    const doc = { ...done, dispositions: [judged] };
    const read = OutDocFrontmatter.safeParse(doc);
    assert.equal(read.success, true);
    assert.deepEqual(read.data, { ...doc, assumptions: [] });
    const bare = { ...done, dispositions: [{ disposition: 'not-this-changes' }] };
    assert.equal(OutDocFrontmatter.safeParse(bare).success, false);
  });

  it('takes a why on a fixed finding too, and leaves an out doc without them as it was', () => {
    const said = { ...fixed, why: 'Capped at five' };
    const doc = { ...done, dispositions: [said] };
    assert.deepEqual(OutDocFrontmatter.parse(doc), { ...doc, assumptions: [] });
    assert.deepEqual(OutDocFrontmatter.parse(done), { ...done, assumptions: [] });
  });

  const invalid: [string, unknown][] = [
    ['a dismissal without a why', { file: 'a.ts', disposition: 'dismissed' }],
    ['a pre-existing finding without a why', { disposition: 'pre-existing' }],
    ['an empty why', { disposition: 'dismissed', why: ' ' }],
    ['an unknown disposition', { file: 'a.ts', disposition: 'ignored', why: 'x' }],
    ['a line that is not a positive whole number', { ...fixed, line: 0 }],
    ['a file of two lines', { ...fixed, file: 'a.ts\nb.ts' }],
    ['an unknown key', { ...fixed, severity: 'major' }],
  ];
  for (const [name, disposition] of invalid) {
    it(`rejects ${name}`, () => {
      const doc = { ...done, dispositions: [disposition] };
      assert.equal(OutDocFrontmatter.safeParse(doc).success, false);
    });
  }

  it("takes the step of a finding another step of the group found, as a step's id (#938, ADR 0349)", () => {
    const parses = (step: unknown) =>
      OutDocFrontmatter.safeParse({ ...done, dispositions: [{ ...fixed, step }] }).success;
    assert.equal(parses('acceptance'), true);
    assert.equal(parses('design-conformance'), true);
    assert.equal(parses('../acceptance'), false);
    assert.equal(parses(''), false);
  });

  it(`takes ${MOST_DISPOSITIONS} dispositions, and no more`, () => {
    const many = (count: number) => ({ ...done, dispositions: Array(count).fill(fixed) });
    assert.equal(OutDocFrontmatter.safeParse(many(MOST_DISPOSITIONS)).success, true);
    assert.equal(OutDocFrontmatter.safeParse(many(MOST_DISPOSITIONS + 1)).success, false);
  });

  it(`takes a why of ${MAX_DISPOSITION_WHY} characters and a file of ${MAX_DISPOSITION_FILE}, and no more`, () => {
    const sized = (file: number, why: number) => ({
      ...done,
      dispositions: [{ file: 'f'.repeat(file), disposition: 'dismissed', why: 'w'.repeat(why) }],
    });
    const parses = (doc: unknown) => OutDocFrontmatter.safeParse(doc).success;
    assert.equal(parses(sized(MAX_DISPOSITION_FILE, MAX_DISPOSITION_WHY)), true);
    assert.equal(parses(sized(MAX_DISPOSITION_FILE + 1, MAX_DISPOSITION_WHY)), false);
    assert.equal(parses(sized(MAX_DISPOSITION_FILE, MAX_DISPOSITION_WHY + 1)), false);
  });

  it('refuses a brewer-specific field that replaces them', () => {
    assert.throws(() => outDocFrontmatter({ dispositions: z.string().optional() }), {
      message: /dispositions/,
    });
  });

  it("reads them from any out doc's output, and none from one without them", () => {
    assert.deepEqual(dispositionsOf({ ...done, dispositions: [fixed, dismissed] }), [
      fixed,
      dismissed,
    ]);
    assert.deepEqual(dispositionsOf({ ...done, verdict: 'approve' }), []);
    assert.deepEqual(dispositionsOf({ ...done, dispositions: [{ disposition: 'maybe' }] }), []);
    assert.deepEqual(dispositionsOf(null), []);
  });
});

describe("a Taster's riskLeft (ADR 0214)", () => {
  const approved = { status: 'done', summary: 'Tasted', verdict: 'approve' } as const;
  const risks = ['The retry path only shows in a run', 'Could not read src/vendor/big.ts'];

  it('takes a list of one-line items, and reads an out doc without it as before', () => {
    const doc = { ...approved, riskLeft: risks };
    assert.deepEqual(TastingOutDoc.parse(doc), { ...doc, assumptions: [], findings: [] });
    assert.deepEqual(TastingOutDoc.parse(approved), { ...approved, assumptions: [], findings: [] });
    assert.equal(TastingOutDoc.safeParse({ ...approved, riskLeft: [] }).success, true);
  });

  /** The one issue a refused out doc has, at its path. */
  const refusal = (riskLeft: unknown) => {
    const read = TastingOutDoc.safeParse({ ...approved, riskLeft });
    assert.equal(read.success, false);
    assert.equal(read.error?.issues.length, 1, JSON.stringify(read.error?.issues));
    return read.error?.issues[0]?.path;
  };

  it(`takes an item of ${MAX_RISK_LEFT} characters as it is`, () => {
    const line = 'r'.repeat(MAX_RISK_LEFT);
    const read = TastingOutDoc.parse({ ...approved, riskLeft: [line] });
    assert.deepEqual(read.riskLeft, [line]);
  });

  describe('an item past its limit (#889, ADR 0337)', () => {
    const CUT = ' [cut: the rest is past the limit of 300 characters]';
    const LEFT_OUT = '[left out: a riskLeft line past its limit that looks like a secret]';
    const cutOf = (line: string) =>
      TastingOutDoc.safeParse({ ...approved, riskLeft: [line] }).data?.riskLeft;
    const kept = MAX_RISK_LEFT - CUT.length;

    it('is cut to its limit, keeps its start and says it was cut', () => {
      const [cut] = cutOf(`${'r'.repeat(kept)}${'s'.repeat(MAX_RISK_LEFT)}`) ?? [];
      assert.equal(cut, `${'r'.repeat(kept)}${CUT}`);
      assert.equal(cut?.length, MAX_RISK_LEFT);
    });

    it('is cut when it is one character over', () => {
      assert.deepEqual(cutOf('r'.repeat(MAX_RISK_LEFT + 1)), [`${'r'.repeat(kept)}${CUT}`]);
    });

    it('reads the same when the stored output is read again', () => {
      const output = TastingOutDoc.safeParse({ ...approved, riskLeft: ['r'.repeat(1_000)] }).data;
      assert.ok(output?.riskLeft !== undefined);
      assert.deepEqual(tastingOf(output)?.riskLeft, output.riskLeft);
    });

    it('is left out for a fixed line when the cut would break a secret in two', () => {
      const token = `ghp_${'a1B2'.repeat(10)}`;
      const line = `${'r '.repeat(Math.floor((kept - 10) / 2))}${token} ${'r'.repeat(300)}`;
      assert.deepEqual(cutOf(line), [LEFT_OUT]);
    });

    it('is left out for a fixed line when the secret lies wholly past the cut', () => {
      assert.deepEqual(cutOf(`${'r '.repeat(MAX_RISK_LEFT)}password = hunter2`), [LEFT_OUT]);
    });

    it('a secret in an item within its limit reads as before, for the renderers to leave out: regression test', () => {
      assert.deepEqual(cutOf('password = hunter2'), ['password = hunter2']);
    });

    it('is cut as any other line when the secret lies past what is read for one: ADR 0088', () => {
      const start = 'r '.repeat(600);
      assert.deepEqual(cutOf(`${start}password = hunter2`), [`${start.slice(0, kept)}${CUT}`]);
    });

    it('is left out for a fixed line when it holds a full commit hash, since no commit is known here: regression test', () => {
      const line = `${'a'.repeat(40)} ${'r '.repeat(MAX_RISK_LEFT)}`;
      assert.deepEqual(cutOf(line), [LEFT_OUT]);
    });

    it('never ends in half a character', () => {
      const emoji = String.fromCodePoint(0x1f37a);
      const [cut] = cutOf(`${'r'.repeat(kept - 1)}${emoji}${'r'.repeat(MAX_RISK_LEFT)}`) ?? [];
      assert.equal(cut, `${'r'.repeat(kept - 1)}${CUT}`);
    });

    it('is still refused when it is two lines, or only blanks', () => {
      const long = 'r'.repeat(MAX_RISK_LEFT);
      assert.deepEqual(refusal([`${long}\n${long}`]), ['riskLeft', 0]);
      assert.deepEqual(refusal([' '.repeat(MAX_RISK_LEFT + 1)]), ['riskLeft', 0]);
    });
  });

  it(`takes ${MOST_RISKS_LEFT} items, and refuses more with one line`, () => {
    const many = (count: number) => Array(count).fill('One risk');
    assert.equal(
      TastingOutDoc.safeParse({ ...approved, riskLeft: many(MOST_RISKS_LEFT) }).success,
      true,
    );
    assert.deepEqual(refusal(many(MOST_RISKS_LEFT + 1)), ['riskLeft']);
  });

  it('refuses an item of two lines, an empty one, and a list that is not one', () => {
    assert.deepEqual(refusal(['one\ntwo']), ['riskLeft', 0]);
    assert.deepEqual(refusal([' ']), ['riskLeft', 0]);
    assert.deepEqual(refusal('one risk'), ['riskLeft']);
  });

  it('is given back by tastingOf beside the verdict and findings, and not when empty', () => {
    assert.deepEqual(tastingOf({ ...approved, riskLeft: risks }), {
      verdict: 'approve',
      findings: [],
      riskLeft: risks,
    });
    assert.deepEqual(tastingOf({ ...approved, riskLeft: [] }), {
      verdict: 'approve',
      findings: [],
    });
    assert.deepEqual(tastingOf(approved), { verdict: 'approve', findings: [] });
  });
});

describe("a finding's lens (#560, ADR 0220)", () => {
  const finding = {
    file: 'src/a.ts',
    line: 3,
    severity: 'major',
    why: 'Wrong',
    introduced: true,
    confidence: 0.9,
  };
  const changes = { status: 'done', summary: 'Tasted', verdict: 'changes' } as const;

  it('takes a finding that names its lens, and reads one without it as before', () => {
    const named = { ...finding, lens: 'diff/security' };
    const doc = { ...changes, findings: [named, finding] };
    assert.deepEqual(TastingOutDoc.safeParse(doc).data?.findings, [named, finding]);
    assert.equal(
      TastingOutDoc.safeParse({ ...doc, findings: [{ ...finding, lens: 'security' }] }).success,
      false,
    );
  });

  it("reads a finding without a lens as its step's", () => {
    assert.equal(
      lensOfFinding({ ...finding, severity: 'major' }, 'diff/correctness'),
      'diff/correctness',
    );
    assert.equal(
      lensOfFinding({ ...finding, severity: 'major', lens: 'diff/security' }, 'diff/correctness'),
      'diff/security',
    );
  });

  describe("the out doc of a step's lenses together", () => {
    const schema = () => tastingOutDocOf(['diff/correctness', 'diff/security']);
    const issuesOf = (findings: readonly unknown[]) => {
      const read = schema().safeParse({ ...changes, findings });
      assert.equal(read.success, false, 'the out doc should be refused');
      return read.error?.issues.map(({ path, message }) => ({ path, message }));
    };

    it("takes findings that each name one of the step's lenses", () => {
      const findings = [
        { ...finding, lens: 'diff/security' },
        { ...finding, lens: 'diff/correctness' },
      ];
      assert.deepEqual(schema().parse({ ...changes, findings }).findings, findings);
    });

    it('refuses a finding without a lens, at its path', () => {
      assert.deepEqual(issuesOf([{ ...finding, lens: 'diff/security' }, finding]), [
        {
          path: ['findings', 1, 'lens'],
          message: 'Must name the lens it was found through: diff/correctness or diff/security',
        },
      ]);
    });

    it("refuses a finding of a lens not of the step's, at its path", () => {
      assert.deepEqual(issuesOf([{ ...finding, lens: 'diff/acceptance' }]), [
        {
          path: ['findings', 0, 'lens'],
          message: 'Must name the lens it was found through: diff/correctness or diff/security',
        },
      ]);
    });

    it('still holds the verdict to the findings of every lens', () => {
      const minor = { ...finding, severity: 'minor', lens: 'diff/security' };
      const read = schema().safeParse({ ...changes, findings: [minor] });
      assert.deepEqual(
        read.error?.issues.map(({ path }) => path),
        [['verdict']],
      );
    });
  });
});

describe("a finding's confidence (#817)", () => {
  const finding = {
    file: 'src/a.ts',
    line: 3,
    severity: 'major',
    why: 'Wrong',
    introduced: true,
    confidence: 0.9,
  };
  const changes = { status: 'done', summary: 'Tasted', verdict: 'changes' } as const;
  const approved = { status: 'done', summary: 'Tasted', verdict: 'approve' } as const;

  /** The paths of the issues a refused out doc has. */
  const pathsOf = (doc: unknown) => {
    const read = TastingOutDoc.safeParse(doc);
    assert.equal(read.success, false, 'the out doc should be refused');
    return read.error?.issues.map(({ path }) => path);
  };

  it('is given back with its finding, both ends of the scale included', () => {
    const findings = [
      { ...finding, confidence: 0 },
      { ...finding, confidence: 0.3 },
      { ...finding, confidence: 1 },
    ];
    const read = TastingOutDoc.safeParse({ ...changes, findings });
    assert.deepEqual(read.data?.findings, findings);
    assert.deepEqual(
      tastingOf(read.data)?.findings.map(({ confidence }) => confidence),
      [0, 0.3, 1],
    );
  });

  it('is required: a finding without one is refused at its path', () => {
    const { confidence: _, ...without } = finding;
    assert.deepEqual(pathsOf({ ...changes, findings: [finding, without] }), [
      ['findings', 1, 'confidence'],
    ]);
  });

  it('is refused below 0, above 1, and when it is not a number', () => {
    for (const confidence of [-0.1, 1.1, 90, '0.9', null, Number.NaN]) {
      assert.deepEqual(
        pathsOf({ ...changes, findings: [{ ...finding, confidence }] }),
        [['findings', 0, 'confidence']],
        String(confidence),
      );
    }
  });

  it("is required in the out doc of a step's lenses together too", () => {
    const schema = tastingOutDocOf(['diff/correctness', 'diff/security']);
    const named = { ...finding, lens: 'diff/security' };
    assert.equal(schema.safeParse({ ...changes, findings: [named] }).success, true);
    const { confidence: _, ...without } = named;
    assert.equal(schema.safeParse({ ...changes, findings: [without] }).success, false);
  });

  it('does not move the verdict: a blocker the change introduced holds a step up at confidence 0', () => {
    const sure = { ...finding, severity: 'blocker', confidence: 0 };
    assert.equal(TastingOutDoc.safeParse({ ...changes, findings: [sure] }).success, true);
    assert.deepEqual(pathsOf({ ...approved, findings: [sure] }), [['verdict']]);
  });

  it('does not move the verdict: a minor finding at confidence 1 holds nothing up', () => {
    const minor = { ...finding, severity: 'minor', confidence: 1 };
    assert.equal(TastingOutDoc.safeParse({ ...approved, findings: [minor] }).success, true);
    assert.deepEqual(pathsOf({ ...changes, findings: [minor] }), [['verdict']]);
  });

  it('is still the Taster’s own: the engine’s mark of a missing place is refused beside it', () => {
    assert.deepEqual(pathsOf({ ...changes, findings: [{ ...finding, missing: 'line' }] }), [
      ['findings', 0, 'missing'],
    ]);
  });
});

describe("the engine's mark of a finding's missing place (ADR 0421)", () => {
  const finding = {
    file: 'src/a.ts',
    line: 40,
    severity: 'major',
    why: 'Wrong',
    introduced: true,
    confidence: 0.9,
  };
  const changes = { status: 'done', summary: 'Tasted', verdict: 'changes' } as const;

  it('refuses a Taster that marks its own finding missing: only the engine checks a place', () => {
    const read = TastingOutDoc.safeParse({
      ...changes,
      findings: [{ ...finding, missing: 'line' }],
    });
    assert.equal(read.success, false);
    assert.deepEqual(
      read.error?.issues.map(({ path }) => path),
      [['findings', 0, 'missing']],
    );
    assert.equal(TastingOutDoc.safeParse({ ...changes, findings: [finding] }).success, true);
  });

  it("refuses the mark in the out doc of a step's lenses together too", () => {
    const schema = tastingOutDocOf(['diff/correctness', 'diff/security']);
    const marked = { ...finding, lens: 'diff/security', missing: 'file' };
    const read = schema.safeParse({ ...changes, findings: [marked] });
    assert.equal(read.success, false);
    assert.deepEqual(
      read.error?.issues.map(({ path }) => path),
      [['findings', 0, 'missing']],
    );
    const { missing: _, ...unmarked } = marked;
    assert.equal(schema.safeParse({ ...changes, findings: [unmarked] }).success, true);
  });
});
