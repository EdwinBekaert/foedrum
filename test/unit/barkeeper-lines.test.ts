// The Barkeeper's decisions and what stands, where the other tests of them do not reach: a stop with
// no step, a claimed issue not yet routed, a review a round took on while it brewed, and the labels
// read where gh is not on the PATH or foedrum.jsonc names no Brewery.
// Through runCli and cliFromCheckout with gh and git answered by fakes: no process starts.

import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { cliFromCheckout } from '../../src/cli/cli-main.ts';
import { runCli } from '../../src/cli/run.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import type { ExecProcess } from '../../src/platform/processes.ts';
import { removeTree } from '../../src/platform/remove.ts';
import { BreweryConfig } from '../../src/schemas/brewery-config.ts';
import type { OrderRef } from '../../src/schemas/events.ts';
import { append, BARKEEPER, eventsOf, grantsOf, REASON } from '../helpers/barkeeper.ts';
import {
  accepts,
  at,
  fail,
  nextAttempt,
  personReview,
  ran,
  recipes,
  refuses,
  reviewsRead,
  stick,
  storeOf,
} from '../helpers/barkeeper-stands.ts';
import { repositoryConfig } from '../helpers/brewery-config.ts';
import { cannedGhLogin, noDenylist } from '../helpers/canned-gh.ts';
import { storeCliContext } from '../helpers/cli-context.ts';
import { barkeeperDecidedEvent, eventBuilders } from '../helpers/events.ts';
import { firstHead, fixPullRequest } from '../helpers/open-pull-request.ts';
import { config } from '../helpers/serve-brewery.ts';
import { makeTempDir } from '../helpers/temp-dir.ts';

const ordered = (order: OrderRef, batchId = 'b1') =>
  eventBuilders['batch.ordered']({ batchId, order, routeBy: at });

describe('a decision at a stop with no step', () => {
  it('is listed by the kind of its stop alone', async () => {
    const store = openSqliteEventStore(':memory:');
    append(store, [barkeeperDecidedEvent({ command: 'cancel', asked: { stop: 'routing' } })]);
    const result = await runCli(['decisions'], storeCliContext(store, recipes));
    assert.match(result.stdout, /: stopped at routing; did cancel; why: /);
  });
});

describe('a claimed issue not yet routed', () => {
  it('has its labels read in its own repository', async () => {
    const order = { issue: 100, repo: 'acme/api' };
    const store = storeOf([ordered(order, 'api-100-1')]);
    const asked: OrderRef[] = [];
    const api = { repositories: { 'acme/api': repositoryConfig({ alias: 'api' }) } };
    await accepts(store, ['cancel', 'api#100'], {
      config: () => BreweryConfig.parse(JSON.parse(config(api))),
      orderLabels: async (order) => {
        asked.push(order);
        return [];
      },
    });
    assert.deepEqual(asked, [{ issue: 100, repo: 'acme/api' }]);
  });
});

describe('a review a round took on while it brewed', () => {
  it('holds the step of that round', async () => {
    const store = storeOf();
    reviewsRead(store);
    const attempt = { batchId: 'b1', stepId: 'brew', attempt: nextAttempt(store, 'brew') };
    append(store, [
      eventBuilders['step.scheduled']({
        ...attempt,
        deadlineAt: at,
        route: {
          from: 'open',
          why: 'pull_request',
          pullRequest: fixPullRequest,
          head: firstHead,
          cause: 'review',
          reviews: [1],
        },
      }),
      eventBuilders['step.started']({ ...attempt, at }),
    ]);
    // The second review arrives while the round brews, and the round's retry takes it on.
    reviewsRead(store, [personReview, { ...personReview, id: 2 }]);
    const retry = { batchId: 'b1', stepId: 'brew', attempt: nextAttempt(store, 'brew') };
    append(store, [eventBuilders['step.scheduled']({ ...retry, deadlineAt: at, retry: true })]);
    fail(store, 'brew');
    await refuses(store, ['skip', '100'], /review/i);
  });
});

describe('a batch nothing was decided on', () => {
  it('leaves its plan review to the Barkeeper', async () => {
    const store = storeOf();
    ran(store, 'plan');
    stick(store, { kind: 'plan_review', stepId: 'plan', attempt: 2 });
    await accepts(store, ['approve', '100']);
  });
});

describe('the labels of a batch not yet routed, through cliFromCheckout', () => {
  /** What gh was asked to read of the issue for a cancel, and how foedrum ended. */
  const cancel = async (
    brewery: Record<string, unknown>,
    resolve: (name: string) => string | undefined,
  ) => {
    const folder = makeTempDir('barkeeper-lines');
    try {
      for (const name of ['.foedrum', 'brewers', 'recipes']) mkdirSync(join(folder.path, name));
      writeFileSync(join(folder.path, 'foedrum.jsonc'), config(brewery));
      const path = join(folder.path, '.foedrum', 'index.db');
      const writer = openSqliteEventStore(path);
      append(writer, [...grantsOf(['cancel']), ordered({ issue: 12 })]);
      const count = eventsOf(writer).length;
      writer.close();
      const asked: string[] = [];
      const unreachable = 'gh: could not connect';
      const gh: ExecProcess = async (file, args) => {
        asked.push(`${file} ${args.join(' ')}`);
        return { exitCode: 1, stdout: '', stderr: unreachable, output: unreachable };
      };
      const loggedIn = cannedGhLogin(gh);
      const exec: ExecProcess = async (file, args, options) =>
        args[0] === 'auth' || args[0] === '--version'
          ? loggedIn(file, args, options)
          : gh(file, args, options);
      const result = await cliFromCheckout(['cancel', '12', '--reason', REASON], folder.path, {
        exec,
        resolve,
        denylist: noDenylist,
        user: () => 'ada',
        env: { FOEDRUM_SURFACE: BARKEEPER },
      });
      const reader = openSqliteEventStore(path, { readOnly: true });
      const appended = eventsOf(reader).length - count;
      reader.close();
      return { result, asked, appended };
    } finally {
      removeTree(folder.path);
    }
  };

  it('asks gh by its name where the PATH lookup finds none, and takes the label as there', async () => {
    const { result, asked, appended } = await cancel({}, () => undefined);
    assert.equal(result.exitCode, 1, result.stdout);
    assert.match(result.stderr, /label/i);
    assert.ok(
      asked.some((call) => /^gh .*issues\/12\b/.test(call)),
      asked.join('; '),
    );
    assert.equal(appended, 0);
  });

  it('takes the label as there where foedrum.jsonc names no Brewery', async () => {
    const { result, appended } = await cancel({ brewery: undefined }, () => '/made-up/bin/gh');
    assert.equal(result.exitCode, 1, result.stdout);
    assert.match(result.stderr, /label/i);
    assert.equal(appended, 0);
  });
});
