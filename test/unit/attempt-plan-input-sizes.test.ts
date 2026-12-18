// The size of each input a plan's prompt holds, which a refusal of a prompt that is too long
// names: in characters, in the prompt's order, an input with no name of its brewer's by its source.

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { planAttempt } from '../../src/brewers/attempt-plan.ts';
import { BrewerFrontmatter } from '../../src/schemas/brewer.ts';
import { Effort, ModelLevel } from '../../src/schemas/models.ts';
import { claudeModels } from '../helpers/models.ts';

const plan = (inputs: Parameters<typeof planAttempt>[0]['inputs']) =>
  planAttempt({
    brewer: {
      ...BrewerFrontmatter.parse({
        name: 'brewmaster',
        description: 'Brews.',
        version: 1,
        output: { doc: 'brew.md', schema: 'outDoc' },
        produces: 'report',
        tools: { allow: ['Read'], deny: [] },
        access: 'read',
        tree: 'task',
        deadline: '30m',
        maxAttempts: 2,
      }),
      model: ModelLevel.parse('standard'),
      effort: Effort.parse('larger'),
    },
    instructions: 'Brew the plan.',
    worktree: join('/work', 'brew-1'),
    inputs,
    models: claudeModels({ standard: 'claude-sonnet-5-5', light: 'claude-haiku-5-5' }),
    repoTools: [],
    sandbox: true,
    settingsFile: join('/root', 'attempt-settings', '12-1', 'brew', '1.json'),
    sessionId: '0f8fad5b-d9cb-469f-a165-70867728950e',
    env: { base: { PATH: '/usr/bin' }, forced: {}, platform: 'linux' },
  });

describe('planAttempt: the size of each input', () => {
  it("names an input its brewer gave no name by its source's kind, and counts every character of each text", () => {
    const { inputSizes } = plan([
      { name: 'malt', source: { kind: 'out-doc', step: 'malt' }, text: '# Malt' },
      { source: { kind: 'learnings' }, text: 'x'.repeat(40) },
    ]);
    assert.deepEqual(inputSizes, [
      { name: 'malt', chars: 6 },
      { name: 'learnings', chars: 40 },
    ]);
  });

  it('lists no size for a prompt that holds no input', () => {
    assert.deepEqual(plan([]).inputSizes, []);
  });
});
