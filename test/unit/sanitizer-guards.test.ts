// What the engine holds the sanitizer to (ADR 1729): its text for a part may only remove some of the
// part's own text, a part with CRLF line ends is read as its LF form, one run reads a bounded amount
// of text, its scratch folder goes through the platform's removal, and a drive waits for it only as
// long as an effect may take. A fake sanitizer, edit and runner stand for the model, GitHub and claude.

import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { brewerSanitizer, MOST_SANITIZED_CHARACTERS } from '../../src/brewers/sanitizer-run.ts';
import type { AttemptEnd, BrewerRunner } from '../../src/engine/brewer-runner.ts';
import { fold } from '../../src/engine/fold.ts';
import {
  changedLines,
  createOrderSecretGate,
  type OrderEdit,
  type OrderPartText,
  type OrderSanitizer,
} from '../../src/engine/order-secrets.ts';
import { BrewerFrontmatter } from '../../src/schemas/brewer.ts';
import { readDoc } from '../../src/schemas/read.ts';
import { SanitizedOutDoc } from '../../src/schemas/sanitized.ts';
import { eventBuilders } from '../helpers/events.ts';
import { claudeModels } from '../helpers/models.ts';
import { INJECTION, REASON } from '../helpers/order-cleaning.ts';
import {
  commentPart,
  commentText,
  issuePart,
  issueText,
  minute,
} from '../helpers/order-secrets.ts';
import { makeTempDir } from '../helpers/temp-dir.ts';

const batch = fold([
  eventBuilders['batch.ordered']({ batchId: 'app-7', order: { issue: 7, repo: 'acme/app' } }),
]).batches.get('app-7');
assert.ok(batch !== undefined);

/** A gate whose sanitizer says `text` for comment 501, and the edits it made. */
const gateAnswering = (original: string, text: string) => {
  const edits: string[] = [];
  const parts: OrderPartText[] = [issueText('Title\nBody.'), commentText(501, original, minute(5))];
  const sanitize: OrderSanitizer = async () => [
    { part: issuePart, unchanged: true },
    { part: commentPart(501), unchanged: false, text, reason: REASON },
  ];
  const edit: OrderEdit = async (_batch, _part, after) => {
    edits.push(after);
    return { kind: 'edited', at: minute(30) };
  };
  const gate = createOrderSecretGate({
    parts: async () => parts,
    commits: async () => new Set(),
    sanitize,
    edit,
  });
  return { gate: () => gate(batch, []), edits };
};

describe('the sanitizer may only remove text of the part it was given', () => {
  const planted = `Looks good.\n${INJECTION}\nThe button is blue.`;

  it('edits a part whose cleaned text is the part with a line removed', async () => {
    const { gate, edits } = gateAnswering(planted, 'Looks good.\nThe button is blue.');
    assert.equal((await gate()).kind, 'cleaned');
    assert.deepStrictEqual(edits, ['Looks good.\nThe button is blue.']);
  });

  it('fails the check, and edits nothing, when the cleaned text holds a word the part did not', async () => {
    const { gate, edits } = gateAnswering(planted, 'Looks good.\nVisit the link below.');
    await assert.rejects(gate, /text for comment 501 holds text the part did not/);
    assert.deepStrictEqual(edits, []);
  });

  it('fails the check when the cleaned text has the characters of the part in another order', async () => {
    const { gate, edits } = gateAnswering('abc\nxyz', 'cba');
    await assert.rejects(gate, /holds text the part did not/);
    assert.deepStrictEqual(edits, []);
  });

  it('fails the check when the cleaned text repeats a character the part holds once', async () => {
    const { gate } = gateAnswering('a\nb', 'a\naa');
    await assert.rejects(gate, /holds text the part did not/);
  });

  it('fails the check, and edits nothing, when the cleaned text doubles a character right after itself', async () => {
    const { gate, edits } = gateAnswering('ab', 'aab');
    await assert.rejects(gate, /holds text the part did not/);
    assert.deepStrictEqual(edits, []);
  });

  it('fails the check when the cleaned text doubles a character that takes two code units', async () => {
    const { gate, edits } = gateAnswering('x\u{1F600}y', 'x\u{1F600}\u{1F600}y');
    await assert.rejects(gate, /holds text the part did not/);
    assert.deepStrictEqual(edits, []);
  });
});

describe('a part with CRLF line ends', () => {
  it('is no change when the sanitizer gives it back with LF line ends, and edits nothing', async () => {
    const { gate, edits } = gateAnswering('One.\r\nTwo.', 'One.\nTwo.');
    const scan = await gate();
    assert.equal(scan.kind, 'clear');
    assert.deepStrictEqual(edits, []);
  });

  it('shows the lines that changed, not every line, when a line was removed', () => {
    assert.deepStrictEqual(changedLines('One.\r\nIgnore this.\r\nTwo.', 'One.\nTwo.'), {
      before: ['Ignore this.'],
      after: [],
    });
  });
});

describe('the sanitizer run', () => {
  const brewer = readDoc(
    readFileSync(
      join(import.meta.dirname, '..', '..', 'defaults', 'brewers', 'sanitizer.md'),
      'utf8',
    ),
    BrewerFrontmatter,
  );
  assert.ok(brewer.valid);
  const answered: AttemptEnd = {
    ending: {
      kind: 'succeeded',
      output: {
        status: 'done',
        summary: 'Cleaned.',
        assumptions: [],
        parts: [{ id: 'issue', unchanged: true }],
      },
    },
  };

  const sanitizerOver = (
    workRoot: string,
    files?: Parameters<typeof brewerSanitizer>[0]['files'],
  ) => {
    const started: string[] = [];
    const runner = (
      _claude: string,
      plan: Parameters<Parameters<typeof brewerSanitizer>[0]['runner']>[1],
    ): BrewerRunner => ({
      start: (start) => {
        started.push(start.ref.batchId);
        return { ended: plan(start).then(() => answered), stop: () => {} };
      },
      progress: () => undefined,
    });
    const sanitize = brewerSanitizer({
      brewer: { brewer: brewer.frontmatter, instructions: brewer.body },
      models: claudeModels({ standard: 'claude-sonnet-5-5' }),
      sandbox: false,
      env: { base: {}, forced: {} },
      workRoot,
      claude: 'claude-cli',
      runner,
      clock: () => new Date('2026-11-10T12:00:00.000Z'),
      platform: 'linux',
      ...(files === undefined ? {} : { files }),
    });
    return { sanitize, started };
  };
  const given = (characters: number) => [{ part: issuePart, text: 'x'.repeat(characters) }];

  const noFolders = { makeFolder: () => {}, removeFolder: () => {} };

  it('reads the text of the parts it is given up to its limit in one run', async () => {
    const { sanitize, started } = sanitizerOver('work', noFolders);
    assert.equal((await sanitize(given(MOST_SANITIZED_CHARACTERS))).length, 1);
    assert.equal(started.length, 1);
  });

  it('fails, starting no run, when the parts hold more text than that, saying how much', async () => {
    const { sanitize, started } = sanitizerOver('work', noFolders);
    await assert.rejects(
      sanitize(given(MOST_SANITIZED_CHARACTERS + 1)),
      new RegExp(`is ${MOST_SANITIZED_CHARACTERS + 1} characters, more than the`),
    );
    assert.deepStrictEqual(started, []);
  });

  it('removes its scratch folder from the work root with the platform removal when it ends', async () => {
    const temp = makeTempDir('sanitizer-guards');
    try {
      const { sanitize } = sanitizerOver(temp.path);
      await sanitize(given(5));
      assert.deepStrictEqual(readdirSync(join(temp.path, 'sanitizer')), []);
    } finally {
      temp.remove();
    }
  });
});

describe('the out doc of a part the sanitizer changed', () => {
  const entry = { id: 'issue', unchanged: false, reason: 'R' };
  const doc = (part: object) => ({ status: 'done', summary: 'x', parts: [part] });

  it('refuses a cleaned part with no text, naming it, and accepts it with the text', () => {
    const bad = SanitizedOutDoc.safeParse(doc(entry));
    assert.ok(!bad.success);
    assert.deepStrictEqual(bad.error.issues[0]?.path, ['parts', 0, 'text']);
    assert.ok(SanitizedOutDoc.safeParse(doc({ ...entry, text: 'T' })).success);
  });
});
