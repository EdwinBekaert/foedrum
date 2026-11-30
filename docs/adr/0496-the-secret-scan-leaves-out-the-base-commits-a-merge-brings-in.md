# 0496. The secret scan leaves out the base commits a merge brings in

Date: 2026-11-30 · Status: Accepted · Amends [0187](0187-a-committing-brewer-s-attempt-is-scanned-for-secrets-when-it-ends-done.md) (the range the attempt's scan reads, and what the push's scan, the last line, reads of a merge of the base) and [0079](0079-the-push-scans-the-batch-s-commits-for-secrets.md) (the scan reads every commit from the base, but not those a merge brings in from it)

## Context
The scan reads the range `tip ^since` ([ADR 0079](0079-the-push-scans-the-batch-s-commits-for-secrets.md)), with lazy fetching off (`GIT_NO_LAZY_FETCH`, `protocol.allow=never`).
In a conflict round the Cellarman merges the base ([ADR 0164](0164-a-batch-merges-its-base-before-its-last-check.md)), so the range also holds every base commit the merge brings in.
The Brewery's clone is a `blob:none` partial clone, so the file contents of those commits are often missing, and git fails.
On Brewery #57 (#1214), implement #11, a conflict round that merged 63 base commits, ended `blocked (environment): the commits since 4510e69 were not scanned for secrets: git log failed: warning: lazy fetching disabled`.
The scan already avoids reading the base's changes as the batch's for a merge's own diff (`mergedPatches` diffs a merge against its last parent); the range itself did not.

## Decision
- **The range also excludes each merge's last parent** (`^<parent>`), the base the merge brought in, in the messages, headers and patches reads: only the batch's own commits and what each merge itself adds are read (`secretScan`, `src/workspace/branch-push-git.ts`).
- **The merges are listed first** (`git rev-list --merges --parents` over the range without the exclusions), since the exclusions come from them.
  A last parent that is no full sha is not used, as `mergedPatches` did not.
- **The merges are listed again over the range with the exclusions** when the first list held any, and only those are diffed: a merge the base itself holds (a pull request it merged) is no longer in the range, and a diff of it would read base blobs the clone may lack.
- **A merge's own resolution is still read**: against its last parent, as before ([ADR 0164](0164-a-batch-merges-its-base-before-its-last-check.md)).
- **The push's scan is the same function**, so the push leaves out the same commits: the last line no longer reads the base commits a merge brings in, which the base's own history owns.

## Consequences
- A conflict round whose merge brings in files the clone has not read is scanned, with no consultant fetching the blobs.
- A secret in a base commit is never reported as the batch's; it was the base's before the batch.
- A batch commit that is reachable from a merge's last parent is not read either, so a brewer's own merge of a branch of its own hides that branch's commits from the scan; the merge itself is still read against its last parent.
- The `rev-list` is the first git call of a scan, not the fourth, and a scan whose range holds a merge makes a second one.

## Alternatives considered
- **Fetch the missing blobs before the scan:** a transport in a scan that runs with none ([ADR 0079](0079-the-push-scans-the-batch-s-commits-for-secrets.md)).
- **Exclude them in the attempt's scan only:** the push's scan fails the same way on the same range, and the push is the last line before anything leaves the machine.
