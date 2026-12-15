# 1889. pasta forwards a setup's resolver to systemd-resolved's upstream server behind its stub

Date: 2026-12-15 · Status: Accepted · Amends [0400](0400-pasta-comes-first-for-a-setup-where-its-resolver-works-and-slirp4netns-s-gap-is-recorded.md) (pasta works behind systemd-resolved's stub, and doctor's advice keeps the setup isolated)

## Context
A Linux setup gets pasta only where "its resolver works": the first `nameserver` of the host's `/etc/resolv.conf` is an IPv4 address off the loopback ([ADR 0400](0400-pasta-comes-first-for-a-setup-where-its-resolver-works-and-slirp4netns-s-gap-is-recorded.md)).
A host with systemd-resolved has `/etc/resolv.conf` as the stub link naming only `127.0.0.53`, so such a host got slirp4netns, which is not isolated, or pasta with no resolver.
On a Debian 13 machine set up for a Brewery, `foedrum doctor` advised installing slirp4netns, which swaps an isolated setup for one that is not.
systemd-resolved also writes `/run/systemd/resolve/resolv.conf`, which lists the real upstream servers, and ADR 0400 left `--dns-host` with that file as an alternative "until a case needs it".
This is that case, asked by the maintainer from setting up a machine of its own.

The owner is the check sandbox, the row "A check step running code a brewer wrote" in [`docs/trust-boundaries.md`](../trust-boundaries.md).
This adds no layer and no access: the setup's namespace still holds only `nameserver 10.0.2.3`, and pasta forwards its queries to a server the host's own resolver already uses.

## Decision

### The upstream server
`pastaUpstream` (`src/platform/check-sandbox.ts`) names the server pasta is told to forward to, or none:

- **When:** every `nameserver` of `/etc/resolv.conf` is an IPv4 loopback address, and there is at least one.
  A file that names a server off the loopback after the stub, or a plain file, keeps ADR 0400's rule: pasta forwards to the first nameserver alone, so an upstream behind a loopback first server would not be the one pasta uses.
- **Which:** the first `nameserver` of `/run/systemd/resolve/resolv.conf` that is an IPv4 address off the loopback, since pasta runs with `-4`.
  A file that cannot be read, or that names none, gives none and the gap is as before.
- **Read as text:** a byte order mark at a file's start is read past, and no query is sent.

`pastaResolverGap` finds no gap where `pastaUpstream` names a server, so `setupStack` chooses pasta there, beside slirp4netns too.
pasta then gets `--dns-host <server>` before the pid, and its other arguments do not change; the setup's own `/etc/resolv.conf` stays `nameserver 10.0.2.3`.
`--dns-host` is the option ADR 0400 cites from passt's documentation, and a pasta takes it only from its snapshot of 2024-10-30; an older one stops at the unknown option.
Where `pastaUpstream` names a server, the setup runs `pasta --help` once, with no shell and a deadline of 10 seconds, and the server counts only when the help, on stdout or on stderr as older pasta prints it, names `--dns-host`; a help that was killed, or that lacks the option, is read as no server named, so the stack is chosen as before.
No help is asked where no server is named, or where pasta is not on PATH.

### Doctor
- `Setup network: pasta, isolated (a mount namespace of its own on an empty root, ADR 0400; names looked up through systemd-resolved's upstream <address>)` where an upstream is used.
- Where pasta has a gap and slirp4netns is missing, the line names the fix that keeps the setup isolated first, `sudo ln -sf /run/systemd/resolve/resolv.conf /etc/resolv.conf` where systemd-resolved runs, and slirp4netns only after it, as the fallback that is not isolated.
  The line where slirp4netns is chosen names the same link after `pasta is here, but <gap>`, as the fix that keeps the setup isolated.

Doctor's shell reads `/run/systemd/resolve/resolv.conf` on Linux beside `/etc/resolv.conf`, each read apart, so an unreadable one never hides the other; the fact is absent when it cannot be read.
Where pasta is on PATH and the two files would name an upstream server, it also asks `pasta --help` once, with a deadline of 10 seconds, and records whether it names `--dns-host` (`pastaDnsHost`); diagnose uses systemd-resolved's file only where that fact is true, so the line is the one the setup's own choice gives.

### Migration
None.
Nothing a Brewery holds changes; a setup on a host with systemd-resolved starts pasta where it started slirp4netns, with no step by the user.

## Consequences
- A Linux host with systemd-resolved, pasta and a readable `/run/systemd/resolve/resolv.conf` runs its setups isolated with no change of its `/etc/resolv.conf`.
- The upstream is read once per setup, before its stack starts; a file that changes between that read and pasta's start is the host's own race, and the setup's lookups then fail as a gap would.
- CI's ubuntu leg names only the stub, so its setup cases may now run on pasta where `/run/systemd/resolve/resolv.conf` names an IPv4 server there.

## Alternatives considered
- **Link `/etc/resolv.conf` to systemd-resolved's file for the user.** It changes the host's files, which Foedrum does not do; doctor names the command instead.
- **Take the first non-loopback server of systemd-resolved's file whatever `/etc/resolv.conf` names.** A host that names a LAN server after the stub already has its own order; pasta's default forwards to its first server alone, and a different upstream there would change which server answers.
- **Install slirp4netns, as doctor advised.** It is not isolated (ADR 0400).
