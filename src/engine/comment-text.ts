// What the comments Foedrum posts share in how they show a text: how long a text a brewer or an
// issue wrote may be, and an id in a code span. Loads nothing, so any comment's module can use it.

/** How long a text a brewer or an issue wrote may be in the comment. */
export const longest = 200;

export const code = (id: string): string => `\`${id}\``;

export const shortSha = (sha: string): string => sha.slice(0, 8);
