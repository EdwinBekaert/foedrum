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
    // Only its `--pathspec-from-file` deny: git commit has two more, for its message (#1298).
    const own = (allow: readonly string[]) =>
      alwaysDenied(allow).filter(
        (deny) => deny.includes(`*${subcommand} `) && deny.includes('pathspec'),
      );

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
      if (subcommand === 'commit') {
        assert.ok(denied(alwaysDenied(allow), 'Bash', 'git commit --file=msg.txt'));
        assert.ok(denied(alwaysDenied(allow), 'Bash', 'git commit --template=tpl.txt'));
      }
      // git commit also needs the denies of its message files (#1298): the ones the schema asks for.
      const accepted = AttemptSettings.safeParse({
        permissions: {
          allow,
          deny: [...always, `Bash(*${subcommand} *--pathspec-f*)`, ...alwaysDenied(allow)],
        },
      });
      assert.equal(accepted.success, true, subcommand);
    }
  });
});

// #1298: `git commit -F <file>` and `-t <file>` read a file the brewer names, outside the worktree
// too, into a commit message the engine pushes, so they are denied like `--pathspec-from-file`.
describe('alwaysDenied for git commit --file and --template (#1298)', () => {
  const FILE_SPELLINGS = [
    'git commit -F msg.txt',
    'git commit -Fmsg.txt',
    'git commit -F -',
    'git commit -F /etc/hosts',
    'git commit -aF msg.txt',
    'git commit -m subject -F msg.txt',
    'git commit --file=msg.txt',
    'git commit --file msg.txt',
    'git commit --file=/etc/hosts',
    'git commit --fi=msg.txt',
    'git commit --fil msg.txt',
    'git commit -m subject --file=msg.txt',
  ];
  const TEMPLATE_SPELLINGS = [
    'git commit -t tpl.txt',
    'git commit -ttpl.txt',
    'git commit -at tpl.txt',
    'git commit -t /etc/hosts',
    'git commit -m subject -t tpl.txt',
    'git commit --template=tpl.txt',
    'git commit --template tpl.txt',
    'git commit --template=/etc/hosts',
    'git commit --te=tpl.txt',
    'git commit --tem tpl.txt',
    'git commit --templ=tpl.txt',
  ];

  for (const shell of ['Bash', 'PowerShell']) {
    for (const command of [...FILE_SPELLINGS, ...TEMPLATE_SPELLINGS]) {
      it(`denies ${command} in ${shell} for a ${shell} rule of git commit`, () => {
        const deny = alwaysDenied([`${shell}(git commit *)`]);
        assert.ok(denied(deny, shell, command), command);
      });
    }
  }

  it('denies the options in the spelling of the allow rule: a path, an extension, upper case', () => {
    for (const rule of [
      'Bash(git commit:*)',
      'Bash(git commit*)',
      'Bash(git comm*)',
      'Bash(/usr/bin/git commit *)',
      'Bash(git.exe commit *)',
      'Bash(GIT commit *)',
    ]) {
      const deny = alwaysDenied([rule]);
      for (const program of ['git', '/usr/bin/git', 'git.exe', 'GIT']) {
        for (const option of ['-F msg.txt', '--file=msg.txt', '-t tpl.txt', '--template=tpl.txt']) {
          const command = `${program} commit ${option}`;
          assert.ok(denied(deny, 'Bash', command), `${rule}: ${command}`);
        }
      }
    }
  });

  it('denies them in PowerShell only for a PowerShell rule, and in Bash only for a Bash rule', () => {
    const powerShell = alwaysDenied(['PowerShell(git commit *)']);
    assert.ok(denied(powerShell, 'PowerShell', 'git commit -F msg.txt'));
    assert.ok(denied(powerShell, 'PowerShell', 'git commit --template=tpl.txt'));
    assert.ok(!denied(powerShell, 'Bash', 'git commit -F msg.txt'));
    const bash = alwaysDenied(['Bash(git commit *)']);
    assert.ok(denied(bash, 'Bash', 'git commit -F msg.txt'));
    assert.ok(!denied(bash, 'PowerShell', 'git commit -F msg.txt'));
  });

  it('refuses a settings file that allows git commit with its --pathspec-from-file deny only', () => {
    const refused = AttemptSettings.safeParse({
      permissions: {
        allow: ['Bash(git commit *)'],
        deny: ['AskUserQuestion', 'Bash(git push *)', 'Bash(*commit *--pathspec-f*)'],
      },
    });
    assert.equal(refused.success, false);
    assert.equal(refused.error?.issues.length, 1);
    assert.deepEqual(refused.error?.issues[0]?.path, []);
    assert.match(refused.error?.issues[0]?.message ?? '', /--file/);
    assert.match(refused.error?.issues[0]?.message ?? '', /--template/);
  });

  it('refuses a PowerShell rule of git commit without the denies in PowerShell', () => {
    const refused = AttemptSettings.safeParse({
      permissions: {
        allow: ['PowerShell(git commit *)'],
        deny: ['AskUserQuestion', 'PowerShell(git push *)', 'PowerShell(*commit *--pathspec-f*)'],
      },
    });
    assert.equal(refused.success, false);
    assert.equal(refused.error?.issues.length, 1);
    assert.deepEqual(refused.error?.issues[0]?.path, []);
    assert.match(refused.error?.issues[0]?.message ?? '', /--file/);
    assert.match(refused.error?.issues[0]?.message ?? '', /--template/);
  });

  // The deny of one option missing is refused, whatever the other has: each is asked for on its own.
  // The rules left out are found by what they deny, not by their spelling.
  for (const [shell, options] of [
    ['Bash', ['git commit -F msg.txt', 'git commit --file=msg.txt', 'git commit --fi=msg.txt']],
    ['Bash', ['git commit -t tpl.txt', 'git commit --template=tpl.txt', 'git commit --te=tpl.txt']],
    ['PowerShell', ['git commit -F msg.txt', 'git commit --file=msg.txt']],
    ['PowerShell', ['git commit -t tpl.txt', 'git commit --template=tpl.txt']],
  ] as const) {
    it(`refuses ${shell} settings without any deny of ${options[0]}`, () => {
      const allow = [`${shell}(git commit *)`];
      const complete = alwaysDenied(allow);
      const lacking = complete.filter(
        (rule) => !options.some((command) => denied([rule], shell, command)),
      );
      assert.ok(lacking.length < complete.length, 'some rule denies it');
      const refused = AttemptSettings.safeParse({ permissions: { allow, deny: lacking } });
      assert.equal(refused.success, false);
      assert.deepEqual(refused.error?.issues[0]?.path, []);
      assert.equal(
        AttemptSettings.safeParse({ permissions: { allow, deny: complete } }).success,
        true,
      );
    });
  }

  for (const shell of ['Bash', 'PowerShell']) {
    it(`takes ${shell} settings with the denies that alwaysDenied gives for git commit`, () => {
      const allow = [`${shell}(git commit *)`];
      const deny = alwaysDenied(allow);
      // The denies are there before they are taken: each option has a rule that denies it.
      for (const command of ['git commit -F msg.txt', 'git commit -t tpl.txt']) {
        assert.ok(denied(deny, shell, command), command);
      }
      const accepted = AttemptSettings.safeParse({ permissions: { allow, deny } });
      assert.equal(accepted.success, true);
    });
  }

  for (const command of [
    'git commit -m "Add the parser"',
    'git commit -m "Add the parser" -m "It reads the file."',
    'git commit -a -m "Fix the parser"',
    'git commit --amend -m "Fix the parser"',
    'git commit --allow-empty -m "Fix the parser"',
  ]) {
    it(`still allows ${command}`, () => {
      assert.ok(!denied(alwaysDenied(['Bash(git commit *)']), 'Bash', command), command);
      assert.ok(
        !denied(alwaysDenied(['PowerShell(git commit *)']), 'PowerShell', command),
        command,
      );
    });
  }

  // Options that look like -F, -t, --file or --template but are others: a deny that is too broad
  // would take them, and git commit has them (--fixup is no prefix of --file, --trailer starts with
  // a dash and a t).
  for (const command of [
    'git commit --fixup=abc1234',
    'git commit --fixup=amend:abc1234',
    'git commit -C HEAD',
    'git commit -c HEAD',
    'git commit --reuse-message=HEAD',
    'git commit --reedit-message=HEAD',
    'git commit --no-edit',
    'git commit --trailer="Reviewed-by: A"',
    'git commit -s -m subject',
    'git commit --no-verify -m subject',
    'git commit --cleanup=strip -m subject',
  ]) {
    it(`still allows the other option of ${command}`, () => {
      assert.ok(!denied(alwaysDenied(['Bash(git commit *)']), 'Bash', command), command);
      assert.ok(
        !denied(alwaysDenied(['PowerShell(git commit *)']), 'PowerShell', command),
        command,
      );
    });
  }

  it('denies no message file option in a shell that cannot start git commit', () => {
    const deny = alwaysDenied(['Bash(git add *)', 'Bash(git restore *)', 'Bash(git status *)']);
    for (const command of ['git commit -F msg.txt', 'git commit --file=msg.txt']) {
      assert.ok(!denied(deny, 'Bash', command), command);
    }
    for (const command of ['git commit -t tpl.txt', 'git commit --template=tpl.txt']) {
      assert.ok(!denied(deny, 'Bash', command), command);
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
