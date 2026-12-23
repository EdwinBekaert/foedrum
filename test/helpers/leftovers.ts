// Reads what a batch left to do from the texts the engine writes: the checkbox items of a
// leftovers issue, and the Filed list of a status comment or a merge brief.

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
