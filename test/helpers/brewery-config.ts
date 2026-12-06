// The Brewery's configuration, foedrum.jsonc, as a test writes it before BreweryConfig parses it:
// one target repository with every check, each changed by the fields given.

/** A repository's checks: every one null, as a repository with none, with `fields` on top. */
export const repositoryChecks = (fields: Record<string, unknown> = {}) => ({
  build: null,
  typecheck: null,
  lint: null,
  format: null,
  test: null,
  ...fields,
});

/** A target repository: its checks, with `fields` on top. */
export const repositoryConfig = (fields: Record<string, unknown> = {}) => ({
  checks: repositoryChecks(),
  ...fields,
});

/** foedrum.jsonc: the repository `acme/web`, with `overrides` on top. */
export const breweryConfig = (overrides: Record<string, unknown> = {}) => ({
  repositories: { 'acme/web': repositoryConfig() },
  ...overrides,
});
