// The parity test: every command of the registry is a skill of the
// Foedrum plugin, or is marked terminal-only with a reason; every skill is a command of the
// registry, and runs its own command through the terminal with `--via plugin`.

import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { commands } from '../../src/cli/commands.ts';

const root = join(import.meta.dirname, '..', '..');
const plugin = join(root, 'plugin');
const skills = join(plugin, 'skills');
const skillFile = (name: string): string => join(skills, name, 'SKILL.md');
const skillNames = (): string[] =>
  existsSync(skills)
    ? readdirSync(skills, { withFileTypes: true })
        .filter((entry) => entry.isDirectory())
        .map((entry) => entry.name)
    : [];

describe('the plugin and the terminal (ADR 0125)', () => {
  it('has every command of the registry as a skill, or marked terminal-only with a reason', () => {
    const missing = commands
      .filter(
        ({ name, terminalOnly }) => terminalOnly === undefined && !existsSync(skillFile(name)),
      )
      .map(({ name }) => name);
    assert.deepStrictEqual(missing, []);
  });

  it('has no skill for a command marked terminal-only, and every mark gives a reason', () => {
    for (const { name, terminalOnly } of commands) {
      if (terminalOnly === undefined) continue;
      assert.notEqual(terminalOnly.trim(), '', `${name} is marked without a reason`);
      assert.equal(existsSync(skillFile(name)), false, `${name} is marked but has a skill`);
    }
  });

  it('carries order and recipe, and keeps the rest terminal-only with their reasons (ADR 0240)', () => {
    const marked = commands.filter(({ terminalOnly }) => terminalOnly !== undefined);
    // todo and helper may be either, as the other two tests of the marks hold them.
    assert.deepStrictEqual(
      marked.map(({ name }) => name).filter((name) => name !== 'todo' && name !== 'helper'),
      [
        'doctor',
        'notify',
        'show',
        'replay',
        'retry',
        'skip',
        'rewind',
        'cancel',
        'merged',
        'drop',
        'takeover',
        'grant',
        'revoke',
        'group',
        'file',
        'label',
        'close',
        'send-back',
        'point',
        'fix',
        'ready',
        'review',
        'checkout',
        'merge-after',
        'note',
        'not-now',
        'talk',
        'ticket',
        'milestone',
      ],
    );
    for (const name of ['order', 'recipe']) assert.ok(existsSync(skillFile(name)), name);
  });

  it('carries approve as a skill, a sign-off the engineer gives in Claude Code (#588)', () => {
    assert.ok(existsSync(skillFile('approve')));
    assert.equal(commands.find(({ name }) => name === 'approve')?.terminalOnly, undefined);
    assert.ok(commands.some(({ name }) => name === 'approve'));
  });

  it('has the approve skill take --blocked-by, its issue quoted and before the -- (#2370)', () => {
    const text = readFileSync(skillFile('approve'), 'utf8');
    assert.match(text, /^argument-hint: .*--blocked-by/m);
    // `#` starts a comment in bash, and after `--` an option is read as an argument.
    const spans = [...text.matchAll(/`foedrum approve\b[^`]*`/g)].map(([span]) => span);
    const taken = spans.filter((span) => /--blocked-by '[^']+'/.test(span.split(' -- ')[0] ?? ''));
    assert.notDeepEqual(taken, [], spans.join('\n'));
  });

  for (const name of ['lauter', 'brew']) {
    it(`has the ${name} skill say to leave claude with Ctrl+D twice, not only to exit it`, () => {
      const text = readFileSync(skillFile(name), 'utf8');
      assert.match(text, /\bleave claude\b[^.;]*\bCtrl\+D twice\b/);
      assert.doesNotMatch(text, /\bexit claude\b/);
    });
  }

  it('has no skill that is not a command of the registry', () => {
    const names = new Set(commands.map(({ name }) => name));
    assert.deepStrictEqual(
      skillNames().filter((name) => !names.has(name)),
      [],
    );
  });

  it("runs each skill's own command with --via plugin, only when the engineer types it", () => {
    const names = skillNames();
    assert.notDeepEqual(names, []);
    const registry = new Set(commands.map(({ name }) => name));
    for (const name of names) {
      const text = readFileSync(skillFile(name), 'utf8');
      // The frontmatter alone: the lines between the first two `---` lines.
      const [, frontmatter = ''] = /^---\r?\n([\s\S]*?)\r?\n---\r?\n/.exec(text) ?? [];
      assert.ok(
        frontmatter.split(/\r?\n/).includes('disable-model-invocation: true'),
        `${name} may be invoked by the model`,
      );
      // A command line is an inline code span: a fenced block would go unread here.
      assert.doesNotMatch(text, /^```/m, `${name} has a fenced block`);
      // Every inline code span that names a command of the registry is a command line to run.
      const runs = [...text.matchAll(/`foedrum ([a-z-]+)\b[^`]*`/g)].filter(([, command]) =>
        registry.has(command ?? ''),
      );
      assert.ok(
        runs.some(([, command]) => command === name),
        `${name} does not run foedrum ${name}`,
      );
      // Before any `--`, after which every argument is a positional one.
      for (const [span] of runs) {
        const [options = ''] = span.split(' -- ');
        assert.ok(options.includes(' --via plugin'), `${name}: ${span}`);
      }
    }
  });

  it('is the plugin foedrum, listed by the repository as its marketplace', () => {
    const manifest = JSON.parse(
      readFileSync(join(plugin, '.claude-plugin', 'plugin.json'), 'utf8'),
    );
    assert.equal(manifest.name, 'foedrum');
    const marketplace = JSON.parse(
      readFileSync(join(root, '.claude-plugin', 'marketplace.json'), 'utf8'),
    );
    assert.deepStrictEqual(
      marketplace.plugins.map(({ name, source }: { name: string; source: string }) => [
        name,
        source,
      ]),
      [['foedrum', './plugin']],
    );
  });
});
