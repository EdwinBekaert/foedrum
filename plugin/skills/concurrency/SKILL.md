---
description: Set how many batches the Foedrum Brewery brews at once, and optionally how many check steps run at once
argument-hint: "<count> [--checks <count>]"
disable-model-invocation: true
---

# /foedrum:concurrency

Set `concurrency` in the Brewery's `foedrum.jsonc`: how many batches may be Ordered or Brewing at once, and with `--checks` also `checkConcurrency`: how many check steps may run at once (#1758). The file's comments and layout stay. A running `foedrum serve` follows the new count at its next tick: a raised count opens places the intake fills, a lowered one stops nothing and starts nothing new until fewer brew. Arguments: `$ARGUMENTS`: a count from 1 to 20, then optionally `--checks` and a count from 1 to 20.

Every command below runs with the Bash tool, never PowerShell, in this folder (the Brewery's root). Pass each value as one single-quoted argument. Without a Bash tool in this session (Git Bash on Windows), say that the plugin needs it and stop.

1. Without a count in the arguments, ask the engineer which count to set. Never choose for the engineer.
2. Run `foedrum concurrency '<count>' --via plugin`, adding `--checks '<count>'` only when the engineer gave one.
3. Show its line as it is: the counts written, or why it was refused.
