# npm's answers to `npm audit`, recorded once

What npm 11.19.0 answered the command `npm audit --omit=dev --json` (ADR 0119), recorded once.
`test/unit/npm-audit-core.test.ts` reads them with `readAudit` and `nextStep`; `test/unit/npm-audit-shell.test.ts` answers its fake npm with them. No test starts npm (ADR 0021), so these files are the only check of the shapes npm answers in.

Each file is `{ npm, exitCode, stdout, stderr }`: the version of npm that wrote it, and what that npm's process ended with and printed. Where the answer came from an advisory endpoint on this machine, its port is written as `PORT`.

- `clean.json`: a tree with no advisories, exit 0;
- `findings.json`: a tree with one vulnerable package (`minimist`, two advisories), exit 1;
- `server-error.json`: the endpoint answered the bulk advisory request with 503;
- `client-error.json`: the endpoint answered the bulk advisory request with 404;
- `no-answer.json`: the endpoint closed the connection without an answer (`socket hang up`).

## Recording again

Run `npm audit --omit=dev --json` with the npm to check against, in a project whose lock file holds the dependencies the answer needs, and for the three endpoint answers with `--registry=http://127.0.0.1:<port>/ --fetch-retries=0` and an endpoint of your own on that port that answers as the file says.
Take `--cache`, `--userconfig` and `--globalconfig` from a folder under `.foedrum/tmp/`, and every `npm_*` and proxy variable out of the environment, so nothing of the machine changes what npm asks or reads.
Write the npm version, the exit code, stdout and stderr as JSON here, with the port replaced by `PORT`, and format it with `npm run lint -- --write`.
If `readAudit` no longer reads the new answers, fix it before the fixtures are replaced.
