// A cropper's attempt of a Brewery order over fake clones of acme/api and acme/web: git answers from
// the rule files each clone holds at each commit, and the learnings text is read back by the layer
// each rule is listed under. No process runs.

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { createAttemptPlans } from '../../src/brewers/attempt-plans.ts';
import type { AttemptPlansOptions } from '../../src/brewers/attempt-plans-options.ts';
import { fold } from '../../src/engine/fold.ts';
import { loadRecipes } from '../../src/engine/recipe-files.ts';
import type { Event } from '../../src/schemas/events.ts';
import type { Git } from '../../src/workspace/git.ts';
import { brewerText, recipeText } from './brewery-files.ts';
import { eventBuilders, recipeChosenBy } from './events.ts';
import { claudeModels } from './models.ts';
import { brewerStep } from './recipe-steps.ts';
import { mapEntryOf } from './system-map.ts';

// Built at run time: a prompt's nonce is hexadecimal, and a literal of that length reads as a key.
const nonce = 'ab'.repeat(16);
const at = '2026-10-15T12:00:00.000Z';
const deadlineAt = '2026-10-17T13:00:00.000Z';
const sessionId = ['00000000', '0000', '4000', '8000', '000000000003'].join('-');
const folder = join('/work', 'crop-1');

export const cropRef = { batchId: '12-1', stepId: 'crop', attempt: 1 };

/** The commit each clone's `origin/main` is at unless a test moves it. */
export const BASE = 'a'.repeat(40);

/** The files of `.foedrum/house-yeast/` of a clone, by rule id. */
export type Rules = Record<string, string>;

/** A clone: where its `origin/main` is, and the rule files it holds at each commit. */
export interface FakeClone {
  tip: string;
  at: Record<string, Rules>;
}

/** A clone whose `origin/main` holds `rules`. */
export const holding = (rules: Rules): FakeClone => ({ tip: BASE, at: { [BASE]: rules } });

/** A commit of a clone's `origin/main` later than `BASE`. */
export const LATER = 'b'.repeat(40);

/** A clone whose `origin/main` moved from `BASE`, holding `before`, to `LATER`, holding `after`. */
export const movedSince = (before: Rules, after: Rules): FakeClone => ({
  tip: LATER,
  at: { [BASE]: before, [LATER]: after },
});

/** git in the clones; every call in an `unreadable` one, or one it does not know, fails. */
const cloneGit = (clones: Record<string, FakeClone | 'unreadable'>): Git => {
  const blobs = new Map<string, string>();
  return async (cwd, args, options) => {
    const failed = { code: 128, stdout: '', stderr: 'fatal: not a git repository\n' };
    // As the runner does, git is stopped once its output passes the limit, which keeps its start.
    const ok = (stdout: string) => {
      const limit = options?.maxOutputBytes;
      if (limit === undefined || Buffer.byteLength(stdout) <= limit) {
        return { code: 0, stdout, stderr: '' };
      }
      const start = Buffer.from(stdout).subarray(0, limit).toString();
      return { code: null, stdout: start, stderr: '', killed: 'too-much-output' as const };
    };
    const [, clone] = Object.entries(clones).find(([repo]) => join('/clones', repo) === cwd) ?? [];
    if (clone === undefined || clone === 'unreadable') return failed;
    const commitOf = (ref: string): string | undefined => {
      const name = ref.replace(/\^\{commit\}$/, '');
      if (name === 'origin/main' || name === 'refs/remotes/origin/main') return clone.tip;
      return clone.at[name] === undefined ? undefined : name;
    };
    const commit = args
      .slice(1)
      .map(commitOf)
      .find((found) => found !== undefined);
    if (args[0] === 'rev-parse') return commit === undefined ? failed : ok(`${commit}\n`);
    if (args[0] === 'ls-tree') {
      if (commit === undefined) return failed;
      return ok(
        Object.entries(clone.at[commit] ?? {})
          .map(([id, text]) => {
            const blob = createHash('sha1').update(`${cwd} ${id} ${text}`).digest('hex');
            blobs.set(blob, text);
            return `100644 blob ${blob}\t.foedrum/house-yeast/${id}.md\0`;
          })
          .join(''),
      );
    }
    if (args[0] === 'cat-file') {
      const asked = (options?.stdin ?? '').split('\n').filter((line) => line !== '');
      return ok(
        asked
          .map((blob) => {
            const text = blobs.get(blob) ?? '';
            return `${blob} blob ${Buffer.byteLength(text)}\n${text}\n`;
          })
          .join(''),
      );
    }
    return failed;
  };
};

const loaded = loadRecipes({
  recipes: [
    {
      path: 'recipes/cropping.jsonc',
      text: recipeText('cropping', [brewerStep('crop', 'cropper', { chooses: 'proposals' })]),
    },
    { path: 'recipes/nip.jsonc', text: recipeText('nip', [brewerStep(undefined, 'brewer')]) },
  ],
  brewers: [
    {
      path: 'brewers/cropper.md',
      text: brewerText('cropper', {
        output: { doc: 'crop.md', schema: 'learningList' },
        inputs: [
          { name: 'learnings', from: 'learnings' },
          { name: 'repositories', from: 'repositories' },
        ],
      }),
    },
    { path: 'brewers/brewer.md', text: brewerText('brewer') },
  ],
});

/** The order of `issue`, whose crop step started in the session `id`, in checkouts under `path`. */
const orderStarted = (issue: number, id: string, path: string, commit: string): Event[] => {
  const ref = { ...cropRef, batchId: `${issue}-1` };
  const { batchId } = ref;
  return [
    eventBuilders['batch.ordered']({ batchId, order: { issue }, routeBy: deadlineAt }),
    recipeChosenBy.label({ batchId, recipe: 'cropping', reason: 'label' }),
    eventBuilders['step.scheduled']({ ...ref, deadlineAt }),
    eventBuilders['step.started']({
      ...ref,
      at,
      session: { id, agent: 'claude_sub', worktree: path },
      checkouts: ['acme/api', 'acme/web'].map((repo) => ({
        repo,
        path: join(path, repo),
        commit,
      })),
    }),
  ];
};

/** A Brewery order whose crop step started in checkouts of both repositories at `commit`. */
export const cropStarted = (commit = BASE): Event[] => [
  ...['acme/api', 'acme/web'].map((repo) =>
    eventBuilders['system.mapped']({ repo, commit, entry: mapEntryOf(repo.replace('/', '-')) }),
  ),
  ...orderStarted(12, sessionId, folder, commit),
];

/** The crop step's attempt of a second order, which can run beside `cropStarted`'s. */
export const otherCropRef = { ...cropRef, batchId: '13-1' };

/** The second order's events; the system map is `cropStarted`'s. */
export const otherCropStarted = (): Event[] =>
  orderStarted(
    13,
    ['00000000', '0000', '4000', '8000', '000000000005'].join('-'),
    join('/work', 'crop-13'),
    BASE,
  );

/** The crop step's second attempt, which resumes the session of the first after it failed. */
export const cropResumedRef = { ...cropRef, attempt: 2 };

/** `cropStarted`, then the first attempt failed and the second started in its session. */
export const cropResumed = (): Event[] => [
  ...cropStarted(),
  eventBuilders['step.finished']({
    ...cropRef,
    at,
    outcome: { kind: 'failed', retryable: true, reason: 'claude crashed' },
  }),
  eventBuilders['step.scheduled']({ ...cropResumedRef, deadlineAt, retry: true }),
  eventBuilders['step.started']({
    ...cropResumedRef,
    at,
    session: { id: sessionId, agent: 'claude_sub', resumes: sessionId, worktree: folder },
  }),
];

export interface CropperSetup {
  clones?: Record<string, FakeClone | 'unreadable'>;
  /** The Brewery's house-yeast files. */
  files?: readonly { path: string; text: string }[];
  keptIn?: AttemptPlansOptions['houseYeast'] extends infer Given
    ? Given extends { keptIn: infer KeptIn }
      ? KeptIn
      : never
    : never;
  /** The repositories the Brewery lists, each with the base `origin/main`. */
  repositories?: readonly string[];
  events?: Event[];
}

/** The attempt plans of the crop step over `setup`. */
export const cropperPlans = ({
  clones = {},
  files = [],
  keptIn = () => 'repo' as const,
  repositories = ['acme/api', 'acme/web'],
  events = cropStarted(),
}: CropperSetup) => {
  assert.ok(loaded.valid, loaded.valid ? '' : loaded.problems.join('\n'));
  return createAttemptPlans({
    state: () => fold(events),
    brewers: loaded.brewers,
    models: claudeModels({ standard: 'claude-sonnet-5-5' }),
    repoTools: () => [],
    clone: (repo) => join('/clones', repo),
    repositories: repositories.map((repo) => ({ repo, base: 'origin/main' })),
    sandbox: false,
    workRoot: join('/root'),
    env: { base: {}, forced: {} },
    platform: 'linux',
    orderText: async () => 'Propose what the Brewery learned.',
    orderComments: async () => [],
    git: cloneGit(clones),
    houseYeast: { files, keptIn },
    lessonRepeats: 2,
    files: { read: () => ({ kind: 'missing' }), makeFolder: () => {} },
    random: () => Buffer.from(nonce, 'hex'),
  });
};

/** The learnings input the crop step's prompt holds, and no other input of it. */
export const learningsOf = async (setup: CropperSetup): Promise<string> => {
  const plans = cropperPlans(setup);
  const { prompt } = await plans.plan({ ref: cropRef, limits: plans.limits(cropRef) });
  const [, text] =
    new RegExp(
      `<untrusted-input-${nonce} source="[^"]*" name="learnings">\\n([\\s\\S]*?)\\n</untrusted-input-${nonce}>`,
    ).exec(prompt) ?? [];
  assert.ok(text !== undefined, prompt);
  return text;
};

const names = (line: string, layer: string): boolean =>
  new RegExp(`(?<![\\w./-])${layer}(?![\\w/-])`).test(line);

/**
 * The layer among `layers` the rule `id` with the text `body` is listed under in the learnings
 * `text`: the one its own line names, else the one the nearest line above it names, below the
 * heading of the rules. Undefined when the rule is not listed, or no one layer is named for it.
 */
export const layerOf = (
  text: string,
  id: string,
  body: string,
  layers: readonly string[] = ['brewery', 'acme/api', 'acme/web'],
): string | undefined => {
  const heading = text.indexOf('Rules the base already holds');
  if (heading < 0) return undefined;
  const lines = text.slice(heading).split('\n');
  const found = lines.findIndex((line) => line.includes(id) && line.includes(body));
  for (let index = found; index >= 0; index--) {
    const named = layers.filter((layer) => names(lines[index] ?? '', layer));
    if (named.length > 0) return named.length === 1 ? named[0] : undefined;
  }
  return undefined;
};
