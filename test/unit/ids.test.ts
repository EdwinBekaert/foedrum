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

describe('LensName: a lens by its folder, diff/, plan/ or code/ (ADR 0143)', () => {
  const named = (folder: string) => [
    `${folder}/security`,
    `${folder}/test-design`,
    `${folder}/a`,
    `${folder}/step.2_x`,
    `${folder}/${'x'.repeat(64)}`,
  ];

  for (const lens of named('code')) {
    it(`accepts the code/ lens ${lens.length > 24 ? `with a name of ${lens.length - 5} characters` : lens}`, () => {
      assert.equal(LensName.parse(lens), lens);
    });
  }

  // The name of a code/ lens follows the rule of a diff/ or plan/ one. Each of these is refused
  // before the folder is added too: the controls beside the acceptance above.
  const invalid: [string, unknown][] = [
    ['no name after code/', 'code/'],
    ['the folder alone', 'code'],
    ['an upper-case letter in the name', 'code/Security'],
    ['a leading dot in the name', 'code/.security'],
    ['a trailing dash in the name', 'code/security-'],
    ['a name of 65 characters', `code/${'x'.repeat(65)}`],
    ['a Windows device name', 'code/nul'],
    ['a device name with an extension', 'code/con.txt'],
    ['a second folder level', 'code/deep/security'],
    ['a backslash for the slash', 'code\\security'],
    ['a newline after the name', 'code/security\n'],
    ['a parent folder', 'code/..'],
    ['an upper-case folder', 'Code/security'],
    ['a code/ folder further down', 'diff/code/security'],
    ['a code- folder that only starts like it', 'codes/security'],
    ['a code/ lens with a space', 'code/my lens'],
  ];
  for (const [what, value] of invalid) {
    it(`rejects ${what}: regression test`, () => {
      assert.equal(LensName.safeParse(value).success, false);
    });
  }

  it('names the code/ folder in the message of a lens in no folder', () => {
    const read = LensName.safeParse('src/security');
    assert.equal(read.success, false);
    assert.match(read.error?.issues[0]?.message ?? '', /code\/<name>/);
  });

  // Regression tests: what the two folders took before the code/ folder stays.
  it('still accepts a diff/ and a plan/ lens: regression test', () => {
    for (const lens of [...named('diff'), ...named('plan')]) {
      assert.equal(LensName.parse(lens), lens);
    }
  });

  it('still rejects a folder that is none of diff/, plan/ or code/: regression test', () => {
    for (const lens of ['src/security', 'lenses/security', 'security', 'diff/', 'plan/']) {
      assert.equal(LensName.safeParse(lens).success, false, lens);
    }
  });
});
