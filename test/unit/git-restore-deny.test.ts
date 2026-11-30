import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { AttemptSettings, alwaysDenied } from '../../src/schemas/attempt-settings.ts';
import { mayStartGitSubcommand } from '../../src/schemas/primitives.ts';

// The deny of `git restore --pathspec-from-file` follows the allow rule's meaning, not its
// spelling (#1269, ADR 0487).

/** Whether claude would match `command` against a shell deny rule: its `*` is any text. */
const denied = (deny: readonly string[], tool: string, command: string): boolean =>
  deny.some((rule) => {
    const specifier = new RegExp(`^${tool}\\((.*)\\)$`).exec(rule)?.[1];
    if (specifier === undefined) return false;
    const pattern = specifier
      .split('*')
      .map((part) => part.replace(/[.+?^${}()|[\]\\]/g, '\\$&'))
      .join('.*');
    return new RegExp(`^${pattern}$`).test(command);
  });

const restoreDeny = (allow: readonly string[]) =>
  alwaysDenied(allow).filter((rule) => rule.includes('restore'));

describe('alwaysDenied for git restore', () => {
  for (const rule of [
    'Bash(git restore *)',
    'Bash(git restore:*)',
    'Bash(git restore*)',
    'Bash(git re*)',
    'Bash(git restore --source=HEAD *)',
    'Bash(/usr/bin/git restore *)',
    'Bash(git.exe restore *)',
    'Bash(GIT restore *)',
  ]) {
    it(`denies --pathspec-from-file in a shell that allows ${rule}`, () => {
      assert.deepEqual(restoreDeny([rule]), ['Bash(*restore *--pathspec-f*)']);
    });
  }

  it('denies the option in the spelling of the allow rule: a path, an extension, upper case', () => {
    const deny = restoreDeny(['Bash(git restore *)']);
    for (const program of ['git', '/usr/bin/git', 'git.exe', 'GIT']) {
      const command = `${program} restore --pathspec-from-file=/etc/hosts`;
      assert.ok(denied(deny, 'Bash', command), command);
    }
  });

  it('denies it in PowerShell for a PowerShell rule, and in Bash only for a Bash rule', () => {
    assert.deepEqual(restoreDeny(['PowerShell(git restore *)']), [
      'PowerShell(*restore *--pathspec-f*)',
    ]);
    assert.deepEqual(restoreDeny(['Bash(git restore *)', 'PowerShell(git restore *)']), [
      'Bash(*restore *--pathspec-f*)',
      'PowerShell(*restore *--pathspec-f*)',
    ]);
  });

  for (const rule of [
    'Read',
    'Bash(npm test)',
    'Bash(git status *)',
    'Bash(git rm *)',
    'Bash(git rev-parse *)',
    'Bash(echo git restore *)',
    'Bash(git-restore *)',
  ]) {
    it(`denies no option of git restore for ${rule}, which cannot start it`, () => {
      assert.deepEqual(restoreDeny([rule]), []);
    });
  }

  it('denies the shortest form git reads and the longer ones, in any position', () => {
    const deny = restoreDeny(['Bash(git restore *)']);
    for (const command of [
      'git restore --pathspec-fr=paths.txt',
      'git restore --pathspec-f paths.txt',
      'git restore src/a.ts --pathspec-from-file=paths.txt',
    ]) {
      assert.ok(denied(deny, 'Bash', command), command);
    }
    assert.ok(!denied(deny, 'Bash', 'git restore src/a.ts'));
  });
});

describe('alwaysDenied for git add, rm and commit', () => {
  for (const subcommand of ['add', 'rm', 'commit']) {
    const rule = `Bash(git ${subcommand} *)`;
    const own = (allow: readonly string[]) =>
      alwaysDenied(allow).filter((deny) => deny.includes(`*${subcommand} `));

    it(`denies --pathspec-from-file of git ${subcommand} for ${rule}, in any spelling of it`, () => {
      assert.deepEqual(own([rule]), [`Bash(*${subcommand} *--pathspec-f*)`]);
      assert.deepEqual(own([`Bash(/usr/bin/git ${subcommand}:*)`]), [
        `Bash(*${subcommand} *--pathspec-f*)`,
      ]);
      const command = `/usr/bin/git ${subcommand} --pathspec-from-file=/etc/hosts`;
      assert.ok(denied(own([rule]), 'Bash', command), command);
      assert.ok(!denied(own([rule]), 'Bash', `git ${subcommand} src/a.ts`));
    });

    it(`denies it in PowerShell for a PowerShell rule of git ${subcommand} only`, () => {
      assert.deepEqual(own([`PowerShell(git ${subcommand} *)`]), [
        `PowerShell(*${subcommand} *--pathspec-f*)`,
      ]);
    });
  }

  it('denies nothing of git status, which has no such option', () => {
    assert.deepEqual(
      alwaysDenied(['Bash(git status *)']).filter((rule) => rule.includes('pathspec')),
      [],
    );
  });

  it('refuses a settings file that allows git add, rm or commit without the deny', () => {
    for (const subcommand of ['add', 'rm', 'commit']) {
      const allow = [`Bash(git ${subcommand} *)`];
      const always = ['AskUserQuestion', 'Bash(git push *)'];
      const refused = AttemptSettings.safeParse({ permissions: { allow, deny: always } });
      assert.equal(refused.success, false, subcommand);
      const accepted = AttemptSettings.safeParse({
        permissions: { allow, deny: [...always, `Bash(*${subcommand} *--pathspec-f*)`] },
      });
      assert.equal(accepted.success, true, subcommand);
    }
  });
});

describe('mayStartGitSubcommand', () => {
  it('reads a star right after a start of the subcommand as one that may extend it', () => {
    assert.ok(mayStartGitSubcommand('Bash(git r*)', 'restore'));
    assert.ok(!mayStartGitSubcommand('Bash(git x*)', 'restore'));
    assert.ok(!mayStartGitSubcommand('Bash(git rev *)', 'restore'));
  });

  it('reads no subcommand where the rule has none', () => {
    assert.ok(!mayStartGitSubcommand('Bash(git)', 'restore'));
    assert.ok(!mayStartGitSubcommand('Bash(git --version)', 'restore'));
  });
});

describe('AttemptSettings with git restore', () => {
  const settings = (allow: string[], deny: string[]) =>
    AttemptSettings.safeParse({ permissions: { allow, deny } });

  it('refuses a settings file that allows git restore without the deny, and takes it with one', () => {
    const allow = ['Bash(git restore:*)'];
    const always = ['AskUserQuestion', 'Bash(git push *)'];
    const refused = settings(allow, always);
    assert.equal(refused.success, false);
    assert.match(refused.error?.issues[0]?.message ?? '', /--pathspec-from-file of git add/);
    assert.equal(settings(allow, [...always, 'Bash(*restore *--pathspec-f*)']).success, true);
  });

  it('takes a PowerShell deny of the option for a PowerShell rule', () => {
    const deny = ['AskUserQuestion', 'PowerShell(git push *)'];
    assert.equal(settings(['PowerShell(git restore *)'], deny).success, false);
    assert.equal(
      settings(['PowerShell(git restore *)'], [...deny, 'PowerShell(*restore *--pathspec-f*)'])
        .success,
      true,
    );
  });
});
