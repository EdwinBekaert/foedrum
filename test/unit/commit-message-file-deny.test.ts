import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';
import { AttemptSettings, alwaysDenied } from '../../src/brewers/claude/permissions.ts';
import { denied } from '../helpers/deny-rule.ts';

// The cluster denies of `git commit -F` and `-t` stop at the option: a message that holds a
// lower-case flag letter and then an F or a t, such as an identifier, is no option.

describe('the cluster denies of git commit -F and -t', () => {
  for (const shell of ['Bash', 'PowerShell']) {
    let deny: string[] = [];
    beforeEach(() => {
      deny = alwaysDenied([`${shell}(git commit *)`]);
    });

    for (const message of [
      'Read the sourceFile once',
      'Use isFile',
      'Handle onFailure',
      'Check hasFlag',
      'Rename typeFor',
      'Fix the unit test',
    ]) {
      it(`still allows git commit -m "${message}" in ${shell}`, () => {
        assert.ok(!denied(deny, shell, `git commit -m "${message}"`));
      });
    }

    it(`still denies the cluster that the identifiers look like, in ${shell}`, () => {
      assert.ok(denied(deny, shell, 'git commit -sF msg.txt'));
      assert.ok(denied(deny, shell, 'git commit -st tpl.txt'));
    });

    for (const letter of ['a', 'e', 'i', 'n', 'o', 'p', 'q', 's', 'v', 'z']) {
      it(`denies git commit -${letter}F and -${letter}t after the flag -${letter} in ${shell}`, () => {
        assert.ok(denied(deny, shell, `git commit -${letter}F msg.txt`));
        assert.ok(denied(deny, shell, `git commit -${letter}t tpl.txt`));
      });
    }

    for (const command of ['git commit -mFix', 'git commit -mtidy', 'git commit -mFile -mtext']) {
      it(`still allows ${command}, a message given to -m, in ${shell}`, () => {
        assert.ok(!denied(deny, shell, command));
      });
    }
  }
});

describe('the denies of git commit --fil and --te stop at the option', () => {
  for (const shell of ['Bash', 'PowerShell']) {
    let deny: string[] = [];
    beforeEach(() => {
      deny = alwaysDenied([`${shell}(git commit *)`]);
    });

    for (const message of [
      'Pass --test-reporter to node',
      'Add a --filter option',
      'Show --terse output',
      'Honour X-Forwarded-For',
      'Make it non-Fatal',
    ]) {
      it(`still allows git commit -m "${message}" in ${shell}`, () => {
        assert.ok(!denied(deny, shell, `git commit -m "${message}"`));
      });
    }

    it(`still denies the abbreviations of --file and --template, in ${shell}`, () => {
      for (const command of [
        'git commit --fil=msg.txt',
        'git commit --fi msg.txt',
        'git commit --fi=msg.txt',
        'git commit --fil msg.txt',
        'git commit --file msg.txt',
        'git commit --te=tpl.txt',
        'git commit --te tpl.txt',
        'git commit --tem tpl.txt',
        'git commit --template=tpl.txt',
      ]) {
        assert.ok(denied(deny, shell, command), command);
      }
    });
  }
});

describe('alwaysDenied for git add and git rm', () => {
  for (const subcommand of ['add', 'rm']) {
    it(`asks of git ${subcommand} no deny of a commit message file`, () => {
      const allow = [`Bash(git ${subcommand} *)`];
      const exact = ['AskUserQuestion', 'Bash(git push *)', `Bash(*${subcommand} *--pathspec-f*)`];
      assert.deepEqual(alwaysDenied(allow), exact);
      const accepted = AttemptSettings.safeParse({ permissions: { allow, deny: exact } });
      assert.equal(accepted.success, true);
    });
  }
});
