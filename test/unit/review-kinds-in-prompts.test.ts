// What the review after a pull request opens found that the Tasters passed (order #1748): the
// default diff lenses name those kinds as what they look for, each with one sentence of how to
// check it on a diff, and the Cellarman's and the Gauger's prompts name them as things to get right
// before they end. Read from the default files as they ship.

import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { FOEDRUM_DEFAULTS } from '../../src/engine/brewery-files.ts';

const defaultFile = (path: string): string => readFileSync(join(FOEDRUM_DEFAULTS, path), 'utf8');
const lens = (name: string): string => defaultFile(`lenses/diff/${name}.md`);
const brewer = (name: string): string => defaultFile(`brewers/${name}.md`);
const docsDir = join(FOEDRUM_DEFAULTS, '..', 'docs');
const tastingDoc = readFileSync(join(docsDir, 'design', 'recipes', 'tasting.md'), 'utf8');

/** The brewer file without its JSON frontmatter. */
const bodyOf = (text: string): string =>
  text
    .split(/\n---\n/)
    .slice(1)
    .join('\n---\n');

/**
 * The text of the rule that holds the replay kind, when that rule's bold lead (`**…**` at the start
 * of its line) says "before you end", or else of the section under the nearest heading above it
 * when that heading says so. A kind placed in another section or rule fails by asserting here.
 */
function beforeYouEndScope(body: string): string {
  const lines = body.split('\n');
  const at = lines.findIndex((line) => /\breplay/i.test(line));
  assert.ok(at >= 0, 'the prompt names no replay kind');
  const lead = /^\s*(?:[-*]|\d+\.)?\s*\*\*([^*]+)\*\*/.exec(lines[at] ?? '')?.[1] ?? '';
  if (/before you end/i.test(lead)) {
    return lines[at] ?? '';
  }
  let start = at;
  while (start >= 0 && !/^#{1,6}\s/.test(lines[start] ?? '')) {
    start -= 1;
  }
  assert.ok(
    start >= 0 && /before you end/i.test(lines[start] ?? ''),
    'the line with the replay kind is under no rule or heading that says before you end',
  );
  let end = at + 1;
  while (end < lines.length && !/^#{1,6}\s/.test(lines[end] ?? '')) {
    end += 1;
  }
  return lines.slice(start, end).join('\n');
}

/** A kind is named in a short line (a lens file holds a paragraph or a bullet to a line). */
const SHORT = 700;
const HOW_TO_CHECK = /\b(?:check|read|compare|search|follow|ask|look)\b/i;

/** The first line of `text` that matches every pattern. */
const lineWith = (text: string, ...patterns: RegExp[]): string | undefined =>
  text.split('\n').find((line) => patterns.every((pattern) => pattern.test(line)));

/** A line of a lens that names a kind, short and with a way to check it on a diff. */
function kindLine(text: string, what: string, ...patterns: RegExp[]): void {
  const line = lineWith(text, ...patterns);
  assert.ok(line, `no line names ${what}`);
  assert.ok(line.length <= SHORT, `the line for ${what} is ${line.length} characters`);
  assert.match(line, HOW_TO_CHECK, `the line for ${what} says nothing of how to check it`);
}

describe('the correctness lens names the kinds the review found (order #1748)', () => {
  const text = lens('correctness');

  it('names old stored data and replay: what the store keeps and what old events parse and replay as', () => {
    kindLine(text, 'old stored data and replay', /\bold\b/i, /\bstor(?:ed|e)\b/i, /\breplay/i);
  });

  it('names the order of reads, races and locks', () => {
    kindLine(text, 'the order of reads, races and locks', /\braces?\b/i, /\blocks?\b/i, /\bread/i);
  });

  it('names the shapes of a run that must still end, in words any repository has', () => {
    kindLine(
      text,
      'shapes of a run',
      /\bseveral steps\b/i,
      /\bwaits for a person\b/i,
      /\bends the run\b/i,
    );
    assert.doesNotMatch(
      text,
      /\bparallel group|\bchooses proposals|\bsrc\/schemas\b|\banswer counted as a command\b/i,
    );
  });

  it('keeps its sections as they are: regression test', () => {
    for (const heading of [
      'Waits without a deadline.',
      'Invariants.',
      'Logic.',
      'Exhaustiveness.',
      'Errors and async.',
      'Determinism.',
    ]) {
      assert.ok(text.includes(`**${heading}**`), heading);
    }
  });
});

describe('the security lens names the kinds the review found (order #1748)', () => {
  const text = lens('security');

  it('names model or person text reaching GitHub, a path or a command without the filters', () => {
    kindLine(
      text,
      'text reaching GitHub, a path or a command',
      /\bfilter for secrets\b/i,
      /\bGitHub\b/,
      /\bpath\b/i,
      /\bcommand\b/i,
    );
    assert.doesNotMatch(text, /\bwithoutSecrets\b/);
  });

  it('names the growth of a list or an input with no cap', () => {
    kindLine(text, 'size and growth', /\bgrow/i, /\bcap\b|\blimit/i, /\blist\b|\binput\b/i);
  });

  it('keeps its sections as they are: regression test', () => {
    for (const heading of [
      'Command execution.',
      'Prompt injection.',
      'Paths.',
      'Secrets.',
      'Supply chain.',
      'Data exposure.',
      'Resource exhaustion from untrusted input.',
      'Validation.',
    ]) {
      assert.ok(text.includes(`**${heading}**`), heading);
    }
  });
});

describe('the acceptance lens names the kinds the review found (order #1748)', () => {
  const text = lens('acceptance');

  it('reads every checkbox of the order and the plan entry doneWhen and names each one unmet', () => {
    kindLine(
      text,
      'each checkbox and doneWhen left unmet',
      /\bcheckbox/i,
      /\bdoneWhen\b/,
      /\bunmet\b/,
    );
  });

  it('names a record that says something the code does not do', () => {
    kindLine(
      text,
      'a record that disagrees with the code',
      /\b(?:record|ADR|design page)/i,
      /\bcode (?:does not|doesn't) do\b/i,
    );
  });

  it('still holds a ticked box as a claim, not evidence: regression test', () => {
    assert.match(text, /a ticked box is a claim, not evidence/);
  });

  it('keeps its sections as they are: regression test', () => {
    for (const heading of [
      'Each item, built or not.',
      'Built but not asked for.',
      'No checklist.',
    ]) {
      assert.ok(text.includes(`**${heading}**`), heading);
    }
  });
});

describe('the test-design lens names the missing test for each kind (order #1748)', () => {
  const text = lens('test-design');
  const missing = text
    .split('\n')
    .filter((line) => /\bmissing test/i.test(line))
    .join('\n');

  for (const [kind, pattern] of [
    ['old stored data and replay', /\breplay|\bold stored|\bstored data/i],
    ['the order of reads, races and locks', /\braces?\b|\blocks?\b/i],
    ['size and growth', /\bgrow|\bcap\b/i],
    ['text reaching GitHub, a path or a command', /\bfilters?\b/i],
    ['a checkbox or doneWhen left unmet', /\bcheckbox|\bunmet\b|\bdoneWhen\b/i],
    ['a run of several steps that must still end', /\bseveral steps\b/i],
  ] as const) {
    it(`names the missing test for ${kind}`, () => {
      assert.ok(missing, 'no line names a missing test');
      assert.match(missing, pattern);
    });
  }

  it('still says a new test that fails at HEAD before the code exists is no finding by itself: regression test', () => {
    assert.match(text, /that failure is never a finding by itself/);
  });

  it('keeps its sections as they are: regression test', () => {
    for (const heading of [
      'Tests that cannot fail.',
      'Red for the wrong reason.',
      'Regression tests.',
      'Behaviour coverage.',
    ]) {
      assert.ok(text.includes(`**${heading}**`), heading);
    }
  });

  it("names no example only Foedrum's own code has (order #1844)", () => {
    assert.match(text, /^# Lens: test design$/m);
    assert.doesNotMatch(
      text,
      /\bwithoutSecrets\b|test\/helpers\/|\bparallel group|\bchooses proposals/i,
    );
  });
});

describe('no lens asks the Taster for a git command to prove a finding (order #1843)', () => {
  const lensDir = join(FOEDRUM_DEFAULTS, 'lenses', 'diff');
  const proofSections = readdirSync(lensDir)
    .filter((name) => name.endsWith('.md'))
    .map((name) => ({
      name,
      section: /^## How to prove it$([\s\S]*?)(?=^## |(?![\s\S]))/m.exec(
        readFileSync(join(lensDir, name), 'utf8'),
      )?.[1],
    }))
    .filter(({ section }) => section !== undefined);

  it('reads the How to prove it section of correctness and security', () => {
    assert.deepEqual(
      proofSections.map(({ name }) => name),
      ['correctness.md', 'security.md'],
    );
  });

  for (const { name, section } of proofSections) {
    it(`the ${name} section names no git command`, () => {
      assert.doesNotMatch(section ?? '', /\bgit (?:grep|log|ls-files|ls-tree|show|blame)\b|`git\b/);
    });
  }
});

describe('the writing brewers name the kinds as things to get right before they end (order #1748)', () => {
  const kinds = [
    ['old stored data and replay', /\breplay/i],
    ['races and locks', /\braces?\b/i],
    ['size and growth with no cap', /\bgrow/i],
    ['text reaching GitHub without the filter for secrets', /\bfilter for secrets\b/i],
    ['the order checkboxes and the plan doneWhen left unmet', /\bcheckbox/i],
    ['a run of several steps that must still end', /\bseveral steps\b/i],
  ] as const;

  for (const name of ['cellarman', 'gauger']) {
    const text = brewer(name);
    const body = bodyOf(text);

    for (const [kind, pattern] of kinds) {
      it(`the ${name} prompt names ${kind}`, () => {
        assert.match(body, pattern);
      });
    }

    it(`the ${name} prompt names no example only Foedrum's own code has`, () => {
      assert.match(body, /\bfilter for secrets\b/i);
      assert.doesNotMatch(body, /\bwithoutSecrets\b|\bparallel group|\bchooses proposals/i);
    });

    it(`the ${name} prompt holds every kind under one rule whose lead or heading says before you end`, () => {
      const scope = beforeYouEndScope(body);
      for (const [kind, pattern] of kinds) {
        assert.match(scope, pattern, `the rule that says before you end does not name ${kind}`);
      }
    });
  }

  it('raises the version of the Cellarman, whose prompt changed', () => {
    assert.ok(Number(/"version": (\d+)/.exec(brewer('cellarman'))?.[1]) > 37);
  });

  it('raises the version of the Gauger, whose prompt changed', () => {
    assert.ok(Number(/"version": (\d+)/.exec(brewer('gauger'))?.[1]) > 30);
  });

  it('the Gauger still has its stubs throw not implemented: regression test', () => {
    assert.match(brewer('gauger'), /\*\*Stubs throw `not implemented`\.\*\*/);
  });

  it('the Cellarman still keeps the Gauger tests: regression test', () => {
    assert.match(brewer('cellarman'), /\*\*Keep the Gauger's tests\.\*\*/);
  });
});

describe('the tasting page says what each default lens looks for (order #1748)', () => {
  const lines = tastingDoc.split('\n');

  for (const [name, pattern] of [
    ['correctness', /correctness/i],
    ['security', /security/i],
    ['cross-platform', /cross-platform/i],
    ['design conformance', /design[- ]conformance/i],
    ['test design', /test[- ]design/i],
    ['necessity', /necessity/i],
    ['acceptance', /acceptance/i],
  ] as const) {
    it(`has a line that says what the ${name} lens looks for`, () => {
      assert.ok(
        lines.some((line) => pattern.test(line) && /\blooks? for\b/i.test(line)),
        name,
      );
    });
  }

  it('says correctness looks for old stored data and replay, and for races and locks', () => {
    assert.ok(lineWith(tastingDoc, /correctness/i, /\breplay/i, /\braces?\b|\blocks?\b/i));
  });

  it('says security looks for text reaching GitHub without the repository filter for secrets', () => {
    assert.ok(lineWith(tastingDoc, /security/i, /\bfilter for secrets\b/i));
    const lensLines = lines.filter((line) => /\blooks? for\b/i.test(line)).join('\n');
    assert.doesNotMatch(lensLines, /\bwithoutSecrets\b|\bparallel group/);
  });

  it('says acceptance names each unmet checkbox and doneWhen', () => {
    assert.ok(lineWith(tastingDoc, /acceptance/i, /\bunmet\b/));
  });

  it('says test design names the missing test for each kind', () => {
    assert.ok(lineWith(tastingDoc, /test[- ]design/i, /\bmissing test/i));
  });

  it('still lists the seven default diff lenses: regression test', () => {
    assert.ok(
      lineWith(
        tastingDoc,
        /correctness, security, cross-platform, design conformance, test design, necessity, acceptance/,
      ),
    );
  });
});

describe('a new ADR records the kinds the lenses name (order #1748)', () => {
  const adrDir = join(docsDir, 'adr');
  const adrs = readdirSync(adrDir)
    .filter((name) => name.endsWith('.md') && name !== 'README.md')
    .map((name) => ({ name, text: readFileSync(join(adrDir, name), 'utf8') }));

  it('cites the pull requests the review sent back and the records it relates to', () => {
    const found = adrs.filter(({ text }) =>
      [/#1625\b/, /#1634\b/, /#1655\b/, /#1664\b/, /ADR 0354|\/0354-/, /ADR 0432|\/0432-/].every(
        (pattern) => pattern.test(text),
      ),
    );
    assert.equal(found.length, 1, found.map(({ name }) => name).join(', '));
    assert.match(found[0]?.text ?? '', /Status: Accepted/);
  });
});
