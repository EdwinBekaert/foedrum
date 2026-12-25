// A pull request as `GET /repos/{owner}/{repo}/pulls` lists it, in the shape of GitHub's REST
// documentation: defaults the schema accepts, and only the fields a test cares about.

export interface ListedPullRequestFields {
  /** The pull request's number. */
  n?: number;
  /** Its `html_url`; by default the URL of pull request `n` in `acme/api`. */
  url?: string;
  /** Its author; `null` for a deleted account. */
  login?: string | null;
  /** Its head branch. */
  ref?: string;
  /** The repository its head branch is in; `null` for a deleted fork. */
  repo?: string | null;
  state?: string;
  /** The commit at its head. */
  sha?: string;
  /** Whether it is a draft; left out of the answer when the test does not say. */
  draft?: boolean;
}

export const listedPullRequest = (fields: ListedPullRequestFields = {}) => {
  const {
    n = 9,
    login = 'brewer-bot',
    ref = 'foedrum/acme.brewery/12-1/acme.api',
    repo = 'acme/api',
    state = 'open',
    sha = 'c'.repeat(40),
  } = fields;
  return {
    number: n,
    html_url: fields.url ?? `https://github.com/acme/api/pull/${n}`,
    state,
    user: login === null ? null : { login },
    head: { ref, sha, repo: repo === null ? null : { full_name: repo } },
    ...(fields.draft === undefined ? {} : { draft: fields.draft }),
  };
};
