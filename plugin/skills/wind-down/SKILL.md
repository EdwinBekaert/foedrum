---
description: Wind the Foedrum Brewery down: nothing new starts, what brews goes on, and serve then stops
disable-model-invocation: true
---

# /foedrum:wind-down

Wind the Brewery down (#1239): serve claims no new issue, orders none and starts no batch that is still Ordered; the batches already brewing go on through their steps until each is on tap, Stuck or done, and serve then stops by itself. Ctrl+C on serve still stops it at once. No arguments.

Run with the Bash tool, never PowerShell, in this folder (the Brewery's root). Without a Bash tool in this session (Git Bash on Windows), say that the plugin needs it and stop.

1. Run `foedrum wind-down --via plugin`.
2. Show its line as it is: that the Brewery winds down, or why it was refused (it is refused while no `foedrum serve` runs).
