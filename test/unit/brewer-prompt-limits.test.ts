// Each default brewer's prompt states the out doc limits its schema sets, next to the field, so a
// brewer does not learn them by failing.

import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { FOEDRUM_DEFAULTS } from '../../src/engine/brewery-files.ts';
import { learningListOutDocOf } from '../../src/engine/learning-list-doc.ts';
import { BrewerFrontmatter } from '../../src/schemas/brewer.ts';
import { MOST_TOUCHES } from '../../src/schemas/events.ts';
import { INFECTION_VERDICT, infectionVerdictOutDoc } from '../../src/schemas/infection-verdict.ts';
import {
  LEARNING_LIST,
  MAX_PROPOSAL_LINE,
  MOST_PROPOSALS,
} from '../../src/schemas/learning-list.ts';
import { MOST_SOURCES } from '../../src/schemas/lesson.ts';
import {
  declaredOutDoc,
  FINING,
  FiningOutDoc,
  GAUGE,
  GaugeOutDoc,
  LAB_TECH,
  LabTechOutDoc,
  MAX_BEFORE_AFTER,
  MAX_CLAIM,
  MAX_DISPOSITION_WHY,
  MAX_FINING_FILE,
  MAX_HANDOVER_LINE,
  MAX_HOW_IT_WORKS,
  MAX_MUTANT_DESCRIPTION,
  MAX_MUTANT_FILE,
  MAX_MUTANT_LINE,
  MAX_POLISHING_LINE,
  MAX_PROOF_PATH,
  MAX_RISK_LEFT,
  MAX_SEE_IT,
  MAX_SURVEY_PATH,
  MAX_TEST_NAME,
  MAX_UNCHANGED,
  MAX_UNFIXED_LINE,
  MOST_BEFORE_AFTER,
  MOST_CLAIMS,
  MOST_DISPOSITIONS,
  MOST_FINING_CHANGES,
  MOST_HANDOVER_LINES,
  MOST_MUTANTS,
  MOST_POLISHING_LINES,
  MOST_RISKS_LEFT,
  MOST_SURVEY_PATHS,
  MOST_TESTS,
  MOST_UNFIXED,
  MUTANTS,
  MutantsOutDoc,
  NIP,
  NipOutDoc,
  OutDocFrontmatter,
  POLISHING,
  PolishingOutDoc,
  PULL_REQUEST,
  PullRequestOutDoc,
  RefutationOutDoc,
  StocktakingOutDoc,
  SURVEY,
  SurveyOutDoc,
  TASTING,
  TastingOutDoc,
} from '../../src/schemas/out-doc.ts';
import {
  MAX_FINDING,
  PILOT_FINDINGS,
  PilotFindingsOutDoc,
} from '../../src/schemas/pilot-findings.ts';
import { PilotPanelOutDoc } from '../../src/schemas/pilot-panel.ts';
import {
  MAX_POINT,
  MAX_TOKEN_HINT,
  MOST_POINTS,
  PILOT_SCOPE,
  PilotScopeOutDoc,
} from '../../src/schemas/pilot-scope.ts';
import {
  MAX_CHECK,
  MAX_PLAN_LINE,
  MAX_TITLE,
  MAX_TOUCH_PATH,
  MOST_ALTERNATIVES,
  PLAN,
  PlanOutDoc,
  STOCKTAKE_PLAN,
  StocktakePlanOutDoc,
} from '../../src/schemas/plan.ts';
import { readDoc } from '../../src/schemas/read.ts';
import { RECIPE_CHOICE, recipeChoiceOutDocOf } from '../../src/schemas/recipe-choice.ts';
import {
  MAX_SANITIZED_REASON,
  MOST_SANITIZED_PARTS,
  SANITIZED,
  SanitizedOutDoc,
} from '../../src/schemas/sanitized.ts';
import { scoutingOutDocOf } from '../../src/schemas/scouting.ts';
import { z } from '../../src/schemas/zod.ts';

/** A limit of a field: its most, and what it counts. */
type Limit = readonly [field: string, most: number, unit: string];

/** A default brewer's out doc schema, the limits its prompt states, and those it leaves out, why. */
interface Expected {
  name: string;
  schema: z.ZodType;
  stated: readonly Limit[];
  unstated: Readonly<Record<string, string>>;
}

const planLines = [
  'mechanism',
  'why',
  'testFirstOff',
  'securityMark',
  'refinement',
  'cut',
  'whyNot',
  'whyThis',
];

// Every out doc may list dispositions, but only a brewer a Taster's findings come back to writes
// them: in the default recipes, the Cellarman alone (nip's routes go to `implement` and `gauge`, and
// the Gauger's carries the Cellarman's out doc, not a Taster's findings).
const noFindingsBack = 'no Taster findings come back to it in the default recipes';
const noDispositions = {
  dispositions: noFindingsBack,
  'dispositions.file': noFindingsBack,
  'dispositions.test': noFindingsBack,
  'dispositions.why': noFindingsBack,
};

// The test file a `fixed` disposition names for a survivor is a path the brewer copies from the
// repository, so it cannot shorten it.
const testFileCopied =
  "it names the repository's own test file and cannot shorten it; no prompt states its cap";

// A sub-order's facts are the Brewmaster's to write: it alone is given the Hop scout's answers,
// though every out doc that holds a sub-order may hold them.
const noAnswers = "it is not given the Hop scout's answers, so it writes no facts";
const noFacts = (order: string): Record<string, string> => ({
  [`${order}.facts`]: noAnswers,
  [`${order}.facts.fact`]: noAnswers,
  [`${order}.facts.sources`]: noAnswers,
});

// What a sub-order takes and hands on is asked of the Brewmaster alone, for the brewers of its parts.
const noSeam = 'only the Brewmaster is asked what an order takes and hands on';
const noSeams = (order: string): Record<string, string> => ({
  [`${order}.takes`]: noSeam,
  [`${order}.handsOn`]: noSeam,
});

// Every default brewer may end its out doc with a handover, and report capabilities missing, but one
// that reads no repository: it knows no file and line where a capability is absent.
const handoverAlone: readonly Limit[] = [
  ['handover', MOST_HANDOVER_LINES, 'lines'],
  ['handover', MAX_HANDOVER_LINE, 'characters'],
];
const handover: readonly Limit[] = [
  ...handoverAlone,
  ['missing', 3, 'entries'],
  ['capability', 300, 'characters'],
];

// The file a missing capability names is the repository's, which the brewer cannot shorten.
const everyUnstated: Readonly<Record<string, string>> = {
  'missing.file':
    'it names a file of the repository and cannot shorten it; no prompt states its cap',
};

const readsNoRepository = 'it reads no repository, so it is not asked for missing capabilities';
const noMissing = {
  ...noDispositions,
  missing: readsNoRepository,
  'missing.capability': readsNoRepository,
};

/** Every default brewer, by its file's name. */
const brewers: Record<string, Expected> = {
  // The Blender writes the contract's out doc, with no limit beyond the handover's.
  blender: {
    name: 'blend',
    schema: OutDocFrontmatter,
    stated: handover,
    unstated: noDispositions,
  },
  brett: {
    name: MUTANTS,
    schema: MutantsOutDoc,
    stated: [
      ...handover,
      ['mutants', MOST_MUTANTS, 'mutants'],
      ['file', MAX_MUTANT_FILE, 'characters'],
      ['original', MAX_MUTANT_LINE, 'characters'],
      ['replacement', MAX_MUTANT_LINE, 'characters'],
      ['description', MAX_MUTANT_DESCRIPTION, 'characters'],
      // The test files a mutant names.
      ['tests', 10, 'test files'],
      ['tests', MAX_MUTANT_FILE, 'characters'],
    ],
    unstated: noDispositions,
  },
  brewmaster: {
    name: PLAN,
    schema: PlanOutDoc,
    stated: [
      ...handover,
      ['title', MAX_TITLE, 'characters'],
      ...[...planLines, 'takes', 'handsOn'].map(
        (field): Limit => [field, MAX_PLAN_LINE, 'characters'],
      ),
      ['doneWhen', MAX_CHECK, 'characters'],
      ['touches', MOST_TOUCHES, 'paths'],
      ['path', MAX_TOUCH_PATH, 'characters'],
      ['considered', MOST_ALTERNATIVES, 'cuts'],
      ['facts', 10, 'facts'],
      ['fact', 300, 'characters'],
      ['sources', 5, 'addresses'],
      ['sources', 300, 'characters'],
    ],
    unstated: {
      ...noDispositions,
      subOrders:
        'the cap of 100 sits far above any plan a person reviews; the prompt keeps each sub-order to one mechanism',
    },
  },
  // The Hop scout's answers, one for each question it was given.
  'hop-scout': {
    name: 'scouting',
    // Lazy: the schema is made from the questions, when its limits are read.
    schema: z.lazy(() => scoutingOutDocOf(['Which option turns it off?'])),
    stated: [
      ...handoverAlone,
      ['answer', 1000, 'characters'],
      ['sources', 5, 'addresses'],
      ['sources', 300, 'characters'],
      ['open', 300, 'characters'],
      ['surprises', 3, 'entries'],
      ['surprises', 300, 'characters'],
    ],
    unstated: noMissing,
  },
  cellarman: {
    name: PULL_REQUEST,
    schema: PullRequestOutDoc,
    stated: [
      ...handover,
      ['howItWorks', MAX_HOW_IT_WORKS, 'characters'],
      ['seeIt', MAX_SEE_IT, 'characters'],
      ['beforeAfter', MOST_BEFORE_AFTER, 'rows'],
      ['case', MAX_BEFORE_AFTER, 'characters'],
      ['before', MAX_BEFORE_AFTER, 'characters'],
      ['after', MAX_BEFORE_AFTER, 'characters'],
      ['dispositions', MOST_DISPOSITIONS, 'entries'],
      ['why', MAX_DISPOSITION_WHY, 'characters'],
    ],
    unstated: {
      'dispositions.file':
        "it copies the Taster's file exactly and cannot shorten it; a finding's file has no cap of its own yet",
      'dispositions.test': testFileCopied,
    },
  },
  'finer-fine': {
    name: FINING,
    schema: FiningOutDoc,
    stated: [
      ...handover,
      ['changes', MOST_FINING_CHANGES, 'changes'],
      ['file', MAX_FINING_FILE, 'characters'],
      ['unchanged', MAX_UNCHANGED, 'characters'],
      ['testFindings', 50, 'findings'],
    ],
    unstated: noDispositions,
  },
  'finer-polish': {
    name: POLISHING,
    schema: PolishingOutDoc,
    stated: [
      ...handover,
      ['changes', MOST_POLISHING_LINES, 'changes'],
      ['file', MAX_POLISHING_LINE, 'characters'],
      ['removed', MOST_POLISHING_LINES, 'checks'],
      ['check', MAX_POLISHING_LINE, 'characters'],
      ['heldBy', MAX_POLISHING_LINE, 'characters'],
      ['howItWorks', MAX_HOW_IT_WORKS, 'characters'],
      ['seeIt', MAX_SEE_IT, 'characters'],
      ['beforeAfter', MOST_BEFORE_AFTER, 'rows'],
      ['case', MAX_BEFORE_AFTER, 'characters'],
      ['before', MAX_BEFORE_AFTER, 'characters'],
      ['after', MAX_BEFORE_AFTER, 'characters'],
      ['dispositions', MOST_DISPOSITIONS, 'entries'],
      ['why', MAX_DISPOSITION_WHY, 'characters'],
    ],
    // Dry-hop's findings route goes back to the polish, which disposes of them as Cellarman does.
    unstated: {
      'dispositions.file':
        "it copies the Taster's file exactly and cannot shorten it; a finding's file has no cap of its own yet",
      'dispositions.test': testFileCopied,
    },
  },
  gauger: {
    name: GAUGE,
    schema: GaugeOutDoc,
    stated: [
      ...handover,
      ['tests', MOST_TESTS, 'names'],
      ['regressionTests', MOST_TESTS, 'names'],
      ['tests', MAX_TEST_NAME, 'characters'],
      ['regressionTests', MAX_TEST_NAME, 'characters'],
    ],
    // The Gauger answers Brett's survivors, so it writes the `test` of a `fixed` disposition.
    unstated: { ...noDispositions, 'dispositions.test': testFileCopied },
  },
  // The Tallyman writes the contract's out doc, with no limit beyond the handover's.
  tallyman: {
    name: 'audit',
    schema: OutDocFrontmatter,
    stated: handover,
    unstated: noDispositions,
  },
  // The Scrivener writes the pull request's sections as the Cellarman does, and answers the findings
  // of the audit and the Taster that come back to it.
  scrivener: {
    name: PULL_REQUEST,
    schema: PullRequestOutDoc,
    stated: [
      ...handover,
      ['howItWorks', MAX_HOW_IT_WORKS, 'characters'],
      ['seeIt', MAX_SEE_IT, 'characters'],
      ['beforeAfter', MOST_BEFORE_AFTER, 'rows'],
      ['case', MAX_BEFORE_AFTER, 'characters'],
      ['before', MAX_BEFORE_AFTER, 'characters'],
      ['after', MAX_BEFORE_AFTER, 'characters'],
      ['dispositions', MOST_DISPOSITIONS, 'entries'],
      ['why', MAX_DISPOSITION_WHY, 'characters'],
    ],
    unstated: {
      'dispositions.file':
        "it copies the finding's file exactly and cannot shorten it; a finding's file has no cap of its own yet",
      'dispositions.test': testFileCopied,
    },
  },
  // The docs step's Scrivener writes no pull request sections: the contract's out doc, with no limit
  // beyond the handover's.
  'scrivener-docs': {
    name: 'docs',
    schema: OutDocFrontmatter,
    stated: handover,
    unstated: noDispositions,
  },
  // Its proposals' sources, text, because and scope; the engine builds the question, so no
  // `questions` field.
  cropper: {
    name: LEARNING_LIST,
    schema: learningListOutDocOf(['nip', 'mash']),
    stated: [
      ...handover,
      ['proposals', MOST_PROPOSALS, 'proposals'],
      ['text', MAX_PROPOSAL_LINE, 'characters'],
      ['because', MAX_PROPOSAL_LINE, 'characters'],
      ['scope', MAX_PROPOSAL_LINE, 'characters'],
      // Each glob of a rule's scope.
      ['globs', MAX_PROPOSAL_LINE, 'characters'],
      // The case an exception came from.
      ['case', MAX_PROPOSAL_LINE, 'characters'],
      ['sources', MOST_SOURCES, 'sources'],
      // The rules a curation names.
      ['rules', 20, 'rules'],
    ],
    unstated: noDispositions,
  },
  innkeeper: {
    name: RECIPE_CHOICE,
    schema: recipeChoiceOutDocOf(['nip', 'mash']),
    // How many outside questions it lists is its recipe step's to set; each one's length is not.
    stated: [...handover, ['outside', 300, 'characters']],
    unstated: noDispositions,
  },
  // The Lab tech's claims, each with the files that show it; a video's length is a number, which
  // the schema bounds by its value, not by a length.
  'lab-tech': {
    name: LAB_TECH,
    schema: LabTechOutDoc,
    stated: [
      ...handover,
      ['claims', MOST_CLAIMS, 'claims'],
      ['claim', MAX_CLAIM, 'characters'],
      ['note', MAX_CLAIM, 'characters'],
      ['before', MAX_PROOF_PATH, 'characters'],
      ['after', MAX_PROOF_PATH, 'characters'],
      ['file', MAX_PROOF_PATH, 'characters'],
    ],
    unstated: noDispositions,
  },
  'maltster-survey': {
    name: SURVEY,
    schema: SurveyOutDoc,
    stated: [
      ...handover,
      ['stale', MOST_SURVEY_PATHS, 'paths'],
      ['stale', MAX_SURVEY_PATH, 'characters'],
    ],
    unstated: noDispositions,
  },
  // The map is in the body: its schema is the contract's, with no limit beyond the handover's.
  'maltster-map': {
    name: 'map',
    schema: OutDocFrontmatter,
    stated: handover,
    unstated: noDispositions,
  },
  // The Microbiologist's reproduce step writes the Gauger's out doc; its validate step the verdict
  // of a check of a bug report, whose evidence is the only limit beyond the handover's.
  'microbiologist-reproduce': {
    name: GAUGE,
    schema: GaugeOutDoc,
    stated: [
      ...handover,
      ['tests', MOST_TESTS, 'names'],
      ['regressionTests', MOST_TESTS, 'names'],
      ['tests', MAX_TEST_NAME, 'characters'],
      ['regressionTests', MAX_TEST_NAME, 'characters'],
    ],
    unstated: noDispositions,
  },
  'microbiologist-validate': {
    name: INFECTION_VERDICT,
    schema: infectionVerdictOutDoc(),
    stated: [...handover, ['evidence', 10, 'lines'], ['evidence', 300, 'characters']],
    unstated: noDispositions,
  },
  // The Nipper writes the pull request's sections as the Cellarman does, lists the findings of its one
  // review it did not fix, and answers the findings of a review of the pull request that come back.
  nipper: {
    name: NIP,
    schema: NipOutDoc,
    stated: [
      ...handover,
      ['howItWorks', MAX_HOW_IT_WORKS, 'characters'],
      ['seeIt', MAX_SEE_IT, 'characters'],
      ['beforeAfter', MOST_BEFORE_AFTER, 'rows'],
      ['case', MAX_BEFORE_AFTER, 'characters'],
      ['before', MAX_BEFORE_AFTER, 'characters'],
      ['after', MAX_BEFORE_AFTER, 'characters'],
      ['unfixed', MOST_UNFIXED, 'entries'],
      ['file', MAX_UNFIXED_LINE, 'characters'],
      ['finding', MAX_UNFIXED_LINE, 'characters'],
      ['why', MAX_UNFIXED_LINE, 'characters'],
      ['dispositions', MOST_DISPOSITIONS, 'entries'],
      ['why', MAX_DISPOSITION_WHY, 'characters'],
    ],
    unstated: {
      'dispositions.file':
        "it copies the review's file exactly and cannot shorten it; a finding's file has no cap of its own yet",
      'dispositions.test': testFileCopied,
    },
  },
  // The Pilot's two brewers: the scope's points with their token hints, and one finding for each point.
  'pilot-formulate': {
    name: PILOT_SCOPE,
    schema: PilotScopeOutDoc,
    stated: [
      ...handover,
      ['points', MOST_POINTS, 'points'],
      ['text', MAX_POINT, 'characters'],
      ['tokenHint', MAX_TOKEN_HINT, 'characters'],
    ],
    unstated: noDispositions,
  },
  'pilot-trial': {
    name: PILOT_FINDINGS,
    schema: PilotFindingsOutDoc,
    stated: [
      ...handover,
      ['findings', MOST_POINTS, 'findings'],
      ['text', MAX_FINDING, 'characters'],
    ],
    unstated: noDispositions,
  },
  // The panel's answer: each point of the scope in one outcome, a scaled-up one with its order.
  panelist: {
    name: 'pilotPanel',
    schema: PilotPanelOutDoc,
    stated: [
      ...handover,
      ['scaleUp', MOST_POINTS, 'entries'],
      ['moreTrials', MOST_POINTS, 'points'],
      ['rebrew', MOST_POINTS, 'entries'],
      ['better', 500, 'characters'],
      ['title', MAX_TITLE, 'characters'],
      ...['mechanism', 'why', 'testFirstOff', 'securityMark', 'refinement'].map(
        (field): Limit => [field, MAX_PLAN_LINE, 'characters'],
      ),
      ['doneWhen', MAX_CHECK, 'characters'],
      ['touches', MOST_TOUCHES, 'paths'],
      ['path', MAX_TOUCH_PATH, 'characters'],
    ],
    unstated: { ...noDispositions, ...noFacts('scaleUp.order'), ...noSeams('scaleUp.order') },
  },
  // One answer per part of a claimed issue; the cleaned text of a part has no cap of its own.
  sanitizer: {
    name: SANITIZED,
    schema: SanitizedOutDoc,
    stated: [
      ...handoverAlone,
      ['parts', MOST_SANITIZED_PARTS, 'entries'],
      ['reason', MAX_SANITIZED_REASON, 'characters'],
    ],
    unstated: noMissing,
  },
  // The Stocktaker's findings and the sceptic's refutation of them set no limit beyond the handover's.
  stocktaker: {
    name: 'stocktaking',
    schema: StocktakingOutDoc,
    stated: handover,
    unstated: noDispositions,
  },
  'stocktaker-hunter': {
    name: 'stocktaking',
    schema: StocktakingOutDoc,
    stated: handover,
    unstated: noDispositions,
  },
  'stocktaker-refute': {
    name: 'refutation',
    schema: RefutationOutDoc,
    stated: handover,
    unstated: noDispositions,
  },
  // The Watchman's yes/no fields are the hunters of its recipe: one stands for them here.
  watchman: {
    name: 'threat-model',
    schema: declaredOutDoc({ web: { type: 'boolean' } }),
    stated: handover,
    unstated: noDispositions,
  },
  // The walk-through writes the Brewmaster's plan with a decision for each open finding. The schema
  // read here sets no cap on the decisions: the number of open findings it was given bounds them
  // (see docs/design/recipes/defaults.md), and a decision's reason is a plan line like the rest.
  'stocktaker-walkthrough': {
    name: STOCKTAKE_PLAN,
    schema: StocktakePlanOutDoc,
    stated: [
      ...handover,
      ['title', MAX_TITLE, 'characters'],
      ...planLines.map((field): Limit => [field, MAX_PLAN_LINE, 'characters']),
      ['doneWhen', MAX_CHECK, 'characters'],
      ['touches', MOST_TOUCHES, 'paths'],
      ['path', MAX_TOUCH_PATH, 'characters'],
      ['considered', MOST_ALTERNATIVES, 'cuts'],
    ],
    unstated: {
      ...noDispositions,
      ...noFacts('subOrders'),
      ...noSeams('subOrders'),
      subOrders:
        'the cap of 100 sits far above any plan a person reviews; the prompt keeps each sub-order to one mechanism',
    },
  },
  taster: {
    name: TASTING,
    schema: TastingOutDoc,
    stated: [
      ...handover,
      ['riskLeft', MOST_RISKS_LEFT, 'lines'],
      ['riskLeft', MAX_RISK_LEFT, 'characters'],
    ],
    unstated: noDispositions,
  },
};

const folder = join(FOEDRUM_DEFAULTS, 'brewers');

const promptOf = (name: string) => {
  const path = join(folder, `${name}.md`);
  assert.ok(existsSync(path), `${name}.md is not in defaults/brewers/`);
  const doc = readDoc(readFileSync(path, 'utf8'), BrewerFrontmatter);
  assert.ok(doc.valid, `${name}.md does not read`);
  return { schema: doc.frontmatter.output.schema, body: doc.body };
};

/** The text a prompt states for `limit`: "at most <most> <unit>". */
const atMost = ([, most, unit]: Limit) => `at most ${most.toLocaleString('en-US')} ${unit}`;

/** Whether a sentence of `body` names the limit's field and states the limit. */
const states = (body: string, limit: Limit) => {
  const [field] = limit;
  return body
    .split(/(?<=\.)\s+|\n/)
    .some(
      (sentence) =>
        (sentence.includes(`\`${field}\``) || sentence.includes(`"${field}"`)) &&
        sentence.includes(atMost(limit)),
    );
};

/** A limit a schema sets: where (its fields' names, by dots), its most, and whether of characters. */
interface SchemaLimit {
  path: string;
  most: number;
  characters: boolean;
}

/** Every `maxLength` and `maxItems` in `schema`'s JSON Schema, by the path of fields to it. */
const limitsOf = (schema: z.ZodType): SchemaLimit[] => {
  const found = new Map<string, SchemaLimit>();
  const walk = (node: unknown, path: readonly string[]) => {
    if (node === null || typeof node !== 'object') return;
    for (const [key, value] of Object.entries(node)) {
      if ((key === 'maxLength' || key === 'maxItems') && typeof value === 'number') {
        const limit = { path: path.join('.'), most: value, characters: key === 'maxLength' };
        found.set(`${limit.path} ${key}`, limit);
      } else if (key === 'properties' && value !== null && typeof value === 'object') {
        for (const [field, child] of Object.entries(value)) walk(child, [...path, field]);
      } else {
        walk(value, path);
      }
    }
  };
  walk(z.toJSONSchema(schema, { io: 'input' }), []);
  return [...found.values()];
};

describe("the Brewmaster and the checks of a sub-order's done-when (#2031)", () => {
  /** The sentences of "Break it into sub-orders", where a sub-order's `doneWhen` is asked for. */
  const sentences = (): string[] => {
    const section =
      promptOf('brewmaster')
        .body.split(/^## /m)
        .find((part) => part.startsWith('Break it into sub-orders\n')) ??
      assert.fail('no "## Break it into sub-orders"');
    return section.split(/\n+|(?<=[.!?])\s+(?=[A-Z`*])/);
  };
  const sentenceWith = (...patterns: RegExp[]): string =>
    sentences().find((sentence) => patterns.every((pattern) => pattern.test(sentence))) ??
    assert.fail(`no sentence matches ${patterns.join(' and ')}`);

  it('says `doneWhen` is a list of checks', () => {
    sentenceWith(/`doneWhen`/, /\bis a list of checks\b/i);
  });

  it('says to write each check as its own entry', () => {
    sentenceWith(/\beach check\b/i, /\bits own entry\b/i);
  });

  it('says to split only for work past the most, never for a long check', () => {
    sentenceWith(
      /\bsplit\b/i,
      /\bonly for work past the most\b/i,
      /\bnever because a check is long\b/i,
    );
  });

  it('says many checks are no reason to split, since a doneWhen has no most unless the recipe sets one', () => {
    sentenceWith(
      /\bmany checks are no reason to split\b/i,
      /\bno most unless the recipe sets one\b/i,
    );
  });
});

describe("the default brewers' prompts state their out doc limits (#655)", () => {
  it('lists every default brewer', () => {
    const names = readdirSync(folder)
      .filter((file) => file.endsWith('.md'))
      .map((file) => file.slice(0, -'.md'.length))
      .sort();
    // Neither of the Barkeeper's sessions writes an out doc, so their prompts state no limit.
    assert.deepEqual(names, [...Object.keys(brewers), 'barkeeper', 'barkeeper-discussion'].sort());
  });

  it('takes a limit only from a sentence that names its field', () => {
    const swapped = 'A `title` is at most 300 characters. Each `why` is at most 120 characters.';
    assert.equal(states(swapped, ['title', 120, 'characters']), false);
    assert.equal(states(swapped, ['why', 120, 'characters']), true);
    const lines = '- `file` is a path;\n- `why` is at most 120 characters';
    assert.equal(states(lines, ['file', 120, 'characters']), false);
  });

  for (const name of ['hop-scout', 'sanitizer']) {
    it(`asks ${name}, which reads no repository, for a handover but for no file and line`, () => {
      const { body } = promptOf(name);
      assert.match(body, /^## Your handover$/m);
      assert.doesNotMatch(body, /"missing"|`missing`|"line":/);
    });
  }

  // Every limit the schema sets has a row the prompt states, or is named as left out with why.
  for (const [name, { name: schemaName, schema, stated, unstated }] of Object.entries(brewers)) {
    it(`${name}.md writes the ${schemaName} out doc and states each limit its schema sets next to the field`, () => {
      const prompt = promptOf(name);
      assert.equal(prompt.schema, schemaName);
      const limits = limitsOf(schema);
      const missing = stated
        .filter((limit) => !states(prompt.body, limit))
        .map((limit) => `${limit[0]}: ${atMost(limit)}`);
      const unaccounted = limits
        .filter(({ path, most, characters }) => {
          const field = path.split('.').at(-1);
          return (
            !(path in { ...unstated, ...everyUnstated }) &&
            !stated.some(
              ([f, m, unit]) => f === field && m === most && (unit === 'characters') === characters,
            )
          );
        })
        .map(({ path, most }) => `${path}: ${most}`);
      const stale = Object.keys({ ...unstated, ...everyUnstated }).filter(
        (path) => !limits.some((limit) => limit.path === path),
      );
      assert.deepEqual(
        { missing, unaccounted, stale },
        { missing: [], unaccounted: [], stale: [] },
      );
    });
  }
});
