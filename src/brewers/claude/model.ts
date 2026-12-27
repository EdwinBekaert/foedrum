// Whether the model claude says wrote a message is the one the run asked for. The rules are
// docs/design/recipes/how-a-brewer-runs.md's.

/** The aliases that name one model family: what each stands for changes with claude's version. */
const FAMILIES = ['opus', 'sonnet', 'haiku', 'fable'];
/** The aliases that leave the family to claude, so no model can be held to them. */
const ANY_FAMILY = ['default', 'best'];
/** The aliases that name more than one family. */
const MIXED: Readonly<Record<string, readonly string[]>> = { opusplan: ['opus', 'sonnet'] };

/**
 * A model id without what names the same model: the 1M context mark, a date or `latest`, and the
 * prefix and version a provider such as Bedrock adds. A cloud resource's or a gateway's name ends
 * in the id, and a gateway may write its version with a dot.
 */
const bare = (model: string): string =>
  model
    .replace(/\[1m\]$/, '')
    .replace(/^.*(?:anthropic\.|\/)/, '')
    .replace(/(?<=\d)\.(?=\d)/g, '-')
    .replace(/-v\d+(?::\d+)?$/, '')
    .replace(/[-@](?:\d{8}|latest)$/, '');

/** Whether a run on `model`, an alias or a full id, uses the model family `family`. */
export const usesFamily = (model: string, family: string): boolean => {
  const name = bare(model);
  return (MIXED[name] ?? name.split('-')).includes(family);
};

/**
 * Whether the model `ran` is one `asked` names, under the run's variables `env`: of its family
 * for an alias, unless an `ANTHROPIC_DEFAULT_*_MODEL` names the model the alias stands for, and
 * else that model itself.
 */
export function isAskedModel(
  asked: string,
  env: Readonly<Record<string, string | undefined>>,
  ran: string,
): boolean {
  const alias = bare(asked);
  if (ANY_FAMILY.includes(alias)) return true;
  const families = FAMILIES.includes(alias) ? [alias] : MIXED[alias];
  if (families === undefined) return bare(ran) === alias;
  return families.some((family) => {
    const named = env[`ANTHROPIC_DEFAULT_${family.toUpperCase()}_MODEL`];
    // A name of a provider's own, such as a deployment's, says nothing of what claude reports.
    if (named?.includes('claude') === true) return bare(ran) === bare(named);
    return ran === named || ran.split(/[-.:/]/).includes(family);
  });
}
