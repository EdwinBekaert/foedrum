// .foedrum/local.jsonc: what one machine says about a Brewery.

import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import { LocalConfig } from '../../src/schemas/local-config.ts';
import { readJsonc } from '../../src/schemas/read.ts';

const workRoot = resolve('work-root');
const clone = resolve('src', 'web');

describe('LocalConfig', () => {
  it('reads the work root and the clones, with comments', () => {
    const text = `// This machine's paths.\n${JSON.stringify({ workRoot, clones: { 'acme/web': clone } })}`;
    assert.deepEqual(readJsonc(text, LocalConfig), {
      valid: true,
      value: { workRoot, clones: { 'acme/web': clone } },
    });
  });

  it('has no clones and the default work root when it says nothing', () => {
    assert.deepEqual(LocalConfig.safeParse({}).data, { clones: {} });
  });

  it('refuses a relative work root or clone, which would depend on the folder serve runs in', () => {
    assert.equal(LocalConfig.safeParse({ workRoot: 'work' }).success, false);
    assert.equal(LocalConfig.safeParse({ clones: { 'acme/web': '../web' } }).success, false);
  });

  it('refuses a path rooted on no drive on Windows, which depends on the drive serve runs on', {
    skip: process.platform !== 'win32' && 'a path without a drive is relative only on Windows',
  }, () => {
    for (const path of ['\\work', '/srv/foedrum']) {
      assert.equal(LocalConfig.safeParse({ workRoot: path }).success, false, path);
      assert.equal(LocalConfig.safeParse({ clones: { 'acme/web': path } }).success, false, path);
    }
    for (const path of ['C:\\work', 'd:/work', '\\\\server\\share\\work']) {
      assert.equal(LocalConfig.safeParse({ workRoot: path }).success, true, path);
    }
  });

  it('refuses a clone of a repository that is not owner/name, and unknown fields', () => {
    assert.equal(LocalConfig.safeParse({ clones: { web: clone } }).success, false);
    assert.equal(LocalConfig.safeParse({ workroot: workRoot }).success, false);
  });

  /** The paths of the problems of `fields`, each with dots between its parts. */
  const refusedAt = (fields: Record<string, unknown>): string[] =>
    LocalConfig.safeParse(fields).error?.issues.map(({ path }) => path.join('.')) ?? [];

  it('reads a notify command, one line or a line for each platform', () => {
    for (const notify of ['notify-send -a Foedrum', { run: 'send', windows: 'send.cmd' }]) {
      assert.deepStrictEqual(LocalConfig.safeParse({ notify }).data, { clones: {}, notify });
    }
  });

  it('refuses a notify command of more than one line', () => {
    assert.deepStrictEqual(refusedAt({ notify: 'send' }), []);
    assert.deepStrictEqual(refusedAt({ notify: 'send\nrm -rf /' }), ['notify']);
    assert.deepStrictEqual(refusedAt({ notify: { run: 'send', windows: 'send.cmd' } }), []);
    assert.deepStrictEqual(refusedAt({ notify: { run: 'send', windows: 'a\nb' } }), [
      'notify.windows',
    ]);
  });

  it('reads quiet hours from one local time to another', () => {
    const quietHours = { from: '22:00', to: '07:00' };
    assert.deepStrictEqual(LocalConfig.safeParse({ quietHours }).data, { clones: {}, quietHours });
  });

  it('refuses quiet hours without both ends, each a time of day', () => {
    assert.deepStrictEqual(refusedAt({ quietHours: { from: '00:00', to: '23:59' } }), []);
    assert.deepStrictEqual(refusedAt({ quietHours: { from: '24:00', to: '07:00' } }), [
      'quietHours.from',
    ]);
    assert.deepStrictEqual(refusedAt({ quietHours: { from: '22:00' } }), ['quietHours.to']);
  });
});
