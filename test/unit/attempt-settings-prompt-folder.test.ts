// The one folder an interactive session may read besides its worktree: the folder that holds its
// prompt. The settings carry it as `permissions.additionalDirectories`, the strict schema allows
// that one folder, an absolute path, and the read block stays on beside it.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { attemptSettings, writeAttemptSettings } from '../../src/brewers/attempt-settings.ts';
import { AttemptSettings } from '../../src/brewers/claude/permissions.ts';
import { makeTempDir, type TempDir } from '../helpers/temp-dir.ts';

const promptFolder = '/root/attempt-settings/12-1/brew/1.prompt';

// The keys the types may not have, read without a type that has them.
const foldersOf = (settings: AttemptSettings): unknown =>
  (settings.permissions as { additionalDirectories?: unknown }).additionalDirectories;
const readBlockOf = (settings: AttemptSettings): unknown =>
  (settings.permissions as { blockReadsOutsideWorkingDirectories?: unknown })
    .blockReadsOutsideWorkingDirectories;

/** Settings as a file would hold them, with `folders` as the added folders. */
const filed = (folders: unknown, more: object = {}) => ({
  permissions: { allow: ['Read(./**)'], deny: ['AskUserQuestion'], additionalDirectories: folders },
  ...more,
});

/** The issues the schema finds in `settings`, as the path of each. */
const issuePaths = (settings: unknown): string[] => {
  const result = AttemptSettings.safeParse(settings);
  return result.success ? [] : result.error.issues.map(({ path }) => path.join('.'));
};

describe('the settings of an interactive attempt: its prompt folder', () => {
  it("writes the prompt's folder as the one added folder, and no other", () => {
    const settings = attemptSettings({
      allow: ['Read'],
      deny: [],
      sandbox: true,
      additionalDirectories: [promptFolder],
    });
    assert.deepEqual(foldersOf(settings), [promptFolder]);
  });

  it("keeps the read block and the sandbox on in the settings written beside the prompt's folder", () => {
    const settings = attemptSettings({
      allow: ['Read'],
      deny: [],
      sandbox: true,
      additionalDirectories: [promptFolder],
    });
    assert.deepEqual(foldersOf(settings), [promptFolder]);
    assert.equal(readBlockOf(settings), true);
    assert.equal(settings.sandbox?.enabled, true);
    assert.equal(settings.sandbox?.failIfUnavailable, true);
  });

  it('adds no other folder to the sandbox: the prompt folder is no re-opened read of the sandbox', () => {
    const settings = attemptSettings({
      allow: ['Read'],
      deny: [],
      sandbox: true,
      additionalDirectories: [promptFolder],
      toolchain: { HOME: '/home/brewer', PATH: '/home/brewer/.volta/bin:/usr/bin' },
    });
    assert.deepEqual(foldersOf(settings), [promptFolder]);
    const allowRead = settings.sandbox?.filesystem?.allowRead ?? [];
    assert.deepEqual(allowRead, ['/home/brewer/.volta']);
  });

  it('writes the added folder without a sandbox too, where there is no read block', () => {
    const settings = attemptSettings({
      allow: ['Read'],
      deny: [],
      sandbox: false,
      additionalDirectories: [promptFolder],
    });
    assert.deepEqual(foldersOf(settings), [promptFolder]);
    assert.equal(readBlockOf(settings), undefined);
  });

  it("adds no folder to a headless attempt's settings: regression test", () => {
    for (const sandbox of [true, false]) {
      const settings = attemptSettings({ allow: ['Read'], deny: [], sandbox });
      assert.equal(Object.hasOwn(settings.permissions, 'additionalDirectories'), false);
    }
  });
});

describe('the schema of the attempt settings: additionalDirectories', () => {
  it('accepts one absolute folder beside the read block and the sandbox', () => {
    const sandbox = {
      enabled: true,
      failIfUnavailable: true,
      allowUnsandboxedCommands: false,
      autoAllowBashIfSandboxed: false,
    };
    const settings = filed([promptFolder], { sandbox });
    const result = AttemptSettings.safeParse({
      ...settings,
      permissions: { ...settings.permissions, blockReadsOutsideWorkingDirectories: true },
    });
    assert.equal(result.success, true, result.success ? '' : result.error.message);
  });

  it('accepts one absolute folder in the form of a POSIX path and of a Windows path', () => {
    for (const folder of [promptFolder, 'D:\\work\\attempt-settings\\12-1\\brew\\1.prompt']) {
      const result = AttemptSettings.safeParse(filed([folder]));
      assert.equal(
        result.success,
        true,
        `${folder}: ${result.success ? '' : result.error.message}`,
      );
    }
  });

  it('refuses a folder that is not absolute, at the folder itself', () => {
    for (const folder of ['attempt-settings/12-1/brew/1.prompt', './1.prompt', '~/.foedrum', '']) {
      assert.deepEqual(
        issuePaths(filed([folder])),
        ['permissions.additionalDirectories.0'],
        folder,
      );
    }
  });

  it('refuses more than one folder, at the list', () => {
    assert.deepEqual(issuePaths(filed([promptFolder, '/root/attempt-settings/12-1/brew'])), [
      'permissions.additionalDirectories',
    ]);
  });

  it('refuses a folder that is not a text', () => {
    assert.deepEqual(issuePaths(filed([42])), ['permissions.additionalDirectories.0']);
    assert.deepEqual(issuePaths(filed(promptFolder)), ['permissions.additionalDirectories']);
  });
});

describe('writeAttemptSettings: the prompt folder', () => {
  let dir: TempDir;
  let file: string;
  beforeEach(() => {
    dir = makeTempDir('attempt-settings-prompt-folder');
    file = join(dir.path, 'settings.json');
  });
  afterEach(() => dir.remove());

  it("writes the prompt's folder in the file claude reads, beside the read block", () => {
    const settings = attemptSettings({
      allow: ['Read'],
      deny: [],
      sandbox: true,
      additionalDirectories: [promptFolder],
    });
    writeAttemptSettings(file, settings);
    const { permissions } = JSON.parse(readFileSync(file, 'utf8')) as {
      permissions: Record<string, unknown>;
    };
    assert.deepEqual(permissions.additionalDirectories, [promptFolder]);
    assert.equal(permissions.blockReadsOutsideWorkingDirectories, true);
  });
});
