// Reads what a batch left to do from the texts the engine writes: the checkbox items of a
// leftovers issue, and the Filed list of a status comment or a merge brief. And the Brewery a
// security finding's issue opens in.

import type { PreExistingHost } from '../../src/engine/pre-existing-issues.ts';

/** The Brewery's issues and labels in memory, numbered from 70. */
export const breweryInMemory = () => {
  const issues: { title: string; body: string; labels: readonly string[] }[] = [];
  const host: PreExistingHost = {
    findIssue: async (marker) => {
      const at = issues.findIndex(({ body }) => body.includes(marker));
      return at < 0 ? undefined : { number: 70 + at, id: 7000 + at };
    },
    openIssue: async (title, body, labels) => {
      issues.push({ title, body, labels });
      return { number: 69 + issues.length, id: 6999 + issues.length };
    },
    createLabel: async () => {},
  };
  return { host, issues };
};

/** Each checkbox item of `body`, with the indented lines under it, in the body's order. */
export const itemsOf = (body: string): string[] => {
  const items: string[] = [];
  let open = false;
  for (const line of body.split(/\r?\n/)) {
    if (/^- \[[ x]\] /.test(line)) {
      items.push(line);
      open = true;
    } else if (open && /^\s+\S/.test(line)) {
      items[items.length - 1] += `\n${line}`;
    } else {
      open = false;
    }
  }
  return items;
};

/** The lines under **Filed** in `text`; none when it has no such list. */
export const filedOf = (text: string): string[] =>
  text.split('**Filed**\n')[1]?.split('\n\n')[0]?.split('\n') ?? [];
