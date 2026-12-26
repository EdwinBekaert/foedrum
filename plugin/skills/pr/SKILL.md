---
description: Claim an open pull request of a target repository with Foedrum and order it
argument-hint: "<alias>#<n> [--head <sha>]"
disable-model-invocation: true
---

# /foedrum:pr

Claim an open pull request and order it: no other Brewery can claim it, and its batch is held to the head commit it had when it was claimed. A refused claim says why, for example that another Brewery holds the pull request, that it is not open, that its head is not the one given, that a Brewery batch opened it, or that the Brewery has no recipe of the name `pullRequestRecipe` gives (`guest-tasting` when left out). Arguments: `$ARGUMENTS`: one pull request (`<alias>#<n>`), and `--head <sha>` when the engineer approves only that head.

Run with the Bash tool, never PowerShell, in this folder (the Brewery's root), the pull request as one single-quoted argument, a `'` inside written `'\''`. Without a Bash tool in this session (Git Bash on Windows), say that the plugin needs it and stop.

1. Without a pull request in the arguments, ask the engineer which pull request to claim. Never choose for the engineer, and claim only the pull request named.
2. Run `foedrum pr '<alias>#<n>' --via plugin`, with ` --head <sha>` before ` --via plugin` only when the arguments give one.
3. Show its line as it is: the new batch, or why it was refused.
