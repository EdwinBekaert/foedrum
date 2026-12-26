// Text on its way out, such as to the pull request body, the status comment or an issue: what looks
// like a secret is left out, with a fixed line in its place. Pure.

import { findSecrets, type IsCommit } from '../formats/secrets.ts';

// A private key's block, PEM's or PGP's: its body lines need not look like a secret one by one.
const KEY_BEGINS = /-----BEGIN [A-Z ]*PRIVATE KEY(?: BLOCK)?-----/;
const KEY_ENDS = /-----END [A-Z ]*PRIVATE KEY(?: BLOCK)?-----/;

/**
 * `text` with each line that looks like a secret replaced where it stood by `left`, its line end
 * kept: never the line, nor `findSecrets`' excerpt of it. Every line of a private key's block goes,
 * through its end line or, without one, to the end.
 */
export const withoutSecretLines = (text: string, left: string, isCommit: IsCommit): string => {
  let inKey = false;
  return text
    .split(/(?<=\n)/)
    .map((line) => {
      const end = line.endsWith('\r\n') ? '\r\n' : line.endsWith('\n') ? '\n' : '';
      const content = line.slice(0, line.length - end.length);
      const keyLine = inKey || KEY_BEGINS.test(content);
      inKey = keyLine && !KEY_ENDS.test(content);
      return keyLine || findSecrets(content, isCommit).length > 0 ? `${left}${end}` : line;
    })
    .join('');
};

/**
 * `text`, or a fixed line naming `stepId` when it looks like a secret (no step when `stepId` is
 * empty, as for a batch's Failing mark): never the matched text, nor `findSecrets`' excerpt of it.
 * The text is read as written and as shown, on one line, since joining its lines can make a match
 * (`password` and `= x` on two lines).
 */
export const withoutSecrets = (text: string, stepId: string, isCommit: IsCommit): string => {
  const oneLine = text.replace(/\s+/g, ' ');
  const found = [text, oneLine].some((each) => findSecrets(each, isCommit).length > 0);
  if (!found) return text;
  const of = stepId === '' ? '' : ` of step ${stepId}`;
  return `[left out: a text${of} that looks like a secret]`;
};
