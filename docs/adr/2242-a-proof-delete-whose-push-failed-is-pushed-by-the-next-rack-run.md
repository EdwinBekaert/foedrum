# 2242. A proof delete whose push failed is pushed by the next rack run

Date: 2026-12-24 · Status: Accepted · Amends [1879](1879-the-lab-tech-proves-a-change-with-screenshots-and-video-on-a-proof-branch.md) (rack may push the proof branch when none of the batches has a proof folder left)

## Context

Rack deletes a batch's proof folder before its archive folder, so a delete that throws keeps the archive for the next run ([ADR 1879](1879-the-lab-tech-proves-a-change-with-screenshots-and-video-on-a-proof-branch.md)).
The delete is a commit in the proof worktree and then a push.
When the push failed, the next run found the folder gone from the worktree, pushed nothing and reported success.
Rack then deleted the archive that names the batch, and the screenshots and video stayed on the remote until another write to the branch happened to push them.

## Decision

- **A batch's folder is left to delete while the disk or the worktree's `HEAD` holds it**, so a delete that stopped before its commit is made again.
  A git that cannot tell whether `HEAD` holds it fails the delete.
- **A delete with no folder left to delete commits nothing and asks the remote where its proof branch stands** (`git ls-remote`).
  When the remote lists the branch at another commit than the worktree's `HEAD`, it pushes the branch.
  A remote that does not list the branch gets no such push: it holds nothing to delete, and a person may have removed it.
  A push the remote refuses is handled as ADR 1879 says: the worktree is reset to the remote's branch and the delete is made again there.
- **A remote that cannot be asked fails the delete**, so rack keeps the archive.
- **A remote that is level with the worktree gets no push**, as before.

## Consequences

- The archive stays until a run finds the delete on the remote.
- Where the Brewery has a proof branch, a rack run that deletes archive folders reaches the remote even when none of their batches has a proof folder.
  With the remote unreachable, that run keeps those archive folders.
- The push sends whatever the local branch holds that the remote lacks, the commit of a proof write whose push failed included.
  A proof is checked for secrets before it is committed.
- A Brewery with no proof branch is left as it is.
- **An existing Brewery:** nothing by hand.
  A delete that an earlier version left unpushed goes with the next push of the branch.

## Alternatives considered

- **Push at every delete that finds no folder:** no question to the remote first, but each rack run whose batches never had a proof would push too.
