// The effect targets of the claim effects and of the pre-existing findings' issues refuse a key
// their `due` never gave: they hold nothing to apply for it. No process and no network.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { claimEffects } from '../../src/engine/claim-effects.ts';
import { preExistingIssueEffects } from '../../src/engine/pre-existing-issues.ts';
import { fakeGitHub } from '../helpers/fake-github.ts';
import { fakeRecipes } from '../helpers/fake-recipes.ts';

describe('an effect target asked for a key that is not due', () => {
  it('refuses it among the claim effects', () => {
    const github = fakeGitHub();
    const { target } = claimEffects({
      claimant: { brewery: 'alice/brewery', login: 'alice' },
      marks: github.marks('alice'),
      claims: github.host,
      intakeLabel: () => 'foedrum:brew',
    });
    assert.throws(() => target.find('never-due'), /No claim effect never-due is due/);
  });

  it('refuses it among the issues of pre-existing findings, before it asks the code host', async () => {
    const { target } = preExistingIssueEffects({
      brewery: 'alice/brewery',
      recipes: fakeRecipes({}),
      host: {
        findIssue: async () => assert.fail('no issue is searched for'),
        createLabel: async () => assert.fail('no label is made'),
        openIssue: async () => assert.fail('no issue is opened'),
      },
    });
    await assert.rejects(
      target.find('never-due'),
      /No pre-existing finding's issue never-due is due/,
    );
  });
});
