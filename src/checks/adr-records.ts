// The decision records in docs/adr/ as read: which parse, which are refused and why, and the links
// between them. Pure: file texts in.

export interface AdrFile {
  /** The file's name in docs/adr/, such as `0024-state-branch.md`. */
  name: string;
  text: string;
}

/** What a later record does to an earlier one, named as the earlier one's status line says it. */
export type Kind = 'superseded' | 'amended' | 'generalised' | 'extended';

export interface AdrRecord {
  name: string;
  number: string;
  title: string;
}

export interface Refusal {
  name: string;
  /** The line that could not be read, counted from 1. */
  line: number;
  reason: string;
}

/** A record's id, then what kind of link, then the ids at the other end. */
export type Links = Map<string, Map<Kind, Set<string>>>;

export interface LinkGraph {
  /** From a record to the ones it names. */
  forward: Links;
  /** From a record to the ones that name it. */
  reverse: Links;
}

/** Reads every record among the files; one that cannot be read is listed and the rest still are. */
export const readRecords = (_files: AdrFile[]): { records: AdrRecord[]; refused: Refusal[] } => {
  throw new Error('not implemented');
};

export const linkGraph = (_records: AdrRecord[]): LinkGraph => {
  throw new Error('not implemented');
};
