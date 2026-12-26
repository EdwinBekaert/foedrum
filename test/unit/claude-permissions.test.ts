// claude's own permission rules: its agent object builds them from a brewer's rules, every caller
// takes them from the object, and the check of its settings file reads claude's words by a grammar
// of its own. No process starts.

import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { planAttempt } from '../../src/brewers/attempt-plan.ts';
import { claudeAgent } from '../../src/brewers/claude/agent.ts';
import { AttemptSettings } from '../../src/brewers/claude/permissions.ts';
import { answeringGiven, given } from '../helpers/given-permissions.ts';
import { claudeModels } from '../helpers/models.ts';
import { plan, prompt, SESSION, SETTINGS } from '../helpers/played-runner.ts';
import { shippedBrewer } from '../helpers/shipped-brewer.ts';

/** An attempt's plan of the shipped Cellarman in a repository with the rule `repoTool`. */
const planned = (repoTool: string) => {
  const { brewer, instructions } = shippedBrewer('cellarman');
  return planAttempt({
    brewer: { ...brewer, model: 'standard', effort: 'moderate' },
    instructions,
    worktree: '/work/tree',
    inputs: [],
    models: claudeModels({ light: 'haiku', standard: 'sonnet', strong: 'opus', extreme: 'fable' }),
    repoTools: [repoTool],
    sandbox: false,
    settingsFile: SETTINGS,
    sessionId: SESSION,
    env: { base: { PATH: '/usr/bin' }, forced: {}, platform: 'linux' },
  });
};

// --- The check's own words -----------------------------------------------------------------------

/** The rule types of brewer files, and the table of consulted tools that is claude's. */
const NOT_TAKEN = [
  'ToolRule',
  'AllowedTool',
  'BrewerAllowedTool',
  'BrewerDeniedTool',
  'CeilingTool',
  'consultedFor',
];
const SOURCES = join(import.meta.dirname, '..', '..', 'src');

/**
 * What `source`, the text of `file`, imports or re-exports and may not: a name of `NOT_TAKEN`, or
 * every name at once of a schema module or a sibling one.
 */
const takenBy = (file: string, source: string): string[] =>
  [
    ...source.matchAll(
      /^(?:import|export)\s+(?:type\s+)?(\{[^}]*\}|\*[^'{]*)\s*from\s+'([^']+)';/gm,
    ),
  ].flatMap(([, clause = '', from = '']) => {
    const names = clause.startsWith('*')
      ? from.includes('schemas') || from.startsWith('./')
        ? ['*']
        : []
      : clause
          .slice(1, -1)
          .split(',')
          .map(
            (name) =>
              name
                .trim()
                .replace(/^type\s+/, '')
                .split(/\s/)[0] ?? '',
          )
          .filter((name) => NOT_TAKEN.includes(name));
    return names.map((name) => `${file}: ${name} from ${from}`);
  });

/** A settings file that denies what every file with a Bash rule must. */
const fileOf = (allow: readonly string[], deny: readonly string[] = []) => ({
  permissions: {
    allow: ['Read(./**)', ...allow],
    deny: ['AskUserQuestion', 'Bash(git push *)', ...deny],
  },
});

/** The path of each issue the check finds in `settings`, once each. */
const refusedAt = (settings: unknown): string[] => {
  const result = AttemptSettings.safeParse(settings);
  return result.success ? [] : [...new Set(result.error.issues.map(({ path }) => path.join('.')))];
};

describe("claude's permission rules", () => {
  it('turns each file word into its claude tool: read Read, search Grep, find Glob, edit Edit, write Write', () => {
    const words = ['read', 'search', 'find', 'edit', 'write'];
    assert.deepEqual(claudeAgent.permissions({ allow: words, deny: words }), {
      allow: ['Read(./**)', 'Edit(./**)'],
      deny: ['Read', 'Grep', 'Glob', 'Edit', 'Write', 'AskUserQuestion'],
      tools: ['Read', 'Grep', 'Glob', 'Edit', 'Write'],
    });
  });

  it('turns run into Bash, powershell into PowerShell, helpers into Task and the web words into WebSearch and WebFetch', () => {
    const rights = {
      allow: [
        'run(npm test)',
        'powershell(npm test)',
        'helpers',
        'web-search',
        'web-fetch(domain:example.com)',
      ],
      deny: ['run', 'powershell(git reset *)', 'helpers', 'web-search', 'web-fetch'],
    };
    assert.deepEqual(claudeAgent.permissions(rights), {
      allow: [
        'Bash(npm test)',
        'PowerShell(npm test)',
        'Task',
        'WebSearch',
        'WebFetch(domain:example.com)',
      ],
      deny: [
        'Bash',
        'PowerShell(git reset *)',
        'Task',
        'WebSearch',
        'WebFetch',
        'AskUserQuestion',
        'Bash(git push *)',
        'PowerShell(git push *)',
      ],
      tools: ['Bash', 'PowerShell', 'Task', 'WebSearch', 'WebFetch'],
    });
  });

  it('keeps the path of a read or edit rule, allowed or denied', () => {
    const rights = {
      allow: ['read(src/**)', 'edit(plan.md)'],
      deny: ['read(.env)', 'edit(/.npmrc)'],
    };
    assert.deepEqual(claudeAgent.permissions(rights), {
      allow: ['Read(src/**)', 'Edit(plan.md)'],
      deny: ['Read(.env)', 'Edit(/.npmrc)', 'AskUserQuestion'],
      tools: ['Read', 'Edit'],
    });
  });

  it("gives claude's allow, deny and tool list for a brewer's rules", () => {
    const rights = {
      allow: [
        'read',
        'search',
        'write',
        'read(docs/**)',
        'run(npm test)',
        'powershell(npm test)',
        'run(git commit *)',
      ],
      deny: ['web-fetch'],
    };
    const flags = ['a', 'e', 'i', 'n', 'o', 'p', 'q', 's', 'v', 'z'];
    const messageFile = [
      '*commit* -F*',
      ...flags.map((flag) => `*commit *-${flag}F*`),
      '*commit *--fi=*',
      '*commit *--fi *',
      '*commit *--fil=*',
      '*commit *--fil *',
      '*commit *--file*',
      '*commit* -t*',
      ...flags.map((flag) => `*commit* -${flag}t*`),
      '*commit *--te=*',
      '*commit *--te *',
      '*commit *--tem*',
    ];
    assert.deepEqual(claudeAgent.permissions(rights), {
      allow: [
        'Read(./**)',
        'Edit(./**)',
        'Read(docs/**)',
        'Bash(npm test)',
        'PowerShell(npm test)',
        'Bash(git commit *)',
      ],
      deny: [
        'WebFetch',
        'AskUserQuestion',
        'Bash(git push *)',
        'PowerShell(git push *)',
        'Bash(*commit *--pathspec-f*)',
        ...messageFile.map((pattern) => `Bash(${pattern})`),
      ],
      tools: ['Read', 'Grep', 'Write', 'Bash', 'PowerShell'],
    });
  });

  it('writes the rules of permissions(rights) in the settings of a run that starts or resumes', (t) => {
    const asked = answeringGiven(t);
    const rights = { allow: ['read', 'run(npm test)'], deny: ['web-fetch'] };
    const attempt = plan({ permissions: { ...rights, sandbox: false } });
    for (const run of [claudeAgent.runTask(attempt), claudeAgent.continueTask(attempt, prompt)]) {
      const { permissions } = run.settings.content as { permissions?: unknown };
      assert.deepEqual(permissions, { allow: given.allow, deny: given.deny });
    }
    assert.ok(asked().length > 0);
    for (const seen of asked()) assert.deepEqual(seen, [rights.allow, rights.deny]);
  });

  it("names in an attempt's plan the tools of permissions(rights)", (t) => {
    const asked = answeringGiven(t);
    const made = planned('run(npm test)');
    assert.deepEqual(made.call.tools, given.tools);
    const { allow, deny } = made.permissions;
    assert.ok(allow.includes('run(npm test)'), allow.join(', '));
    assert.ok(asked().length > 0);
    for (const seen of asked()) assert.deepEqual(seen, [allow, deny]);
  });

  it("regression test: builds no run for a repository's tool that reaches a push or gh", () => {
    for (const [rule, reason] of [
      ['run(git -C . push)', /git with no fixed subcommand/],
      ['run(env gh api user)', /only the engine talks to GitHub/],
    ] as const) {
      assert.throws(() => claudeAgent.runTask(planned(rule)), reason, rule);
    }
  });
});

describe("the check of claude's settings file", () => {
  it("judges claude's own words and does not import the rule types of brewer files", () => {
    const words = fileOf(['Edit(docs/**)', 'Bash(npm test)', 'WebFetch'], ['Write', 'Read(.env)']);
    assert.deepEqual(refusedAt(words), []);
    // The scan reports each form it must, so an empty report below means something.
    const forbidding = [
      "import { consultedFor, parseRule } from '../../schemas/primitives.ts';",
      'import {',
      '  toolsOf,',
      '  type AllowedTool as Rule,',
      "} from '../../schemas/primitives.ts';",
      "export type { BrewerDeniedTool } from './primitives.ts';",
      "export * from './primitives.ts';",
    ].join('\n');
    assert.deepEqual(takenBy('a.ts', forbidding), [
      'a.ts: consultedFor from ../../schemas/primitives.ts',
      'a.ts: AllowedTool from ../../schemas/primitives.ts',
      'a.ts: BrewerDeniedTool from ./primitives.ts',
      'a.ts: * from ./primitives.ts',
    ]);
    const sources = [
      ...readdirSync(join(SOURCES, 'brewers', 'claude'), { recursive: true, encoding: 'utf8' })
        .filter((file) => file.endsWith('.ts'))
        .map((file) => join('brewers', 'claude', file)),
      // What stays of the old module, which a re-export of the check would go through.
      join('schemas', 'attempt-settings.ts'),
    ];
    const taken = sources.flatMap((file) =>
      takenBy(file, readFileSync(join(SOURCES, file), 'utf8')),
    );
    assert.deepEqual(taken, []);
  });

  it('refuses an allow rule of AskUserQuestion with a specifier', () => {
    assert.deepEqual(refusedAt(fileOf([])), []);
    assert.deepEqual(refusedAt(fileOf(['AskUserQuestion(*)'])), ['permissions.allow.1']);
  });

  it('reads a rule as a tool name with an optional specifier on one line, in allow and deny', () => {
    const readable = ['WebFetch', 'mcp__docs__get-page', 'WebFetch(domain:example.com)'];
    assert.deepEqual(refusedAt(fileOf(readable, readable)), []);
    for (const rule of [
      '',
      ' Read',
      '1Read',
      'Web.Fetch',
      'Bash()',
      'Bash(npm test',
      'Bash(npm test) x',
      'Bash(npm\ntest)',
      'Bash(npm\rtest)',
    ]) {
      const spelled = JSON.stringify(rule);
      assert.deepEqual(refusedAt(fileOf([rule])), ['permissions.allow.1'], spelled);
      assert.deepEqual(refusedAt(fileOf([], [rule])), ['permissions.deny.2'], spelled);
    }
  });
});
