// A Windows path with a root and no drive letter is an absolute path to the schema: it is what
// `path.join('/root', …)` makes there. A drive letter with no separator after it is not.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { AttemptSettings } from '../../src/brewers/claude/permissions.ts';

const filed = (folder: string) => ({
  permissions: {
    allow: ['Read(./**)'],
    deny: ['AskUserQuestion'],
    additionalDirectories: [folder],
  },
});

describe('the added folder of the attempt settings, rooted without a drive', () => {
  it('accepts a folder that starts with a backslash root', () => {
    const result = AttemptSettings.safeParse(
      filed('\\root\\attempt-settings\\12-1\\brew\\1.prompt'),
    );
    assert.equal(result.success, true, result.success ? '' : result.error.message);
  });

  it('refuses a drive letter that no separator follows, at the folder itself', () => {
    const result = AttemptSettings.safeParse(filed('D:work'));
    assert.equal(result.success, false);
    assert.deepEqual(result.success ? [] : result.error.issues.map(({ path }) => path.join('.')), [
      'permissions.additionalDirectories.0',
    ]);
  });
});
