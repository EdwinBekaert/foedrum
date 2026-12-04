// Path globs matched against paths as git names them (ADR 0201, ADR 0274): a wildcard also matches
// a name that starts with a dot, and a dot the glob writes matches only a dot.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { matchesWithDots } from '../../src/engine/path-globs.ts';

describe('matchesWithDots', () => {
  it('matches a plain path by the glob alone: regression test', () => {
    assert.equal(matchesWithDots('src/auth/login.ts', 'src/auth/**'), true);
    assert.equal(matchesWithDots('src/auth/login.ts', 'src/auth/login.ts'), true);
    assert.equal(matchesWithDots('src/auth/deep/login.ts', '**/*.ts'), true);
  });

  it('does not match a path outside the glob: regression test', () => {
    assert.equal(matchesWithDots('src/other/login.ts', 'src/auth/**'), false);
    assert.equal(matchesWithDots('src/auth/login.js', '**/*.ts'), false);
  });

  it('matches a dotfile under a folder a wildcard covers: regression test', () => {
    assert.equal(matchesWithDots('src/auth/.env', 'src/auth/**'), true);
    assert.equal(matchesWithDots('src/auth/deep/.env', 'src/auth/**'), true);
  });

  it('matches a dotfile at the root, and a dotted folder, by a wildcard: regression test', () => {
    assert.equal(matchesWithDots('.env', '*'), true);
    assert.equal(matchesWithDots('.github/workflows/ci.yml', '**'), true);
    assert.equal(matchesWithDots('config/.hidden/key.pem', 'config/*/*.pem'), true);
    assert.equal(matchesWithDots('keys/.old.pem', '**/*.pem'), true);
  });

  it('matches a name by the dot the glob writes: regression test', () => {
    assert.equal(matchesWithDots('.env', '.env'), true);
    assert.equal(matchesWithDots('.env.local', '.env*'), true);
    assert.equal(matchesWithDots('app/.npmrc', 'app/.npmrc'), true);
  });

  it('matches a dot the glob writes inside braces only as a dot: regression test', () => {
    assert.equal(matchesWithDots('.env', '{.env,.npmrc}'), true);
    assert.equal(matchesWithDots('.npmrc', '{.env,.npmrc}'), true);
    assert.equal(matchesWithDots('env', '{.env,.npmrc}'), false);
    assert.equal(matchesWithDots('npmrc', '{.env,.npmrc}'), false);
  });

  it('matches a dot the glob writes inside a class only as a dot: regression test', () => {
    assert.equal(matchesWithDots('.env', '[.]env'), true);
    assert.equal(matchesWithDots('xenv', '[.]env'), false);
  });

  it('does not let a wildcard stand for the dot the glob writes: regression test', () => {
    assert.equal(matchesWithDots('.env', '*.env'), false);
    assert.equal(matchesWithDots('prod.env', '*.env'), true);
    assert.equal(matchesWithDots('xenv', '.env*'), false);
  });

  it('does not match a dotfile in another folder: regression test', () => {
    assert.equal(matchesWithDots('src/other/.env', 'src/auth/**'), false);
  });
});
