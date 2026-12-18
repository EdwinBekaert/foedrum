// Text a model reads that cannot merge before the code of its own change: a brewer file that
// declares an input the base's brewer schema refuses. docs/design/recipes/open-pull-request.md owns
// what the stop does with it.

import { readDoc, readJsonc } from '../schemas/read.ts';
import { z } from '../schemas/zod.ts';
import type { FileAt } from './look-before-merging.ts';

const BREWER_FILE = /^defaults\/brewers\/[^/]+\.md$/;
const BREWER_SCHEMA = 'schemas/brewer.json';

const Declared = z.object({ inputs: z.array(z.object({ from: z.string() })).default([]) });

/** The pattern of an input's source in the generated schema, as the first form of a brewer has it. */
const Schema = z.object({
  oneOf: z.tuple(
    [
      z.object({
        properties: z.object({
          inputs: z.object({
            items: z.object({ properties: z.object({ from: z.object({ pattern: z.string() }) }) }),
          }),
        }),
      }),
    ],
    z.unknown(),
  ),
});

/**
 * The brewer files among `files` that declare an input source the brewer schema at `since` refuses,
 * as the tip `commit` has them: none when the base's schema cannot be read, since nothing is then
 * known of what it refuses.
 */
export const textNeedingCode = async (
  files: readonly string[],
  since: string,
  commit: string,
  fileAt: (at: string, path: string) => Promise<FileAt>,
): Promise<string[]> => {
  const brewers = files.filter((file) => BREWER_FILE.test(file));
  if (brewers.length === 0) return [];
  const schema = await fileAt(since, BREWER_SCHEMA);
  const read =
    schema !== undefined && 'text' in schema ? readJsonc(schema.text, Schema) : undefined;
  if (!read?.valid) return [];
  const [brewer] = read.value.oneOf;
  const accepted = new RegExp(brewer.properties.inputs.items.properties.from.pattern);
  const needing: string[] = [];
  for (const path of brewers) {
    const file = await fileAt(commit, path);
    const doc = file !== undefined && 'text' in file ? readDoc(file.text, Declared) : undefined;
    if (doc?.valid && doc.frontmatter.inputs.some(({ from }) => !accepted.test(from))) {
      needing.push(path);
    }
  }
  return needing;
};
