# gh's output to the GitHub client's calls, recorded once

What gh 2.102.0 (2026-09-30) printed, on Windows 11, to each `gh api` call `createGitHubClient` (`src/github/client.ts`) made against the local fake GitHub of `test/integration/fake-github-over-gh.ts` (deleted by ADR 1644), recorded once by hand on 2026-12-07.
`test/helpers/recorded-gh.ts` answers the client's exec with them, for `test/unit/github-client-recorded.test.ts` (ADR 1620).

Each file is one scenario, `{ "calls": [...] }`; each call holds the `args` the client gave gh, the `stdin` when it sent a body, and gh's `exitCode`, `stdout` and `stderr` as the process runner returned them.
The `Date` headers are the time of the recording, and nothing reads them.

## The fake GitHub

`startFakeGitHubOverGh` logs gh in to `github.localhost` with a synthetic login in a `GH_CONFIG_DIR` of the recording's own, and answers on 127.0.0.1 as gh's proxy:

- `GET /repos/acme/web/issues/7`: `304` with `etag: W/"seven"` when the request's `if-none-match` is `W/"seven"`, else `200` with `{"number":7,"title":"Brew ✓"}` and that `etag`;
- `GET /repos/acme/web/issues/9`: `404` with `{"message":"Not Found"}`;
- `POST /repos/acme/web/issues/7/labels`: `200` with the request's body;
- `DELETE /repos/acme/web/issues/7/labels/brewing`: `204` with no body;
- `POST /graphql` whose query names `foedrumProbe`: `200` with `{"data":{"probe":1},"errors":[{"message":"partly"}]}`.

Every answer but the `204` has `content-type: application/json`.

## The scenarios

The client is `createGitHubClient` with `hostname` `github.localhost`, its `cwd` the recording's folder and the environment the fake gives gh.

- `etag.json`: `rest('GET', '/repos/acme/web/issues/7')`, then the same with the header `if-none-match: W/"seven"`.
- `not-found-and-no-content.json`: `rest('GET', '/repos/acme/web/issues/9')`, then `rest('DELETE', '/repos/acme/web/issues/7/labels/brewing')`.
- `body-on-stdin.json`: `rest('POST', '/repos/acme/web/issues/7/labels', { labels: ['--help', 'brewing'] })`, with `GH_TOKEN` set in the client's environment.
- `graphql.json`: `graphql('query foedrumProbe { probe }', { n: 1 })`.
- `no-login.json`: `rest('GET', '/user')`, with the fake's `envWithoutLogin`: a `GH_CONFIG_DIR` that holds no login.

## Recording again

Restore the fake from the commit that last changed it, `git show 41e640a5c94dc7de3480f6525cc44fd2b98e437d:test/integration/fake-github-over-gh.ts`, into `.foedrum/tmp/`.
In a script under `.foedrum/tmp/` run from the checkout, start the fake with those routes (`startFakeGitHubOverGh` with a folder under `.foedrum/tmp/`), and for each scenario make a client whose `exec` is `execProcess` wrapped to keep each call's `args`, `stdin`, `exitCode`, `stdout` and `stderr`.
Make the scenario's calls, write `{ calls }` here as JSON under the scenario's name, and format it with `npm run lint -- --write`.
A recording again differs only in its `Date` headers when gh prints the same.
