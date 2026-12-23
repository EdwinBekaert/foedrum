# 1981b. A pilot batch commits its findings to a Brewery branch of its own

Date: 2026-12-19 · Status: Accepted · Amended by [1982](1982-a-pilot-s-panel-decides-with-a-person-what-follows-each-finding.md)

## Context

A pilot (#1981) ends with what its trial found, point by point of the approved scope.
A person reads the findings on the Brewery issue, and they are too long for a comment to hold whole.
The trial may run on a claimed issue of a target repository, which a pilot changes nothing in.

## Decision

The trial's brewer writes the out doc schema `pilotFindings`: at most one finding for each point, each of at most 2,000 characters.
The engine's action `writeFindings` writes them, with no brewer and no model.
It commits one file, `pilot/<n>/findings.md`, to the Brewery's branch `foedrum/pilot/<n>`, `n` being the number of the Brewery issue, pushes it after the secret scan, never by force, and comments on that issue with a link to the file at that commit, the number of the trial's attempts as rounds and the tokens of every session.
Only the Brewery's clone commits and pushes.
Where the shell gives no clone of the Brewery, the comment holds a section for each finding, each cut to fit, and says the findings are not committed.
A push the scan stops or the remote refuses ends the action blocked on the environment, with no comment.

The findings are a model's text: the file and the comment show each as one line of plain text, with a fixed line for one that looks like a secret, as written or as shown.

## Consequences

The branches of pilots stay until a person deletes them.
A finding loses its line breaks and its Markdown.
A second batch of the same Brewery issue commits over the first one's file, and the first one's link still shows what it wrote.
Without a clone, what a cut drops is only in the store.
