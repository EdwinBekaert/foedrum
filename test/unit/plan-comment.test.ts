// The plan comment of an order: its text rendered from a plan alone, and its revisions
// applied through the ledger by a driver, with a fake of the comments host.

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { effectMarker } from '../../src/engine/claim-effects.ts';
import { type CommandLog, createCommandLog } from '../../src/engine/command-log.ts';
import { code } from '../../src/engine/comment-text.ts';
import type { Ending } from '../../src/engine/decide.ts';
import { type Driver, openDriver } from '../../src/engine/driver.ts';
import { effectKey } from '../../src/engine/effect-key.ts';
import type { EventStore } from '../../src/engine/event-store.ts';
import { fold } from '../../src/engine/fold.ts';
import {
  planCommentOf,
  planEffects,
  planEntryText,
  type ReviewNote,
  renderPlan,
  reviewNotes,
} from '../../src/engine/plan-comment.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import { plain, planNextStep, type StatusComments } from '../../src/engine/status-comment.ts';
import type { Event } from '../../src/schemas/events.ts';
import { type PlannedSubOrder, type PlanReport, planOf } from '../../src/schemas/plan.ts';
import { defaultLimits } from '../helpers/brewing.ts';
import { eventBuilders, recipeChosenBy } from '../helpers/events.ts';
import { fakeLock } from '../helpers/fake-lock.ts';
import { fakeRecipe, fakeRecipes } from '../helpers/fake-recipes.ts';

// Built at run time, so no scanner takes this file for one that holds a token.
const token = ['ghp', 'A1b2'.repeat(9)].join('_');

const subOrder = (id: string, more: Partial<PlannedSubOrder> = {}): PlannedSubOrder => ({
  id,
  title: `Build ${id}`,
  repo: 'acme/api',
  size: { lines: 300, mechanism: 'one endpoint' },
  doneWhen: ['GET /health answers 200'],
  touches: [{ path: 'src/server.ts' }],
  dependencies: [],
  recipe: 'tdd',
  why: 'a test can pin it',
  ready: true,
  ...more,
});

/** Three sub-orders: `ui` waits for `api`'s code, `cli` for its release. */
const three: PlanReport = {
  subOrders: [
    subOrder('api', { touches: [{ path: 'src/server.ts' }, { path: 'src/health.ts', new: true }] }),
    subOrder('ui', {
      repo: 'acme/web',
      dependencies: [{ on: 'api', kind: 'code' }],
      recipe: 'docs',
      why: 'copy only',
      testFirst: false,
      testFirstOff: 'documentation only',
    }),
    subOrder('cli', {
      dependencies: [{ on: 'api', kind: 'release' }],
      ready: false,
      refinement: 'the flags are open',
    }),
  ],
};

describe('renderPlan (ADR 0233)', () => {
  it('says who changed the plan in a session without a time when it has none: regression test (#589)', () => {
    const changed = { by: 'ann', via: 'terminal' } as const;
    const text = renderPlan('7-1', 'lauter', three, { waitsForReview: { options: [] }, changed });
    assert.match(text, /\nChanged in a session by a person \(terminal\)\.\n/);
  });

  it('says who changed the plan in a session by the login gh uses, not the user name the session recorded (ADR 0509)', () => {
    const changed = { by: 'jdoe-mbp', via: 'terminal', at: '2026-10-28T12:00:00.000Z' } as const;
    const text = renderPlan('7-1', 'lauter', three, {
      waitsForReview: { options: [] },
      changed,
      login: 'octocat',
    });
    assert.match(
      text,
      /\nChanged in a session by octocat \(terminal\) at 2026-10-28T12:00:00\.000Z\.\n/,
    );
    assert.doesNotMatch(text, /jdoe-mbp/);
  });

  it('says who approved the plan by the login gh uses, not the user name the approval recorded (ADR 0509)', () => {
    const approval = {
      stepId: 'plan',
      attempt: 2,
      plan: '0123456789abcdef',
      by: 'jdoe-mbp',
      via: 'terminal',
      at: '2026-10-28T10:30:00.000Z',
    } as const;
    const text = renderPlan('7-1', 'plan', three, { approval, login: 'octocat' });
    assert.ok(
      text.endsWith(
        '**Gate**\n\nApproved by octocat (terminal) at 2026-10-28T10:30:00.000Z.\n\nNot ready: `cli`.',
      ),
      text.slice(-120),
    );
    assert.doesNotMatch(text, /jdoe-mbp/);
  });

  const next =
    'Next: read the plan and its assumptions; sign it off with `foedrum approve 7-1`, correct it in a session with `foedrum lauter 7-1`, plan it again with `foedrum retry 7-1`, or end it with `foedrum cancel 7-1`.';
  const outDoc = 'https://github.com/alice/brewery/blob/foedrum/state/batches/7-1/plan-2.md';
  const fullPlan = { place: '7-1/plan-2.md', url: outDoc };

  it('shows a table of the sub-orders, a graph of their order and a section of each', () => {
    assert.equal(
      renderPlan('7-1', 'plan', three, { waitsForReview: { options: [] } }),
      [
        '### Foedrum · plan of batch `7-1`',
        '',
        '**Sub-orders**',
        '',
        '| Sub-order | Builds in | Size | Recipe | Depends on | Ready |',
        '| --- | --- | --- | --- | --- | --- |',
        '| `api`: Build api | acme/api | about 300 lines | `tdd` | none | yes |',
        '| `ui`: Build ui | acme/web | about 300 lines | `docs` | `api` (code) | yes |',
        '| `cli`: Build cli | acme/api | about 300 lines | `tdd` | `api` (release) | no |',
        '',
        '**Order**',
        '',
        '```mermaid',
        'flowchart LR',
        '  s1["api: Build api"]',
        '  s2["ui: Build ui"]',
        '  s3["cli: Build cli"]',
        '  s1 -->|"code"| s2',
        '  s1 -->|"release"| s3',
        '```',
        '',
        '#### `api`: Build api',
        '',
        '- Builds in acme/api: one endpoint, about 300 lines',
        '- Done when: GET /health answers 200',
        '- Recipe `tdd`: a test can pin it',
        '',
        '<details><summary>Touches 2 paths</summary>',
        '',
        '- src/server.ts',
        '- src/health.ts (new)',
        '',
        '</details>',
        '',
        '#### `ui`: Build ui',
        '',
        '- Builds in acme/web: one endpoint, about 300 lines',
        '- Done when: GET /health answers 200',
        "- Recipe `docs`: copy only; test-first off, so its batch skips its recipe's test-first steps: documentation only",
        '',
        '<details><summary>Touches 1 path</summary>',
        '',
        '- src/server.ts',
        '',
        '</details>',
        '',
        '#### `cli`: Build cli',
        '',
        '- Builds in acme/api: one endpoint, about 300 lines',
        '- Done when: GET /health answers 200',
        '- Recipe `tdd`: a test can pin it',
        '- Not ready: the flags are open',
        '',
        '<details><summary>Touches 1 path</summary>',
        '',
        '- src/server.ts',
        '',
        '</details>',
        '',
        '**Review**',
        '',
        'None yet.',
        '',
        '**Gate**',
        '',
        'Waiting for you: approve the plan with `foedrum approve 7-1`.',
        '',
        next,
      ].join('\n'),
    );
  });

  it("prints each check of a sub-order's doneWhen on its own line under Done when (#2031)", () => {
    const plan = {
      subOrders: [subOrder('api', { doneWhen: ['GET /health answers 200', 'the log names it'] })],
    };
    const text = renderPlan('7-1', 'plan', plan);
    assert.ok(
      text.includes('- Done when:\n  - GET /health answers 200\n  - the log names it\n'),
      text,
    );
  });

  it("opens with the link to the plan's out doc (#658)", () => {
    const text = renderPlan('7-1', 'plan', three, { fullPlan });
    assert.ok(
      text.startsWith(
        `### Foedrum · plan of batch \`7-1\`\n\nFull plan: [7-1/plan-2.md](<${outDoc}>)\n\n**Sub-orders**\n`,
      ),
      text,
    );
    assert.equal(text.split(outDoc).length, 2, 'linked once');
  });

  it('shows the sub-orders in a table of six columns: sub-order, builds in, size, recipe, depends on, ready (#658, #1411)', () => {
    const lines = renderPlan('7-1', 'plan', three).split('\n');
    const header = lines.indexOf('| Sub-order | Builds in | Size | Recipe | Depends on | Ready |');
    assert.ok(header > 0, lines.join('\n'));
    assert.equal(lines[header + 1], '| --- | --- | --- | --- | --- | --- |');
    assert.equal(
      lines[header + 4],
      '| `cli`: Build cli | acme/api | about 300 lines | `tdd` | `api` (release) | no |',
    );
  });

  it("shows what a person's entry waits for by branch, in its row and as an edge of the graph (issue #1940)", () => {
    const text = renderPlan('7-1', 'plan', {
      subOrders: [
        subOrder('api'),
        subOrder('page', {
          touches: [{ path: '.claude/rules/demo.md' }],
          dependencies: [{ on: 'api', kind: 'branch' }],
        }),
      ],
    });
    const lines = text.split('\n');
    assert.ok(
      lines.includes(
        '| `page`: Build page | acme/api | about 300 lines | `tdd` | `api` (branch) | yes |',
      ),
      text,
    );
    assert.ok(lines.includes('  s1 -->|"branch"| s2'), text);
    // The brewed sub-order's own row has no wait, so the kind belongs to the entry's row alone.
    assert.ok(
      lines.includes('| `api`: Build api | acme/api | about 300 lines | `tdd` | none | yes |'),
      text,
    );
  });

  it('names the repository each sub-order builds in, in the row of that sub-order, for a plan in two repositories (#1411)', () => {
    const rows = renderPlan('7-1', 'plan', three)
      .split('\n')
      .filter((line) => line.startsWith('| `'));
    assert.deepEqual(
      rows.map((line) => line.split(' | ').slice(0, 2)),
      [
        ['| `api`: Build api', 'acme/api'],
        ['| `ui`: Build ui', 'acme/web'],
        ['| `cli`: Build cli', 'acme/api'],
      ],
    );
  });

  it('keeps the column when every sub-order builds in the same repository (#1411)', () => {
    const text = renderPlan('7-1', 'plan', { subOrders: [subOrder('api'), subOrder('cli')] });
    assert.match(text, /\n\| Sub-order \| Builds in \| Size \| Recipe \| Depends on \| Ready \|\n/);
    assert.match(text, /\n\| `api`: Build api \| acme\/api \| about 300 lines \|/);
    assert.match(text, /\n\| `cli`: Build cli \| acme\/api \| about 300 lines \|/);
  });

  const odd = { subOrders: [subOrder('api', { repo: 'acme/a|b`c' as PlannedSubOrder['repo'] })] };

  it('shows a repository name with a bar or a backtick as itself in the table (#1411)', () => {
    const text = renderPlan('7-1', 'plan', odd);
    assert.match(text, /\n\| `api`: Build api \| acme\/a\\\|b\\`c \| about 300 lines \|/);
  });

  it('keeps the row of a repository name with a bar to its six cells (#1411)', () => {
    const row = renderPlan('7-1', 'plan', odd)
      .split('\n')
      .find((line) => line.startsWith('| `api`'));
    // Seven bars that end a cell; the one in the name is escaped.
    assert.equal(row?.split(/(?<!\\)\|/).length, 8, row);
  });

  it('shows a repository name with a bar or a backtick as itself in its section bullet: regression test (#1411)', () => {
    const text = renderPlan('7-1', 'plan', odd);
    assert.match(text, /\n- Builds in acme\/a\\\|b\\`c: one endpoint, about 300 lines\n/);
  });

  it('shows a section of each sub-order, its touched paths folded in a details (#658)', () => {
    const text = renderPlan('7-1', 'plan', three);
    assert.match(
      text,
      /\n#### `api`: Build api\n\n- Builds in acme\/api: one endpoint, about 300 lines\n- Done when: GET \/health answers 200\n- Recipe `tdd`: a test can pin it\n\n<details><summary>Touches 2 paths<\/summary>\n\n- src\/server\.ts\n- src\/health\.ts \(new\)\n\n<\/details>\n/,
    );
    assert.match(text, /\n- Not ready: the flags are open\n/);
    assert.equal(text.split('<details>').length, 4, 'one details per sub-order');
  });

  it('shows no flowchart with one sub-order (#658)', () => {
    const text = renderPlan('7-1', 'plan', { subOrders: [subOrder('api')] });
    assert.doesNotMatch(text, /mermaid|\*\*Order\*\*/);
    assert.match(
      text,
      /\n\| `api`: Build api \| acme\/api \| about 300 lines \| `tdd` \| none \| yes \|\n/,
    );
    assert.match(text, /\n- Builds in acme\/api: one endpoint, about 300 lines\n/);
  });

  it('shows a flowchart with two sub-orders: regression test (#658)', () => {
    const text = renderPlan('7-1', 'plan', { subOrders: [subOrder('api'), subOrder('ui')] });
    assert.match(
      text,
      /\n\*\*Order\*\*\n\n```mermaid\nflowchart LR\n {2}s1\["api: Build api"\]\n {2}s2\["ui: Build ui"\]\n```\n/,
    );
  });

  it('ends with no next step when the plan does not wait for its review (#658)', () => {
    const text = renderPlan('7-1', 'plan', three, { fullPlan });
    assert.doesNotMatch(text, /Next:|foedrum retry/);
    assert.ok(text.endsWith('**Gate**\n\nNone yet.'), text.slice(-80));
  });

  /** `renderPlan` of `three`, waiting for its review, with the notes `review` its lenses left. */
  const reviewed = (review?: readonly ReviewNote[]) =>
    renderPlan('7-1', 'plan', three, {
      fullPlan,
      waitsForReview: { options: [] },
      review,
    });
  /** The Review section of a plan comment. */
  const reviewOf = (text: string) =>
    text.slice(text.indexOf('**Review**'), text.indexOf('**Gate**')).trim();

  it('says "None yet." in the Review when no plan lens reviewed the plan: regression test (ADR 0318)', () => {
    assert.equal(reviewOf(reviewed()), '**Review**\n\nNone yet.');
  });

  it('says "No findings." in the Review when its plan lenses left no note (ADR 0318)', () => {
    assert.equal(reviewOf(reviewed([])), '**Review**\n\nNo findings.');
  });

  it("shows ten review notes of a step, then how many more, and another step's after them (ADR 0318)", () => {
    const note = (stepId: string, n: number): ReviewNote => ({
      stepId,
      attempt: 2,
      finding: { severity: 'minor', why: `api: note ${n}`, introduced: true },
      left: 'advisory',
    });
    // sizing's note comes between naive's: the section groups them by step.
    const naive = Array.from({ length: 12 }, (_, n) => note('naive', n + 1));
    const notes = [...naive.slice(0, 6), note('sizing', 1), ...naive.slice(6)];
    const lines = reviewOf(reviewed(notes)).split('\n').slice(2);
    assert.deepStrictEqual(lines, [
      ...Array.from(
        { length: 10 },
        (_, n) => `- \`naive\` #2: minor, advisory: api: note ${n + 1}`,
      ),
      '- `naive`: and 2 more',
      '- `sizing` #2: minor, advisory: api: note 1',
    ]);
  });

  it("names a review note's lens, its place in a repository, and a still-open finding (ADR 0318)", () => {
    const text = reviewed([
      {
        stepId: 'plans',
        attempt: 3,
        finding: {
          lens: 'plan/sizing',
          file: 'src/server.ts',
          line: 4,
          severity: 'major',
          why: 'api: the endpoint is there already',
          introduced: true,
        },
        left: 'open',
      },
    ]);
    assert.equal(
      reviewOf(text),
      '**Review**\n\n- `plans` #3: plan/sizing, major in src/server.ts:4, open: api: the endpoint is there already',
    );
  });

  it("leaves out a review note's finding or why that looks like a secret (ADR 0318)", () => {
    const text = reviewed([
      {
        stepId: 'naive',
        attempt: 1,
        finding: { severity: 'major', why: `api: use ${token}`, introduced: true },
        left: 'dismissed',
        why: `the order names ${token}`,
      },
    ]);
    assert.doesNotMatch(text, new RegExp(token));
    assert.equal(
      reviewOf(text),
      [
        '**Review**',
        '',
        '- `naive` #1: major, dismissed: \\[left out: a text of step naive that looks like a secret\\]',
        // The why is the plan's: its step wrote it.
        '  - why: \\[left out: a text of step plan that looks like a secret\\]',
      ].join('\n'),
    );
  });

  it('says the gate waits for foedrum approve while the plan waits for its review (#588)', () => {
    const text = renderPlan('7-1', 'plan', three, { fullPlan, waitsForReview: { options: [] } });
    assert.ok(
      text.includes(
        '\n\n**Gate**\n\nWaiting for you: approve the plan with `foedrum approve 7-1`.\n\n',
      ),
      text,
    );
  });

  it('says who approved the plan, from where and when, with no next step, once it is approved (#588)', () => {
    const approval = {
      stepId: 'plan',
      attempt: 2,
      plan: '0123456789abcdef',
      by: 'grace',
      via: 'plugin',
      at: '2026-10-28T10:30:00.000Z',
    } as const;
    const text = renderPlan('7-1', 'plan', three, { fullPlan, approval });
    assert.ok(
      text.endsWith(
        '**Gate**\n\nApproved by a person (plugin) at 2026-10-28T10:30:00.000Z.\n\nNot ready: `cli`.',
      ),
      text.slice(-120),
    );
    assert.doesNotMatch(text, /Next:|Waiting for/);
  });

  it('names the sub-orders that are not ready in the Gate section once the plan is approved (#588)', () => {
    const approval = {
      stepId: 'plan',
      attempt: 2,
      plan: '0123456789abcdef',
      by: 'grace',
      via: 'plugin',
      at: '2026-10-28T10:30:00.000Z',
    } as const;
    const four = { subOrders: [...three.subOrders, subOrder('docs', { ready: false })] };
    const text = renderPlan('7-1', 'plan', four, { fullPlan, approval });
    assert.ok(
      text.endsWith(
        '**Gate**\n\nApproved by a person (plugin) at 2026-10-28T10:30:00.000Z.\n\nNot ready: `cli`, `docs`.',
      ),
      text.slice(-160),
    );
  });

  it('names in the Gate section each sub-issue the approved plan has opened so far (ADR 0285)', () => {
    const approval = {
      stepId: 'plan',
      attempt: 2,
      plan: '0123456789abcdef',
      by: 'grace',
      via: 'plugin',
      at: '2026-10-28T10:30:00.000Z',
    } as const;
    const opened = [
      { id: 'api', number: 8 },
      { id: 'ui', number: 9 },
    ];
    const text = renderPlan('7-1', 'plan', three, { fullPlan, approval, opened });
    assert.ok(
      text.endsWith(
        '**Gate**\n\nApproved by a person (plugin) at 2026-10-28T10:30:00.000Z.\n\nSub-issues: `api` #8, `ui` #9.\n\nNot ready: `cli`.',
      ),
      text.slice(-200),
    );
  });

  it('ends with the next step (#658)', () => {
    assert.ok(
      renderPlan('7-1', 'plan', three, { fullPlan, waitsForReview: { options: [] } }).endsWith(
        `\n\n${next}`,
      ),
    );
  });

  it('shows a text with a quote, a hash, a line break, a mention and a backtick as itself, in the table and the graph', () => {
    const odd = {
      subOrders: [subOrder('api', { title: 'Say "hi" #1\n@alice ```end' }), subOrder('ui')],
    };
    const text = renderPlan('7-1', 'plan', odd);
    assert.match(text, /\| `api`: Say "hi" \\#1 &#64;alice \\`\\`\\`end \|/);
    assert.match(text, /\n {2}s1\["api: Say #quot;hi#quot; #35;1 @alice #96;#96;#96;end"\]\n/);
    // The graph's block ends only where Foedrum ends it.
    assert.equal(text.split('```').length, 3);
  });

  it('shows the alternatives when the plan has them, and no section without', () => {
    const alternatives = {
      considered: [
        { cut: 'one pull request', whyNot: 'over 2,000 lines' },
        { cut: 'by layer', whyNot: 'nothing merges alone' },
      ],
      whyThis: 'each sub-order merges on its own',
    };
    const text = renderPlan('7-1', 'plan', { ...three, alternatives });
    assert.match(
      text,
      /\n\*\*Alternatives\*\*\n\n- one pull request: over 2,000 lines\n- by layer: nothing merges alone\n\nChosen because: each sub-order merges on its own\n\n\*\*Review\*\*/,
    );
    assert.doesNotMatch(renderPlan('7-1', 'plan', three), /Alternatives/);
  });

  it('leaves out a text that looks like a secret, in the table and the graph', () => {
    const leaky = { subOrders: [subOrder('api', { title: `use ${token}` }), subOrder('ui')] };
    const text = renderPlan('7-1', 'plan', leaky);
    assert.doesNotMatch(text, new RegExp(token));
    assert.match(text, /`api`: \\\[left out: a text of step plan that looks like a secret\\\]/);
    assert.match(text, /s1\["api: \[left out: a text of step plan that looks like a secret\]"\]/);
  });

  it('leaves out an id, a dependency and a recipe that look like a secret', () => {
    // A long hexadecimal string that is no commit, which the secret scan reports.
    const hex = 'a1b2c3d4e5f60718293a4b5c6d7e8f90';
    const leaky = {
      subOrders: [
        subOrder(hex, { title: 'Build the API', recipe: hex }),
        subOrder('ui', { dependencies: [{ on: hex, kind: 'code' }] }),
      ],
    };
    const text = renderPlan('7-1', 'plan', leaky);
    assert.doesNotMatch(text, new RegExp(hex));
    assert.match(text, /^\| `\[left out: a text of step plan that looks like a secret\]`: Build/m);
    assert.match(text, /`\[left out: a text of step plan that looks like a secret\]` \(code\)/);
    assert.match(text, /s1\["\[left out: a text of step plan that looks like a secret\]: Build/);
  });

  it('leaves the graph out, and nothing else, when only the graph takes the text past its length', () => {
    // 100 sub-orders of about 560 characters fit; their 100 graph lines of about 130 do not.
    const many = Array.from({ length: 100 }, (_, i) =>
      subOrder(`s${i}`, {
        title: 'y'.repeat(120),
        doneWhen: ['x'.repeat(50)],
        why: 'x'.repeat(50),
      }),
    );
    const text = renderPlan(
      '7-1',
      'plan',
      { subOrders: many },
      { waitsForReview: { options: [] } },
    );
    assert.ok(text.length <= 60_000, `${text.length}`);
    assert.doesNotMatch(text, /```mermaid|rest is cut/);
    assert.match(text, /\*\*Order\*\*\n\nThe graph is left out: GitHub keeps comments shorter\.\n/);
    assert.match(
      text,
      /\*\*Gate\*\*\n\nWaiting for you: approve the plan with `foedrum approve 7-1`\.\n\nNext: /,
    );
  });

  /** 100 sub-orders at the longest the schema takes: past GitHub's length even without the graph. */
  const longest = (): PlanReport => {
    const long = 'x'.repeat(300);
    return {
      subOrders: Array.from({ length: 100 }, (_, i) =>
        subOrder(`s${i}`, {
          title: long,
          doneWhen: [long],
          why: long,
          touches: Array.from({ length: 20 }, (_, j) => ({ path: `${'d'.repeat(280)}/${j}` })),
        }),
      ),
    };
  };

  it("keeps the whole text within GitHub's length, cut after a whole sub-order", () => {
    const text = renderPlan('7-1', 'plan', longest(), { waitsForReview: { options: [] } });
    assert.ok(text.length <= 60_000, `${text.length}`);
    assert.doesNotMatch(text, /```mermaid/);
    assert.match(
      text,
      /\n<\/details>\n\n… the rest is cut: GitHub keeps comments shorter\.\n\nNext: [^\n]+$/,
    );
  });

  it('the plan comment links the full plan by its place', () => {
    const text = renderPlan('7-1', 'plan', three, {
      fullPlan: {
        place: '7-1/plan-2.md',
        url: 'https://github.com/alice/brewery/blob/foedrum/state/batches/7-1/plan 2.md',
      },
    });
    assert.ok(
      text.startsWith(
        '### Foedrum · plan of batch `7-1`\n\nFull plan: [7-1/plan-2.md](<https://github.com/alice/brewery/blob/foedrum/state/batches/7-1/plan%202.md>)\n\n',
      ),
      text.slice(0, 300),
    );
  });

  it('leaves no details open where it cuts: regression test (#658)', () => {
    const text = renderPlan('7-1', 'plan', longest());
    assert.match(text, /rest is cut/);
    assert.equal(text.split('<details>').length, text.split('</details>').length);
  });

  it('keeps the link and the next step when the text is cut to length (#658)', () => {
    const text = renderPlan('7-1', 'plan', longest(), {
      fullPlan,
      waitsForReview: { options: [] },
    });
    assert.ok(text.length <= 60_000, `${text.length}`);
    assert.ok(
      text.startsWith(
        `### Foedrum · plan of batch \`7-1\`\n\nFull plan: [7-1/plan-2.md](<${outDoc}>)\n\n`,
      ),
    );
    assert.match(text, /… the rest is cut: GitHub keeps comments shorter\.\n\nNext: [^\n]+$/);
  });

  it('counts the link in the length, for a text that fits only without it: regression test (#659)', () => {
    const link = `\n\nFull plan: [7-1/plan-2.md](<${outDoc}>)`;
    const sized = (n: number, extra: number): PlanReport => ({
      subOrders: Array.from({ length: n }, (_, i) =>
        subOrder(`s${i}`, { title: i === 0 ? 'y'.repeat(extra) : 'Build' }),
      ),
    });
    const length = (plan: PlanReport) => renderPlan('7-1', 'plan', plan).length;
    // A text past the limit comes back without its graph: the most sub-orders kept whole.
    const whole = (plan: PlanReport) => renderPlan('7-1', 'plan', plan).includes('```mermaid');
    let [n, over] = [2, 1_000];
    while (over - n > 1) {
      const middle = Math.floor((n + over) / 2);
      if (whole(sized(middle, 0))) n = middle;
      else over = middle;
    }
    // The shortest first title that brings the text within the link's length of the limit.
    let [short, long] = [-1, 200];
    while (long - short > 1) {
      const middle = Math.floor((short + long) / 2);
      const tried = sized(n, middle);
      if (!whole(tried) || length(tried) > 60_000 - link.length) long = middle;
      else short = middle;
    }
    const plan = sized(n, long);
    // Within the link's length of the limit: whole without it, too long with it.
    assert.ok(whole(plan));
    assert.ok(length(plan) + link.length > 60_000, `${length(plan)}`);
    const text = renderPlan('7-1', 'plan', plan, { fullPlan });
    assert.ok(text.length <= 60_000, `${text.length}`);
    assert.ok(text.includes(link), text.slice(0, 200));
  });

  it('cuts a table too long alone to whole rows, keeping the link and the next step: regression test (#658)', () => {
    // Ten dependencies of 40-character ids on each row take the table past the limit alone.
    const id = (i: number) => `s${String(i).padStart(3, '0')}-${'x'.repeat(34)}`;
    const many = Array.from({ length: 100 }, (_, i) =>
      subOrder(id(i), {
        title: 'y'.repeat(120),
        dependencies: Array.from({ length: Math.min(i, 10) }, (_, j) => ({
          on: id(j),
          kind: 'code' as const,
        })),
      }),
    );
    const text = renderPlan(
      '7-1',
      'plan',
      { subOrders: many },
      { fullPlan, waitsForReview: { options: [] } },
    );
    assert.ok(text.length <= 60_000, `${text.length}`);
    assert.doesNotMatch(text, /\n#### /);
    assert.ok(
      text.startsWith(
        `### Foedrum · plan of batch \`7-1\`\n\nFull plan: [7-1/plan-2.md](<${outDoc}>)\n\n`,
      ),
    );
    assert.match(
      text,
      /\n\| `s\d{3}-x+`: y+ \| [^\n]+ \|\n\n… the rest is cut: GitHub keeps comments shorter\.\n\nNext: [^\n]+$/,
    );
  });

  it('reads as before without a link: regression test (#659)', () => {
    assert.doesNotMatch(renderPlan('7-1', 'plan', three), /Full plan/);
  });

  // Each digest is read from the text renderPlan writes now: a change to that text changes the
  // digests, and each plan comment is rendered again at its next revision.
  describe("its text's digest, as before (#862)", () => {
    const approval = {
      stepId: 'plan',
      attempt: 2,
      plan: '0123456789abcdef',
      by: 'grace',
      via: 'plugin',
      at: '2026-10-28T10:30:00.000Z',
    } as const;
    const note: ReviewNote = {
      stepId: 'naive',
      attempt: 1,
      finding: {
        severity: 'major',
        why: 'api: the endpoint is there',
        introduced: true,
      },
      left: 'dismissed',
      why: 'it is not',
    };
    const hex = 'a1b2c3d4e5f60718293a4b5c6d7e8f90';

    it('of a plan with nothing more: regression test (#862)', () => {
      assert.equal(digest(renderPlan('7-1', 'plan', three)), '3bd5e6c678127af3');
    });

    it('of a plan with its link: regression test (#862)', () => {
      assert.equal(digest(renderPlan('7-1', 'plan', three, { fullPlan })), '3164f448673bb908');
    });

    it('of a plan waiting for its review: regression test (#862)', () => {
      assert.equal(
        digest(renderPlan('7-1', 'plan', three, { waitsForReview: { options: [] } })),
        '6713c797516c5075',
      );
    });

    it('of a plan waiting for its review with its link: regression test (#862)', () => {
      assert.equal(
        digest(renderPlan('7-1', 'plan', three, { fullPlan, waitsForReview: { options: [] } })),
        '3f9e49659a752d73',
      );
    });

    it('of a plan waiting for its review with another option, named as its order: regression test (#862)', () => {
      const text = renderPlan('7-1', 'plan', three, {
        waitsForReview: { options: ['recipe'] },
        called: '7',
      });
      assert.equal(digest(text), '26f609bb8fb6ee25');
    });

    it('of an approved plan: regression test (#862)', () => {
      const text = renderPlan('7-1', 'plan', three, { fullPlan, approval });
      assert.equal(digest(text), 'a3f5d58588f744e6');
    });

    it('of an approved plan with its sub-issues opened: regression test (#862)', () => {
      const opened = [
        { id: 'api', number: 8 },
        { id: 'ui', number: 9 },
      ];
      const text = renderPlan('7-1', 'plan', three, { fullPlan, approval, opened });
      assert.equal(digest(text), '8329fb03c250ca51');
    });

    it('of a plan changed in a session: regression test (#862)', () => {
      const changed = { by: 'ann', via: 'terminal', at: '2026-10-28T09:00:00.000Z' } as const;
      const text = renderPlan('7-1', 'lauter', three, { waitsForReview: { options: [] }, changed });
      assert.equal(digest(text), 'da39542f21298b48');
    });

    it('of a plan whose lenses left no note: regression test (#862)', () => {
      const text = renderPlan('7-1', 'plan', three, {
        fullPlan,
        waitsForReview: { options: [] },
        review: [],
      });
      assert.equal(digest(text), 'c6b53a350fe3ec32');
    });

    it('of a plan whose lenses left a note: regression test (#862)', () => {
      const text = renderPlan('7-1', 'plan', three, {
        fullPlan,
        waitsForReview: { options: [] },
        review: [note],
      });
      assert.equal(digest(text), 'b9d65c7964d7f399');
    });

    it('of a plan with a text that looks like a secret: regression test (#862)', () => {
      const leaky = { subOrders: [subOrder(hex), subOrder('ui', { title: `use ${token}` })] };
      assert.equal(digest(renderPlan('7-1', 'plan', leaky)), 'e21d164a56dc434f');
    });

    it('of a plan with a commit the batch knows: regression test (#862)', () => {
      const known = { subOrders: [subOrder(hex), subOrder('ui')] };
      const text = renderPlan('7-1', 'plan', known, { isCommit: (text) => text === hex });
      assert.equal(digest(text), 'f7152740e908dabd');
    });

    it('of a plan cut to length while it waits for its review: regression test (#862)', () => {
      assert.equal(
        digest(renderPlan('7-1', 'plan', longest(), { fullPlan, waitsForReview: { options: [] } })),
        'be6d24e8316682ff',
      );
    });
  });
});

/** A fake of the comments host: the Brewery's own comments, ids from 1, and the writes it took. */
const fakeComments = () => {
  const comments: { id: number; repo: string; issue: number; body: string }[] = [];
  const calls: string[] = [];
  let ids = 0;
  const byId = (repo: string, id: number) => comments.find((c) => c.repo === repo && c.id === id);
  const host: StatusComments = {
    find: async (repo, issue, marker) =>
      comments.find((c) => c.repo === repo && c.issue === issue && c.body.endsWith(marker)),
    read: async (repo, id) => byId(repo, id)?.body,
    create: async (repo, issue, body) => {
      calls.push('create');
      ids += 1;
      comments.push({ id: ids, repo, issue, body });
      return ids;
    },
    edit: async (repo, id, body) => {
      calls.push('edit');
      const found = byId(repo, id);
      if (found === undefined) return 'gone';
      found.body = body;
      return 'edited';
    },
  };
  return { host, comments, calls };
};

const brewery = 'alice/brewery';
const at = '2026-10-27T09:00:00.000Z';
const digest = (text: string): string =>
  createHash('sha256').update(text).digest('hex').slice(0, 16);
const marker = (revision: number, batchId = '7-1'): string =>
  effectMarker(effectKey.encode({ batchId, effect: `plan.${revision}` }));
describe('what a sub-order takes and hands on', () => {
  const whole = {
    status: 'done',
    summary: 'Planned',
    assumptions: [],
    subOrders: [
      {
        ...subOrder('ui', {}),
        takes: 'the <b>discount</b> the api part returns',
        handsOn: 'nothing: it is the last part',
      },
    ],
  };

  it('is on the plan comment, a line each', () => {
    const plan = planOf(whole) ?? assert.fail('no plan');
    const text = renderPlan('7-1', 'plan', plan);
    assert.match(text, /\n- Takes: the &lt;b&gt;discount/);
    assert.match(text, /\n- Hands on: nothing: it is the last part\n/);
  });

  it('is left out of a plan that says neither: regression test', () => {
    const plan = planOf({ ...whole, subOrders: [subOrder('ui', {})] }) ?? assert.fail('no plan');
    assert.doesNotMatch(renderPlan('7-1', 'plan', plan), /- (?:Takes|Hands on): /);
  });
});

describe('planEntryText (ADR 0290)', () => {
  const alternatives = {
    considered: [{ cut: 'one pull request', whyNot: 'over 2,000 lines' }],
    whyThis: 'each sub-order merges on its own',
  };
  const output = (plan: PlanReport) =>
    JSON.parse(JSON.stringify({ status: 'done', summary: 'A plan', assumptions: [], ...plan }));
  // Batch 7-1 planned twice: its second attempt's plan is the one approved, the first's differs.
  const attemptOf = (attempt: number, plan: PlanReport): Event[] => [
    eventBuilders['step.scheduled']({
      batchId: '7-1',
      stepId: 'plan',
      attempt,
      deadlineAt: '2026-10-31T10:00:00.000Z',
    }),
    eventBuilders['step.started']({
      at: '2026-10-15T12:00:00.000Z',
      batchId: '7-1',
      stepId: 'plan',
      attempt,
      worktree: {
        repo: 'alice/brewery',
        path: `/work/plan-${attempt}`,
        branch: `foedrum/7-1/plan/${attempt}`,
        commit: 'c'.repeat(40),
      },
    }),
    eventBuilders['step.finished']({
      at: '2026-10-15T12:00:00.000Z',
      batchId: '7-1',
      stepId: 'plan',
      attempt,
      outcome: { kind: 'succeeded', output: output(plan) },
    }),
  ];
  const events = (plan: PlanReport): Event[] => [
    eventBuilders['batch.ordered']({
      batchId: '7-1',
      order: { issue: 7 },
      routeBy: '2026-10-31T10:00:00.000Z',
    }),
    recipeChosenBy.label({ batchId: '7-1', recipe: 'mash', reason: 'label' }),
    ...attemptOf(1, { subOrders: [subOrder('ui', { doneWhen: ['an older plan'] })] }),
    ...attemptOf(2, plan),
  ];
  const origin = { batchId: '7-1', stepId: 'plan', attempt: 2, entry: 'ui' };

  it("renders the entry of the attempt the origin names as the plan comment's section, with what it depends on, then the plan's alternatives", () => {
    const state = fold(events({ ...three, alternatives }));
    assert.equal(
      planEntryText(state, origin),
      [
        '#### `ui`: Build ui',
        '',
        '- Builds in acme/web: one endpoint, about 300 lines',
        '- Done when: GET /health answers 200',
        "- Recipe `docs`: copy only; test-first off, so its batch skips its recipe's test-first steps: documentation only",
        '- Depends on: `api` (code)',
        '',
        '<details><summary>Touches 1 path</summary>',
        '',
        '- src/server.ts',
        '',
        '</details>',
        '',
        '**Alternatives**',
        '',
        '- one pull request: over 2,000 lines',
        '',
        'Chosen because: each sub-order merges on its own',
      ].join('\n'),
    );
  });

  it('says an entry depends on nothing and leaves the alternatives out when the plan has none', () => {
    const text = planEntryText(fold(events(three)), { ...origin, entry: 'api' });
    assert.match(text, /\n- Depends on: none\n/);
    assert.doesNotMatch(text, /Alternatives/);
  });

  /** A sub-order with these facts, each a thing about the outside world and its addresses. */
  const withFacts = (...facts: { fact: string; sources: string[] }[]): PlanReport => {
    const more: Record<string, unknown> = { facts };
    return { subOrders: [subOrder('ui', more as Partial<PlannedSubOrder>)] };
  };
  const address = 'https://example.com/tmux/options';
  /** The entry's text for its brewers, which a recorded plan with facts must still give. */
  const toldOf = (plan: PlanReport): string => {
    const state = fold(events(plan));
    let text = '';
    assert.doesNotThrow(() => {
      text = planEntryText(state, origin);
    });
    return text;
  };

  it("a sub-order's brewers read the facts of their plan entry", () => {
    const facts = [
      { fact: 'tmux copies a cleared screen into its history', sources: [address] },
      { fact: 'The option scroll-on-clear turns that off', sources: [] },
    ];
    const text = toldOf(withFacts(...facts));
    for (const part of [...facts.map(({ fact }) => fact), address]) {
      assert.ok(text.includes(part), text);
    }
  });

  it('ends the line of a fact with no address at the fact, with no parentheses', () => {
    const text = toldOf(
      withFacts(
        { fact: 'The option scroll-on-clear turns that off', sources: [] },
        { fact: 'tmux copies a cleared screen into its history', sources: [address] },
      ),
    );
    assert.deepEqual(
      text.split('\n').filter((line) => line.startsWith('- Fact:')),
      [
        '- Fact: The option scroll-on-clear turns that off',
        `- Fact: tmux copies a cleared screen into its history (${address})`,
      ],
    );
  });

  it('leaves out a fact of the plan entry that looks like a secret', () => {
    const text = toldOf(withFacts({ fact: `The service reads ${token}`, sources: [address] }));
    assert.ok(!text.includes(token), text);
    assert.match(text, /left out: a text of step plan that looks like a secret/);
    assert.ok(text.includes(address), text);
  });

  it('leaves out an address of a fact that looks like a secret', () => {
    const fact = 'tmux copies a cleared screen into its history';
    const text = toldOf(withFacts({ fact, sources: [`https://example.com/?key=${token}`] }));
    assert.ok(!text.includes(token), text);
    assert.match(text, /left out: a text of step plan that looks like a secret/);
    assert.ok(text.includes(fact), text);
  });

  it("the plan comment shows each sub-order's facts and their addresses to the person who approves it", () => {
    const fact = 'the @team <b>option</b> scroll-on-clear is on';
    const plan = withFacts({ fact, sources: [address, 'https://example.com/<!--'] });
    const comment = renderPlan('7-1', 'plan', plan);
    assert.ok(comment.includes(plain(fact)), comment);
    assert.ok(comment.includes(address), comment);
    assert.ok(!comment.includes('@team'), comment);
    assert.ok(!comment.includes('example.com/<!--'), comment);
  });

  it('leaves a fact and an address that look like a secret out of the plan comment', () => {
    const plan = withFacts({
      fact: `The service reads ${token}`,
      sources: [`https://example.com/?key=${token}`],
    });
    const comment = renderPlan('7-1', 'plan', plan);
    assert.ok(!comment.includes(token), comment);
    assert.match(comment, /left out: a text of step plan that looks like a secret/);
  });

  it('leaves out a text of the entry that looks like a secret', () => {
    const leaky = { subOrders: [subOrder('ui', { doneWhen: [`use ${token}`] })] };
    const text = planEntryText(fold(events(leaky)), origin);
    assert.doesNotMatch(text, new RegExp(token));
    assert.match(
      text,
      /- Done when: \\\[left out: a text of step plan that looks like a secret\\\]/,
    );
  });

  it("the plan entry input holds its whole Done-when line, as batch foedrum-1881's plan wrote it", () => {
    const doneWhen =
      'Fake-runner tests: confirmed fixed is marked fixed; moved keeps new file:line; unanswered or unconfirmed fixed stays open; changed-files input lists a changed path, not an unchanged one; non-hex earlier commit runs no git; file at <owner>.<name>/findings.json';
    assert.equal(doneWhen.length, 259);
    const text = planEntryText(
      fold(events({ subOrders: [subOrder('ui', { doneWhen: [doneWhen] })] })),
      origin,
    );
    assert.ok(text.includes('non-hex earlier commit runs no git; file at'));
    assert.ok(!text.includes('…'));
  });

  it('prints each check of the plan entry input on its own line under Done when (#2031)', () => {
    const checks = ['GET /health answers 200', 'the log names it', 'a test pins both'];
    const text = planEntryText(
      fold(events({ subOrders: [subOrder('ui', { doneWhen: checks })] })),
      origin,
    );
    const listed = checks.map((check) => `  - ${check}`).join('\n');
    assert.ok(text.includes(`- Done when:\n${listed}\n`), text);
  });

  it('shows the one-line doneWhen of a plan stored before it was a list as its only check: regression test (#2031)', () => {
    // As a batch that planned before the change holds its plan in the store.
    const stored = {
      subOrders: [{ ...subOrder('ui'), doneWhen: 'an older plan line' }],
    } as unknown as PlanReport;
    const text = planEntryText(fold(events(stored)), origin);
    assert.ok(text.includes('- Done when: an older plan line\n'), text);
  });

  // Each line of an entry at the schema's cap (MAX_TITLE, MAX_PLAN_LINE); the plan comment cuts at
  // 200. No letter a to f: a long run of them is a hexadecimal string the secret filter leaves out.
  const wholeLines: [string, string, Partial<PlannedSubOrder>, string][] = [
    [
      'mechanism',
      'm'.repeat(300),
      { size: { lines: 300, mechanism: 'm'.repeat(300) } },
      'Builds in acme/api: ',
    ],
    ['Done-when', 'n'.repeat(300), { doneWhen: ['n'.repeat(300)] }, '- Done when: '],
    ['recipe why', 'w'.repeat(300), { why: 'w'.repeat(300) }, '- Recipe `tdd`: '],
    [
      'test-first-off reason',
      'o'.repeat(300),
      { testFirst: false, testFirstOff: 'o'.repeat(300) },
      "; test-first off, so its batch skips its recipe's test-first steps: ",
    ],
    ['security line', 's'.repeat(300), { securityMark: 's'.repeat(300) }, '- Security: '],
    [
      'not-ready note',
      'r'.repeat(300),
      { ready: false, refinement: 'r'.repeat(300) },
      '- Not ready: ',
    ],
  ];
  for (const [name, line, change, before] of wholeLines) {
    it(`the plan entry input holds its ${name} whole, at the schema's cap`, () => {
      const text = planEntryText(fold(events({ subOrders: [subOrder('ui', change)] })), origin);
      assert.ok(text.includes(`${before}${line}`), text);
      assert.ok(!text.includes('…'));
    });
  }

  it('the plan entry input holds each alternative, and why this one, whole, at the schema’s cap', () => {
    const long = {
      considered: [{ cut: 'h'.repeat(300), whyNot: 'i'.repeat(300) }],
      whyThis: 'j'.repeat(300),
    };
    const text = planEntryText(
      fold(events({ subOrders: [subOrder('ui')], alternatives: long })),
      origin,
    );
    assert.ok(text.includes(`- ${'h'.repeat(300)}: ${'i'.repeat(300)}`));
    assert.ok(text.includes(`Chosen because: ${'j'.repeat(300)}`));
    assert.ok(!text.includes('…'));
  });

  it('the plan entry input holds a touched path at the schema’s cap whole', () => {
    const path = `src/${'k'.repeat(296)}`;
    const text = planEntryText(
      fold(events({ subOrders: [subOrder('ui', { touches: [{ path }] })] })),
      origin,
    );
    assert.ok(text.includes(`- ${path}`));
    assert.ok(!text.includes('…'));
  });

  it('the plan entry input holds a title at the schema’s cap of 120 characters whole: regression test', () => {
    const title = 't'.repeat(120);
    const text = planEntryText(fold(events({ subOrders: [subOrder('ui', { title })] })), origin);
    assert.ok(text.includes(`#### \`ui\`: ${title}\n`));
  });

  it('the plan comment still cuts a Done-when line of 300 characters at 200: regression test', () => {
    const plan = { subOrders: [subOrder('ui', { doneWhen: ['x'.repeat(300)] })] };
    const text = renderPlan('7-1', 'plan', plan);
    assert.ok(text.includes(`- Done when: ${'x'.repeat(199)}…`));
    assert.ok(!text.includes('x'.repeat(200)));
  });

  it('shows the security line escaped for GitHub, in the plan comment and in the plan entry input: regression test', () => {
    const securityMark = 'the @team <b>title</b> reaches [a path](x)';
    const escaped = '- Security: the &#64;team &lt;b&gt;title&lt;/b&gt; reaches \\[a path\\](x)\n';
    const plan = { subOrders: [subOrder('ui', { securityMark })] };
    for (const text of [
      renderPlan('7-1', 'plan', plan),
      planEntryText(fold(events(plan)), origin),
    ]) {
      assert.ok(text.includes(escaped), text);
      assert.ok(!text.includes('@team'));
      assert.ok(!text.includes('<b>'));
    }
  });

  it('a secret past the old 200-character cut is still left out of the plan entry input: regression test', () => {
    const leaky = { subOrders: [subOrder('ui', { doneWhen: [`${'x'.repeat(250)} ${token}`] })] };
    const text = planEntryText(fold(events(leaky)), origin);
    assert.doesNotMatch(text, new RegExp(token));
    assert.match(text, /- Done when: .*\[left out: a text of step plan that looks like a secret/);
  });

  // Each text a brewer wrote reaches the entry through the secret filter, not only the Done-when.
  const leakyLines: [string, Partial<PlannedSubOrder>, RegExp][] = [
    [
      'mechanism',
      { size: { lines: 300, mechanism: `use ${token}` } },
      /- Builds in acme\/api: .*left out: a text of step plan/,
    ],
    ['recipe why', { why: `use ${token}` }, /- Recipe `tdd`: .*left out: a text of step plan/],
    [
      'test-first-off reason',
      { testFirst: false, testFirstOff: `use ${token}` },
      /test-first steps: .*left out: a text of step plan/,
    ],
    [
      'security line',
      { securityMark: `use ${token}` },
      /- Security: .*left out: a text of step plan/,
    ],
    [
      'not-ready note',
      { ready: false, refinement: `use ${token}` },
      /- Not ready: .*left out: a text of step plan/,
    ],
    [
      'touched path',
      { touches: [{ path: `src/${token}` }] },
      /<\/summary>\n\n- .*left out: a text of step plan/,
    ],
  ];
  for (const [name, change, expected] of leakyLines) {
    it(`leaves a secret out of the entry's ${name}`, () => {
      const text = planEntryText(fold(events({ subOrders: [subOrder('ui', change)] })), origin);
      assert.doesNotMatch(text, new RegExp(token));
      assert.match(text, expected);
    });
  }

  it('leaves a secret out of each alternative, and of why this one, in the plan entry input', () => {
    const leaky = {
      considered: [{ cut: `cut ${token}`, whyNot: `why ${token}` }],
      whyThis: `because ${token}`,
    };
    const text = planEntryText(
      fold(events({ subOrders: [subOrder('ui')], alternatives: leaky })),
      origin,
    );
    assert.doesNotMatch(text, new RegExp(token));
    assert.match(text, /\n- .*left out: a text of step plan.*: .*left out: a text of step plan/);
    assert.match(text, /Chosen because: .*left out: a text of step plan/);
  });

  it("leaves a secret out of the plan comment's mechanism, too", () => {
    const leaky = {
      subOrders: [subOrder('ui', { size: { lines: 300, mechanism: `use ${token}` } })],
    };
    const text = renderPlan('7-1', 'plan', leaky);
    assert.doesNotMatch(text, new RegExp(token));
    assert.match(text, /- Builds in acme\/api: .*left out: a text of step plan/);
  });

  it("throws, naming the entry, when the parent's plan holds no such entry", () => {
    assert.throws(
      () => planEntryText(fold(events(three)), { ...origin, entry: 'docs' }),
      /^Error: the plan of batch 7-1, step plan#2, holds no entry docs$/,
    );
  });

  it('throws when the attempt the origin names wrote no plan', () => {
    assert.throws(
      () => planEntryText(fold(events(three)), { ...origin, attempt: 3 }),
      /^Error: the plan of batch 7-1, step plan#3, holds no entry ui$/,
    );
  });

  it('throws, naming the entry, when the attempt the origin names has started but not finished: regression test', () => {
    // The log without attempt 2's step.finished.
    assert.throws(
      () => planEntryText(fold(events(three).slice(0, -1)), origin),
      /^Error: the plan of batch 7-1, step plan#2, holds no entry ui$/,
    );
  });
});

const planned = (plan: PlanReport): Ending => ({
  kind: 'succeeded',
  // Through JSON, as the event log keeps an outcome.
  output: JSON.parse(
    JSON.stringify({ status: 'done', summary: 'A plan', assumptions: [], ...plan }),
  ),
});
const second: PlanReport = { subOrders: [subOrder('api'), subOrder('docs')] };

describe('planEffects (ADR 0233)', () => {
  const recipes = fakeRecipes({
    mash: fakeRecipe({ steps: ['plan', 'replan'] }),
    // One plan step and no pull request: its plan waits for review.
    pale: fakeRecipe({ steps: ['plan'], pullRequests: [] }),
  });
  let store: EventStore;
  let log: CommandLog;
  let comments: ReturnType<typeof fakeComments>;
  const drivers: Driver[] = [];

  beforeEach(() => {
    store = openSqliteEventStore(':memory:');
    log = createCommandLog({ store, recipes });
    comments = fakeComments();
  });
  afterEach(() => {
    for (const driver of drivers.splice(0)) driver.close();
    store.close();
  });

  const open = async (login?: string): Promise<Driver> => {
    const driver = await openDriver({
      store,
      runner: { start: () => assert.fail('no attempt starts'), progress: () => undefined },
      recipes,
      clock: () => new Date(at),
      lock: () => fakeLock('cellar'),
      takes: () => true,
      stateBranch: { flush: async () => ({ kind: 'unchanged' }) },
      limits: () => defaultLimits,
      effects: planEffects({
        brewery,
        comments: comments.host,
        ...(login === undefined ? {} : { login }),
      }),
      report: () => {},
    });
    drivers.push(driver);
    return driver;
  };
  const issue = (command: Parameters<CommandLog['issue']>[0]): void => {
    const decision = log.issue(command, new Date(at));
    assert.equal(decision.kind, 'accepted', JSON.stringify(decision));
  };
  const order = (batchId = '7-1'): void => {
    issue({ kind: 'order', batchId, order: { issue: 7 } });
    issue({ kind: 'route', batchId, recipe: 'mash', reason: 'label', source: 'label' });
  };
  /** Runs `stepId` of `batchId` once, ending as `ending`. */
  const step = (stepId: string, ending: Ending, batchId = '7-1'): void => {
    const ref = { batchId, stepId, attempt: 1 };
    issue({
      kind: 'record',
      event: eventBuilders['step.started']({ at: '2026-10-15T12:00:00.000Z', ...ref }),
    });
    issue({ kind: 'finish', ...ref, ending });
  };
  const revision = (n: number, batchId = '7-1') =>
    store.findEffect({ batchId, effect: `plan.${n}` });
  const only = () => {
    assert.equal(comments.comments.length, 1, 'one plan comment');
    return comments.comments[0] ?? assert.fail();
  };

  it('ends the comment with the next step while its batch waits Stuck for review: regression test (#658)', async () => {
    const driver = await open();
    issue({ kind: 'order', batchId: '7-1', order: { issue: 7 } });
    issue({ kind: 'route', batchId: '7-1', recipe: 'pale', reason: 'label', source: 'label' });
    step('plan', planned(three));
    assert.equal(log.state().batches.get('7-1')?.lane.kind, 'stuck');
    await driver.applyEffects();
    assert.equal(
      only().body,
      `${renderPlan('7-1', 'plan', three, { waitsForReview: { options: ['recipe'] }, called: '7' })}\n\n${marker(1)}`,
    );
    assert.match(only().body, /\n\nNext: read the plan/);
  });

  it('does not say the plan waits for review while its batch is Stuck at a stop that is no review', async () => {
    const driver = await open();
    order();
    step('plan', planned(three));
    issue({ kind: 'stop', order: { issue: 7 }, by: 'grace', via: 'terminal' });
    const lane = log.state().batches.get('7-1')?.lane;
    assert.equal(lane?.kind === 'stuck' ? lane.reason.kind : lane?.kind, 'stopped');
    await driver.applyEffects();
    assert.ok(
      only().body.endsWith(`**Gate**\n\nNone yet.\n\n${marker(1)}`),
      only().body.slice(-400),
    );
    assert.doesNotMatch(only().body, /Waiting for you|\nNext: /);
  });

  it("ends the comment with the status comment's Next line, the review's other option included (#855)", async () => {
    const driver = await open();
    issue({ kind: 'order', batchId: '7-1', order: { issue: 7 } });
    issue({ kind: 'route', batchId: '7-1', recipe: 'pale', reason: 'label', source: 'label' });
    step('plan', planned(three));
    const lane = log.state().batches.get('7-1')?.lane;
    assert.equal(lane?.kind === 'stuck' ? lane.options.includes('recipe') : undefined, true);
    await driver.applyEffects();
    assert.ok(
      only().body.endsWith(
        `\n\nNext: ${planNextStep('7', code)} Its other option: \`recipe\`.\n\n${marker(1)}`,
      ),
      only().body.slice(-400),
    );
  });

  it('records the digest it read before #862 for a plan waiting Stuck for its review: regression test (#862)', async () => {
    const driver = await open();
    issue({ kind: 'order', batchId: '7-1', order: { issue: 7 } });
    issue({ kind: 'route', batchId: '7-1', recipe: 'pale', reason: 'label', source: 'label' });
    step('plan', planned(three));
    await driver.applyEffects();
    assert.deepEqual(revision(1), { result: { comment: 1, digest: '26f609bb8fb6ee25' } });
  });

  it('a plan rendered with no other option ends with the plan’s own Next line, as before: regression test (#855)', () => {
    const text = renderPlan('7-1', 'plan', three, { waitsForReview: { options: [] } });
    assert.ok(text.endsWith(`\n\nNext: ${planNextStep('7-1', code)}`), text.slice(-400));
  });

  it('edits the plan comment once its plan is approved, to say by whom, with no next step (#588)', async () => {
    const driver = await open();
    issue({ kind: 'order', batchId: '7-1', order: { issue: 7 } });
    issue({ kind: 'route', batchId: '7-1', recipe: 'pale', reason: 'label', source: 'label' });
    step('plan', planned(three));
    await driver.applyEffects();
    assert.match(
      only().body,
      /\n\nWaiting for you: approve the plan with `foedrum approve 7`\.\n\nNext: /,
    );
    issue({ kind: 'approve', batchId: '7-1', by: 'grace', via: 'terminal' });
    assert.equal(log.state().batches.get('7-1')?.lane.kind, 'on_tap');
    await driver.applyEffects();
    assert.ok(
      only().body.endsWith(
        `**Gate**\n\nApproved by a person (terminal) at ${at}.\n\nNot ready: \`cli\`.\n\n${marker(2)}`,
      ),
      only().body.slice(-200),
    );
  });

  it('edits the plan comment to name the login the driver was given for who approved, not the user name the approval recorded (ADR 0509)', async () => {
    const driver = await open('octocat');
    issue({ kind: 'order', batchId: '7-1', order: { issue: 7 } });
    issue({ kind: 'route', batchId: '7-1', recipe: 'pale', reason: 'label', source: 'label' });
    step('plan', planned(three));
    await driver.applyEffects();
    issue({ kind: 'approve', batchId: '7-1', by: 'jdoe-mbp', via: 'terminal' });
    await driver.applyEffects();
    assert.ok(
      only().body.endsWith(
        `**Gate**\n\nApproved by octocat (terminal) at ${at}.\n\nNot ready: \`cli\`.\n\n${marker(2)}`,
      ),
      only().body.slice(-200),
    );
    assert.doesNotMatch(only().body, /jdoe-mbp/);
  });

  it('makes no comment before a plan succeeded, nor for a plan that asks a question', async () => {
    order();
    const driver = await open();
    await driver.applyEffects();
    const question = { q: 'Two?', options: ['one', 'two'], recommended: 'two', whyBlocking: 'cut' };
    issue({
      kind: 'record',
      event: eventBuilders['step.started']({
        at: '2026-10-15T12:00:00.000Z',
        batchId: '7-1',
        stepId: 'plan',
        attempt: 1,
      }),
    });
    issue({
      kind: 'finish',
      batchId: '7-1',
      stepId: 'plan',
      attempt: 1,
      ending: { kind: 'needs_input', questions: [question] },
    });
    await driver.applyEffects();
    assert.deepEqual(comments.comments, []);
  });

  it("comments the plan on the order's issue, ending with its revision's marker, and records the digest", async () => {
    order();
    step('plan', planned(three));
    const driver = await open();
    await driver.applyEffects();
    const comment = only();
    assert.equal(comment.repo, brewery);
    assert.equal(comment.issue, 7);
    assert.equal(comment.body, `${renderPlan('7-1', 'plan', three)}\n\n${marker(1)}`);
    assert.deepEqual(revision(1), {
      result: { comment: 1, digest: digest(renderPlan('7-1', 'plan', three)) },
    });
  });

  it("edits the same comment for a later round's plan, and nothing while the plan is unchanged", async () => {
    order();
    step('plan', planned(three));
    const driver = await open();
    await driver.applyEffects();
    await driver.applyEffects();
    assert.equal(revision(2), undefined);
    step('replan', planned(second));
    await driver.applyEffects();
    assert.equal(only().body, `${renderPlan('7-1', 'replan', second)}\n\n${marker(2)}`);
    assert.deepEqual(comments.calls, ['create', 'edit']);
  });

  it('makes the comment again when it was deleted by hand', async () => {
    order();
    step('plan', planned(three));
    const driver = await open();
    await driver.applyEffects();
    comments.comments.splice(0);
    step('replan', planned(second));
    await driver.applyEffects();
    const comment = only();
    assert.equal(comment.id, 2);
    assert.ok(comment.body.endsWith(marker(2)));
    assert.deepEqual(revision(2)?.result, {
      comment: 2,
      digest: digest(renderPlan('7-1', 'replan', second)),
    });
  });

  it('finds an edit a run before made and was killed before it recorded, by its marker, and edits nothing twice', async () => {
    order();
    step('plan', planned(three));
    const driver = await open();
    await driver.applyEffects();
    step('replan', planned(second));
    // A run that was killed had edited the comment to revision 2 and recorded nothing.
    only().body = `${renderPlan('7-1', 'replan', second)}\n\n${marker(2)}`;
    await driver.applyEffects();
    assert.deepEqual(revision(2), {
      result: { comment: 1, digest: digest(renderPlan('7-1', 'replan', second)) },
    });
    assert.equal(comments.calls.includes('edit'), false);
    await driver.applyEffects();
    assert.equal(revision(3), undefined);
  });

  it("edits the order's comment from a later batch of the same order, so it never shows two plans", async () => {
    order();
    step('plan', planned(three));
    step('replan', planned(three));
    const driver = await open();
    await driver.applyEffects();
    order('7-2');
    step('plan', planned(second), '7-2');
    await driver.applyEffects();
    assert.equal(only().body, `${renderPlan('7-2', 'plan', second)}\n\n${marker(1, '7-2')}`);
    assert.deepEqual(revision(1, '7-2')?.result, {
      comment: 1,
      digest: digest(renderPlan('7-2', 'plan', second)),
    });
  });

  /** A revision an older Foedrum recorded for `batchId`, whose text an upgrade has since changed. */
  const olderText = (n: number, batchId: string): void =>
    issue({
      kind: 'record',
      event: eventBuilders['effect.applied']({
        key: effectKey.encode({ batchId, effect: `plan.${n}` }),
        result: { comment: 1, digest: digest('older') },
      }),
    });

  it("makes no revision due for an earlier batch's plan when the plan comment's text changes and a later batch of the order has a plan (#825)", async () => {
    order();
    step('plan', planned(three));
    step('replan', planned(three));
    const driver = await open();
    await driver.applyEffects();
    olderText(2, '7-1');
    order('7-2');
    step('plan', planned(second), '7-2');
    await driver.applyEffects();
    assert.notEqual(revision(1, '7-2'), undefined);
    await driver.applyEffects();
    assert.equal(revision(3), undefined);
    assert.equal(only().body, `${renderPlan('7-2', 'plan', second)}\n\n${marker(1, '7-2')}`);
  });

  it("keeps a revision due for an earlier batch's plan when the plan comment's text changes and the later batch has no plan yet: regression test (#825)", async () => {
    order();
    step('plan', planned(three));
    step('replan', planned(three));
    const driver = await open();
    await driver.applyEffects();
    olderText(2, '7-1');
    order('7-2');
    await driver.applyEffects();
    assert.equal(only().body, `${renderPlan('7-1', 'replan', three)}\n\n${marker(3)}`);
  });

  it("keeps a revision due for the order's latest batch when the plan comment's text changes: regression test (#825)", async () => {
    order();
    step('plan', planned(three));
    step('replan', planned(three));
    const driver = await open();
    await driver.applyEffects();
    order('7-2');
    step('plan', planned(second), '7-2');
    await driver.applyEffects();
    olderText(2, '7-2');
    await driver.applyEffects();
    assert.equal(only().body, `${renderPlan('7-2', 'plan', second)}\n\n${marker(3, '7-2')}`);
  });

  it("names the comment its batch's plan revision made: regression test (#656)", async () => {
    issue({ kind: 'order', batchId: '8-1', order: { issue: 8 } });
    issue({ kind: 'route', batchId: '8-1', recipe: 'mash', reason: 'label', source: 'label' });
    step('plan', planned(second), '8-1');
    order();
    step('plan', planned(three));
    const driver = await open();
    await driver.applyEffects();
    assert.equal(planCommentOf(log.state(), '7-1'), 2);
  });

  it("names the order's comment for a later batch whose own revision is not made yet: regression test (#656)", async () => {
    order();
    step('plan', planned(three));
    const driver = await open();
    await driver.applyEffects();
    order('7-2');
    step('plan', planned(second), '7-2');
    assert.equal(planCommentOf(log.state(), '7-2'), 1);
  });

  it('names no comment for a batch without a plan, though its order has one: regression test (#656)', async () => {
    order();
    step('plan', planned(three));
    const driver = await open();
    await driver.applyEffects();
    order('7-2');
    assert.equal(planCommentOf(log.state(), '7-2'), undefined);
  });

  it("never edits another order's comment: each order's plan is on its own issue (regression test)", async () => {
    order();
    step('plan', planned(three));
    issue({ kind: 'order', batchId: '8-1', order: { issue: 8 } });
    issue({ kind: 'route', batchId: '8-1', recipe: 'mash', reason: 'label', source: 'label' });
    step('plan', planned(second), '8-1');
    const driver = await open();
    await driver.applyEffects();
    assert.deepEqual(
      comments.comments.map(({ issue, body }) => [issue, body]),
      [
        [7, `${renderPlan('7-1', 'plan', three)}\n\n${marker(1)}`],
        [8, `${renderPlan('8-1', 'plan', second)}\n\n${marker(1, '8-1')}`],
      ],
    );
    assert.deepEqual(comments.calls, ['create', 'create']);
  });

  it("links the latest plan's own out doc on the state branch the driver was given (#659)", async () => {
    const stateBranchUrl = 'https://github.example/alice/brewery/blob/foedrum/state';
    const driver = await openDriver({
      store,
      runner: { start: () => assert.fail('no attempt starts'), progress: () => undefined },
      recipes,
      clock: () => new Date(at),
      lock: () => fakeLock('cellar'),
      takes: () => true,
      stateBranch: { flush: async () => ({ kind: 'unchanged' }) },
      limits: () => defaultLimits,
      effects: planEffects({ brewery, comments: comments.host, stateBranchUrl }),
      report: () => {},
    });
    drivers.push(driver);
    order();
    step('plan', planned(three));
    await driver.applyEffects();
    const link = (path: string) =>
      `\n\nFull plan: [7-1/${path}](<${stateBranchUrl}/batches/7-1/${path}>)\n\n`;
    assert.ok(only().body.includes(link('plan-1.md')), only().body);
    step('replan', planned(second));
    await driver.applyEffects();
    assert.ok(only().body.includes(link('replan-1.md')), only().body);
    assert.ok(only().body.endsWith(`\n\n${marker(2)}`), only().body);
  });

  it('links the attempt of the plan that succeeded, not the one before it: regression test (#659)', async () => {
    const stateBranchUrl = 'https://github.example/alice/brewery/blob/foedrum/state';
    const driver = await openDriver({
      store,
      runner: { start: () => assert.fail('no attempt starts'), progress: () => undefined },
      recipes,
      clock: () => new Date(at),
      lock: () => fakeLock('cellar'),
      takes: () => true,
      stateBranch: { flush: async () => ({ kind: 'unchanged' }) },
      limits: () => defaultLimits,
      effects: planEffects({ brewery, comments: comments.host, stateBranchUrl }),
      report: () => {},
    });
    drivers.push(driver);
    order();
    const first = { batchId: '7-1', stepId: 'plan', attempt: 1 };
    issue({
      kind: 'record',
      event: eventBuilders['step.started']({ at: '2026-10-15T12:00:00.000Z', ...first }),
    });
    const lost: Ending = { kind: 'failed', retryable: true, reason: 'the session ended' };
    issue({ kind: 'finish', ...first, ending: lost });
    const retried = { ...first, attempt: 2 };
    issue({
      kind: 'record',
      event: eventBuilders['step.started']({ at: '2026-10-15T12:00:00.000Z', ...retried }),
    });
    issue({ kind: 'finish', ...retried, ending: planned(three) });
    await driver.applyEffects();
    const link = `\n\nFull plan: [7-1/plan-2.md](<${stateBranchUrl}/batches/7-1/plan-2.md>)\n\n`;
    assert.ok(only().body.includes(link), only().body);
  });
});

describe('reviewNotes (ADR 0318)', () => {
  const deadlineAt = '2026-10-31T10:00:00.000Z';
  /** One attempt of `stepId` that succeeded with `output`. */
  const ran = (stepId: string, attempt: number, output: object): Event[] => [
    eventBuilders['step.scheduled']({ batchId: '7-1', stepId, attempt, deadlineAt }),
    eventBuilders['step.started']({
      at: '2026-10-15T12:00:00.000Z',
      batchId: '7-1',
      stepId,
      attempt,
      worktree: {
        repo: 'alice/brewery',
        path: `/work/${stepId}-${attempt}`,
        branch: `foedrum/7-1/${stepId}/${attempt}`,
        commit: 'c'.repeat(40),
      },
    }),
    eventBuilders['step.finished']({
      at: '2026-10-15T12:00:00.000Z',
      batchId: '7-1',
      stepId,
      attempt,
      outcome: { kind: 'succeeded', output: JSON.parse(JSON.stringify(output)) },
    }),
  ];
  const plan = { status: 'done', summary: 'A plan', assumptions: [], subOrders: [subOrder('api')] };
  /** A Taster's approval with one finding about `api`. */
  const approves = (why: string) => ({
    status: 'done',
    summary: 'Each entry reads alone',
    verdict: 'approve',
    findings: [{ severity: 'minor', why: `api: ${why}`, introduced: true, confidence: 0.9 }],
  });

  it("lists each step's latest round after the latest plan, in the order the steps ran, and none before it: regression test", () => {
    const batch = fold([
      eventBuilders['batch.ordered']({
        batchId: '7-1',
        order: { issue: 7 },
        routeBy: deadlineAt,
      }),
      recipeChosenBy.label({ batchId: '7-1', recipe: 'mash', reason: 'label' }),
      ...ran('plan', 1, plan),
      ...ran('naive', 1, approves('reviewed the first plan')),
      ...ran('plan', 2, plan),
      // sizing runs before naive's second round, though naive ran first before the plan.
      ...ran('sizing', 1, approves('sized the second plan')),
      ...ran('naive', 2, approves('read the second plan')),
    ]).batches.get('7-1');
    assert.ok(batch !== undefined);
    const notes = reviewNotes(batch, 'plan', 2);
    assert.deepStrictEqual(
      notes?.map(
        ({ stepId, attempt, finding, left }) => `${stepId}#${attempt} ${left}: ${finding.why}`,
      ),
      [
        'sizing#1 advisory: api: sized the second plan',
        'naive#2 advisory: api: read the second plan',
      ],
    );
  });

  it('gives no notes, not none yet, when a step reviewed the latest plan and found nothing: regression test', () => {
    const batch = fold([
      eventBuilders['batch.ordered']({
        batchId: '7-1',
        order: { issue: 7 },
        routeBy: deadlineAt,
      }),
      recipeChosenBy.label({ batchId: '7-1', recipe: 'mash', reason: 'label' }),
      ...ran('plan', 1, plan),
      ...ran('naive', 1, { ...approves('unused'), findings: [] }),
    ]).batches.get('7-1');
    assert.ok(batch !== undefined);
    assert.deepStrictEqual(reviewNotes(batch, 'plan', 1), []);
  });
});
