A claimed issue whose text looks like it holds a secret stops before anything reads it
## Today

- A claimed issue's body, title and every comment made before its approval reach its brewers, whoever wrote them (`githubOrderText`, `githubOrderTitle`, `githubOrderComments`, `src/github/order-text.ts:59-113`; ADR 0359, ADR 0373); the Innkeeper reads them first.
- Before each attempt of a claimed order that reads the issue, the driver asks the engineer when the issue changed since its approval (`changedOrder`, `src/engine/driver.ts:1240-1255`; ADR 0368).
- `findSecrets` (`src/formats/secrets.ts:51-69`) finds tokens, keys, credential assignments and long random strings, and is already used before text goes public (`withoutSecrets`, `src/engine/out-doc-text.ts:12`); nothing scans a claimed issue's text.

## What to build

Decided with the maintainer on 10 December: a check at pickup for every claimed issue, before anything reads it; a no-model secret scan on all its text; a stop when anything is found, showing it; nothing brews before the check passes.

- [ ] **The parts of a claimed issue:** its title with its body, by its opener, and each comment its brewers would read, by its author.
- [ ] **The secret scan** runs `findSecrets` on every part, whoever wrote it; a 40-character hex string that is a commit of the target repository's clone is not a secret.
- [ ] **A gate before each attempt of a claimed order that reads its issue**, after the changed-issue check: it reads the parts and checks each one not yet checked at its last change. When none is found, it records each part with the time it passed and the attempt starts; when one is found, the batch goes Stuck on `sanitize` and the attempt waits.
- [ ] **A part is checked once per change**, recorded per target issue, so a second order of the same issue checks only what changed since; a "continue" at a changed-issue stop leads to the check of the changed part before the next attempt.
- [ ] **The stop shows each part found:** who wrote it, the line, and what kind of secret it looks like, never the text; it says to revoke the secret now and edit it out of the issue, and to delete the original from the issue's edit history on GitHub. It reads the same on `foedrum stuck`, the status comment, serve's line and `foedrum --help`.
- [ ] **Answers:** `continue` (the engineer edited the issue; the check runs again before the attempt), `keep` (the engineer judged the hit is no secret: the parts are recorded as checked, nothing is edited, the attempt starts; decided 10 December), `stop` (the batch ends as a cancel does). A wrong word is refused with the lines to type.
- [ ] Side paths in tests: a retry and a rewind of the held step, a batch held before its first step (the Innkeeper's), a part changed again between the stop and the continue, a deleted comment, a deleted issue, serve stopped between the stop and the answer, a second order of the same issue.
- [ ] docs/design/intake/target-issues.md, docs/design/security.md (the prompt-injection and secret-leakage rows) and docs/design/humans/commands.md say it.
- [ ] A new ADR.

**Compatibility:** none before the first publish (M7): change a format, field or name everywhere at once, with no optional field, alias or fallback kept for data written before it.

Size: about 330 lines of src, 460 of tests and 70 of docs, about 1,290 with review rounds (estimated from the code read on 10 December; #987, the changed-issue stop with its activity reader, was 1,859). Over 1,000, but one mechanism: the gate and its stop.

Blocked by: none.

