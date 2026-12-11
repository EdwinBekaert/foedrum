# Intake

How orders reach a Brewery, how they are broken down and routed, and what Foedrum does in the repositories it works on.

| Page | What it covers |
|---|---|
| [Trackers and code hosts](trackers.md) | The roles GitHub plays, the rule that a tracker is intake and projection only, and how GitHub's sub-issues and "blocked by" links behave (spike #18) |
| [Polling](polling.md) | Conditional requests, rate limits |
| [Work breakdown](work-breakdown.md) | Orders, sub-orders, bottles, dependency kinds, release signals |
| [The system map](system-map.md) | What each repository publishes and which depends on which, from its manifests, for the planners |
| [Target-repository issues](target-issues.md) | The work queue, claims, marks and release |
| [Ranking](ranking.md) | The order a pass orders and claims in, and `foedrum rank` |
| [Limits](limits.md) | A recipe's `concurrency`, the open-order limit and the touches limit: what the walk skips |
| [Open pull requests](open-pull-requests.md) | Their ends, the checks on their head, and the check against a base that moved |
| [Bug reports](triage.md) | A claimed bug report: the infection check, its steps and its two stops |
| [Routing](routing.md) | How an order gets its recipe |
