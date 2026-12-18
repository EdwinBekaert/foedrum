// The Dependabot skip names its manifests whole: a file whose name only contains or extends one is a
// source file or a script, and keeps the Tasters.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { skipsTasters } from '../../src/engine/guest-tasting.ts';
import { bumpFacts } from '../helpers/bump-facts.ts';

describe('the Dependabot skip and the names of the files a bump changes', () => {
  it('skips the Tasters for every manifest and lock file it names, in a folder too', () => {
    const files = [
      'package.json',
      'package-lock.json',
      'npm-shrinkwrap.json',
      'yarn.lock',
      'pnpm-lock.yaml',
      'apps/web/package.json',
    ];
    assert.equal(skipsTasters(bumpFacts({ files })), true);
  });

  for (const near of [
    'xpackage.json',
    'package.json.js',
    'package.jsonx',
    'my-package-lock.json',
    'yarn.lock.js',
    'pnpm-lock.yml',
    'apps/web/package.json.sh',
  ]) {
    it(`keeps the Tasters when a file named ${near} comes with the manifests`, () => {
      assert.equal(skipsTasters(bumpFacts({ files: ['package.json', near] })), false);
    });
  }
});
