// The coverage report files of a worktree (docs/design/checks/red-proof.md): LCOV by file,
// Cobertura as every `coverage.cobertura.xml` under a folder pattern, each read as a test report is.

import { existsSync, readdirSync } from 'node:fs';
import { join, posix } from 'node:path';
import { readOutDocFile } from '../platform/bounded-read.ts';
import { parseCobertura } from './cobertura.ts';
import {
  type CoverageFormat,
  type CoverageReport,
  isAbsolutePath,
  mergeReports,
  type ReadCoverage,
  reportPath,
} from './coverage-report.ts';
import { parseLcov } from './lcov.ts';
import { MAX_REPORT_BYTES } from './test-report.ts';

/** coverlet's collector names every report so, each under a new folder per test project. */
const COBERTURA_FILE = 'coverage.cobertura.xml';

const LINE_BREAKS = new RegExp(`[\\r\\n${String.fromCodePoint(0x2028, 0x2029)}]`, 'g');

/**
 * A report path as a reason quotes it: the tested code names the folders it writes and the map
 * names the paths, so a line break in either is escaped and cannot start a line of its own.
 */
export const shown = (path: string): string =>
  path.replace(LINE_BREAKS, (character) =>
    character === '\n'
      ? '\\n'
      : character === '\r'
        ? '\\r'
        : `\\u${(character.codePointAt(0) ?? 0).toString(16)}`,
  );

/** The `coverage.cobertura.xml` files under the folders `pattern` matches, relative, sorted. */
function coberturaFiles(root: string, pattern: string): string[] {
  // The walk starts at the folders before the pattern's first glob, not at the whole worktree.
  const parts = pattern.split('/');
  const glob = parts.findIndex((part) => /[*?[{]/.test(part));
  const start = glob < 0 ? parts : parts.slice(0, glob);
  let found: string[];
  try {
    found = readdirSync(join(root, ...start), { recursive: true, encoding: 'utf8' });
  } catch {
    return [];
  }
  const within = `${pattern}/**/${COBERTURA_FILE}`;
  return found
    .map((file) => [...start, ...file.split(/[\\/]/)].join('/'))
    .filter((file) => posix.basename(file) === COBERTURA_FILE && posix.matchesGlob(file, within))
    .sort();
}

/** The text of the file at `path` under `root`, or none for one that is missing, too large or not a plain file. */
export function readSource(path: string, root: string): string | undefined {
  const read = readOutDocFile(join(root, ...path.split('/')), MAX_REPORT_BYTES, root);
  return read.kind === 'text' ? read.text : undefined;
}

/**
 * The coverage at `path`, a file or a folder pattern relative to `root`, or why it is not read. The
 * relative paths of a report are read from the one folder most of them are there under: the
 * report's own, one of `folders`, where its tests may have run, or the root, the first of equals.
 */
export function readCoverage(
  format: CoverageFormat,
  path: string,
  root: string,
  folders: readonly string[] = [],
): ReadCoverage {
  const one = (file: string, parse: (text: string) => ReadCoverage): ReadCoverage | undefined => {
    const text = readOutDocFile(join(root, ...file.split('/')), MAX_REPORT_BYTES, root);
    switch (text.kind) {
      case 'missing':
        return undefined;
      case 'unread':
        return { readable: false, reason: `${shown(file)}: ${text.reason}`, environment: true };
      case 'text': {
        const parsed = parse(text.text);
        return parsed.readable
          ? parsed
          : { readable: false, reason: `${shown(file)}: ${parsed.reason}` };
      }
      default: {
        const unhandled: never = text;
        throw new Error(`Unhandled read ${JSON.stringify(unhandled)}`);
      }
    }
  };
  // Which of several sources a Cobertura filename is under: the one where the file is.
  const there = (file: string): boolean => existsSync(join(root, ...file.split('/')));
  const writtenFrom =
    (file: string) =>
    (paths: readonly string[]): string => {
      const relative = new Set(paths.filter((each) => !isAbsolutePath(each)));
      const own = posix.dirname(file);
      let best = { folder: '', held: 0 };
      for (const folder of new Set([own === '.' ? '' : own, ...folders, ''])) {
        let held = 0;
        for (const each of relative) {
          const at = reportPath(each, root, folder);
          if (at !== undefined && there(at)) held += 1;
        }
        if (held > best.held) best = { folder, held };
      }
      return best.folder;
    };
  switch (format) {
    case 'lcov':
      return (
        one(path, (text) => parseLcov(text, root, writtenFrom(path))) ?? {
          readable: false,
          reason: `no LCOV report at ${shown(path)}`,
        }
      );
    case 'cobertura': {
      const reports: CoverageReport[] = [];
      for (const file of coberturaFiles(root, path)) {
        const parsed = one(file, (text) => parseCobertura(text, root, there, writtenFrom(file)));
        // A file gone since the walk is no report of this run.
        if (parsed === undefined) continue;
        if (!parsed.readable) return parsed;
        reports.push(parsed.report);
      }
      if (reports.length === 0) {
        return { readable: false, reason: `no ${COBERTURA_FILE} under ${shown(path)}` };
      }
      return { readable: true, report: mergeReports(reports) };
    }
    default: {
      const unhandled: never = format;
      throw new Error(`Unhandled coverage format ${JSON.stringify(unhandled)}`);
    }
  }
}
