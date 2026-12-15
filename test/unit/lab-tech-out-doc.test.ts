// The Lab tech's out doc (ADR 1879): per claim of the change's description, seen or not seen, with
// the files that show it, and at most one video of at most 60 seconds. Pure: plain documents.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { attemptLimits } from '../../src/brewers/attempt-session.ts';
import { BrewerFrontmatter } from '../../src/schemas/brewer.ts';
import {
  LAB_TECH,
  LabTechOutDoc,
  labTechOf,
  MAX_CLAIM,
  MAX_PROOF_PATH,
  MOST_CLAIMS,
  MOST_VIDEO_SECONDS,
  readOutDoc,
} from '../../src/schemas/out-doc.ts';
import { readDoc } from '../../src/schemas/read.ts';
import { brewerText } from '../helpers/brewery-files.ts';
import { outDoc } from '../helpers/fake-brewer-runner.ts';

const claim = (fields: Record<string, unknown> = {}) => ({
  claim: 'Saving shows a spinner until the answer comes',
  verdict: 'seen',
  before: 'shots/1-before.png',
  after: 'shots/1-after.png',
  ...fields,
});
const doc = (fields: Record<string, unknown> = {}) => ({
  status: 'done',
  summary: 'The spinner shows on the head',
  assumptions: [],
  mode: 'browser',
  claims: [claim()],
  ...fields,
});

/** The paths of the issues the schema finds in `value`, as dotted text; none when it is valid. */
const issuePaths = (value: unknown): string[] => {
  const read = LabTechOutDoc.safeParse(value);
  return read.success ? [] : read.error.issues.map((issue) => issue.path.join('.'));
};
const accepted = (value: unknown): boolean => LabTechOutDoc.safeParse(value).success;
/** Asserts `value` is refused, and only at the field `at`. */
const refusedAt = (value: unknown, at: string): void => {
  const paths = issuePaths(value);
  assert.ok(
    paths.length > 0 && paths.every((path) => path === at || path.startsWith(`${at}.`)),
    `${JSON.stringify(value)}: issues at ${paths}`,
  );
};
/** A path of `length` characters, as a screenshot's. */
const pathOf = (length: number): string => `shots/${'a'.repeat(length - 'shots/.png'.length)}.png`;

describe('the Lab tech out doc (ADR 1879)', () => {
  it('is the out doc of a brewer whose schema is labTech', () => {
    const text = brewerText('lab-tech', { output: { doc: 'lab-tech.md', schema: LAB_TECH } });
    const read = readDoc(text, BrewerFrontmatter);
    assert.ok(read.valid, read.valid ? '' : read.reason);
    // Compared by identity: a diff of two schemas would print their whole trees.
    assert.ok(
      attemptLimits(read.frontmatter).outDoc.schema === LabTechOutDoc,
      'the attempt does not read the out doc with the labTech schema',
    );
  });

  it('accepts a done out doc with its mode, claims and one video', () => {
    assert.deepEqual(issuePaths(doc({ video: { file: 'walkthrough.webm', seconds: 42 } })), []);
  });

  it('reads a done out doc into its report: the mode, each claim as written, the video', () => {
    const output = doc({
      claims: [
        claim(),
        claim({
          claim: 'The error text is red',
          verdict: 'not-seen',
          after: undefined,
          note: 'It is grey',
        }),
      ],
      video: { file: 'walkthrough.webm', seconds: 42 },
    });
    assert.deepEqual(labTechOf(JSON.parse(JSON.stringify(output))), {
      mode: 'browser',
      claims: [
        {
          claim: 'Saving shows a spinner until the answer comes',
          verdict: 'seen',
          before: 'shots/1-before.png',
          after: 'shots/1-after.png',
        },
        {
          claim: 'The error text is red',
          verdict: 'not-seen',
          before: 'shots/1-before.png',
          note: 'It is grey',
        },
      ],
      video: { file: 'walkthrough.webm', seconds: 42 },
    });
  });

  it('reads a text report with no video: a change with nothing to see in a browser', () => {
    const output = doc({
      mode: 'text',
      claims: [claim({ before: 'out/1-before.txt', after: 'out/1-after.txt' })],
    });
    const report = labTechOf(output);
    assert.equal(report?.mode, 'text');
    assert.equal(report?.video, undefined);
    assert.deepEqual(
      report?.claims.map(({ after }) => after),
      ['out/1-after.txt'],
    );
  });

  it('reports nothing for an out doc that is not a done Lab tech report', () => {
    assert.equal(labTechOf(doc()) === undefined, false, 'a valid report is read');
    const blocked = {
      status: 'blocked',
      summary: 'No browser',
      assumptions: [],
      blockerKind: 'environment',
    };
    assert.equal(labTechOf(blocked), undefined);
    assert.equal(labTechOf(doc({ claims: [claim({ verdict: 'maybe' })] })), undefined);
    assert.equal(
      labTechOf({ status: 'done', summary: 'Mutants', assumptions: [], mutants: [] }),
      undefined,
    );
    assert.equal(labTechOf(null), undefined);
  });

  it('reads an out doc that ends with a handover, which no schema sees', () => {
    const text = outDoc({ ...doc(), handover: ['agent-browser needs a second to settle'] });
    const read = readOutDoc(text, LabTechOutDoc);
    assert.ok(read.valid, read.valid ? '' : read.reason);
  });

  describe('a claim', () => {
    it('is seen or not seen, and nothing else', () => {
      assert.ok(accepted(doc({ claims: [claim({ verdict: 'seen' })] })));
      assert.ok(accepted(doc({ claims: [claim({ verdict: 'not-seen' })] })));
      for (const verdict of ['maybe', 'Seen', 'not seen', 'unseen', '', true]) {
        refusedAt(doc({ claims: [claim({ verdict })] }), 'claims.0.verdict');
      }
    });

    it('that is seen shows the head: it needs its after file, and its before file is optional', () => {
      assert.ok(accepted(doc({ claims: [claim({ before: undefined })] })));
      assert.equal(accepted(doc({ claims: [claim({ after: undefined })] })), false);
    });

    it('that is not seen may name no file at all', () => {
      const bare = { claim: 'The error text is red', verdict: 'not-seen' };
      assert.ok(accepted(doc({ claims: [bare] })));
    });

    it('is one line of at most 300 characters, and so is its note', () => {
      assert.equal(MAX_CLAIM, 300);
      for (const field of ['claim', 'note']) {
        assert.ok(accepted(doc({ claims: [claim({ [field]: 'a'.repeat(MAX_CLAIM) })] })), field);
        refusedAt(
          doc({ claims: [claim({ [field]: 'a'.repeat(MAX_CLAIM + 1) })] }),
          `claims.0.${field}`,
        );
        refusedAt(doc({ claims: [claim({ [field]: 'two\nlines' })] }), `claims.0.${field}`);
      }
      refusedAt(doc({ claims: [claim({ claim: '' })] }), 'claims.0.claim');
    });

    it('names no field beyond its own', () => {
      refusedAt(doc({ claims: [claim({ extra: 'x' })] }), 'claims.0');
    });
  });

  describe('the list of claims', () => {
    const claims = (count: number) =>
      Array.from({ length: count }, (_, at) => claim({ claim: `Claim ${at + 1}` }));

    it('holds at most 20 claims, and a done out doc at least one', () => {
      assert.equal(MOST_CLAIMS, 20);
      assert.ok(accepted(doc({ claims: claims(MOST_CLAIMS) })));
      refusedAt(doc({ claims: claims(MOST_CLAIMS + 1) }), 'claims');
      refusedAt(doc({ claims: [] }), 'claims');
      const { claims: _claims, ...without } = doc();
      refusedAt(without, 'claims');
    });

    it('is not asked of an out doc that ends blocked or needing input', () => {
      const blocked = {
        status: 'blocked',
        summary: 'agent-browser is not installed',
        assumptions: [],
        blockerKind: 'environment',
      };
      assert.ok(accepted(blocked));
    });
  });

  describe('the files it names', () => {
    it('are paths of at most 300 characters, in the claim and for the video', () => {
      assert.equal(MAX_PROOF_PATH, 300);
      const longest = pathOf(MAX_PROOF_PATH);
      for (const field of ['before', 'after']) {
        assert.ok(accepted(doc({ claims: [claim({ [field]: longest })] })), field);
        refusedAt(doc({ claims: [claim({ [field]: `${longest}a` })] }), `claims.0.${field}`);
      }
      assert.ok(accepted(doc({ video: { file: longest, seconds: 10 } })));
      refusedAt(doc({ video: { file: `${longest}a`, seconds: 10 } }), 'video.file');
    });

    it('stay inside the walk-through’s folder: no parent, no absolute or drive path, no backslash', () => {
      assert.ok(accepted(doc({ claims: [claim({ after: 'a/b/c.png' })] })));
      for (const after of [
        '../x.png',
        'shots/../../x.png',
        '/etc/passwd',
        'C:\\x.png',
        'C:/x.png',
        'shots\\a.png',
        '',
      ]) {
        refusedAt(doc({ claims: [claim({ after })] }), 'claims.0.after');
      }
      for (const file of ['../x.webm', '/tmp/x.webm', 'D:\\x.webm']) {
        refusedAt(doc({ video: { file, seconds: 10 } }), 'video.file');
      }
    });
  });

  describe('the video', () => {
    it('stops at 60 seconds', () => {
      assert.equal(MOST_VIDEO_SECONDS, 60);
      assert.ok(accepted(doc({ video: { file: 'walkthrough.webm', seconds: 60 } })));
      assert.ok(accepted(doc({ video: { file: 'walkthrough.mp4', seconds: 0.5 } })));
      refusedAt(doc({ video: { file: 'walkthrough.webm', seconds: 61 } }), 'video.seconds');
      refusedAt(doc({ video: { file: 'walkthrough.webm', seconds: 60.01 } }), 'video.seconds');
      refusedAt(doc({ video: { file: 'walkthrough.webm', seconds: 0 } }), 'video.seconds');
    });

    it('is one, with a file and its length', () => {
      refusedAt(doc({ video: { file: 'walkthrough.webm' } }), 'video.seconds');
      refusedAt(doc({ video: { seconds: 10 } }), 'video.file');
      refusedAt(doc({ video: [{ file: 'walkthrough.webm', seconds: 10 }] }), 'video');
    });

    it('belongs to a browser walk-through: a text report holds none', () => {
      refusedAt(doc({ mode: 'text', video: { file: 'walkthrough.webm', seconds: 10 } }), 'video');
    });
  });

  it('says its mode: a browser walk-through or text, and no other', () => {
    assert.ok(accepted(doc({ mode: 'browser' })));
    assert.ok(accepted(doc({ mode: 'text' })));
    refusedAt(doc({ mode: 'video' }), 'mode');
    const { mode: _mode, ...without } = doc();
    refusedAt(without, 'mode');
  });
});
