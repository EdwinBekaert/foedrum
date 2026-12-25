// The Mermaid blocks Foedrum leaves out because it cannot read them (ADR 0180).

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { quotedDiagrams } from '../../src/engine/quoted-diagrams.ts';

const block = (...lines: string[]): string => ['```mermaid', ...lines, '```'].join('\n');
const left = '[left out: a diagram Foedrum could not check]';

describe('quotedDiagrams leaves out a block it cannot read', () => {
  it('leaves out a flowchart with a link that no node follows', () => {
    assert.equal(quotedDiagrams(block('flowchart TD', '  A -->')), left);
    assert.equal(quotedDiagrams(block('flowchart TD', '  A & --> B')), left);
  });

  it('leaves out a flowchart with a link label that never closes', () => {
    assert.equal(quotedDiagrams(block('flowchart TD', '  A -->|yes B')), left);
  });

  it('leaves out a block that names no kind of diagram', () => {
    assert.equal(quotedDiagrams(block('%% only a comment', '')), left);
  });
});
