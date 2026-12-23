# 2214. A merged batch's leftovers go into one issue per target repository

Date: 2026-12-23 · Status: Accepted · Amends [0191](0191-the-step-a-findings-route-goes-back-to-records-a-disposition-for-each-finding.md) (the pull request names no security finding left as pre-existing), [0345](0345-a-pull-request-past-a-skip-says-so-and-an-ended-batch-s-status-comment-is-left-alone.md) (a security finding from before the change that a skip left open is only counted), [0349](0349-a-group-s-round-back-carries-every-finding-of-the-round.md) (a round holds what each of two attempts answered, and reads the answers of an attempt no findings route brought back), [0469](0469-a-person-answers-the-open-findings-of-a-findings-stop-with-fix-and-ignore-by-their-numbers.md) and [1266](1266-a-change-under-claude-is-a-person-s-never-a-brewer-s.md) (the pull request and the merge brief list no ignored security finding from before the change), [0356](0356-a-pre-existing-finding-becomes-a-brewery-issue-once-the-pull-request-merges.md) (only a security finding opens a Brewery issue), [0547](0547-a-taster-that-approves-with-only-minor-findings-the-change-introduced-goes-on-with-no-round.md) (a finding the change did not introduce is followed by a Brewery issue only when it is a security one), [1434](1434-a-taster-s-approval-with-a-finding-from-before-the-change-sends-no-round-and-its-mark-opens-the-brewery-issue.md) (an approving Taster's mark files into the leftovers issue), [1757](1757-an-approving-round-s-mark-files-its-finding-a-cancel-asks-to-unassign-and-a-claim-holds-back-only-an-issue-it-can-have-made.md) (every approving round's mark files into the leftovers issue, a security finding's apart), [1935](1935-a-rewind-goes-on-to-a-step-the-batch-never-reached-and-gives-a-rewound-cellarman-the-last-taste-s-findings.md) (a rewound brewer's answers count for the filing, the merge brief and a later Taster too, and one that names no step counts for one reviewer), [2025a](2025a-the-finer-reports-test-findings-and-the-tests-guard-hands-over-only-along-a-findings-route-to-the-gauger.md) (a Finer's test findings go into the leftovers issue), [0840](0840-an-unmet-item-and-a-missing-capability-become-follow-on-issues-on-the-target-repository.md) (an unmet item and a missing capability open no issue of their own), [2132](2132-mutant-survivors-are-filed-at-the-merge-into-one-open-mutants-issue.md) (the mutants issue became the leftovers issue) and [2133](2133-an-issue-opened-on-a-target-takes-the-milestone-of-the-issue-its-order-came-from.md) (a new leftovers issue takes the milestone, as the follow-on and mutants issues did)

## Context

A merged batch left its remarks in three places: a Brewery issue per pre-existing finding, a follow-on issue on the target per unmet item and per missing capability, and the mutants issue.
A person had many small issues to read, sort and close, most of them too small to brew alone.

## Decision

- Each target repository has one open leftovers issue, which takes a section per merged batch and works as the mutants issue did. Its label is `foedrum:leftovers`, and it has no brew label.
- A section lists what was already wrong, what is still missing and the mutants no test catches. An item that an open leftovers issue not labelled `foedrum:brew` already lists is not listed again.
- Within a batch a finding counts once. One a brewer left as pre-existing goes to a later round of its step only when that round raised it again and settled it, since a finding only raised again has no newer answer. An answer other than `pre-existing` settles it only when no round after that one raised it again. An approving Taster's mark goes to any later round that raised it again, as before.
- No answer is lost to a later one: a round holds what each of two attempts answered, and an attempt no findings route brought back, as one a rewind scheduled, answers the findings no attempt answered.
- An issue is full at `planning.subOrderLines`, counting 50 lines for a mutant and 100 for any other item, or at what GitHub takes as a body. A section is never split.
- A security finding that was there before the change stays out of it and opens an issue of its own in the Brewery, as before. A target repository may be public. The leftovers issue does not mention it, neither the pull request's body nor the merge brief names it as open, left as pre-existing, left open by a skip or ignored, and the merge brief and the status comment's **Filed** list say only that an issue opens or opened in the Brewery. One a skip went past is only counted. One that was left as pre-existing is held back the same way, whatever the Taster said of it.
- That does not hold back every line that names one. One a brewer dismissed or marked fixed opens no issue, and the line of that answer stays: the merge brief lists it as any other, and so does the pull request's body, but for a fixed one, which it never lists. One the change introduced, which nothing left as pre-existing, is listed as any other when a person skips past it or ignores it. An unmet item of the order is listed as still missing, whatever its lens or step.
- A skipped or ignored finding names no attempt, so it counts as a security one when any attempt of its step would make it one: a wrong guess the other way publishes it.
- A security finding is one of the security lens, named by the finding or by its step. A step that runs the security lens among others makes each of its findings one, whatever lens the finding names. A finding that names no lens, and whose recipe the Brewery no longer has, counts as one.
- A `pre-existing` answer that may be about a security finding is held back from the pull request's body, the merge brief and the leftovers issue too, also where no finding is at its place, since its words may still say what. With no security finding at its place it opens no issue; one that names no step opens one for a security finding there that has a file and that no other answer took.
- The rules are on [the page of all leftovers](../design/recipes/follow-on-issues.md).

## Consequences

- A person reads one issue per repository and labels it to brew, or cuts an order from it.
- An issue opened before this stays open, and an open mutants issue takes no new section.
- A section that fits no open issue opens a new one, so a batch with much left over still opens an issue of its own.
- Deep-brew's last Taster runs the security lens among others, so a finding of it from before the change, unless it is an unmet item, opens a Brewery issue as before and never reaches the leftovers issue.
- A Brewery changes nothing by hand: the size comes from `planning.subOrderLines`, which has a default, and Foedrum makes the label.

## Alternatives considered

- **One issue per kind of leftover:** still several places to look, and each too small to brew.
- **Security findings in the target's issue, without their words:** the line would still say where to look.
