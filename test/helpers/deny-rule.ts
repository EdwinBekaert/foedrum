/** Whether claude would match `command` against a shell deny rule: its `*` is any text. */
export const denied = (deny: readonly string[], tool: string, command: string): boolean =>
  deny.some((rule) => {
    const specifier = new RegExp(`^${tool}\\((.*)\\)$`).exec(rule)?.[1];
    if (specifier === undefined) return false;
    const pattern = specifier
      .split('*')
      .map((part) => part.replace(/[.+?^${}()|[\]\\]/g, '\\$&'))
      .join('.*');
    return new RegExp(`^${pattern}$`).test(command);
  });
