import { patch } from './later-round-proof.ts';

/** The change that deletes a file of these lines. */
export const deletion = (path: string, lines: readonly string[]): string =>
  patch(path, `a/${path}`, `@@ -1,${lines.length} +0,0 @@`, ...lines.map((line) => `-${line}`))
    .replace(`+++ b/${path}`, '+++ /dev/null')
    .replace('\n---', '\ndeleted file mode 100644\n---');
