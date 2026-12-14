// Part of `npm run check`: fails on a ring of modules in src/ that load each other, since node runs
// one module of a ring before an import of it has finished, and an `export const` read at load
// time then throws (ADR 1861). An import that loads code is any static `import … from`,
// `export … from` or `import '…'` but `import type` and `export type`: `import { type A } from`
// still loads the module, as an empty `import {} from` after type stripping. `import()` loads only
// when it is called, so it closes no ring at load time. No ring is excepted: each is broken.
// Exit 0: no ring. Exit 1: for each ring a line naming its modules, then a line per import in it.

import { readdirSync, readFileSync } from 'node:fs';
import { join, posix, sep } from 'node:path';
import { scan } from './source-scan.ts';

export interface Load {
  // The relative specifier, as written.
  specifier: string;
  // The line of its import or export keyword, from 1.
  line: number;
}

// Each module and the modules it loads.
export type Graph = ReadonlyMap<string, readonly string[]>;

// A static import or export with `from`, up to the quote of its specifier. The clause holds only
// names, braces, commas and `*`, and never the next `import` or `export`, so it cannot run from a
// declaration such as `export interface A {}` into the statement after it. `type` followed by
// `from` or `,` is a default import named type, which loads.
const FROM =
  /(?<![\w$.])(?:import|export)\s+(?<type>type\s+(?!from\b)(?=[\w$*{]))?(?:(?!\b(?:import|export)\b)[\w$\s,{}*])*?\bfrom\s*(?=['"])/g;
// `import '…'`, which runs the module for its effect.
const BARE = /(?<![\w$.])import\s*(?=['"])/g;

/** The relative specifiers source loads when it loads, with their lines, in source order. */
export const loadedBy = (source: string): Load[] => {
  const { code, literals } = scan(source);
  const literalAt = new Map(literals.map(({ start, value }) => [start, value]));
  const lineAt = (offset: number) => source.slice(0, offset).split('\n').length;
  const found: { offset: number; specifier: string }[] = [];
  for (const match of [...code.matchAll(FROM), ...code.matchAll(BARE)]) {
    if (match.groups?.type !== undefined) continue;
    const specifier = literalAt.get(match.index + match[0].length);
    if (specifier?.startsWith('./') || specifier?.startsWith('../')) {
      found.push({ offset: match.index, specifier });
    }
  }
  return found
    .sort((a, b) => a.offset - b.offset)
    .map(({ offset, specifier }) => ({ specifier, line: lineAt(offset) }));
};

/**
 * The rings of graph, each as its modules sorted, the rings sorted by their first module: the
 * strongly connected parts of more than one module, and each module that loads itself (Tarjan's).
 */
export const ringsOf = (graph: Graph): string[][] => {
  const index = new Map<string, number>();
  const low = new Map<string, number>();
  const stack: string[] = [];
  const onStack = new Set<string>();
  const rings: string[][] = [];
  const visit = (module: string) => {
    index.set(module, index.size);
    low.set(module, index.size - 1);
    stack.push(module);
    onStack.add(module);
    for (const next of graph.get(module) ?? []) {
      if (!index.has(next)) {
        visit(next);
        low.set(module, Math.min(low.get(module) ?? 0, low.get(next) ?? 0));
      } else if (onStack.has(next)) {
        low.set(module, Math.min(low.get(module) ?? 0, index.get(next) ?? 0));
      }
    }
    if (low.get(module) !== index.get(module)) return;
    const part = stack.splice(stack.indexOf(module));
    for (const member of part) onStack.delete(member);
    if (part.length > 1 || graph.get(module)?.includes(module)) rings.push(part.sort());
  };
  for (const module of graph.keys()) if (!index.has(module)) visit(module);
  return rings.sort((a, b) => ((a[0] ?? '') < (b[0] ?? '') ? -1 : 1));
};

const FIX =
  'move what one of them needs into a module none of them loads, or import it with import type when it is only a type (ADR 1861)';

const ringLine = (ring: readonly string[]): string => {
  const names = ring.map((module) => `src/${module}`);
  if (names.length === 1) return `${names[0]} loads itself: ${FIX}`;
  return `${names.slice(0, -1).join(', ')} and ${names.at(-1)} load each other: ${FIX}`;
};

/**
 * The command without the process: reads every .ts file under srcDir, writes each ring's line and
 * a line per import inside it, `src/<file>:<line> loads src/<file>`, and returns the exit code: 1
 * with any ring, else 0. A specifier that names no .ts file under srcDir is left to tsc.
 */
export const runCycleGuard = (srcDir: string, write: (text: string) => unknown): number => {
  const files = readdirSync(srcDir, { recursive: true, encoding: 'utf8' })
    .filter((path) => path.endsWith('.ts'))
    .map((path) => path.split(sep).join('/'));
  const known = new Set(files);
  const loads = new Map(
    files.map((file) => [
      file,
      loadedBy(readFileSync(join(srcDir, file), 'utf8'))
        .map(({ specifier, line }) => ({
          line,
          to: posix.normalize(posix.join(posix.dirname(file), specifier)),
        }))
        .filter(({ to }) => known.has(to)),
    ]),
  );
  const graph = new Map([...loads].map(([file, edges]) => [file, edges.map(({ to }) => to)]));
  const rings = ringsOf(graph);
  for (const ring of rings) {
    write(`${ringLine(ring)}\n`);
    const inRing = new Set(ring);
    for (const file of ring) {
      for (const { line, to } of loads.get(file) ?? []) {
        if (inRing.has(to)) write(`src/${file}:${line} loads src/${to}\n`);
      }
    }
  }
  return rings.length > 0 ? 1 : 0;
};

/**
 * runCycleGuard's exit code only when the file is the script run (`isMain`), else undefined, so the
 * script's last line has no branch of its own and both cases run under a test.
 */
export const exitCodeWhenMain = (
  isMain: boolean,
  ...args: Parameters<typeof runCycleGuard>
): number | undefined => (isMain ? runCycleGuard(...args) : undefined);

process.exitCode = exitCodeWhenMain(
  import.meta.main,
  join(import.meta.dirname, '..', 'src'),
  process.stdout.write.bind(process.stdout),
);
