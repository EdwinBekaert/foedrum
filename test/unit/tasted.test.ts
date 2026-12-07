// models.jsonc's tasted list: the latest Flight of each brewer, recipe, level and effort, in each
// agent's block, which a Brewery's list merges over Foedrum's by that combination (ADR 0416, ADR
// 1597). Pure: the schema and serveSetup over the files' text.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { serveSetup } from '../../src/cli/serve-config.ts';
import { ModelsConfig } from '../../src/schemas/models.ts';
import { agentsFile } from '../helpers/models.ts';
import { config, serveInputs } from '../helpers/serve-brewery.ts';

/** The tasted list of the agent `name` in what `ModelsConfig` parsed. */
const tastedOf = (data: unknown, name = 'claude_sub'): unknown =>
  (data as Record<string, { tasted: unknown }> | undefined)?.[name]?.tasted;

/** The issue's example entry, in Foedrum's effort words. */
const ENTRY = {
  brewer: 'cellarman',
  recipe: 'nip',
  level: 'strong',
  effort: 'larger',
  model: 'claude-opus-5-5',
  passed: 9,
  runs: 10,
  baseline: { passed: 8, runs: 10, model: 'claude-opus-5' },
  tokensPerOrder: 412000,
  tokensPerOrderSplit: { output: 12000, cacheRead: 380000, cacheWrite: 19000, input: 1000 },
  date: '2026-11-20',
  report: 'https://github.com/acme/brewery/pull/12',
};

/** A models.jsonc whose claude_sub agent holds `tasted`. */
const withTasted = (tasted: readonly unknown[]) => ({
  claude_sub: { kind: 'claude', models: { strong: 'opus' }, tasted },
});

/** Where `value` fails, as a dotted path, or undefined when it passes. */
const failsAt = (value: unknown): string | undefined => {
  const result = ModelsConfig.safeParse(value);
  return result.success ? undefined : (result.error.issues[0]?.path ?? []).join('.');
};

describe('the tasted list in models.jsonc (ADR 0416)', () => {
  it('holds the latest Flight of a brewer, recipe, level and effort in the agent, its report link optional', () => {
    const { report: _, ...unlinked } = ENTRY;
    const parsed = ModelsConfig.safeParse(
      withTasted([ENTRY, { ...unlinked, recipe: 'deep-brew' }]),
    );
    assert.equal(parsed.success, true, parsed.success ? '' : parsed.error.message);
    assert.deepEqual(tastedOf(parsed.data), [ENTRY, { ...unlinked, recipe: 'deep-brew' }]);
  });

  it('is empty when a models.jsonc names no tasting', () => {
    const parsed = ModelsConfig.safeParse({
      claude_sub: { kind: 'claude', models: { strong: 'opus' } },
    });
    assert.deepEqual(tastedOf(parsed.data), []);
  });

  it('refuses two entries of one brewer, recipe, level and effort, naming the combination', () => {
    const result = ModelsConfig.safeParse(
      withTasted([ENTRY, { ...ENTRY, model: 'claude-opus-5' }]),
    );
    assert.equal(result.success, false);
    assert.match(
      result.error?.issues[0]?.message ?? '',
      /cellarman in nip on strong at larger is tasted twice/,
    );
  });

  it('keeps two entries that differ only in their brewer, recipe, level or effort', () => {
    const others = [
      { ...ENTRY, brewer: 'gauger' },
      { ...ENTRY, recipe: 'deep-brew' },
      { ...ENTRY, level: 'extreme' },
      { ...ENTRY, effort: 'full' },
    ];
    for (const other of others) {
      assert.equal(failsAt(withTasted([ENTRY, other])), undefined, JSON.stringify(other));
    }
  });

  it("refuses an effort in Claude Code's words: the combination is Foedrum's level and effort", () => {
    assert.equal(failsAt(withTasted([{ ...ENTRY, effort: 'high' }])), 'claude_sub.tasted.0.effort');
  });

  it('refuses a model that is no model id', () => {
    assert.equal(failsAt(withTasted([{ ...ENTRY, model: 'opus 5' }])), 'claude_sub.tasted.0.model');
  });

  it("refuses a baseline's model that is no model id", () => {
    const baseline = { ...ENTRY.baseline, model: 'opus&calc' };
    assert.equal(
      failsAt(withTasted([{ ...ENTRY, baseline }])),
      'claude_sub.tasted.0.baseline.model',
    );
  });

  it('refuses a count of orders that is not a whole number', () => {
    assert.equal(failsAt(withTasted([{ ...ENTRY, passed: 8.5 }])), 'claude_sub.tasted.0.passed');
  });

  it('refuses a date that is not YYYY-MM-DD', () => {
    assert.equal(
      failsAt(withTasted([{ ...ENTRY, date: '20 November 2026' }])),
      'claude_sub.tasted.0.date',
    );
  });

  it('refuses a report that is not an https link', () => {
    assert.equal(
      failsAt(withTasted([{ ...ENTRY, report: 'http://github.com/acme/brewery/pull/12' }])),
      'claude_sub.tasted.0.report',
    );
  });

  it("keeps an entry's tokens per order apart by kind: output, cache read, cache write and fresh input", () => {
    const split = { output: 12000, cacheRead: 380000, cacheWrite: 19000, input: 1000 };
    const entry = { ...ENTRY, tokensPerOrderSplit: split };
    const parsed = ModelsConfig.safeParse(withTasted([entry]));
    assert.equal(parsed.success, true, parsed.success ? '' : parsed.error.message);
    assert.deepEqual(tastedOf(parsed.data), [entry]);
  });

  it('refuses an entry written without the split, naming the field', () => {
    const { tokensPerOrderSplit: _, ...unsplit } = ENTRY;
    assert.equal(failsAt(withTasted([unsplit])), 'claude_sub.tasted.0.tokensPerOrderSplit');
  });

  it('refuses a split count that is not a whole number of tokens, naming the kind', () => {
    const split = { output: 12000, cacheRead: 380000, cacheWrite: 19000, input: 1000 };
    assert.equal(
      failsAt(withTasted([{ ...ENTRY, tokensPerOrderSplit: { ...split, cacheRead: 0.5 } }])),
      'claude_sub.tasted.0.tokensPerOrderSplit.cacheRead',
    );
    assert.equal(
      failsAt(withTasted([{ ...ENTRY, tokensPerOrderSplit: { ...split, output: -1 } }])),
      'claude_sub.tasted.0.tokensPerOrderSplit.output',
    );
  });

  it('refuses a split that leaves a kind out, naming it', () => {
    const split = { output: 12000, cacheRead: 380000, input: 1000 };
    assert.equal(
      failsAt(withTasted([{ ...ENTRY, tokensPerOrderSplit: split }])),
      'claude_sub.tasted.0.tokensPerOrderSplit.cacheWrite',
    );
  });

  it('refuses a field the entry does not have', () => {
    assert.equal(
      failsAt(withTasted([{ ...ENTRY, verdict: 'candidate better' }])),
      'claude_sub.tasted.0',
    );
  });
});

describe("a Brewery's tasted list merged over Foedrum's (ADR 0416)", () => {
  /** serve's merged tasted list of Foedrum's `defaults` and the Brewery's `own`. */
  const merged = (defaults: readonly unknown[], own: readonly unknown[] | undefined) => {
    const base = serveInputs();
    const models = (tasted: readonly unknown[]) =>
      agentsFile({
        claude_sub: { models: { light: 'claude-haiku-5-5' }, efforts: { small: 'low' }, tasted },
      });
    const result = serveSetup({
      ...base,
      files: {
        ...base.files,
        models: own === undefined ? undefined : models(own),
        brewery: {
          ...base.files.brewery,
          defaults: {
            brewers: [],
            models: { path: 'defaults/models.jsonc', text: models(defaults) },
          },
        },
      },
    });
    assert.equal(result.kind, 'ready', result.kind === 'refused' ? result.problems.join('\n') : '');
    return result.kind === 'ready' ? result.setup.models.tasted : assert.fail();
  };

  it("keeps Foedrum's entries when the Brewery has no models.jsonc", () => {
    assert.deepEqual(merged([ENTRY], undefined), [ENTRY]);
  });

  it("puts a Brewery's entry in place of Foedrum's of the same combination, and appends its new ones", () => {
    const gauger = { ...ENTRY, brewer: 'gauger' };
    const ours = { ...ENTRY, model: 'claude-opus-5-6', date: '2026-12-01' };
    const fresh = { ...ENTRY, brewer: 'finer' };
    assert.deepEqual(merged([ENTRY, gauger], [fresh, ours]), [ours, gauger, fresh]);
  });

  it('keeps a default entry that differs from the Brewery entry only in its brewer, recipe, level or effort', () => {
    const others = [
      { ...ENTRY, brewer: 'gauger' },
      { ...ENTRY, recipe: 'deep-brew' },
      { ...ENTRY, level: 'extreme' },
      { ...ENTRY, effort: 'full' },
    ];
    const ours = { ...ENTRY, model: 'claude-opus-5-6' };
    assert.deepEqual(merged(others, [ours]), [...others, ours]);
  });

  describe('of the agent the Brewery names (ADR 1597)', () => {
    const gauger = { ...ENTRY, brewer: 'gauger' };
    const finer = { ...ENTRY, brewer: 'finer' };
    const light = { models: { light: 'claude-haiku-5-5' }, efforts: { small: 'low' } };
    /** The tasted list of the agent `agent` names, from agents each with its own entries. */
    const listOf = (agent: string | undefined, defaults: string, own?: string) => {
      const base = serveInputs();
      const result = serveSetup({
        ...base,
        files: {
          ...base.files,
          config: config(agent === undefined ? {} : { agent }),
          models: own,
          brewery: {
            ...base.files.brewery,
            defaults: { brewers: [], models: { path: 'defaults/models.jsonc', text: defaults } },
          },
        },
      });
      assert.equal(
        result.kind,
        'ready',
        result.kind === 'refused' ? result.problems.join('\n') : '',
      );
      return result.kind === 'ready' ? result.setup.models.tasted : assert.fail();
    };
    const twoAgents = agentsFile({
      claude_sub: { ...light, tasted: [ENTRY] },
      claude_api: { ...light, tasted: [gauger] },
    });

    it('is the list of that agent alone, never another’s', () => {
      assert.deepEqual(listOf('claude_api', twoAgents), [gauger]);
      assert.deepEqual(listOf('claude_sub', twoAgents), [ENTRY]);
      assert.deepEqual(listOf(undefined, twoAgents), [ENTRY]);
    });

    it('merges the Brewery’s entries of an agent over the default entries of the same agent only', () => {
      const ours = { ...gauger, model: 'claude-opus-5-6', date: '2026-12-01' };
      const own = agentsFile({
        claude_api: { ...light, tasted: [ours, finer] },
        claude_sub: { ...light, tasted: [{ ...ENTRY, model: 'claude-opus-5-6' }] },
      });
      assert.deepEqual(listOf('claude_api', twoAgents, own), [ours, finer]);
      assert.deepEqual(listOf('claude_sub', twoAgents, own), [
        { ...ENTRY, model: 'claude-opus-5-6' },
      ]);
    });
  });
});
