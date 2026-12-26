// A brewer's tools.allow never names a tool the runner never gives. The runner starts every brewer
// with --disable-slash-commands and --strict-mcp-config, so `Skill` and an MCP tool cannot exist in
// its session and the init check stops each attempt; loading the brewer refuses them first, in one
// line that names the brewer, the tool and why. The list lives beside those flags
// (src/brewers/claude-command.ts).

import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { claudeArgs, resumeArgs } from '../../src/brewers/claude-command.ts';
import { type BreweryFiles, loadRecipes } from '../../src/engine/recipe-files.ts';
import { BrewerFrontmatter } from '../../src/schemas/brewer.ts';
import { neverGiven } from '../../src/schemas/primitives.ts';
import { readDoc } from '../../src/schemas/read.ts';
import { brewerText, recipeText, writerFile } from '../helpers/brewery-files.ts';
import { brewerStep } from '../helpers/recipe-steps.ts';

const defaultsDir = join(import.meta.dirname, '..', '..', 'defaults', 'brewers');

const call = {
  model: 'claude-sonnet-5-5',
  effort: 'high',
  settingsFile: '/work/attempt/settings.json',
  tools: ['Read', 'Grep'],
  session: { kind: 'new', id: '6f1c2b9e-4d3a-4e8f-9a7b-1c2d3e4f5a6b' },
} as const;

/** Why the schema refuses a read-only brewer `name` that allows `allow`; none when it accepts it. */
const refusal = (name: string, allow: string[]): string | undefined => {
  const read = readDoc(brewerText(name, { tools: { allow } }), BrewerFrontmatter);
  return read.valid ? undefined : read.reason;
};

/** The files of a Brewery whose one recipe has a step of the brewer `tallyman`, given as `text`. */
const breweryWith = (text: string): BreweryFiles => ({
  recipes: [
    {
      path: 'recipes/amber.jsonc',
      text: recipeText('amber', [brewerStep('audit', 'tallyman')]),
    },
  ],
  brewers: [{ path: 'brewers/tallyman.md', text }],
  lenses: [],
});

/** The problems loading a Brewery with the brewer `tallyman` that allows `allow` reports. */
const problemsOf = (allow: string[]): readonly string[] => {
  const result = loadRecipes(breweryWith(brewerText('tallyman', { tools: { allow } })));
  return result.valid ? [] : result.problems;
};

describe('neverGiven: the tools the runner never gives a brewer', () => {
  it('names Skill, bare or with a specifier, with the flag that switches skills off', () => {
    for (const rule of ['Skill', 'Skill(commit)', 'Skill(deploy *)']) {
      const found = neverGiven(rule);
      assert.equal(found?.flag, '--disable-slash-commands', rule);
      assert.match(found?.why ?? '', /skills/i, rule);
    }
  });

  it('names an MCP tool, whole server or one tool, with the flag that loads no MCP server', () => {
    for (const rule of ['mcp__github', 'mcp__github__create_issue', 'mcp__my-server__list_all']) {
      const found = neverGiven(rule);
      assert.equal(found?.flag, '--strict-mcp-config', rule);
      assert.match(found?.why ?? '', /MCP server/i, rule);
    }
  });

  it('gives each tool the runner can give no entry', () => {
    for (const rule of ['Read', 'Grep', 'Glob', 'Edit(audit.md)', 'Bash(git diff*)', 'WebFetch']) {
      assert.equal(neverGiven(rule), undefined, rule);
    }
  });

  // The list sits beside the flags so that changing one changes the other: each flag it names is a
  // flag the command line has, for a run and for an engineer's resumed session.
  it('names only flags that claudeArgs and resumeArgs put on the command line', () => {
    const run = claudeArgs(call);
    const resumed = resumeArgs({
      model: call.model,
      effort: call.effort,
      settingsFile: call.settingsFile,
      tools: call.tools,
      sessionId: call.session.id,
    });
    for (const rule of ['Skill', 'mcp__github__create_issue']) {
      const flag = neverGiven(rule)?.flag ?? '(none)';
      assert.ok(run.includes(flag), `${rule}: ${flag} is not in claudeArgs`);
      assert.ok(resumed.includes(flag), `${rule}: ${flag} is not in resumeArgs`);
    }
  });

  it('is clean for every rule of every default brewer', () => {
    const names = readdirSync(defaultsDir).filter((file) => file.endsWith('.md'));
    assert.notEqual(names.length, 0, 'no default brewer found');
    for (const file of names) {
      const read = readDoc(readFileSync(join(defaultsDir, file), 'utf8'), BrewerFrontmatter);
      assert.ok(read.valid, `${file}: ${read.valid ? '' : read.reason}`);
      for (const rule of read.frontmatter.tools.allow) {
        assert.equal(neverGiven(rule), undefined, `${file}: ${rule}`);
      }
    }
  });
});

// The rule words have none for `Skill` or an MCP tool. In an allow list the refusal still knows
// these names, only to say why the runner never gives them: it lists no word, so it names no tool
// the brewer may use.
describe('a brewer file that allows a tool the runner never gives', () => {
  it('is refused for Skill, naming the brewer, the tool and that skills are off', () => {
    const reason = refusal('tallyman', ['read', 'search', 'Skill']);
    assert.ok(reason !== undefined, 'a brewer that allows Skill was accepted');
    assert.match(reason, /tallyman/);
    assert.match(reason, /Skill/);
    assert.match(reason, /skills/i);
  });

  it('is refused for Skill with a specifier, naming the rule', () => {
    const reason = refusal('tallyman', ['read', 'Skill(audit)']);
    assert.ok(reason !== undefined, 'a brewer that allows Skill(audit) was accepted');
    assert.match(reason, /tallyman/);
    assert.match(reason, /Skill\(audit\)/);
  });

  it('is refused for an MCP tool, naming the brewer, the tool and that no MCP server loads', () => {
    const reason = refusal('innkeeper', ['read', 'mcp__github__create_issue']);
    assert.ok(reason !== undefined, 'a brewer that allows an MCP tool was accepted');
    assert.match(reason, /innkeeper/);
    assert.match(reason, /mcp__github__create_issue/);
    assert.match(reason, /MCP server/i);
  });

  it('is refused for a whole MCP server', () => {
    const reason = refusal('innkeeper', ['mcp__github']);
    assert.ok(reason !== undefined, 'a brewer that allows mcp__github was accepted');
    assert.match(reason, /mcp__github/);
  });

  it('is refused when it writes, too', () => {
    const { text } = writerFile('cooper', { tools: { allow: ['read', 'edit', 'Skill'] } });
    const read = readDoc(text, BrewerFrontmatter);
    assert.equal(read.valid, false, 'a writing brewer that allows Skill was accepted');
    assert.match(read.valid ? '' : read.reason, /cooper/);
  });

  it('is refused whatever place the tool has in the list', () => {
    for (const allow of [['Skill'], ['Skill', 'read'], ['read', 'Skill', 'search']]) {
      assert.ok(refusal('tallyman', allow) !== undefined, allow.join(','));
    }
  });

  // The issue's path says which rule is wrong: the reason prints it as `tools.allow[<index>]`.
  it('points at the rule that is refused, not at the first rule of the list', () => {
    const reason = refusal('tallyman', ['read', 'search', 'Skill', 'find']);
    assert.ok(reason !== undefined, 'a brewer that allows Skill was accepted');
    assert.match(reason, /tools\.allow\[2\]/);
    assert.doesNotMatch(reason, /tools\.allow\[[013]\]/);
  });

  it('points at each refused rule by its own place when two are refused', () => {
    const reason = refusal('tallyman', ['read', 'Skill', 'search', 'mcp__github__create_issue']);
    assert.ok(reason !== undefined, 'a brewer with two such tools was accepted');
    assert.match(reason, /tools\.allow\[1\]/);
    assert.match(reason, /tools\.allow\[3\]/);
    assert.doesNotMatch(reason, /tools\.allow\[[02]\]/);
  });

  it('names every tool it asks for that the runner never gives, and none it can give', () => {
    const reason = refusal('tallyman', ['read', 'Skill', 'mcp__github__create_issue', 'search']);
    assert.ok(reason !== undefined, 'a brewer with two such tools was accepted');
    assert.match(reason, /Skill/);
    assert.match(reason, /mcp__github__create_issue/);
    assert.doesNotMatch(reason, /search/);
  });
});

describe('loading the brewers of a Brewery that has one asking for a tool the runner never gives', () => {
  it('reports one line of the brewer file that names the brewer, the tool and why', () => {
    const problems = problemsOf(['read', 'search', 'Skill']);
    assert.equal(problems.length, 1, problems.join('\n'));
    const [line = ''] = problems;
    assert.match(line, /^brewers\/tallyman\.md: /);
    assert.match(line, /tallyman/);
    assert.match(line, /Skill/);
    assert.match(line, /skills/i);
    assert.doesNotMatch(line, /\n/);
  });

  it('reports an MCP tool the same way', () => {
    const problems = problemsOf(['read', 'mcp__github__create_issue']);
    assert.equal(problems.length, 1, problems.join('\n'));
    const [line = ''] = problems;
    assert.match(line, /^brewers\/tallyman\.md: /);
    assert.match(line, /mcp__github__create_issue/);
    assert.match(line, /MCP server/i);
  });
});

// Regression: what the check leaves as it is. Each passes before the change.
describe('regression: the tools the runner can give stay allowed', () => {
  it('accepts a brewer that allows file tools, a path rule and a fixed git command', () => {
    const allow = ['read', 'search', 'find', 'edit(audit.md)', 'run(git diff*)'];
    assert.equal(refusal('tallyman', allow), undefined);
  });

  it('loads a Brewery whose brewer allows only tools the runner can give', () => {
    assert.deepEqual(problemsOf(['read', 'search', 'find', 'edit(audit.md)']), []);
  });
});

// In a deny list `Skill` and an MCP tool are words Foedrum does not know, like any other.
describe('a brewer file that denies a tool the runner never gives', () => {
  it('refuses Skill and an MCP tool in the deny list, naming the words it may use', () => {
    const denying = (deny: string[]) =>
      readDoc(brewerText('tallyman', { tools: { allow: ['read'], deny } }), BrewerFrontmatter);
    assert.equal(denying(['web-fetch']).valid, true);

    const read = denying(['Skill', 'mcp__github__create_issue']);
    assert.equal(read.valid, false, 'a brewer that denies Skill was accepted');
    const reason = read.valid ? '' : read.reason;
    assert.match(reason, /tools\.deny\[0\]/);
    assert.match(reason, /tools\.deny\[1\]/);
    for (const word of ['read', 'search', 'find', 'edit', 'write', 'run', 'helpers']) {
      assert.match(reason, new RegExp(`(?<![\\w.-])${word}(?![\\w-])`), word);
    }
  });
});
