// What a brewer's run is recorded to have done: the recorder's limits, what claude's reader puts in
// it, and that an attempt sent back once records both of its runs. The real brewer runner over fakes.
// No process starts.

import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import { claudeAgent } from '../../src/brewers/claude/agent.ts';
import { readClaudeStream } from '../../src/brewers/claude/stream.ts';
import { joinRecords, recordedIn, runRecorder } from '../../src/brewers/run-record.ts';
import {
  assistantLine,
  initLine,
  modelLine,
  resultLine,
  toolResultLine,
  toolUse,
} from '../helpers/claude-stream-lines.ts';
import { eventBuilders } from '../helpers/events.ts';
import { attempt, clean, plan, runnerOf, sendBack } from '../helpers/played-runner.ts';
import {
  batchOf,
  fresh,
  id,
  plan as planRef,
  scheduled,
  worktree,
} from '../helpers/session-events.ts';

const numbered = (count: number, word: string): string[] =>
  Array.from({ length: count }, (_, n) => `${word} ${n}`);

describe('runRecorder', () => {
  it('cuts a long text to its limit in bytes, never in half a character', () => {
    const recorded = runRecorder();
    // Two bytes each, so an odd budget falls inside one.
    recorded.message('é'.repeat(3000));
    recorded.command('é'.repeat(151));
    recorded.file('read', 'é'.repeat(101));

    assert.deepStrictEqual(recorded.record(), {
      changed: [],
      read: [`${'é'.repeat(98)}…`],
      commands: [{ command: `${'é'.repeat(148)}…` }],
      messages: [`${'é'.repeat(998)}…`],
    });
  });

  it('keeps a text at its limit whole', () => {
    const recorded = runRecorder();
    recorded.command('é'.repeat(150));

    assert.deepStrictEqual(recorded.record()?.commands, [{ command: 'é'.repeat(150) }]);
  });

  it('records nothing of an empty command, message or path', () => {
    const recorded = runRecorder();

    assert.equal(recorded.command(' \n '), undefined);
    recorded.message('');
    recorded.file('changed', '');

    assert.equal(recorded.record(), undefined);
  });

  it('leaves out a text that looks like a secret only once its lines are joined', () => {
    const recorded = runRecorder();
    const name = ['pass', 'word'].join('');
    recorded.message(`the ${name}\n= hunter2`);

    assert.deepStrictEqual(recorded.record()?.messages, [
      '[left out: a text that looks like a secret]',
    ]);
  });

  it('keeps the latest of each list', () => {
    const recorded = runRecorder();
    for (const path of numbered(81, 'file')) recorded.file('changed', path);
    for (const command of numbered(41, 'command')) recorded.command(command);
    for (const message of numbered(6, 'message')) recorded.message(message);
    const record = recorded.record();

    assert.deepStrictEqual(record?.changed, numbered(81, 'file').slice(1));
    assert.deepStrictEqual(
      record?.commands.map(({ command }) => command),
      numbered(41, 'command').slice(1),
    );
    assert.deepStrictEqual(record?.messages, numbered(6, 'message').slice(1));
  });

  it('lists a file once, the latest last, and one both read and changed as changed', () => {
    const recorded = runRecorder();
    recorded.file('read', 'a.ts');
    recorded.file('read', 'b.ts');
    recorded.file('read', 'a.ts');
    recorded.file('changed', 'b.ts');
    recorded.file('read', 'b.ts');

    assert.deepStrictEqual(recorded.record(), {
      changed: ['b.ts'],
      read: ['a.ts'],
      commands: [],
      messages: [],
    });
  });
});

describe('the records of runs that followed one another', () => {
  const record = (word: string) => ({
    changed: [`${word}.ts`],
    read: [`${word}.md`],
    commands: [{ command: word, ended: 'succeeded' as const }],
    messages: [word],
  });

  it('joins them oldest first, past a run that recorded nothing', () => {
    assert.deepStrictEqual(joinRecords([record('one'), undefined, record('two')]), {
      changed: ['one.ts', 'two.ts'],
      read: ['one.md', 'two.md'],
      commands: [
        { command: 'one', ended: 'succeeded' },
        { command: 'two', ended: 'succeeded' },
      ],
      messages: ['one', 'two'],
    });
    assert.equal(joinRecords([undefined]), undefined);
  });

  it('are those of the earlier attempts of the step in one worktree', () => {
    const finished = (n: number, word: string) =>
      eventBuilders['step.finished']({
        ...planRef(n),
        outcome: { kind: 'failed', retryable: true, reason: 'crashed' },
        runRecord: record(word),
      });
    const own = (n: number, word: string) => [...fresh(n).slice(0, 2), finished(n, word)];
    const batch = batchOf([
      ...own(1, 'one'),
      ...own(2, 'two'),
      scheduled(3),
      eventBuilders['step.started']({
        ...planRef(3),
        session: {
          id: id(3),
          agent: 'claude_api',
          worktree: worktree(1).path,
          workingCopyOf: 1,
        },
      }),
      finished(3, 'three'),
    ]);
    const step = batch.steps.get('plan');
    assert.ok(step);

    assert.deepStrictEqual(recordedIn(step, 1, 4)?.messages, ['one', 'three']);
    assert.deepStrictEqual(recordedIn(step, 1, 3)?.messages, ['one']);
  });
});

describe("claude's reader records", () => {
  const cwd = resolve('work', 'tree');
  const read = (lines: readonly string[], worktreeAt: string | undefined = cwd) => {
    const reader = readClaudeStream(
      { sessionId: id(1), tools: ['Read'], worktree: worktreeAt },
      new Date(0),
    );
    for (const line of [initLine(['Read'], id(1)), ...lines]) reader.read(line, new Date(0));
    return reader.record?.();
  };
  const called = (callId: string, file: string, name = 'Edit') =>
    assistantLine(`m-${callId}`, [toolUse(callId, name, { file_path: file })]);

  it("no message of a helper or of claude's own as what the run said last", () => {
    const record = read([
      assistantLine('m1', [{ type: 'text', text: 'a helper says' }], { parent_tool_use_id: 't0' }),
      modelLine('m2', '<synthetic>'),
      assistantLine('m3', [{ type: 'text', text: 'the run says' }]),
    ]);

    assert.deepStrictEqual(record?.messages, ['the run says']);
  });

  it('no file outside the worktree, of a failed call or of a call with no answer', () => {
    const record = read([
      called('t1', resolve(cwd, '..', 'outside.ts')),
      toolResultLine('t1'),
      called('t2', 'failed.ts'),
      toolResultLine('t2', true),
      called('t3', 'unanswered.ts'),
      called('t4', 'done.ts'),
      toolResultLine('t4'),
    ]);

    assert.deepStrictEqual(record?.changed, ['done.ts']);
    assert.deepStrictEqual(record?.read, []);
  });

  it('no file for a run with no worktree to make its path relative to', () => {
    const reader = readClaudeStream({ sessionId: id(1), tools: ['Read'] }, new Date(0));
    for (const line of [initLine(['Read'], id(1)), called('t1', 'a.ts'), toolResultLine('t1')]) {
      reader.read(line, new Date(0));
    }

    assert.equal(reader.record?.(), undefined);
  });
});

describe('an attempt that succeeded', () => {
  it('keeps no record of its run', async () => {
    const lines = [
      initLine(['Read']),
      assistantLine('m1', [{ type: 'text', text: 'the run says' }]),
      resultLine(),
    ];
    const { runner } = runnerOf(claudeAgent, plan(), [{ lines, result: clean }]);

    const end = await runner.start(attempt).ended;

    assert.equal(end.ending.kind, 'succeeded');
    assert.equal(end.runRecord, undefined);
  });
});

describe('an attempt sent back once', () => {
  it('records what both of its runs did', async () => {
    const play = (text: string, isError: boolean) => ({
      lines: [
        initLine(['Read']),
        assistantLine(text, [{ type: 'text', text }]),
        resultLine(isError ? { is_error: true, result: 'the tool broke' } : {}),
      ],
      result: isError ? { exitCode: 1, stderr: '' } : clean,
    });
    const { runner, starts } = runnerOf(
      claudeAgent,
      plan({ sendBack: sendBack('npm run typecheck', 'typecheck') }),
      [play('the first run', false), play('the second run', true)],
      { failingCheck: true },
    );

    const end = await runner.start(attempt).ended;

    assert.equal(starts.length, 2);
    assert.equal(end.ending.kind, 'failed');
    assert.deepStrictEqual(end.runRecord?.messages, ['the first run', 'the second run']);
  });
});
