import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { AttemptSettings, alwaysDenied } from '../../src/schemas/attempt-settings.ts';
import { denied } from '../helpers/deny-rule.ts';

// The cluster denies of `git commit -F` and `-t` stop at the option: a message that holds a
// lower-case flag letter and then an F or a t, such as an identifier, is no option (#1298, ADR 0498).

describe('the cluster denies of git commit -F and -t', () => {
  for (const shell of ['Bash', 'PowerShell']) {
    const deny = alwaysDenied([`${shell}(git commit *)`]);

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
