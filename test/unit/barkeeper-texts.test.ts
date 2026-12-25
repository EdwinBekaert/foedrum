// Who a text for GitHub names for a decision the Barkeeper typed: the status comment, the pull
// request and the body of a learning pull request. The decisions are made through runCli on an
// in-memory event store, and the texts rendered from what it holds: no process starts.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { learningPlan } from '../../src/cli/driver-wiring.ts';
import { runCli } from '../../src/cli/run.ts';
import type { EventStore } from '../../src/engine/event-store.ts';
import { fold, pauseOf } from '../../src/engine/fold.ts';
import { renderPlan } from '../../src/engine/plan-comment.ts';
import { pullRequestText, stepReports } from '../../src/engine/pull-request.ts';
import { renderStatus } from '../../src/engine/status-comment.ts';
import type { Event } from '../../src/schemas/events.ts';
import { planOf } from '../../src/schemas/plan.ts';
import { eventsOf, grantsOf, KINDS } from '../helpers/barkeeper.ts';
import { accepts, asks, fail, recipes, rewindTo, storeOf } from '../helpers/barkeeper-stands.ts';
import {
  acceptedByBarkeeper,
  barkeeperAdds,
  batchIn,
  failedStop,
  findingsStop,
  learningStop,
  planStop,
  questionsStop,
  stopRecipes,
  storeAt,
  verdictStop,
} from '../helpers/barkeeper-stops.ts';
import { storeCliContext } from '../helpers/cli-context.ts';
import { eventBuilders } from '../helpers/events.ts';
import { planTouching } from '../helpers/sub-order-plan.ts';

/** The words that say the Barkeeper typed what the engineer decided. */
const TYPED = /typed by (the )?Barkeeper|(the )?Barkeeper typed/i;
/** How these texts call the skip of the engineer. */
const A_PERSONS_SKIP = /\ba person['’]s skip\b/;

/** The status comment of batch `b1`, written with the gh login `octocat`. */
const comment = (store: EventStore, steps: readonly string[]): string =>
  renderStatus(batchIn(store), steps, { login: 'octocat' });

/** The body of the pull request of batch `b1`, written with the gh login `octocat`. */
const body = (store: EventStore): string =>
  pullRequestText({
    title: 'Wait for a bottle',
    closes: { repo: 'acme/brewery', issue: 100 },
    login: 'octocat',
    reports: stepReports(batchIn(store)),
  }).body;

/** The first line of `text` that starts as `start` does. */
const line = (text: string, start: RegExp): string =>
  text.split('\n').find((each) => start.test(each)) ?? assert.fail(`no line ${start} in:\n${text}`);

/** A store after `argv` of the Barkeeper at the stop of `events`, with every kind handed over. */
const after = async (events: readonly Event[], argv: readonly string[]): Promise<EventStore> => {
  const store = storeAt(events, grantsOf(KINDS));
  await barkeeperAdds(store, argv);
  return store;
};

/** The same with no right, through `foedrum once`. */
const afterOnce = async (
  events: readonly Event[],
  argv: readonly string[],
): Promise<EventStore> => {
  const store = storeAt(events);
  await barkeeperAdds(store, ['once', ...argv]);
  return store;
};

/** Batch b1 of recipe all, whose step brew asks a question. */
const asking = (): EventStore => {
  const store = storeOf();
  asks(store, 'brew');
  return store;
};
const allSteps = (): readonly string[] => recipes.find('all')?.steps ?? [];

const SKIP = ['skip', '100'];
const RECIPE = ['recipe', '100', 'nip', 'a smaller recipe'];
const IGNORE = ['answer', '100', 'ignore', 'all'];

describe('the status comment on a decision of the Barkeeper', () => {
  it('names the Barkeeper for its recipe, not the user', async () => {
    const said = line(comment(await after(failedStop(), RECIPE), ['taste']), /^Recipe /);
    assert.match(said, /chosen by (the )?Barkeeper/);
    assert.doesNotMatch(said, /\b(ada|octocat)\b/);
    assert.doesNotMatch(said, TYPED);
  });

  it('names the Barkeeper for its skip', async () => {
    const text = comment(await after(failedStop(), SKIP), ['plan', 'brew']);
    assert.match(line(text, /^- `plan` did not/), /Barkeeper/);
    assert.doesNotMatch(text, /a person['’]s skip/);
    assert.doesNotMatch(text, TYPED);
  });

  it('names the Barkeeper for its answer, not the login', async () => {
    const store = asking();
    await accepts(store, ['answer', '100', 'redis']);
    const text = comment(store, allSteps());
    assert.match(text, /answered by (the )?Barkeeper/);
    assert.match(line(text, /^- Decision 1, /), /answer by (the )?Barkeeper/);
    assert.doesNotMatch(text, /\b(octocat|by ada)\b/);
    assert.doesNotMatch(text, TYPED);
  });

  it('names the Barkeeper for its rewind in the decisions', async () => {
    const store = storeOf();
    fail(store, 'brew');
    await accepts(store, rewindTo('plan'));
    const said = line(comment(store, allSteps()), /^- rewound to `plan`/);
    assert.match(said, /by (the )?Barkeeper/);
    assert.doesNotMatch(said, /\bada\b/);
    assert.doesNotMatch(said, TYPED);
  });

  it('names the Barkeeper for a proposal it accepted, not the login', () => {
    const text = comment(storeAt(acceptedByBarkeeper()), ['crop', 'act']);
    const said = line(text, /→ 1 \(by /);
    assert.match(said, /→ 1 \(by (the )?Barkeeper/);
    assert.doesNotMatch(said, /\b(ada|octocat)\b/);
    assert.doesNotMatch(said, TYPED);
  });

  it('shows a mention and a closing keyword in its answer and note as plain text', async () => {
    const store = asking();
    await accepts(store, ['answer', '100', '@ann closes #3', '--note', '@bob fixes #4']);
    const text = comment(store, allSteps());
    assert.match(line(text, /^- Decision 1, /), /Barkeeper.*ann closes/);
    assert.match(line(text, /^- Decision 2, /), /Barkeeper.*bob fixes/);
    assert.doesNotMatch(text, /@(ann|bob)\b/);
    // Only the typed words: the headline numbers the attempt as `brew #3`.
    assert.doesNotMatch(text, /\b(closes|fixes) #[34]\b/);
  });

  it('shows a mention and a closing keyword in its reason for a recipe as plain text', async () => {
    const argv = ['recipe', '100', 'nip', '@cy resolves #5'];
    const text = comment(await after(failedStop(), argv), ['taste']);
    assert.match(line(text, /^Recipe /), /chosen by (the )?Barkeeper.*cy resolves/);
    assert.doesNotMatch(text, /@cy\b/);
    assert.doesNotMatch(text, /(?<!\\)#5\b/);
  });
});

describe('the status comment on a cancel, a pause and a plan approval of the Barkeeper', () => {
  it('names the Barkeeper for its cancel, not the login', async () => {
    const text = comment(await after(failedStop(), ['cancel', '100']), ['plan', 'brew']);
    assert.match(line(text, /^🚫 /), /cancelled by the Barkeeper$/);
    assert.doesNotMatch(text, /\b(ada|octocat)\b/);
  });

  it('names the Barkeeper for its pause, not the login', async () => {
    const store = await after(failedStop(), ['pause', '100']);
    const batch = batchIn(store);
    const pause = pauseOf(fold(eventsOf(store)), batch);
    assert.ok(pause, 'the batch is not paused');
    const text = renderStatus(batch, ['plan', 'brew'], { login: 'octocat', paused: pause });
    assert.match(line(text, /\*\*Paused\*\*/), /\*\*Paused\*\* by the Barkeeper\./);
  });

  it('names the Barkeeper for the plan it approved, not the login', async () => {
    const text = comment(await after(planStop(), ['approve', '100']), ['plan', 'brew']);
    assert.match(text, /plan approved by the Barkeeper$/m);
  });

  it('names the Barkeeper for the report it closed by its verdict, not the login', () => {
    // Seeded as events: only a claimed order's report can be closed by a command.
    const closed: Event[] = [
      ...verdictStop(),
      eventBuilders['batch.resumed']({
        batchId: 'b1',
        by: 'ada',
        via: 'barkeeper',
        action: 'answer',
        closed: { verdict: 'not_a_bug', evidence: ['Not a bug'] },
      }),
      eventBuilders['batch.on_tap']({ batchId: 'b1', pullRequests: [] }),
    ];
    const text = comment(storeAt(closed), ['check', 'fix']);
    const said = line(text, /closed the report/);
    assert.match(said, /answered by the Barkeeper$/);
    assert.doesNotMatch(said, /\b(ada|octocat)\b/);
  });
});

describe('foedrum status on a report the Barkeeper closed', () => {
  it('names the Barkeeper for the verdict it closed it by: regression test', async () => {
    // Seeded as events: only a claimed order's report can be closed by a command.
    const store = storeAt([
      ...verdictStop(),
      eventBuilders['batch.resumed']({
        batchId: 'b1',
        by: 'ada',
        via: 'barkeeper',
        action: 'answer',
        closed: { verdict: 'not_a_bug', evidence: ['Not a bug'] },
      }),
      eventBuilders['batch.on_tap']({ batchId: 'b1', pullRequests: [] }),
    ]);
    const { stdout } = await runCli(['status', '--all'], storeCliContext(store, stopRecipes));
    assert.match(stdout, /closed the report with the verdict not_a_bug by barkeeper$/m);
  });
});

describe('the plan comment on a plan the Barkeeper approved', () => {
  it('says that the Barkeeper approved it, not the login', async () => {
    const written = planTouching(['src/a.ts']);
    const plan = planOf(written);
    assert.ok(plan, 'the fixture is no plan');
    const { approval } = batchIn(await after(planStop(written), ['approve', '100']));
    const text = renderPlan('b1', 'plan', plan, { approval, login: 'octocat' });
    assert.match(text, /^Approved by the Barkeeper at /m);
  });
});

describe('the status comment on a decision through foedrum once', () => {
  it('names the engineer for a recipe and adds that the Barkeeper typed it', async () => {
    const said = line(comment(await afterOnce(failedStop(), RECIPE), ['taste']), /^Recipe /);
    assert.match(said, /chosen by ada\b/);
    assert.match(said, TYPED);
  });

  it('adds to a skip that the Barkeeper typed it', async () => {
    const text = comment(await afterOnce(failedStop(), SKIP), ['plan', 'brew']);
    const said = line(text, /^- `plan` did not/);
    assert.match(said, A_PERSONS_SKIP);
    assert.match(said, TYPED);
  });

  it('names the engineer for an answer and adds that the Barkeeper typed it', async () => {
    const text = comment(await afterOnce(questionsStop(), ['answer', '100', 'sqlite']), ['plan']);
    const said = line(text, /^- Decision 1, /);
    assert.match(said, /answer by ada\b/);
    assert.match(said, TYPED);
  });

  it('names the login for an accepted proposal and adds that the Barkeeper typed it', async () => {
    const store = await afterOnce(learningStop(), ['answer', '100', '1']);
    const said = line(comment(store, ['crop', 'act']), /→ 1 \(by /);
    assert.match(said, /by octocat\b/);
    assert.match(said, TYPED);
  });
});

describe('the pull request on a decision of the Barkeeper', () => {
  it('names the Barkeeper in the body for its skip', async () => {
    const text = body(await after(failedStop(), SKIP));
    assert.match(line(text, /^- `plan` did not/), /Barkeeper/);
    assert.doesNotMatch(text, /a person['’]s skip/);
    assert.doesNotMatch(text, TYPED);
  });

  it('names the Barkeeper in the body for the findings its skip left open', async () => {
    const text = body(await after(findingsStop(), SKIP));
    assert.match(line(text, /^- `taste` is /), /left open by the Barkeeper['’]s skip/);
    assert.match(
      line(text, /^taste: .*the poll has no deadline$/),
      /^taste: left open by the Barkeeper['’]s skip: /,
    );
  });

  it('names the Barkeeper in the body for a finding it ignored, not the login', async () => {
    const text = body(await after(findingsStop(), IGNORE));
    assert.match(text, /^taste: ignored by (the )?Barkeeper: [^\n]*the poll has no deadline$/m);
    assert.doesNotMatch(text, /ignored by (octocat|ada)/);
    assert.doesNotMatch(text, TYPED);
  });

  it('adds in the body that the Barkeeper typed a skip through once', async () => {
    const text = body(await afterOnce(failedStop(), SKIP));
    const said = line(text, /^- `plan` did not/);
    assert.match(said, A_PERSONS_SKIP);
    assert.match(said, TYPED);
  });

  it('names the login in the body for a finding ignored through once, and who typed it', async () => {
    const text = body(await afterOnce(findingsStop(), IGNORE));
    const said = line(text, /^taste: ignored by .*the poll has no deadline$/);
    assert.match(said, /ignored by octocat\b/);
    assert.match(said, TYPED);
  });
});

/** The body of the learning pull request of what the answered list of `b1` accepted. */
const learningBody = (store: EventStore): string => {
  const setup = { brewery: 'acme/brewery', repositories: [] };
  const brewery = { repo: 'acme/brewery' };
  const destinations = { brewery, repositories: [], files: new Map([[brewery, () => ({})]]) };
  const plan = learningPlan(
    setup as unknown as Parameters<typeof learningPlan>[0],
    destinations as unknown as Parameters<typeof learningPlan>[1],
    () => new Date('2026-10-15T12:00:00.000Z'),
  );
  const { changes } = plan(fold(eventsOf(store)), { batchId: 'b1', stepId: 'crop', attempt: 1 });
  assert.equal(changes.length, 1, 'the accepted proposal changes one repository');
  return changes[0]?.body ?? '';
};

describe('the learning pull request on proposals a decision accepted', () => {
  it('names the Barkeeper where its answer accepted them', () => {
    const text = learningBody(storeAt(acceptedByBarkeeper()));
    assert.match(text, /Barkeeper accepted these proposals/);
    assert.doesNotMatch(text, /a person accepted/i);
    assert.doesNotMatch(text, TYPED);
  });

  it('adds that the Barkeeper typed it where foedrum once accepted them', async () => {
    const text = learningBody(await afterOnce(learningStop(), ['answer', '100', '1']));
    assert.match(text, /rule-a/);
    assert.match(text, TYPED);
    assert.doesNotMatch(text, /Barkeeper accepted/);
  });
});
