// What a batch's commits would publish that looks like a secret, the pure core of the push's scan
// (docs/design/recipes/open-pull-request.md): the messages, the headers and the added lines that
// `git log` shows for them. A finding names the commit, the file (or the message, or the header),
// the first line of its kind there (none for a header, a binary file or a path) and the kind,
// never the text it matched.

import { COMMIT_HEX, isCommitSha, type ScanFinding } from '../schemas/store.ts';
import { findSecrets, type IsCommit } from './secrets.ts';

/** The place of a finding in a commit's message. */
export const MESSAGE = 'message';

/** The place of a finding in a file whose path would itself say too much. */
const SECRET_PATH = 'a file whose path looks like a secret';

const BINARY = 'binary file';

// A commit's headers in `git log --format=raw`: the tree and parents are hashes the push needs,
// the author and committer are named by their header, and any other header by `header <name>`.
const COMMIT_LINE = 'commit ';
/** The commit a `commit <sha>` line starts, a full sha; undefined for any other line. */
const commitOf = (line: string): string | undefined => {
  const sha = line.startsWith(COMMIT_LINE) ? line.slice(COMMIT_LINE.length) : '';
  return isCommitSha(sha) ? sha : undefined;
};
const UNREAD_HEADERS = new Set(['tree', 'parent']);
const PEOPLE = new Set(['author', 'committer']);
const SIGNATURES = new Set(['gpgsig', 'gpgsig-sha256']);
const HEADER_NAME = /^[a-z][a-z0-9-]*$/;
const SECRET_HEADER = 'a header';
const BASE64 = 'long base64 string';

// A package lock's integrity hashes (Subresource Integrity) look random and are not secret. In any
// other file such a prefix could disguise a key, so only a lock's are left out.
const INTEGRITY = /\bsha(?:1|256|384|512)-[A-Za-z0-9+/]+={0,2}/g;
const LOCKS = new Set(['package-lock.json', 'npm-shrinkwrap.json', 'yarn.lock', 'pnpm-lock.yaml']);
const isLock = (path: string): boolean => LOCKS.has(path.split('/').at(-1) ?? '');

const HUNK = /^@@ -\d+(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/;

/** The findings, one per commit, place and kind, at the first line found, in the order found. */
const collect = () => {
  const found = new Map<string, ScanFinding>();
  return {
    add: (finding: ScanFinding): void => {
      const { commit, place, kind } = finding;
      const key = JSON.stringify([commit, place, kind]);
      if (!found.has(key)) found.set(key, finding);
    },
    list: (): ScanFinding[] => [...found.values()],
  };
};

/** Each commit of the output of `git log --format=%x00%H%n%B`, in order: one after each NUL. */
const messagesOf = (log: string): { commit: string; lines: string[] }[] =>
  log
    .split('\0')
    .slice(1)
    .map((chunk) => {
      const [commit = '', ...lines] = chunk.split('\n');
      return { commit, lines };
    });

/** The findings in the messages of the commits `messagesOf` reads. */
export const scanMessages = (log: string, isCommit: IsCommit): ScanFinding[] => {
  const found = collect();
  for (const { commit, lines } of messagesOf(log)) {
    for (const { kind, line } of findSecrets(lines.join('\n'), isCommit)) {
      found.add({ commit, place: MESSAGE, line, kind });
    }
  }
  return found.list();
};

/** The kind of a finding that is a tool's attribution, which is no secret. */
export const ATTRIBUTION_KIND = 'a tool attribution line';

/**
 * How a failed scan's reason starts when attribution lines are all it found: the retry reads it
 * there, as the failed attempt records no findings.
 */
export const ATTRIBUTION_ONLY = "the attempt's commit messages credit a tool as an author";

// A trailer or footer line that names Claude as an author. A person named Claude is none.
const ATTRIBUTION = [
  /^assisted-by:[^\n]*\bclaude\b/i,
  /^co-authored-by:[^\n]*(?:\bclaude (?:code|opus|sonnet|haiku|fable)\b|\bnoreply@anthropic\.com\b)/i,
  /^(?:🤖 )?generated with [^\n]*\bclaude\b/i,
];

/**
 * The first line of each commit message, in the output `scanMessages` reads, that credits a tool: the
 * `attribution` setting removes what the tool appends, never what its model writes.
 */
export const scanAttribution = (log: string): ScanFinding[] =>
  messagesOf(log).flatMap(({ commit, lines }) => {
    const at = lines.findIndex((line) => ATTRIBUTION.some((each) => each.test(line)));
    return at === -1 ? [] : [{ commit, place: MESSAGE, line: at + 1, kind: ATTRIBUTION_KIND }];
  });

/**
 * The findings in the headers of each commit in the output of `git log --format=raw`: the author,
 * the committer, and every other header the push carries and `%B` does not show (a signature, an
 * encoding, a merged tag). The message, indented below them, is `scanMessages`' to read.
 */
export const scanHeaders = (log: string, isCommit: IsCommit): ScanFinding[] => {
  const found = collect();
  let commit = '';
  let inHeaders = false;
  const headers: { name: string; lines: string[] }[] = [];
  const flush = (): void => {
    for (const { name, lines } of headers) {
      if (UNREAD_HEADERS.has(name)) continue;
      // A name is published too: a finding never names one that looks like a secret.
      const plain = HEADER_NAME.test(name) && findSecrets(name, isCommit).length === 0;
      const place = PEOPLE.has(name) ? name : plain ? `header ${name}` : SECRET_HEADER;
      for (const { kind } of findSecrets(lines.join('\n'), isCommit)) {
        // A signature's armour is base64 by nature; a token in it is still found by its own kind.
        if (SIGNATURES.has(name) && kind === BASE64) continue;
        found.add({ commit, place, kind });
      }
    }
    headers.length = 0;
  };
  for (const stored of log.split('\n')) {
    // git ends the headers only at an empty line, so a line that is only a CR is still a header.
    const line = stored.endsWith('\r') ? stored.slice(0, -1) : stored;
    const start = commitOf(line);
    if (start !== undefined) {
      flush();
      commit = start;
      inHeaders = true;
    } else if (!inHeaders) {
      // The message, indented, is scanMessages' to read.
    } else if (stored === '') {
      flush();
      inHeaders = false;
    } else if (line.startsWith(' ')) {
      headers.at(-1)?.lines.push(line.slice(1));
    } else {
      headers.push({ name: line.split(' ', 1)[0] ?? '', lines: [line] });
    }
  }
  flush();
  return found.list();
};

/** The commits of the output of `git log --format=%x00%H%n%B`, in order. */
export const messageCommits = (log: string): string[] =>
  messagesOf(log).map(({ commit }) => commit);

/** The commits of the output of `git log --format=raw`, in order. */
export const rawCommits = (log: string): string[] =>
  log.split('\n').flatMap((line) => commitOf(line.replace(/\r$/, '')) ?? []);

// The path of `diff --git a/<path> b/<path>`, quoted as git quotes it: both halves name the same
// file, so the line splits in the middle, spaces in the path or not. A renamed file's halves differ:
// its `rename to` line names the path instead.
const pathOf = (header: string): string => {
  const both = header.slice('diff --git '.length);
  const old = both.slice(0, (both.length - 1) / 2);
  return old.startsWith('"') ? `"${old.slice(3)}` : old.slice(2);
};

/**
 * The findings in the output of `git log --format=%x00%H --patch --unified=0` with the prefixes
 * `a/` and `b/`: the added lines of each file, and every binary file, which the scan cannot read.
 * The lines of each hunk are counted from its header, old and new apart, as a context line counts
 * on both sides: an added line is never read as a header, nor a header as part of a hunk.
 */
export const scanPatches = (log: string, isCommit: IsCommit): ScanFinding[] => {
  const found = collect();
  let commit = '';
  let path = '';
  let added: string[] = [];
  // The line each added line has in the file as the commit has it.
  let lines: number[] = [];
  let newLine = 0;
  let oldLeft = 0;
  let newLeft = 0;
  let deleted = false;
  // A path is published too: it is read like a line, and a finding never names one that matches.
  const placeOf = (): string => (findSecrets(path, isCommit).length === 0 ? path : SECRET_PATH);
  const flush = (): void => {
    if (path === '') return;
    const inPath = findSecrets(path, isCommit);
    const place = inPath.length === 0 ? path : SECRET_PATH;
    for (const { kind } of inPath) found.add({ commit, place, kind });
    const joined = added.join('\n');
    const text = isLock(path) ? joined.replace(INTEGRITY, '') : joined;
    for (const { kind, line } of findSecrets(text, isCommit)) {
      const at = lines[line - 1];
      found.add({ commit, place, ...(at === undefined ? {} : { line: at }), kind });
    }
    added = [];
    lines = [];
  };
  for (const line of log.split(/\r?\n/)) {
    if (oldLeft > 0 || newLeft > 0) {
      // `\ No newline at end of file` belongs to the line before it.
      if (line.startsWith('\\')) continue;
      if (line.startsWith('+')) {
        added.push(line.slice(1));
        lines.push(newLine);
        newLine += 1;
        newLeft -= 1;
      } else if (line.startsWith('-')) {
        oldLeft -= 1;
      } else {
        oldLeft -= 1;
        newLeft -= 1;
        newLine += 1;
      }
      continue;
    }
    if (line.startsWith('\0')) {
      flush();
      commit = line.slice(1).trim();
      path = '';
    } else if (line.startsWith('diff --git ')) {
      flush();
      path = pathOf(line);
      deleted = false;
    } else if (line.startsWith('rename to ')) {
      // The path the commit publishes, quoted as git quotes it, which no space needs.
      path = line.slice('rename to '.length);
    } else if (line.startsWith('deleted file mode ')) {
      deleted = true;
    } else if (line.startsWith('Binary files ')) {
      // A binary file the commit deletes publishes nothing: the base has it. The header says so,
      // never the path, which could end in ` and /dev/null`.
      if (!deleted) found.add({ commit, place: placeOf(), kind: BINARY });
    } else {
      const hunk = HUNK.exec(line);
      if (hunk !== null) {
        oldLeft = Number(hunk[1] ?? 1);
        newLine = Number(hunk[2]);
        newLeft = Number(hunk[3] ?? 1);
      }
    }
  }
  flush();
  return found.list();
};

/** A word of text that has a full commit id's length, in either case. */
const COMMIT_WORD = new RegExp(String.raw`\b${COMMIT_HEX}\b`, 'gi');

/** Every 40-character hexadecimal word of `text`: what may be a commit rather than a key. */
export const commitCandidates = (text: string): string[] => [
  ...new Set(text.match(COMMIT_WORD) ?? []),
];
