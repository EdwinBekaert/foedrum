// scripts/check-adr-comments.ts on a template of src/ that fills in an ADR's number at run time:
// the number is no digits in the text, but the output names a record all the same.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { run } from '../../scripts/check-adr-comments.ts';

const refused = (files: Record<string, string>): { code: number; named: string[] } => {
  const out: string[] = [];
  const code = run({
    list: () => Object.keys(files),
    read: (path) => files[path] ?? '',
    out: (text) => out.push(text),
  });
  return { code, named: out.map((line) => line.split(': ')[0] ?? '') };
};

describe('run on a template that fills in an ADR number', () => {
  it('refuses the placeholder after "ADR " in a template of src/, on its own line', () => {
    const files = {
      'src/a.ts': 'const a = 1;\nexport const said = (adr: string) => `${a} (ADR ${adr})`;\n',
    };
    assert.deepEqual(refused(files), { code: 1, named: ['src/a.ts:2'] });
  });

  it('refuses the placeholder after "ADR-" and after "ADRs" too', () => {
    const files = { 'src/a.ts': 'const a = `ADR-${n}`;\nconst b = `ADRs${n}`;\n' };
    assert.deepEqual(refused(files), { code: 1, named: ['src/a.ts:1', 'src/a.ts:2'] });
  });

  it('accepts the word ADR before text that is no number or placeholder', () => {
    const files = { 'src/a.ts': 'export const a = `an ADR is a record, ${1 + 1} of them`;\n' };
    assert.deepEqual(refused(files), { code: 0, named: [] });
  });
});
