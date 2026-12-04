// The refusal cases of a schema test: each names an answer, and the path of the one issue the
// schema must give for it, so a near miss refused for another reason fails (the refusal's path).

import assert from 'node:assert/strict';
import { it } from 'node:test';

/** Where in the answer the issue is: `[]` for the answer as a whole. */
export type IssuePath = (string | number)[];
/** An answer a schema refuses, and the path of the only issue it gives for it. */
export type Refused = [name: string, answer: unknown, path: IssuePath];
export type RefusingSchema = {
  safeParse: (value: unknown) => {
    error?: { issues: readonly { path: readonly PropertyKey[] }[] };
  };
};

/** One test for each answer: the schema refuses it with one issue, at the path given. */
export const refusesAt = (schema: RefusingSchema, cases: Refused[]): void => {
  for (const [name, answer, path] of cases) {
    it(`refuses ${name}`, () => {
      const { error } = schema.safeParse(answer);
      assert.ok(error, 'the schema accepted the answer');
      assert.deepEqual(
        error.issues.map((issue) => issue.path),
        [path],
      );
    });
  }
};
