// models.jsonc: what a recipe step's model level and effort run as on each agent
// (docs/design/recipes/configuration.md).

import { CLAUDE_KIND, type ClaudeEffort } from '../brewers/claude/kind.ts';
import { isGitHubTokenName } from './brewer.ts';
import { ModelId, PathSafeId } from './ids.ts';
import { z } from './zod.ts';

/** How strong a model a brewer step runs on, which models.jsonc names a model for. */
export const ModelLevel = z.enum(['light', 'standard', 'strong', 'extreme']);
export type ModelLevel = z.infer<typeof ModelLevel>;

/** How hard a brewer step thinks, in Foedrum's words. */
export const Effort = z.enum(['small', 'moderate', 'larger', 'full']);
export type Effort = z.infer<typeof Effort>;

/** How many orders a Flight passed every run of, out of the orders both Flights measured. */
const OrderCount = z.number().int().nonnegative();

/** A mean count of tokens of one kind per order, rounded to a whole token. */
const TokenCount = z.number().int().nonnegative();

/** The latest Flight of a brewer, recipe, level and effort, won or lost. */
export const TastedEntry = z.strictObject({
  brewer: PathSafeId,
  recipe: PathSafeId,
  level: ModelLevel,
  effort: Effort,
  model: ModelId.describe('The exact model id the candidate Flight’s transcripts named'),
  passed: OrderCount.describe('The orders the candidate passed in every run'),
  runs: OrderCount.describe('The orders both Flights measured, not the runs brewed'),
  baseline: z
    .strictObject({
      passed: OrderCount.describe('The orders the baseline passed in every run'),
      runs: OrderCount.describe('The orders both Flights measured, not the runs brewed'),
      model: ModelId.describe('The exact model id the baseline Flight’s transcripts named'),
    })
    .describe('The Flight the candidate was compared with'),
  tokensPerOrder: z.number().int().nonnegative(),
  tokensPerOrderSplit: z
    .strictObject({
      output: TokenCount,
      cacheRead: TokenCount,
      cacheWrite: TokenCount,
      input: TokenCount.describe('Fresh input, which the cache neither read nor wrote'),
    })
    .describe('The candidate’s tokens per order by kind, as a later token guess needs them apart'),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Must be a date such as "2026-11-20"'),
  report: z
    .url({ protocol: /^https$/ })
    .optional()
    .describe('The pull request that holds the Flight report'),
});
export type TastedEntry = z.infer<typeof TastedEntry>;

/** The combination a tasted entry is the latest of, which the merge keys entries by. */
export const tastedKey = ({ brewer, recipe, level, effort }: TastedEntry): string =>
  `${brewer} in ${recipe} on ${level} at ${effort}`;

/**
 * One named agent of models.jsonc: its kind, the extra settings its attempts get and
 * its translations, a model per level and a Claude Code effort per effort.
 */
export interface Agent {
  kind: 'claude';
  settings?: Record<string, unknown>;
  models: Partial<Record<ModelLevel, string>>;
  efforts: Partial<Record<Effort, ClaudeEffort>>;
  tasted: TastedEntry[];
  /** The agent that runs an attempt while this one cannot serve. */
  backup?: string;
}

/** The agent a brewer step runs on when neither it nor foedrum.jsonc names one. */
export const DEFAULT_AGENT = 'claude_sub';

/** The agents of a merged models.jsonc, by name. */
export type Agents = Readonly<Record<string, Agent>>;

/** The agent `name` of `agents`; own names only, since "constructor" is a property of every object. */
export const agentOf = (agents: Agents, name: string): Agent | undefined =>
  Object.hasOwn(agents, name) ? agents[name] : undefined;

/** The efforts `agent` translates, as a message lists them. */
export const effortsOf = ({ efforts }: Agent): string =>
  Effort.options.filter((each) => Object.hasOwn(efforts, each)).join(', ') || 'none';

/** What is said of an agent that none of the merged `agents` is. */
export const undefinedAgent = (agents: Agents, name: string): string => {
  const defined = Object.keys(agents).sort().join(', ');
  return `the agent "${name}" is not defined: models.jsonc defines ${defined === '' ? 'no agent' : defined}`;
};

/**
 * The agent `name`, then each backup behind it in turn. It ends before an agent `agents` lacks and
 * before one it already holds, so a chain that comes back to itself ends too.
 */
export const chainOf = (agents: Agents, name: string): string[] => {
  const chain = [name];
  let next = agentOf(agents, name)?.backup;
  while (next !== undefined && !chain.includes(next) && agentOf(agents, next) !== undefined) {
    chain.push(next);
    next = agentOf(agents, next)?.backup;
  }
  return chain;
};

/** One line for each backup `agents` does not define, and for each ring of backups. */
export const backupProblems = (agents: Agents): string[] => {
  const undefinedOnes: string[] = [];
  const rings = new Map<string, string>();
  for (const [name, { backup }] of Object.entries(agents)) {
    if (backup !== undefined && agentOf(agents, backup) === undefined) {
      undefinedOnes.push(`models.jsonc: ${name}: backup: ${undefinedAgent(agents, backup)}`);
    }
    const chain = chainOf(agents, name);
    const back = agentOf(agents, chain.at(-1) ?? name)?.backup;
    if (back === undefined || !chain.includes(back)) continue;
    // One line for a ring, from whichever of its agents it was found.
    const ring = chain.slice(chain.indexOf(back));
    rings.set([...ring].sort().join(' '), [...ring, back].join(' → '));
  }
  return [
    ...undefinedOnes,
    ...[...rings.values()].map(
      (ring) => `models.jsonc: the backups come back to themselves: ${ring}`,
    ),
  ];
};

/** What models.jsonc takes of one kind of agent. */
export interface AgentKind {
  kind: string;
  /** The words its block translates Foedrum's efforts into. */
  efforts: z.ZodType<string>;
  /** What its block's `settings` may hold. */
  settings: z.ZodType<Record<string, unknown>>;
}

/** One agent of models.jsonc: the kind it is, its login and its translations. */
const agentBlock = <
  K extends string,
  E extends z.ZodType<string>,
  S extends z.ZodType<Record<string, unknown>>,
>({
  kind,
  efforts,
  settings,
}: {
  kind: K;
  efforts: E;
  settings: S;
}) =>
  z.strictObject({
    kind: z.literal(kind).describe('What the agent is: claude is the only kind for now'),
    settings: settings
      .optional()
      .describe(
        'Settings added to every attempt’s own, as written: the agent’s login, kept by the engineer',
      ),
    models: z
      .partialRecord(ModelLevel, ModelId)
      .default({})
      .describe('The model id or family the agent gets for each level'),
    efforts: z
      .partialRecord(Effort, efforts)
      .default({})
      .describe("The agent's word for each of Foedrum's efforts"),
    tasted: z
      .array(TastedEntry)
      .default([])
      .superRefine((entries, context) => {
        const seen = new Set<string>();
        for (const entry of entries) {
          const key = tastedKey(entry);
          if (seen.has(key))
            context.addIssue({ code: 'custom', message: `${key} is tasted twice` });
          seen.add(key);
        }
      })
      .describe('The latest Flight of each brewer, recipe, level and effort'),
    backup: PathSafeId.optional().describe(
      'The agent that runs an attempt while this one cannot serve: its login then gets the work',
    ),
  });

/** models.jsonc's file, each of its agents one `block`. */
const configOf = <B extends z.ZodType>(block: B) =>
  z
    .object({
      $schema: z.string().optional().describe('The JSON Schema of this file, for editors'),
    })
    .catchall(block.describe('An agent: its kind, its login settings and its levels'))
    .superRefine((models, context) => {
      for (const name of Object.keys(models)) {
        const named = PathSafeId.safeParse(name);
        if (name !== '$schema' && !named.success) {
          context.addIssue({
            code: 'custom',
            path: [name],
            message: `Agent name: ${named.error.message}`,
          });
        }
      }
    });

const claudeBlock = agentBlock(CLAUDE_KIND);

/** A push could carry a GitHub token, so no kind's own settings shape may take one. */
const noGitHubToken = (settings: Record<string, unknown>, context: z.RefinementCtx): void => {
  for (const name of Object.keys(Object(settings.env))) {
    if (!isGitHubTokenName(name)) continue;
    context.addIssue({
      code: 'custom',
      path: ['env', name],
      message: 'Reserved: a push could carry a GitHub token',
    });
  }
};

/** models.jsonc's schema with the kinds `more` known beside claude. */
export const modelsConfigWith = (more: readonly AgentKind[]): z.ZodType =>
  configOf(
    z.discriminatedUnion('kind', [
      claudeBlock,
      ...more.map((other) =>
        agentBlock({ ...other, settings: other.settings.superRefine(noGitHubToken) }),
      ),
    ]),
  );

/** A models.jsonc: Foedrum's own, or a Brewery's that merges over it agent by agent. */
export const ModelsConfig = configOf(claudeBlock);
export type ModelsConfig = z.infer<typeof ModelsConfig>;
