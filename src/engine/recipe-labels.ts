// The recipe names of an issue's labels. A module of its own, with no import, so the claim effects
// (ADR 0537) and the intake read the label alike without importing each other.

/** The recipe names of an issue's `recipe:<name>` labels, the prefix in any case. */
export const recipeLabels = (labels: readonly string[]): string[] =>
  labels.flatMap((label) => {
    const name = /^recipe:(.+)$/i.exec(label)?.[1];
    return name === undefined ? [] : [name];
  });
