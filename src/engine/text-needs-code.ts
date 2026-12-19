// Text a model reads that cannot merge before the code of its own change: a brewer or recipe file the
// change adds, a brewer file that declares an input the base's brewer schema refuses, and a recipe
// file with a top-level field the base's recipe schema does not list. docs/design/recipes/open-pull-request.md
// owns what the stop does with it.

import { readDoc, readJsonc } from '../schemas/read.ts';
import { z } from '../schemas/zod.ts';
import type { FileAt } from './look-before-merging.ts';

const Declared = z.object({ inputs: z.array(z.object({ from: z.string() })).default([]) });

/** The pattern of an input's source in the generated schema, as the first form of a brewer has it. */
const BrewerSchema = z.object({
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

/** The fields a recipe schema lists, and the fields of a recipe file. */
const RecipeSchema = z.object({ properties: z.looseObject({}) });
const Fields = z.looseObject({});

/**
 * Whether the base's schema refuses a file as the tip has it, or undefined when the tip's file cannot
 * be read. A schema that cannot be read refuses nothing.
 */
type Refusal = (tip: string) => boolean | undefined;

interface Kind {
  file: RegExp;
  schema: string;
  refusal(schema: string | undefined): Refusal;
}

const KINDS: Kind[] = [
  {
    file: /^defaults\/brewers\/[^/]+\.md$/,
    schema: 'schemas/brewer.json',
    refusal: (schema) => {
      const read = schema === undefined ? undefined : readJsonc(schema, BrewerSchema);
      const accepted = read?.valid
        ? new RegExp(read.value.oneOf[0].properties.inputs.items.properties.from.pattern)
        : undefined;
      return (tip) => {
        const doc = readDoc(tip, Declared);
        if (!doc.valid) return undefined;
        return (
          accepted !== undefined && doc.frontmatter.inputs.some(({ from }) => !accepted.test(from))
        );
      };
    },
  },
  {
    file: /^defaults\/recipes\/[^/]+\.jsonc$/,
    schema: 'schemas/recipe.json',
    refusal: (schema) => {
      const read = schema === undefined ? undefined : readJsonc(schema, RecipeSchema);
      const listed = read?.valid ? read.value.properties : undefined;
      return (tip) => {
        const doc = readJsonc(tip, Fields);
        if (!doc.valid) return undefined;
        return (
          listed !== undefined &&
          Object.keys(doc.value).some((field) => !Object.hasOwn(listed, field))
        );
      };
    },
  },
];

/**
 * The brewer and recipe files among `files`, as the tip `commit` has them, that the base `since`
 * lacks, or that its schema refuses: a file the tip cannot be read for is never named, and a schema
 * of the base that cannot be read refuses nothing, since nothing is then known of what it refuses.
 */
export const textNeedingCode = async (
  files: readonly string[],
  since: string,
  commit: string,
  fileAt: (at: string, path: string) => Promise<FileAt>,
): Promise<string[]> => {
  const refusals = new Map<Kind, Refusal>();
  const needing: string[] = [];
  for (const path of files) {
    const kind = KINDS.find(({ file }) => file.test(path));
    if (kind === undefined) continue;
    let refusal = refusals.get(kind);
    if (refusal === undefined) {
      const schema = await fileAt(since, kind.schema);
      refusal = kind.refusal(schema !== undefined && 'text' in schema ? schema.text : undefined);
      refusals.set(kind, refusal);
    }
    const tip = await fileAt(commit, path);
    const refused = tip !== undefined && 'text' in tip ? refusal(tip.text) : undefined;
    if (refused === undefined) continue;
    if (refused || (await fileAt(since, path)) === undefined) needing.push(path);
  }
  return needing;
};
