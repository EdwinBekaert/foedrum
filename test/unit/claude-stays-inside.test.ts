// The guard: nothing in src/ or defaults/ outside the claude object's folder, src/brewers/claude/,
// names a flag, a variable, a tool or a text of claude. What it looks for is what the object's
// words() lists; how a name must stand to count is the guard's own, below.

import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { describe, it } from 'node:test';
import type { AgentWords } from '../../src/brewers/agent.ts';
import { claudeAgent } from '../../src/brewers/claude/agent.ts';
import { plan, prompt, SESSION, SETTINGS } from '../helpers/played-runner.ts';

const ROOT = join(import.meta.dirname, '..', '..');
const OBJECT = 'src/brewers/claude/';

interface Source {
  /** From the repository's root, with `/`. */
  path: string;
  text: string;
}

const filesUnder = (folder: string): Source[] =>
  readdirSync(join(ROOT, folder), { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => {
      const file = join(entry.parentPath, entry.name);
      return {
        path: relative(ROOT, file).split(sep).join('/'),
        text: readFileSync(file, 'utf8'),
      };
    });

/** Tool names that are also ordinary words or a shell's name: in a sentence they name no tool. */
const ORDINARY = new Set(['Read', 'Edit', 'Write', 'Task', 'Agent', 'Bash', 'PowerShell']);
const QUOTES = [
  ["'", "'"],
  ['"', '"'],
  ['`', '`'],
  ['‘', '’'],
  ['“', '”'],
];

const literal = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** The forms in which `name` is a tool's name; `instruction` for a file under defaults/. */
const toolForms = (name: string, instruction: boolean): RegExp[] => [
  ...QUOTES.map(([open, close]) => new RegExp(`${open}${literal(name)}${close}`)),
  // A rule, such as Edit(x); a method call such as out.Write(x) is none.
  new RegExp(`(?<![\\w.$])${literal(name)}\\(`),
  new RegExp(`\\b${literal(name)} tool\\b`),
  ...(instruction && !ORDINARY.has(name) ? [new RegExp(`\\b${literal(name)}\\b`)] : []),
];

const patternsOf = (words: AgentWords, instruction: boolean): [string, RegExp[]][] => [
  ...words.flags.map((flag): [string, RegExp[]] => [
    flag,
    [new RegExp(`(?<![\\w-])${literal(flag)}(?![\\w-])`)],
  ]),
  ...words.variables.map((name): [string, RegExp[]] => [
    name,
    [
      new RegExp(
        `(?<![A-Za-z0-9_])${literal(name)}${name.endsWith('_') ? '' : '(?![A-Za-z0-9_])'}`,
      ),
    ],
  ]),
  ...words.tools.map((name): [string, RegExp[]] => [name, toolForms(name, instruction)]),
  ...words.texts.map((text): [string, RegExp[]] => [text, [new RegExp(literal(text))]]),
];

/** `<path>: <what>` for every name of claude's in a file outside its object. */
const found = (files: readonly Source[]): string[] => {
  const words = claudeAgent.words();
  return files
    .filter(({ path }) => !path.startsWith(OBJECT))
    .flatMap(({ path, text }) => {
      // A regular expression or an escaped string names what it escapes.
      const plain = text.replace(/\\([^A-Za-z0-9\s])/g, '$1');
      return patternsOf(words, path.startsWith('defaults/'))
        .filter(([, forms]) => forms.some((form) => form.test(plain)))
        .map(([what]) => `${path}: ${what}`);
    });
};

const inSource = (text: string): string[] => found([{ path: 'src/engine/planted.ts', text }]);
const inInstruction = (text: string): string[] =>
  found([{ path: 'defaults/brewers/planted.md', text }]);

const trips = (said: string[], what: string): void =>
  assert.ok(
    said.some((line) => line.endsWith(`: ${what}`)),
    `${what} not found: ${JSON.stringify(said)}`,
  );

describe("claude's flags, tools and texts stay inside its object", () => {
  it('no file outside the claude object names a claude flag, tool or text', () => {
    const files = [...filesUnder('src'), ...filesUnder('defaults')];
    for (const read of ['src/cli/doctor.ts', 'defaults/brewers/tallyman.md']) {
      assert.ok(
        files.some(({ path }) => path === read),
        read,
      );
    }
    assert.deepEqual(found(files), []);
  });

  it('lists at least today’s flags, tool names, variables and limit, turn and other texts', () => {
    const { flags, variables, tools, texts } = claudeAgent.words();
    const lacking = (listed: readonly string[], wanted: readonly string[]) =>
      wanted.filter((each) => !listed.includes(each));
    assert.deepEqual(
      lacking(flags, [
        '--print',
        '--verbose',
        '--output-format',
        '--model',
        '--effort',
        '--resume',
        '--session-id',
        '--permission-mode',
        '--permission-prompts',
        '--max-turns',
        '--setting-sources',
        '--settings',
        '--tools',
        '--safe-mode',
        '--append-system-prompt-file',
        '--disable-slash-commands',
        '--strict-mcp-config',
      ]),
      [],
    );
    assert.deepEqual(
      lacking(tools, [
        'Read',
        'Grep',
        'Glob',
        'Edit',
        'Write',
        'MultiEdit',
        'NotebookEdit',
        'Bash',
        'PowerShell',
        'WebSearch',
        'WebFetch',
        'Task',
        'Agent',
        'AskUserQuestion',
        'Skill',
      ]),
      [],
    );
    assert.deepEqual(
      [
        'ANTHROPIC_',
        'ANTHROPIC_BASE_URL',
        'ANTHROPIC_MODEL',
        'ANTHROPIC_API_KEY',
        'ANTHROPIC_DEFAULT_OPUS_MODEL',
        'CLAUDE_CONFIG_DIR',
        'CLAUDE_CODE_SESSION_ID',
        'CLAUDE_CODE_CHILD_SESSION',
        'CLAUDE_CODE_GIT_BASH_PATH',
        'CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC',
        'CLAUDE_CODE_DISABLE_CLAUDE_MDS',
        'CLAUDE_CODE_DISABLE_AUTO_MEMORY',
        'DISABLE_AUTOUPDATER',
      ].filter(
        (name) =>
          !variables.some((each) => each === name || (each.endsWith('_') && name.startsWith(each))),
      ),
      [],
    );
    assert.deepEqual(
      lacking(texts, [
        "You've hit your",
        'Credit balance is too low',
        'Invalid API key',
        'Prompt is too long',
        'error_max_turns',
        'claude plugin',
        'noreply@anthropic.com',
      ]),
      [],
    );
  });

  it("keeps the key file's field name inside the object too", () => {
    const field = ['peer', 'To', 'ken'].join('');

    trips(inSource(`const key = record.${field};`), field);
  });

  it('lists every flag of the command lines claude’s object builds, and every tool of its rules', () => {
    const rights = {
      allow: [
        'read(docs/**)',
        'search',
        'find',
        'edit',
        'write',
        'run(npm test)',
        'powershell(npm test)',
        'web-search',
        'web-fetch',
        'helpers',
      ],
      deny: [],
      sandbox: false,
    };
    const rules = claudeAgent.permissions(rights);
    const systemPrompt = { file: '/work/attempt/system.md', text: 'Brew.' };
    const attempt = plan({ permissions: rights, systemPrompt });
    const opening = {
      cwd: attempt.cwd,
      model: attempt.call.model,
      effort: attempt.call.effort,
      rights,
      rules: systemPrompt,
      firstMessage: 'Read the prompt.',
      settingsFile: SETTINGS,
      env: {},
    };
    const built = [
      claudeAgent.runTask(attempt),
      claudeAgent.continueTask(attempt, prompt),
      claudeAgent.openSession({ ...opening, session: { kind: 'new', id: SESSION } }),
      claudeAgent.openSession({ ...opening, session: { kind: 'resume', id: SESSION } }),
    ].flatMap(({ args }) => args.filter((arg) => arg.startsWith('--')));
    for (const flag of ['--max-turns', '--session-id', '--resume', '--append-system-prompt-file']) {
      assert.ok(built.includes(flag), flag);
    }
    const named = [...rules.tools, ...rules.allow, ...rules.deny].map(
      (rule) => rule.split('(')[0] as string,
    );
    assert.ok(named.includes('AskUserQuestion') && named.includes('WebFetch'), named.join(', '));
    const { flags, tools } = claudeAgent.words();
    assert.deepEqual(
      built.filter((flag) => !flags.includes(flag)),
      [],
    );
    assert.deepEqual(
      named.filter((tool) => !tools.includes(tool)),
      [],
    );
  });

  it('finds a flag, a tool name or a limit text in another file of src/, not in the object', () => {
    for (const [text, what] of [
      ["const args = ['--append-system-prompt-file', file];", '--append-system-prompt-file'],
      ["const tool = 'Grep';", 'Grep'],
      ["const CREDIT = 'Credit balance is too low';", 'Credit balance is too low'],
      ["const LIMIT = /^You\\'ve hit your (weekly) limit/;", "You've hit your"],
    ] as const) {
      trips(inSource(text), what);
      assert.deepEqual(found([{ path: `${OBJECT}planted.ts`, text }]), [], text);
      // A file beside the folder, whose name only starts like it, is outside the object.
      trips(found([{ path: 'src/brewers/claude-planted.ts', text }]), what);
    }
  });

  it('finds each file tool, Task, Agent and Bash alone in quotes of any kind', () => {
    for (const name of ['Read', 'Edit', 'Write', 'Task', 'Agent', 'Bash']) {
      for (const [open, close] of QUOTES) {
        trips(inSource(`const tool = ${open}${name}${close};`), name);
      }
    }
  });

  it('finds a tool rule in a string or a comment', () => {
    for (const [rule, what] of [
      ['Edit(x)', 'Edit'],
      ['Read(**)', 'Read'],
      ['Bash(npm test)', 'Bash'],
      ['PowerShell(x)', 'PowerShell'],
    ] as const) {
      trips(inSource(`const allow = ['${rule}'];`), what);
      trips(inSource(`// The rule ${rule} allows it.`), what);
    }
  });

  it('finds a tool named in an instruction: in a sentence, as a tool, or in backticks', () => {
    trips(inInstruction('Search the code with Grep before you answer.'), 'Grep');
    trips(inInstruction('Then Glob for the file.'), 'Glob');
    trips(inInstruction('Start a subagent with the Agent tool for a large part.'), 'Agent');
    trips(inInstruction('Open it with `Read` and say what it holds.'), 'Read');
  });

  it('finds an old right in the tools of a brewer file', () => {
    trips(inInstruction('---\ntools:\n  allow: ["Read"]\n---\n'), 'Read');
    trips(inInstruction('---\ntools:\n  allow: ["Edit(plan.md)"]\n---\n'), 'Edit');
  });

  it('passes the ordinary words, a quoted sentence and a method call', () => {
    for (const text of [
      'Read the order.',
      'Write a test for each behaviour.',
      '## Read-only',
      'It says "Read the order first." and no more.',
      'out.Write(x);',
    ]) {
      assert.deepEqual(inSource(text), [], text);
      assert.deepEqual(inInstruction(text), [], text);
    }
  });

  it('passes PowerShell named as the shell and a message that names the program', () => {
    assert.deepEqual(inInstruction('On Windows the line runs in PowerShell, so quote it.'), []);
    assert.deepEqual(
      inSource("throw new Error('A Claude Code session cannot hand its terminal to claude');"),
      [],
    );
  });

  it('finds a variable name, and a flag in a comment, in another file of src/', () => {
    for (const text of [
      "const url = env['ANTHROPIC_BASE_URL'];",
      'const id = env.CLAUDE_CODE_SESSION_ID;',
    ]) {
      assert.notDeepEqual(inSource(text), [], text);
    }
    trips(inSource('// The word `claude --effort` gets.'), '--effort');
  });

  it("passes a flag that other programs share, such as git's and Foedrum's own --version", () => {
    assert.deepEqual(inSource("await exec(git, ['--version']); // foedrum --help"), []);
  });
});

/** How code writes claude's name or kind: quoted, or read from its object. */
const CLAUDE_NAMED = [
  ...["'", '"', '`'].map((quote) => `${quote}claude(?:-code)?${quote}`),
  String.raw`claudeAgent\.name\b`,
  String.raw`CLAUDE_KIND\.kind\b`,
].join('|');

/**
 * The code that asks which agent it has by its name or kind: compared, switched on, looked up, or
 * searched for in a list or in a list of its own. Handing the name on, to print it, is no question.
 */
const KIND_COMPARED = [
  `[!=]==?\\s*(?:${CLAUDE_NAMED})`,
  `(?:${CLAUDE_NAMED})\\s*[!=]==?`,
  `\\bcase\\s+(?:${CLAUDE_NAMED})`,
  `(?:\\bprogramOf|\\.includes|\\.indexOf|\\.has)\\(\\s*(?:${CLAUDE_NAMED})`,
  `\\[[^\\]]*(?:${CLAUDE_NAMED})[^\\]]*\\]\\)?\\.(?:includes|indexOf|has)\\(`,
].map((form) => new RegExp(form));
const OBJECTS_AND_LIST = [OBJECT, 'src/brewers/agent.ts', 'src/brewers/agents.ts'];
const comparing = (files: readonly Source[]): string[] =>
  files
    .filter(({ path }) => !OBJECTS_AND_LIST.some((each) => path.startsWith(each)))
    .filter(({ text }) => KIND_COMPARED.some((form) => form.test(text)))
    .map(({ path }) => path);

describe('the kind of an agent', () => {
  it('is compared by no code in src/ outside the agent objects and their list', () => {
    for (const text of [
      "if (agent.kind === 'claude') return;",
      "tools.find(({ name }) => name === 'claude');",
      "case 'claude-code':",
      "if ('claude' !== kind) return;",
      'tools.find(({ name }) => name === claudeAgent.name);',
      'if (claudeAgent.name === agent.kind) return;',
      'if (agent.kind !== CLAUDE_KIND.kind) return;',
      'if (CLAUDE_KIND.kind == kind) return;',
      'case CLAUDE_KIND.kind:',
      "const program = programOf('claude');",
      'const program = programOf(CLAUDE_KIND.kind);',
      "if (['claude'].includes(kind)) return;",
      "if (new Set(['other', 'claude']).has(kind)) return;",
      'if (kinds.includes(claudeAgent.name)) return;',
    ]) {
      assert.deepEqual(
        comparing([{ path: 'src/cli/planted.ts', text }]),
        ['src/cli/planted.ts'],
        text,
      );
    }
    for (const text of [
      'const reason = unresumedReason(claudeAgent.name);',
      'const program = programOf(agent.kind);',
      'if (kinds.includes(agent.kind)) return;',
    ]) {
      assert.deepEqual(comparing([{ path: 'src/cli/planted.ts', text }]), [], text);
    }
    assert.deepEqual(comparing(filesUnder('src')), []);
  });
});
