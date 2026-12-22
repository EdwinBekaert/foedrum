// What a step of a stocktake batch driven by `takeStock` is prompted with: the batch's state as the
// step's first attempt started, the real attempt plans, and each earlier step's out doc as the test
// gives it. No process starts.

import { join } from 'node:path';
import { createAttemptPlans } from '../../src/brewers/attempt-plans.ts';
import { OutDocFrontmatter } from '../../src/schemas/out-doc.ts';
import { outDoc } from './fake-brewer-runner.ts';
import { claudeModels } from './models.ts';
import { atStartOf, BATCH, type loadedWith, type takeStock } from './security-stocktake.ts';

// Built at run time: a prompt's nonce is hexadecimal, and a literal of that length reads as a key.
const NONCE = 'ab'.repeat(16);

const TAGGED = new RegExp(
  `<untrusted-input-${NONCE} [^>]*>\\n[\\s\\S]*?\\n</untrusted-input-${NONCE}>`,
  'g',
);

/** Every tagged input of `prompt`. */
export const blocksOf = (prompt: string): string[] => prompt.match(TAGGED) ?? [];

/** `prompt` without its tagged inputs: the brewer's own instructions and the rule about them. */
export const instructionsOf = (prompt: string): string => prompt.replace(TAGGED, '');

/** The tagged inputs of `prompt` that the brewer calls `name`. */
export const inputsNamed = (prompt: string, name: string): string[] =>
  blocksOf(prompt).filter((block) =>
    block.slice(0, block.indexOf('\n')).includes(`name="${name}"`),
  );

/** The frontmatter of the out doc each step wrote, by step id; a step it lacks has none. */
export type Docs = Record<string, Record<string, unknown>>;

/** The prompt of the first attempt of `stepId` in the batch `taken`. */
export const promptOf = async (
  taken: Awaited<ReturnType<typeof takeStock>>,
  { brewers }: ReturnType<typeof loadedWith>,
  stepId: string,
  docs: Docs = {},
): Promise<string> => {
  const plans = createAttemptPlans({
    state: () => atStartOf(taken.store, stepId),
    brewers,
    models: claudeModels({
      light: 'claude-haiku-5-5',
      standard: 'claude-sonnet-5-5',
      strong: 'claude-opus-5-5',
      extreme: 'claude-fable-5-1',
    }),
    repoTools: () => [],
    clone: (repo) => join('/clones', repo),
    sandbox: false,
    workRoot: join('/root'),
    env: { base: {}, forced: {} },
    platform: 'linux',
    orderText: async () => 'acme/web\n',
    orderComments: async () => [],
    git: async () => ({ code: 0, stdout: '', stderr: '' }),
    files: {
      // A step's out doc is in its own worktree, whose path names the step.
      read: (file) => {
        const folders = file.split(/[\\/]/);
        const step = Object.keys(docs).find((id) => folders.includes(id));
        return step === undefined
          ? { kind: 'missing' }
          : { kind: 'text', text: outDoc(docs[step] ?? {}) };
      },
      makeFolder: () => {},
    },
    random: () => Buffer.from(NONCE, 'hex'),
  });
  const { prompt } = await plans.plan({
    ref: { batchId: BATCH, stepId, attempt: 1 },
    limits: { outDoc: { file: 'out.md', schema: OutDocFrontmatter } },
  });
  return prompt;
};
