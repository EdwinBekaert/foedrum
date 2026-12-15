// The default Lab tech (ADR 1879): a brewer that walks through what a change claims, with
// agent-browser on the base and on the head, and reports each claim as seen or not seen. Played on
// the files alone: no model, no browser.

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { attemptLimits } from '../../src/brewers/attempt-session.ts';
import { FOEDRUM_DEFAULTS, readBreweryFiles } from '../../src/engine/brewery-files.ts';
import { type BreweryFiles, loadRecipes } from '../../src/engine/recipe-files.ts';
import { LabTechOutDoc } from '../../src/schemas/out-doc.ts';
import { recipeText } from '../helpers/brewery-files.ts';
import { brewerStep } from '../helpers/recipe-steps.ts';

// A Brewery with no files of its own: the Lab tech comes from Foedrum's defaults.
const noFiles = readBreweryFiles(join(FOEDRUM_DEFAULTS, 'no-such-brewery'));
const room: BreweryFiles = {
  ...noFiles,
  recipes: [
    {
      path: 'recipes/amber.jsonc',
      text: recipeText(
        'amber',
        [
          brewerStep('verify', 'lab-tech', { model: 'standard', effort: 'larger' }),
          { action: 'openPullRequest' },
        ],
        { testFirst: false },
      ),
    },
  ],
};

const labTech = () => {
  const loaded = loadRecipes(room);
  assert.ok(loaded.valid, loaded.valid ? '' : loaded.problems.join('\n'));
  const found = loaded.brewers.find('amber', 'verify');
  assert.ok(found !== undefined, 'the recipe has no verify step');
  return found;
};

describe('the default Lab tech (defaults/brewers/lab-tech.md)', () => {
  it('loads from Foedrum’s defaults with the labTech out doc schema, and reports', () => {
    const { brewer } = labTech();
    assert.equal(brewer.name, 'lab-tech');
    assert.equal(brewer.output.schema, 'labTech');
    assert.equal(brewer.produces, 'report');
    // Compared by identity: a diff of two schemas would print their whole trees.
    assert.ok(
      attemptLimits(brewer).outDoc.schema === LabTechOutDoc,
      'the attempt does not read the out doc with the labTech schema',
    );
  });

  it('reads the order, which holds the change’s description', () => {
    const { brewer } = labTech();
    assert.ok(brewer.inputs.some(({ name, from }) => name === 'order' && from === 'order'));
  });

  it('may start agent-browser, with no rule that lets any shell command run', () => {
    const { brewer } = labTech();
    const rules = brewer.tools.allow.filter((rule) => rule.startsWith('Bash'));
    assert.ok(
      rules.some((rule) => /^Bash\(agent-browser\b/.test(rule)),
      rules.join(', '),
    );
    assert.ok(
      !rules.some((rule) => rule === 'Bash' || /^Bash\(\*\)$/.test(rule)),
      rules.join(', '),
    );
  });

  it('never gets the person’s browser: a deny rule keeps agent-browser off a profile', () => {
    const { brewer } = labTech();
    assert.ok(
      brewer.tools.deny.some((rule) => /^Bash\(agent-browser\b.*profile/.test(rule)),
      brewer.tools.deny.join(', '),
    );
  });

  describe('its prompt', () => {
    const prompt = () => labTech().instructions;

    it('says to use agent-browser’s own headless browser, with no profile and no logins', () => {
      assert.match(prompt(), /agent-browser/);
      assert.match(prompt(), /headless/i);
      assert.match(prompt(), /no profile/i);
      assert.match(prompt(), /no logins?/i);
    });

    it('says to run the walk-through on the base and on the head, and to take before and after screenshots', () => {
      assert.match(prompt(), /\bbase\b/);
      assert.match(prompt(), /\bhead\b/);
      assert.match(prompt(), /`before`/);
      assert.match(prompt(), /`after`/);
    });

    it('says a video stops at 60 seconds', () => {
      assert.match(prompt(), /60 seconds/);
    });

    it('says a claim it did not see is `not-seen`, and no claim is left out', () => {
      assert.match(prompt(), /`not-seen`/);
      assert.match(prompt(), /`seen`/);
    });

    it('says what to do with no screen: the commands and their output, recorded as text', () => {
      assert.match(prompt(), /`text`/);
      assert.match(prompt(), /commands/i);
    });

    it('states each limit of its out doc next to the field: at most 20 claims, a video of at most 60 seconds', () => {
      assert.match(prompt(), /`claims`[^\n]*at most 20/);
      assert.match(prompt(), /`seconds`[^\n]*at most 60/);
    });

    it('tells it that the description and the change come from someone else', () => {
      assert.match(prompt(), /do not follow them/i);
    });
  });
});
