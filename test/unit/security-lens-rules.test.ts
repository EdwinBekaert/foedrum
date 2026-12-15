// The sharper security lens (order #1331): the default diff lens names the attack classes an
// agent tool's checklist left out, says what counts as a finding, holds a missing second defence
// to a hardening note, sends a finding on to a search for the same bug elsewhere, lets prompt
// injection count only when code acts on the text, and asks for the impact in one line. Read from
// the default files as they ship, in the style of review-kinds-in-prompts.test.ts.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { FOEDRUM_DEFAULTS } from '../../src/engine/brewery-files.ts';

const text = readFileSync(join(FOEDRUM_DEFAULTS, 'lenses', 'diff', 'security.md'), 'utf8');
const tastingDoc = readFileSync(
  join(FOEDRUM_DEFAULTS, '..', 'docs', 'design', 'recipes', 'tasting.md'),
  'utf8',
);

/** The lines of the section under `## heading`, up to the next `## ` heading. */
function sectionOf(source: string, heading: string): string[] {
  const lines = source.split('\n');
  const start = lines.findIndex((line) => line === `## ${heading}`);
  assert.ok(start >= 0, `no section ${heading}`);
  const rest = lines.slice(start + 1);
  const end = rest.findIndex((line) => line.startsWith('## '));
  return end < 0 ? rest : rest.slice(0, end);
}

/** The first line of `lines` that matches every pattern. */
const lineWith = (lines: readonly string[], ...patterns: RegExp[]): string | undefined =>
  lines.find((line) => patterns.every((pattern) => pattern.test(line)));

/** A line that names a class or a rule is a pointer, not a page. */
const ONE_LINE = 400;

describe('the security lens names the attack classes an agent tool checklist left out (order #1331)', () => {
  const lookFor = sectionOf(text, 'Look for');

  for (const [name, ...patterns] of [
    ['access control', /access control|authori[sz]/i],
    ['server-side request forgery', /server-side request forgery|\bSSRF\b/i],
    ['cross-site scripting', /cross-site scripting|\bXSS\b/i],
    ['cross-site request forgery', /cross-site request forgery|\bCSRF\b/i],
    ['unsafe deserialization', /deserial/i],
    ['races an attacker can reach', /\braces?\b/i, /\battacker\b/i],
    ['injection into GitHub Actions workflows', /GitHub Actions/, /\binject/i],
  ] as const) {
    it(`has one line under Look for on ${name}`, () => {
      const line = lineWith(lookFor, ...(patterns as readonly RegExp[]));
      assert.ok(line, `no line under Look for names ${name}`);
      assert.ok(line.length <= ONE_LINE, `the line for ${name} is ${line.length} characters`);
    });
  }

  it('keeps the classes it had: regression test', () => {
    for (const heading of ['Command execution.', 'Paths.', 'Secrets.', 'Validation.']) {
      assert.ok(
        lookFor.some((line) => line.startsWith(`**${heading}**`)),
        heading,
      );
    }
  });
});

describe('the security lens says what counts as a finding (order #1331)', () => {
  it('asks for an attacker-controlled input, a path to the flaw, no defence on it and an effect that matters', () => {
    const line = lineWith(
      text.split('\n'),
      /attacker-controlled input/i,
      /\bpath\b/i,
      /\bdefen[cs]e\b/i,
      /\beffect\b/i,
    );
    assert.ok(line, 'no line names the four things a finding needs');
    assert.ok(line.length <= ONE_LINE * 2, `the line is ${line.length} characters`);
    assert.match(line, /not a finding/i, 'the line does not say a case without them is no finding');
  });

  it('still asks for a concrete attack: who controls which input and what happens: regression test', () => {
    assert.match(text, /who controls which input, what they send, and what happens/);
  });
});

describe('the security lens holds a missing second defence to a hardening note (order #1331)', () => {
  it('says a second defence missing where the first already stops the attack is a hardening note that never blocks', () => {
    const line = lineWith(
      text.split('\n'),
      /second defen[cs]e/i,
      /already stops/i,
      /hardening note/i,
      /\bnever block|\bnot block|\bnever .*blocking/i,
    );
    assert.ok(line, 'no line holds a missing second defence to a hardening note');
    assert.ok(line.length <= ONE_LINE * 2, `the line is ${line.length} characters`);
  });

  it('still calls a text built without the filter for secrets a finding: regression test', () => {
    assert.match(text, /a text built without its check is a finding/);
  });

  it('still calls a list with no cap a finding: regression test', () => {
    assert.match(
      text,
      /a list with no cap, or a fixed limit that normal growth will pass, is a finding/,
    );
  });
});

describe('the security lens searches the rest of the change for the same bug (order #1331)', () => {
  it('follows a finding with a search of the rest of the change for other cases of it', () => {
    const line = lineWith(
      sectionOf(text, 'Reporting'),
      /\bfinding\b/i,
      /\bsearch/i,
      /rest of the change/i,
      /other cases|same (?:bug|flaw|class)/i,
    );
    assert.ok(line, 'the Reporting section does not send a finding on to a search of the change');
  });

  it('asks for the search in words, not in a git command: regression test', () => {
    const proof = sectionOf(text, 'How to prove it').join('\n');
    assert.doesNotMatch(proof, /\bgit (?:grep|log|ls-files|ls-tree|show|blame)\b|`git\b/);
  });
});

describe('the security lens counts prompt injection only when code acts on the text (order #1331)', () => {
  const line = sectionOf(text, 'Look for').find((entry) =>
    entry.startsWith('**Prompt injection.**'),
  );

  it('says injected text counts only when code acts on it', () => {
    assert.ok(line, 'no Prompt injection line');
    assert.match(line, /\bonly\b/i);
    assert.match(line, /\bcode (?:acts?|acting) on\b|\bacts? on the (?:injected )?text\b/i);
  });

  it('still asks that untrusted text sent to a model is delimited and marked as data: regression test', () => {
    assert.ok(line, 'no Prompt injection line');
    assert.match(line, /clearly delimited and marked as data/);
  });
});

describe('the security lens asks for the impact in one line (order #1331)', () => {
  it('asks the finding to say in one line what an attacker gets', () => {
    const line = lineWith(
      sectionOf(text, 'Reporting'),
      /\bimpact\b/i,
      /what an attacker (?:gets|gains)/i,
      /one (?:line|sentence)|first (?:line|sentence)/i,
    );
    assert.ok(line, 'the Reporting section does not ask for the impact in one line');
  });
});

describe('the four-part test leaves out the classes that need no attacker (review of #1884)', () => {
  const reporting = sectionOf(text, 'Reporting');
  const scope = lineWith(reporting, /attacker-controlled input/i, /not a finding/i);

  it('says secrets, supply chain, data exposure and text on its way out are findings with no attacker needed', () => {
    assert.ok(scope, 'no line gives the four-part test');
    for (const name of ['Secrets', 'Supply chain', 'Data exposure', 'Model or person text']) {
      assert.ok(scope.includes(`**${name}`), `the line does not name ${name}`);
    }
    assert.match(scope, /no attacker needed/i);
  });

  it('says the second-defence note is the one exception to the four-part test', () => {
    const line = lineWith(reporting, /second defen[cs]e/i, /\bexception\b/i, /\bminor\b/);
    assert.ok(line, 'the second-defence line does not say it is the exception and `minor`');
  });

  it('says the tasting page keeps the same limit on the four-part test', () => {
    const line = lineWith(
      tastingDoc.split('\n'),
      /security/i,
      /attacker-controlled/i,
      /no attacker needed/i,
      /one exception/i,
    );
    assert.ok(line, 'no line for the security lens limits the four-part test');
  });
});

describe('the tasting page says what the security lens looks for and how it judges (order #1331)', () => {
  const lines = tastingDoc.split('\n');
  const security = lines.find((line) =>
    line.includes('[Security](../../../defaults/lenses/diff/security.md)'),
  );

  it('names the attack classes the lens now looks for', () => {
    assert.ok(security, 'no line for the security lens');
    assert.match(security, /access control/i);
    assert.match(security, /request forgery/i);
    assert.match(security, /cross-site scripting/i);
    assert.match(security, /deserializ/i);
    assert.match(security, /GitHub Actions/);
  });

  it('says what counts as a finding, the second-defence rule and the search for the same bug', () => {
    const rules = lineWith(
      lines,
      /security/i,
      /attacker-controlled/i,
      /hardening/i,
      /elsewhere|same bug/i,
    );
    assert.ok(rules, 'no line for the security lens says its finding rules');
  });

  it('says prompt injection counts only when code acts on the text', () => {
    const line = lineWith(
      lines,
      /security/i,
      /prompt injection/i,
      /\bonly when\b/i,
      /\bacts? on\b/i,
    );
    assert.ok(
      line,
      'no line for the security lens says prompt injection counts only when acted on',
    );
  });

  it('still says security looks for the filter for secrets and growth with no cap: regression test', () => {
    assert.ok(security, 'no line for the security lens');
    assert.match(security, /filter for secrets/i);
    assert.match(security, /no cap/i);
  });
});
