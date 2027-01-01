// Cobertura XML as a coverage report (docs/design/checks/red-proof.md): each class's file under a
// `<source>`, and its `line` elements with their hits and `condition-coverage`. Pure.

import {
  addLine,
  type CoveredLine,
  isAbsolutePath,
  linesOf,
  type ReadCoverage,
  reportPath,
  type WrittenFrom,
} from './coverage-report.ts';
import { type Element, elements, NotXml, readXml, textOf } from './xml.ts';

/** Every element named `name` under `element`, in document order. */
const descendants = (element: Element, name: string): Element[] =>
  elements(element).flatMap((child) =>
    child.name === name ? [child, ...descendants(child, name)] : descendants(child, name),
  );

const COUNT = /^\d+$/;
// `50% (1/2)`: the branches taken of the line's branches.
const CONDITIONS = /\((\d+)\/(\d+)\)$/;

/** A class's filename under each of the `<source>`s, or as it is when it is whole or there is none. */
const underSources = (filename: string, sources: readonly string[]): string[] =>
  sources.length === 0 || isAbsolutePath(filename)
    ? [filename]
    : sources.map((source) => `${source}/${filename}`);

/**
 * A class's file relative to `root`, or undefined outside it. Its filename is relative to one of
 * the `<source>`s. With several (coverlet adds `C:\` when it also measures the test assembly), a
 * filename may land inside `root` under more than one, so the one whose file `exists` there wins.
 * A filename some writers give whole, from a root or a drive, is under none. A relative path is
 * under `folder`.
 */
function fileOf(
  filename: string,
  sources: readonly string[],
  root: string,
  folder: string,
  exists: (file: string) => boolean,
): string | undefined {
  const inside = underSources(filename, sources)
    .map((path) => reportPath(path, root, folder))
    .filter((file) => file !== undefined);
  return sources.length <= 1 || isAbsolutePath(filename) ? inside[0] : inside.find(exists);
}

/**
 * The lines of a Cobertura report, its paths relative to `root`, or why it is not one. A relative
 * path is under the folder `writtenFrom` gives.
 */
export function parseCobertura(
  text: string,
  root: string,
  exists: (file: string) => boolean = () => true,
  writtenFrom: WrittenFrom = () => '',
): ReadCoverage {
  let coverage: Element;
  try {
    coverage = readXml(text.replace(/^﻿/, ''));
  } catch (error) {
    if (!(error instanceof NotXml)) throw error;
    return { readable: false, reason: `it is not XML: ${error.message}` };
  }
  if (coverage.name !== 'coverage') {
    return {
      readable: false,
      reason: `its root element <${coverage.name}> is no Cobertura report`,
    };
  }
  // An empty source would put every filename under the file system's root.
  const sources = descendants(coverage, 'source')
    .map((source) => textOf(source).trim())
    .filter((source) => source !== '');
  const classes = descendants(coverage, 'class');
  const folder = writtenFrom(
    classes.flatMap(({ attributes }) => underSources(attributes.get('filename') ?? '', sources)),
  );
  const files = new Map<string, Map<number, CoveredLine>>();
  // A file in several classes (partial, nested, compiler-made) takes the most hits per line.
  for (const element of classes) {
    const filename = element.attributes.get('filename');
    const file =
      filename === undefined ? undefined : fileOf(filename, sources, root, folder, exists);
    if (file === undefined) continue;
    const lines = linesOf(files, file);
    for (const line of descendants(element, 'line')) {
      const number = line.attributes.get('number') ?? '';
      const hits = line.attributes.get('hits') ?? '';
      if (!COUNT.test(number) || !COUNT.test(hits)) {
        // The attributes are the tested code's output: they stay out of the reason.
        return {
          readable: false,
          reason: 'it has a <line> whose number or hits is not a whole number',
        };
      }
      const [, taken, total] =
        CONDITIONS.exec(line.attributes.get('condition-coverage') ?? '') ?? [];
      addLine(
        lines,
        Number(number),
        taken === undefined || total === undefined
          ? { hits: Number(hits) }
          : { hits: Number(hits), branches: { taken: Number(taken), total: Number(total) } },
      );
    }
  }
  return { readable: true, report: files };
}
