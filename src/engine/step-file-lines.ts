// How the status comment and the merge brief name the recipe, brewer and lens files a batch's
// attempts started with (docs/design/humans/github.md). A file's name comes from whoever committed
// it.

import { code, longest, shortSha } from './comment-text.ts';
import type { Batch } from './fold.ts';
import { withoutSecrets } from './out-doc-text.ts';
import { plainWithin } from './plain-within.ts';
import type { RecordedFile } from './step-files.ts';

/** Where Foedrum's own repository is, whatever the Brewery's host. */
const GITHUB = 'https://github.com';

/** The heading both comments give the files. */
export const filesHeading = '**Recipe, brewers and lenses**';

/** How much of a comment the files take, so a long list never cuts what follows them. */
const budget = 10_000;
/** How many attempts the line of one file names. */
const mostRan = 10;

/** The file at its recorded commit on `host`, when a repository there has that commit. */
const fileUrl = (host: string, { repo, commit, path }: RecordedFile): string | undefined =>
  repo === undefined || commit === undefined
    ? undefined
    : `${host}/${repo}/blob/${commit}/${path.split('/').map(encodeURIComponent).join('/')}`;

/** `origin/name` at its version, behind a link to `url` when there is one. */
const named = ({ origin, name, path, version }: RecordedFile, url: string | undefined): string => {
  const at = `version ${code(shortSha(version))}`;
  const read = `${name} ${path}`;
  if (withoutSecrets(read, '', () => false) !== read) {
    return `${origin}/… (its name looks like a secret), ${at}`;
  }
  const label = plainWithin(`${origin}/${name}`, longest);
  return `${url === undefined ? label : `[${label}](<${url}>)`}, ${at}`;
};

/**
 * A line for each file the attempts of `batch` started with, one for each version, with the
 * attempts that did: the recipes first, then the brewers, so a cut keeps them.
 */
const used = (
  batch: Batch,
  url: (file: RecordedFile) => string | undefined,
): Map<string, string[]> => {
  const ran = [...batch.steps.values()].flatMap(({ id, attempts }) =>
    [...attempts.values()].flatMap((attempt) =>
      attempt.phase === 'scheduled' || attempt.files === undefined
        ? []
        : [{ at: `${id}#${attempt.attempt}`, files: attempt.files }],
    ),
  );
  const all = [
    ...ran.map(({ at, files }) => ({ at, kind: 'Recipe', file: files.recipe })),
    ...ran.map(({ at, files }) => ({ at, kind: 'Brewer', file: files.brewer })),
    ...ran.flatMap(({ at, files }) => files.lenses.map((file) => ({ at, kind: 'Lens', file }))),
  ];
  const lines = new Map<string, string[]>();
  for (const { at, kind, file } of all) {
    const line = `- ${kind} ${named(file, url(file))}`;
    lines.set(line, [...(lines.get(line) ?? []), at]);
  }
  return lines;
};

/** As many of `lines` as fit the budget, and how many more there are. */
const within = (lines: readonly string[]): string[] => {
  let length = 0;
  let kept = 0;
  for (const line of lines) {
    length += line.length + 1;
    if (length > budget) break;
    kept++;
  }
  const more = lines.length - kept;
  return more === 0 ? [...lines] : [...lines.slice(0, kept), `- … and ${more} more, not listed`];
};

const attempts = (ran: readonly string[]): string => {
  const shown = ran.slice(0, mostRan).map(code).join(', ');
  return ran.length > mostRan ? `${shown} and ${ran.length - mostRan} more` : shown;
};

/** The status comment's lines: every file on `githubUrl` links to it, with who ran with it. */
export const statusFileLines = (batch: Batch, githubUrl = GITHUB): string[] => {
  const found = used(batch, (file) =>
    fileUrl(file.origin === 'default' ? GITHUB : githubUrl, file),
  );
  return within([...found].map(([line, ran]) => `${line}: ${attempts(ran)}`));
};

/**
 * The merge brief's lines. It is posted on a target repository's pull request, so it links that
 * repository's own files alone and names no path of the Brewery.
 */
export const briefFileLines = (batch: Batch, githubUrl = GITHUB): string[] => {
  const found = used(batch, (file) =>
    file.origin === 'project' ? fileUrl(githubUrl, file) : undefined,
  );
  return within([...found.keys()]);
};
