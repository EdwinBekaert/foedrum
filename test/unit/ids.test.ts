import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { LensName, PathSafeId } from '../../src/schemas/ids.ts';

describe('PathSafeId', () => {
  const valid = ['b1', 'plan', 'open-pr', 'a', '7', 'step.2', 'red_proof', 'x'.repeat(64)];
  for (const id of valid) {
    it(`accepts ${id.length > 20 ? `an id of ${id.length} characters` : id}`, () => {
      assert.equal(PathSafeId.parse(id), id);
    });
  }

  // Names that Windows reserves for devices, with or without an extension, in any position.
  const reserved = ['con', 'prn', 'aux', 'nul', 'com1', 'com9', 'lpt1', 'lpt9', 'nul.txt'];
  const invalid: [string, unknown][] = [
    ['an empty id', ''],
    ['an upper-case letter', 'B1'],
    ['a slash', 'a/b'],
    ['a backslash', 'a\\b'],
    ['a colon', 'a:b'],
    ['a space', 'a b'],
    ['a quote', 'a"b'],
    ['a leading dot', '.plan'],
    ['a trailing dot', 'plan.'],
    ['a leading dash', '-plan'],
    ['a trailing dash', 'plan-'],
    ['a leading underscore', '_plan'],
    ['dot', '.'],
    ['dot dot', '..'],
    ['a letter outside ASCII', 'bière'],
    ['a newline', 'b1\n'],
    ['65 characters', 'x'.repeat(65)],
    ...reserved.map((id): [string, unknown] => [`the reserved name ${id}`, id]),
  ];
  for (const [what, value] of invalid) {
    it(`rejects ${what}`, () => {
      assert.equal(PathSafeId.safeParse(value).success, false);
    });
  }

  it('accepts names that only start like a reserved name', () => {
    for (const id of ['console', 'nully', 'com10', 'com0', 'lpt', 'auxiliary']) {
      assert.equal(PathSafeId.parse(id), id);
    }
  });
});

describe('LensName: a lens by its folder, diff/ or plan/ (ADR 0143)', () => {
  const named = (folder: string) => [
    `${folder}/security`,
    `${folder}/test-design`,
    `${folder}/a`,
    `${folder}/step.2_x`,
    `${folder}/${'x'.repeat(64)}`,
  ];

  // A Stocktaker reads through a diff/ lens: no third folder takes a lens, whatever its name.
  const code: [string, unknown][] = [
    ['a code/ lens', 'code/security'],
    ['a code/ lens named test-design', 'code/test-design'],
    ['a one-letter code/ lens', 'code/a'],
    ['a code/ lens with a dot and an underscore', 'code/step.2_x'],
    ['a code/ lens with a name of 64 characters', `code/${'x'.repeat(64)}`],
  ];
  for (const [what, value] of code) {
    it(`rejects ${what}: regression test`, () => {
      assert.equal(LensName.safeParse(value).success, false);
    });
  }

  // The name of a lens follows one rule in both folders: each of these is refused in both, the
  // controls beside the accepted names below.
  const invalid: [string, string][] = [
    ['no name after the folder', ''],
    ['an upper-case letter in the name', 'Security'],
    ['a leading dot in the name', '.security'],
    ['a trailing dash in the name', 'security-'],
    ['a name of 65 characters', 'x'.repeat(65)],
    ['a Windows device name', 'nul'],
    ['a device name with an extension', 'con.txt'],
    ['a second folder level', 'deep/security'],
    ['a newline after the name', 'security\n'],
    ['a parent folder', '..'],
    ['a space in the name', 'my lens'],
  ];
  for (const [what, name] of invalid) {
    for (const folder of ['diff', 'plan']) {
      it(`rejects ${what} in a ${folder}/ lens: regression test`, () => {
        assert.equal(LensName.safeParse(`${folder}/${name}`).success, false);
      });
    }
  }

  it('names diff/ and plan/ and no third folder in the message of a lens in no folder', () => {
    const read = LensName.safeParse('src/security');
    assert.equal(read.success, false);
    const message = read.error?.issues[0]?.message ?? '';
    assert.match(message, /diff\/<name>/);
    assert.match(message, /plan\/<name>/);
    assert.doesNotMatch(message, /code\/<name>/);
  });

  it('still accepts a diff/ and a plan/ lens: regression test', () => {
    for (const lens of [...named('diff'), ...named('plan')]) {
      assert.equal(LensName.parse(lens), lens);
    }
  });

  it('still rejects a folder that is none of diff/ or plan/: regression test', () => {
    for (const lens of [
      'src/security',
      'lenses/security',
      'security',
      'diff/',
      'plan/',
      'Code/security',
      'codes/security',
      'diff/code/security',
      'code\\security',
    ]) {
      assert.equal(LensName.safeParse(lens).success, false, lens);
    }
  });
});
