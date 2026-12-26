// What a Brewery turns off, where it reaches further than a recipe's steps: the sanitizer's inputs,
// lenses read together, doctor's line with empty lists, and the commands' read of foedrum.jsonc.

import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { diagnose, formatDiagnosis } from '../../src/cli/doctor.ts';
import { serveSetup } from '../../src/cli/serve-config.ts';
import { breweryRecipes, FOEDRUM_DEFAULTS } from '../../src/engine/brewery-files.ts';
import { recipeText, writerFile } from '../helpers/brewery-files.ts';
import { linux } from '../helpers/doctor-facts.ts';
import { brewerStep } from '../helpers/recipe-steps.ts';
import { brewer, config, recipe } from '../helpers/serve-brewery.ts';
import { makeTempDir, type TempDir } from '../helpers/temp-dir.ts';
import { assertLine, defaultInputs, type OwnFiles, ownCopy } from '../helpers/turned-off.ts';

const lens = (name: string) => ({
  path: `lenses/diff/${name}.md`,
  text: `# ${name}\n\nMind the ${name}.\n`,
});

const refusedLines = (turnedOff: Record<string, string[]>, own: OwnFiles): string[] => {
  const result = serveSetup(defaultInputs({ turnedOff }, own));
  return result.kind === 'refused' ? result.problems : assert.fail('the setup accepted it');
};

describe('serveSetup: a lens turned off that is read outside a single-lens step', () => {
  it('refuses turning off a lens the sanitizer reads, which no recipe names', () => {
    const shipped = readFileSync(join(FOEDRUM_DEFAULTS, 'brewers', 'sanitizer.md'), 'utf8');
    const sanitizer = {
      path: 'brewers/sanitizer.md',
      text: shipped
        .replace('"inputs": []', '"inputs": [{ "name": "rules", "from": "lens:diff/hops" }]')
        .replace('# Sanitizer', '# Sanitizer\n\n{rules}'),
    };
    const problems = refusedLines(
      { lenses: ['diff/hops'] },
      { brewers: [sanitizer], lenses: [lens('hops')] },
    );
    assertLine(problems, /\bdiff\/hops\b/, /\bsanitizer\b/);
  });

  it('counts the lenses of the brewer sanitizerBrewer names as needed, and not those of another', () => {
    /** The default sanitizer as the Brewery's `name`, reading the lens `read`. */
    const reading = (name: string, read: string) => {
      const { path, text } = ownCopy('brewers', 'sanitizer', name);
      return {
        path,
        text: text
          .replace('"inputs": []', `"inputs": [{ "name": "rules", "from": "lens:diff/${read}" }]`)
          .replace('# Sanitizer', '# Sanitizer\n\n{rules}'),
      };
    };
    const own = {
      brewers: [reading('sanitizer', 'malt'), reading('house-sanitizer', 'hops')],
      lenses: [lens('malt'), lens('hops')],
    };
    const settings = { sanitizerBrewer: 'house-sanitizer' };
    const needed = serveSetup(
      defaultInputs({ ...settings, turnedOff: { lenses: ['diff/hops'] } }, own),
    );
    assert.equal(needed.kind, 'refused');
    assertLine(
      needed.kind === 'refused' ? needed.problems : [],
      /\bdiff\/hops\b/,
      /\bhouse-sanitizer\b/,
    );
    const unused = serveSetup(
      defaultInputs(
        { ...settings, turnedOff: { lenses: ['diff/malt'], brewers: ['sanitizer'] } },
        own,
      ),
    );
    assert.equal(unused.kind, 'ready', unused.kind === 'refused' ? unused.problems.join('\n') : '');
  });

  it('refuses turning off a lens a step reads together with another', () => {
    const amber = {
      path: 'recipes/amber.jsonc',
      text: recipeText(
        'amber',
        [
          brewerStep('malting', 'roaster'),
          brewerStep('sniff', 'taster', {
            lenses: ['diff/malt', 'diff/hops'],
            onFindings: { goto: 'malting', maxRounds: 2 },
          }),
          { action: 'openPullRequest' },
        ],
        { testFirst: false },
      ),
    };
    const problems = refusedLines(
      { lenses: ['diff/hops'] },
      {
        brewers: [writerFile('roaster')],
        lenses: [lens('malt'), lens('hops')],
        recipes: [amber],
      },
    );
    assertLine(problems, /\bdiff\/hops\b/, /\bamber\b/, /\bsniff\b/);
  });
});

describe('diagnose: a turnedOff with no names', () => {
  it('has no line of what is turned off', () => {
    const { files } = defaultInputs({ turnedOff: { recipes: [] } });
    const report = formatDiagnosis(
      diagnose({ ...linux(), config: files.config, brewery: files.brewery }),
    );
    assert.doesNotMatch(report, /^Turned off\b/im);
  });
});

describe('breweryRecipes: what foedrum.jsonc turns off', () => {
  let brewery: TempDir;
  const write = (path: string, text: string): void => writeFileSync(join(brewery.path, path), text);

  beforeEach(() => {
    brewery = makeTempDir('turned-off-read');
    mkdirSync(join(brewery.path, 'recipes'));
    mkdirSync(join(brewery.path, 'brewers'));
    write('recipes/stout.jsonc', recipe);
    write('brewers/cellarman.md', brewer);
  });
  afterEach(() => brewery.remove());

  it('turns off nothing without a foedrum.jsonc', () => {
    assert.equal(breweryRecipes(brewery.path).turnedOff?.('stout'), undefined);
  });

  it('reads turnedOff also when another key of the file is wrong', () => {
    write('foedrum.jsonc', config({ concurrency: 'many', turnedOff: { recipes: ['stout'] } }));
    assert.match(breweryRecipes(brewery.path).turnedOff?.('stout') ?? '', /turned\b.*\boff\b/);
  });

  it('throws for a turnedOff it cannot read, naming the file', () => {
    write('foedrum.jsonc', config({ turnedOff: { recipes: 'stout' } }));
    assert.throws(() => breweryRecipes(brewery.path), /^Error: foedrum\.jsonc: .*turnedOff/);
  });

  it('throws for a foedrum.jsonc that is there and cannot be read', () => {
    mkdirSync(join(brewery.path, 'foedrum.jsonc'));
    assert.throws(() => breweryRecipes(brewery.path), /EISDIR/);
  });
});
