// Whether a failure says GitHub could not be reached: no connection, a name that does not resolve,
// a timeout, or a server error. Only the forms gh, git, ssh and the GitHub client write count. A
// missing login, a refusal and a rate limit do not, though gh words a missing login as it words no
// connection (docs/design/engine/drivers.md).

// What gh and git say before they say why.
const GH = /gh could not ask GitHub for \S+ \S+: /.source;
const FETCH = /git (?:fetch|ls-remote) failed: /.source;
const ACCESS = /unable to access '[^']*': /.source;

const FORMS: readonly RegExp[] = [
  // gh got no answer: the words after "could not ask" say why.
  new RegExp(
    // On Windows the words after wsarecv and wsasend are in the system's own language.
    `${GH}(?:error connecting to |.*(?:dial (?:tcp|udp)|i/o timeout|TLS handshake timeout|context deadline exceeded|connection reset by peer|wsarecv: |wsasend: |: (?:unexpected )?EOF))`,
  ),
  /GitHub did not answer within \d+ ms/,
  /GitHub answered 5\d\d to /,
  // git over https, then over ssh, then killed at its timeout. A local git command that timed out
  // is no network failure, so the fetch is named.
  new RegExp(
    `${FETCH}fatal: ${ACCESS}.*(?:Could not resolve host|Failed to connect|Couldn't connect|timed out|connection timeout|Connection (?:was )?reset|Recv failure|Empty reply from server|SSL_ERROR_SYSCALL|returned error: 5\\d\\d)`,
  ),
  // Once the transfer began, git names curl's own code: 28 is a timeout, 56 a lost connection.
  new RegExp(
    `${FETCH}(?:error: RPC failed; (?:HTTP 5\\d\\d|curl (?:28|56))|remote: Internal Server Error)`,
  ),
  new RegExp(
    `${FETCH}ssh: (?:Could not resolve hostname |connect to host \\S+ port \\d+: (?:Connection timed out|Connection refused|Network is unreachable|No route to host|Operation timed out))`,
  ),
  new RegExp(`${FETCH}git timed out after \\d+ ms`),
];

const BEFORE_WHY = new RegExp(`^.*(?:${ACCESS}|${GH}|${FETCH})`);

/**
 * `reason`, one that says GitHub was not reached, for a line with little room: without what gh and
 * git say before they say why.
 */
export const whyUnreachable = (reason: string): string =>
  `GitHub cannot be reached: ${reason.replace(BEFORE_WHY, '')}`;

export const cannotReachGitHub = (reason: string): boolean =>
  FORMS.some((form) => form.test(reason));

/**
 * The line of a git command's stderr that says why a fetch it made on its own did not reach
 * GitHub, worded as a failed fetch; nothing for any other failure. A partial clone fetches a file
 * it lacks only when a command needs it, so a command that reads as local can fail on the network,
 * with the reason below the command's first words.
 */
export const lazyFetchUnreached = (stderr: string): string | undefined => {
  const said = stderr.split(/\r?\n/).map((line) => line.trim());
  if (!said.some((line) => /^fatal: could not fetch \S+ from promisor remote/.test(line))) {
    return undefined;
  }
  return said.map((line) => `git fetch failed: ${line}`).find(cannotReachGitHub);
};
