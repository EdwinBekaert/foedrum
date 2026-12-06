// The effects of `foedrum recipe` (ADR 0355) and `foedrum merged` (ADR 1496) on the real machine:
// applyEffectsFromCheckout with stub tools, in a folder that holds no Brewery. No process starts
// (ADR 0021).

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { applyEffectsFromCheckout } from '../../src/cli/apply-effects-main.ts';
import { messageOf } from '../../src/platform/errors.ts';

const recipeWaiting = 'the recipe label and status comment';
const mergedWaiting = "the issue's close and the order's status comment";
const later = (waiting: string): string =>
  `${waiting} go up at the next foedrum brew or foedrum serve: `;

/** Its lines, or what it threw. */
const linesOf = (waiting: string, options: Parameters<typeof applyEffectsFromCheckout>[3]) =>
  applyEffectsFromCheckout('no-brewery', '12-1', waiting, options).catch((error: unknown) => [
    `threw: ${messageOf(error)}`,
  ]);

/** A PATH lookup that throws at its first call, as one that cannot be read would; the others find nothing. */
const throwingFirst = () => {
  let asked = 0;
  return {
    exec: async () => ({ exitCode: 1, stdout: '', stderr: 'not here', output: 'not here' }),
    resolve: () => {
      asked += 1;
      if (asked === 1) throw new Error('the PATH cannot be read');
      return undefined;
    },
  };
};

const nothingFound = {
  exec: async () => ({ exitCode: 1, stdout: '', stderr: 'not here', output: 'not here' }),
  resolve: () => undefined,
};

describe('applyEffectsFromCheckout (ADR 0355)', () => {
  it('says the effects wait, rather than failing the recorded choice, when its setup throws', async () => {
    assert.deepStrictEqual(await linesOf(recipeWaiting, throwingFirst()), [
      `${later(recipeWaiting)}the PATH cannot be read`,
    ]);
  });

  it("says the effects wait with each of the setup's problems, where no Brewery is", async () => {
    const lines = await linesOf(recipeWaiting, nothingFound);
    assert.ok(lines.length > 0);
    for (const line of lines) assert.ok(line.startsWith(later(recipeWaiting)), line);
    assert.ok(
      lines.some((line) => /foedrum\.jsonc/.test(line)),
      lines.join('\n'),
    );
  });

  describe('for foedrum merged (ADR 1496)', () => {
    it("names the issue's close and the order's status comment when its setup throws", async () => {
      assert.deepStrictEqual(await linesOf(mergedWaiting, throwingFirst()), [
        `${later(mergedWaiting)}the PATH cannot be read`,
      ]);
    });

    it("names the issue's close and the order's status comment with each of the setup's problems", async () => {
      const lines = await linesOf(mergedWaiting, nothingFound);
      assert.ok(lines.length > 0);
      for (const line of lines) assert.ok(line.startsWith(later(mergedWaiting)), line);
      assert.ok(
        lines.some((line) => /foedrum\.jsonc/.test(line)),
        lines.join('\n'),
      );
    });
  });
});
