// Part of `npm run check`: fails on a ring of modules in src/ that load each other (ADR 1861).

export interface Load {
  // The relative specifier, as written.
  specifier: string;
  // The line of its import or export, from 1.
  line: number;
}

// Each module and the modules it loads.
export type Graph = ReadonlyMap<string, readonly string[]>;

export const loadedBy = (_source: string): Load[] => {
  throw new Error('not implemented');
};

export const ringsOf = (_graph: Graph): string[][] => {
  throw new Error('not implemented');
};

export const runCycleGuard = (_srcDir: string, _write: (text: string) => unknown): number => {
  throw new Error('not implemented');
};

export const exitCodeWhenMain = (
  _isMain: boolean,
  ..._args: Parameters<typeof runCycleGuard>
): number | undefined => {
  throw new Error('not implemented');
};
