// Evaluating the text of a mixed change (ADR 1896): when a batch's change holds text a model reads
// and also code, the stop asks two questions; the answers say what happens; the evaluation issue
// asks, per file, to change the old text into the new one, evaluate it and make it better; and
// Foedrum opens it once, puts the text back as the base has it, claims it first and, when the
// order waits, marks the original as blocked by it. Plain data and fakes, no process.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  type EvaluateDeps,
  evaluateStep,
  evaluateText,
  evaluationHolds,
  evaluationOf,
  type StopAnswer,
  type TextChange,
} from '../../src/engine/evaluate-text.ts';
import type { BreweryIssue, SubIssues } from '../../src/engine/sub-issues.ts';
import { findSecrets } from '../../src/formats/secrets.ts';
import { Question } from '../../src/schemas/step-outcome.ts';
import { ACCEPTANCE, CORRECTNESS } from '../helpers/text-comparison.ts';

const CODE = 'src/engine/route.ts';

/** The questions the stop asks for `changed`, read through the public decision. */
const asked = (changed: readonly string[]) => {
  const step = evaluateStep(changed, undefined);
  assert.ok(step.kind === 'ask', JSON.stringify(step));
  return step.questions;
};

/** The person's answers to `questions`: `evaluate` and whether the order waits, or `no`. */
const answers = (
  questions: readonly { q: string }[],
  evaluate: 'evaluate' | 'no',
  wait: 'yes' | 'no',
): StopAnswer[] => [
  { q: questions[0]?.q ?? '', answer: evaluate },
  { q: questions[1]?.q ?? '', answer: wait },
];

describe('the stop of a mixed change: what it asks', () => {
  it('asks two questions, valid as a brewer would ask them, when the change holds text and code', () => {
    const questions = asked([CORRECTNESS, CODE]);
    assert.equal(questions.length, 2);
    for (const question of questions) {
      const parsed = Question.safeParse(question);
      assert.ok(parsed.success, JSON.stringify(question));
    }
  });

  it('asks first whether to evaluate the text, with the options evaluate and no, naming the text files only', () => {
    const [first] = asked([CORRECTNESS, ACCEPTANCE, CODE]);
    assert.match(first?.q ?? '', /evaluate/i);
    assert.deepEqual(first?.options, ['evaluate', 'no']);
    assert.ok(first?.q.includes(CORRECTNESS));
    assert.ok(first?.q.includes(ACCEPTANCE));
    assert.ok(!first?.q.includes(CODE));
  });

  it('asks second whether the order waits for the result, with the options yes and no', () => {
    const [, second] = asked([CORRECTNESS, CODE]);
    assert.match(second?.q ?? '', /wait/i);
    assert.deepEqual(second?.options, ['yes', 'no']);
  });

  for (const text of [
    'defaults/lenses/diff/correctness.md',
    'defaults/brewers/cellarman.md',
    'defaults/recipes/split-batch.jsonc',
    'defaults/models.jsonc',
    '.foedrum/house-yeast/a-rule.md',
    '.claude/skills/brew-last-call/SKILL.md',
    '.claude/rules/cli.md',
  ]) {
    it(`counts ${text} as text a model reads, so with code the batch stops`, () => {
      const questions = asked([CODE, text]);
      assert.ok(questions[0]?.q.includes(text));
    });
  }

  for (const [name, changed] of [
    ['code alone', [CODE, 'test/unit/a.test.ts']],
    ['text alone', [CORRECTNESS, 'defaults/brewers/cellarman.md']],
    ['nothing', []],
    ['text a model does not read, with code', ['README.md', 'docs/design/a.md', CODE]],
    ['a brewer file in a folder, with code', ['defaults/brewers/sub/x.md', CODE]],
    [
      'a path that climbs out of the text folder, with code',
      ['defaults/lenses/../../src/x.md', CODE],
    ],
  ] as const) {
    it(`goes on to the pull request for ${name}: nothing to ask`, () => {
      assert.deepEqual(evaluateStep(changed, undefined), { kind: 'proceed' });
    });
  }

  it('does not count a path that climbs out of the text folder as text beside a real text file', () => {
    const [first] = asked([CORRECTNESS, 'defaults/lenses/../../src/x.md']);
    assert.ok(first?.q.includes(CORRECTNESS));
    assert.ok(!first?.q.includes('src/x.md'));
  });

  it('names the first text files and how many in one bounded line each, for a change of a thousand', () => {
    const many = Array.from({ length: 1_000 }, (_, n) => `defaults/lenses/diff/lens-${n}.md`);
    const questions = asked([...many, CODE]);
    assert.match(questions[0]?.q ?? '', /defaults\/lenses\/diff\/lens-0\.md/);
    assert.match(questions[0]?.q ?? '', /1,?000/);
    for (const { q, whyBlocking } of questions) {
      assert.ok(q.length <= 2_000, `${q.length}`);
      assert.ok(whyBlocking.length <= 2_000, `${whyBlocking.length}`);
      assert.doesNotMatch(q, /[\n\t]/);
    }
  });

  it('keeps a path with white space on one line', () => {
    const [first] = asked(['defaults/lenses/diff/a \t b.md', CODE]);
    assert.doesNotMatch(first?.q ?? '', /[\n\t]/);
  });

  it('asks the same questions again for the same change, so an answer finds its question', () => {
    assert.deepEqual(asked([CORRECTNESS, CODE]), asked([CODE, CORRECTNESS]));
  });
});

describe('the stop of a mixed change: what the answers decide', () => {
  const changed = [CORRECTNESS, ACCEPTANCE, CODE];

  it('evaluates the text files, not the code, and waits when the order waits', () => {
    const given = answers(asked(changed), 'evaluate', 'yes');
    assert.deepEqual(evaluateStep(changed, given), {
      kind: 'evaluate',
      wait: true,
      textFiles: [CORRECTNESS, ACCEPTANCE],
    });
  });

  it('evaluates without waiting when the order does not wait', () => {
    const given = answers(asked(changed), 'evaluate', 'no');
    assert.deepEqual(evaluateStep(changed, given), {
      kind: 'evaluate',
      wait: false,
      textFiles: [CORRECTNESS, ACCEPTANCE],
    });
  });

  it('goes on to the pull request on no, whether or not it said wait', () => {
    for (const wait of ['yes', 'no'] as const) {
      const given = answers(asked(changed), 'no', wait);
      assert.deepEqual(evaluateStep(changed, given), { kind: 'proceed' });
    }
  });

  it('asks again when the answers belong to the questions of other files', () => {
    const given = answers(asked([CORRECTNESS, CODE]), 'evaluate', 'yes');
    const step = evaluateStep(changed, given);
    assert.ok(step.kind === 'ask', JSON.stringify(step));
    assert.deepEqual(step.questions, asked(changed));
  });

  it('asks again when the answers are to questions nobody asked', () => {
    const step = evaluateStep(changed, [{ q: 'Ship it?', answer: 'evaluate' }]);
    assert.equal(step.kind, 'ask');
  });
});

const lens: TextChange = {
  path: CORRECTNESS,
  old: 'Look for bugs.\nName the line.',
  new: 'Look for bugs.\nName the line and the input.',
};

describe('the evaluation issue', () => {
  it('asks to change each file from its old text into the new, evaluate it and make it better', () => {
    const { body } = evaluationOf([lens, { path: ACCEPTANCE, old: 'Old A', new: 'New A' }], 12);
    assert.match(body, /evaluate it and make it better/i);
    for (const part of [CORRECTNESS, lens.old, lens.new, ACCEPTANCE, 'Old A', 'New A']) {
      assert.ok(body.includes(part ?? ''), part);
    }
    // The old text comes before the new, in each file's section.
    assert.ok(body.indexOf('Old A') < body.indexOf('New A'));
    assert.ok(body.indexOf(lens.old ?? '') < body.indexOf(lens.new));
  });

  it('carries the label of the recipe split-batch and no other, and names the order it came from', () => {
    const { labels, body } = evaluationOf([lens], 12);
    assert.deepEqual(labels, ['recipe:split-batch']);
    assert.match(body, /#12\b/);
  });

  it('names the file in the title of a lens alone, and how many files in the title of several', () => {
    assert.ok(evaluationOf([lens], 12).title.includes(CORRECTNESS));
    const several = evaluationOf(
      [
        lens,
        { path: ACCEPTANCE, old: 'a', new: 'b' },
        { path: 'defaults/models.jsonc', old: 'c', new: 'd' },
      ],
      12,
    );
    assert.match(several.title, /\b3\b/);
  });

  it('keeps the title to one line of at most 256 characters for a thousand files and a long path', () => {
    const many = Array.from({ length: 1_000 }, (_, n) => ({
      path: `defaults/lenses/diff/${'x'.repeat(200)}-${n}.md`,
      old: 'a',
      new: 'b',
    }));
    const { title } = evaluationOf(many, 12);
    assert.ok(title.length <= 256, `${title.length}`);
    assert.doesNotMatch(title, /\n/);
  });

  it('says a file the batch added is new, with its text', () => {
    const { body } = evaluationOf(
      [{ path: 'defaults/lenses/diff/new-lens.md', old: undefined, new: 'Brand new.' }],
      12,
    );
    assert.match(body, /new file/i);
    assert.ok(body.includes('Brand new.'));
  });

  it('fences a text that holds a fence with a longer fence, so it cannot end its block early', () => {
    const fenced = 'before\n```js\ncode\n```\nafter';
    const { body } = evaluationOf([{ path: CORRECTNESS, old: 'plain', new: fenced }], 12);
    assert.ok(body.includes(fenced));
    assert.match(body, /`{4,}[^\n`]*\n+before\n```js/);
  });

  it('stays within the 65,536 characters an issue body may hold, naming every file, and says it cut the text', () => {
    const big = 'long line of text\n'.repeat(2_500);
    const changes = [CORRECTNESS, ACCEPTANCE, 'defaults/models.jsonc'].map((path) => ({
      path,
      old: big,
      new: `${big}more`,
    }));
    const { body } = evaluationOf(changes, 12);
    assert.ok(body.length <= 65_536, `${body.length}`);
    for (const { path } of changes) assert.ok(body.includes(path), path);
    assert.match(body, /cut|truncated/i);
  });

  it('names every file of a thousand, within the limit', () => {
    const changes = Array.from({ length: 1_000 }, (_, n) => ({
      path: `defaults/lenses/diff/lens-${n}.md`,
      old: 'old text',
      new: 'new text',
    }));
    const { body } = evaluationOf(changes, 12);
    assert.ok(body.length <= 65_536, `${body.length}`);
    assert.ok(body.includes('lens-0.md'));
  });

  it('leaves a text that looks like a secret out of the body, still naming its file', () => {
    // Built at run time: the commit's own secret scan reads this file too.
    const leaked = ['ghp', 'A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8'].join('_');
    const text = `Use ${leaked} to call the API.`;
    assert.ok(findSecrets(text, () => false).length > 0, 'the fixture is no secret');
    const { body, title } = evaluationOf([{ path: CORRECTNESS, old: 'plain', new: text }], 12);
    assert.ok(!body.includes(leaked));
    assert.equal(findSecrets(body, () => false).length, 0);
    assert.ok(!title.includes(leaked));
    assert.ok(body.includes(CORRECTNESS));
  });
});

/** A fake of the Brewery's issues that records what it is asked, in order. */
const fakeIssues = (
  options: {
    found?: BreweryIssue;
    blocked?: BreweryIssue[];
    refuseAdd?: boolean;
    refuseOpen?: boolean;
  } = {},
) => {
  const events: string[] = [];
  const opened: { title: string; body: string; labels: readonly string[] }[] = [];
  const blocked = options.blocked ?? [];
  const issues: SubIssues = {
    findIssue: async (marker) => {
      events.push(`find ${marker}`);
      return options.found;
    },
    openIssue: async (title, body, labels) => {
      events.push('open');
      if (options.refuseOpen === true) throw new Error('GitHub refused the issue');
      opened.push({ title, body, labels });
      return { number: 31, id: 9_031 };
    },
    subIssues: async () => [],
    addSubIssue: async () => {},
    blockedBy: async () => blocked,
    addBlockedBy: async (issue, blockerId) => {
      events.push(`block ${issue} by ${blockerId}`);
      if (options.refuseAdd === true) throw new Error('422: already blocked');
    },
  };
  return { issues, events, opened };
};

const harness = (options: Parameters<typeof fakeIssues>[0] = {}) => {
  const fake = fakeIssues(options);
  const deps: EvaluateDeps = {
    issues: fake.issues,
    restore: async (paths) => {
      fake.events.push(`restore ${paths.join(',')}`);
    },
    rankFirst: async (issue) => {
      fake.events.push(`first ${issue}`);
    },
  };
  return { ...fake, deps };
};

const input = (wait: boolean) => ({
  original: 12,
  marker: '<!-- foedrum:effect evaluate-12-1 -->',
  changes: [lens, { path: ACCEPTANCE, old: 'a', new: 'b' }],
  wait,
});

describe('evaluating the text of a mixed change', () => {
  it('opens one issue with the recipe label and the marker, and answers with it', async () => {
    const { deps, opened } = harness();
    const { issue } = await evaluateText(deps, input(false));
    assert.deepEqual(issue, { number: 31, id: 9_031 });
    assert.equal(opened.length, 1);
    assert.deepEqual(opened[0]?.labels, ['recipe:split-batch']);
    assert.ok(opened[0]?.body.includes('<!-- foedrum:effect evaluate-12-1 -->'));
    assert.ok(opened[0]?.body.includes(CORRECTNESS));
  });

  it('puts every text file back as the base has it, once the issue holds the text', async () => {
    const { deps, events } = harness();
    await evaluateText(deps, input(false));
    const opened = events.indexOf('open');
    const restored = events.indexOf(`restore ${CORRECTNESS},${ACCEPTANCE}`);
    assert.ok(opened >= 0 && restored > opened, events.join(' | '));
  });

  it('claims the new issue before any other waiting issue', async () => {
    const { deps, events } = harness();
    await evaluateText(deps, input(false));
    assert.ok(events.includes('first 31'), events.join(' | '));
  });

  it('marks the original as blocked by the new issue when the order waits', async () => {
    const { deps, events } = harness();
    await evaluateText(deps, input(true));
    assert.ok(events.includes('block 12 by 9031'), events.join(' | '));
  });

  it('leaves the original unblocked when the order does not wait, so it goes on at once', async () => {
    const { deps, events } = harness();
    await evaluateText(deps, input(false));
    assert.ok(!events.some((event) => event.startsWith('block ')), events.join(' | '));
  });

  it('changes nothing when GitHub refuses to open the issue: the text stays on the branch', async () => {
    const { deps, events } = harness({ refuseOpen: true });
    await assert.rejects(evaluateText(deps, input(true)), /GitHub refused the issue/);
    assert.ok(!events.some((event) => /^(restore|block|first)/.test(event)), events.join(' | '));
  });

  it('opens no second issue when a run before it opened one and was killed', async () => {
    const { deps, opened, events } = harness({ found: { number: 31, id: 9_031 } });
    const { issue } = await evaluateText(deps, input(true));
    assert.equal(opened.length, 0);
    assert.equal(issue.number, 31);
    // What the killed run did not reach is still done.
    assert.ok(events.includes('block 12 by 9031'));
    assert.ok(events.includes('first 31'));
    assert.ok(events.includes(`restore ${CORRECTNESS},${ACCEPTANCE}`));
  });

  it('adds no second block when GitHub lists the original as blocked by the issue already', async () => {
    const { deps, events } = harness({ blocked: [{ number: 31, id: 9_031 }] });
    await evaluateText(deps, input(true));
    assert.ok(!events.some((event) => event.startsWith('block ')), events.join(' | '));
  });

  it('takes a refused add as done when the list then shows the block, and as a failure when it does not', async () => {
    const raced = harness({ refuseAdd: true });
    // The list is read before the add, empty, and again after the refusal, when the block is there.
    let reads = 0;
    raced.deps.issues.blockedBy = async () => (reads++ === 0 ? [] : [{ number: 31, id: 9_031 }]);
    await evaluateText(raced.deps, input(true));
    const refused = harness({ refuseAdd: true });
    await assert.rejects(evaluateText(refused.deps, input(true)), /422/);
  });
});

describe('the wait for an evaluation', () => {
  it('holds while the evaluation issue is among the blockers and open', () => {
    assert.equal(evaluationHolds([{ number: 31, state: 'open' }], 31), true);
  });

  it('goes on once the evaluation issue is closed', () => {
    assert.equal(evaluationHolds([{ number: 31, state: 'closed' }], 31), false);
  });

  it('does not hold for an order that did not wait: the issue is no blocker', () => {
    assert.equal(evaluationHolds([], 31), false);
  });

  it('is not held by another open blocker: that hold is the intake’s', () => {
    assert.equal(evaluationHolds([{ number: 40, state: 'open' }], 31), false);
  });
});
