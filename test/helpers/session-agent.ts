// A second agent for the tests of sessions, unlike claude in its command lines, settings, session
// ids, kept sessions and variables, and what a fake ResumeShell gives for claude's. No process starts.

import assert from 'node:assert/strict';
import { join } from 'node:path';
import type { TestContext } from 'node:test';
import type { AgentProgram, SessionOpening } from '../../src/brewers/agent.ts';
import { AGENTS } from '../../src/brewers/agents.ts';
import { claudeAgent } from '../../src/brewers/claude/agent.ts';

/** A session id the second agent takes, which claude, whose ids are UUIDs, does not. */
export const OTHER_ID = 'other-7';

export const sessionAgent = () => {
  /** What it was asked to open, in order. */
  const opened: SessionOpening[] = [];
  /** The session ids it was asked whether it keeps. */
  const looked: string[] = [];
  const agent: AgentProgram = {
    name: 'other',
    permissions: ({ allow, deny }) => ({ allow, deny, tools: ['other-shell'] }),
    login: { names: ['OTHER_HOME'], prefixes: ['OTHER_KEY_'] },
    lastingRefusal: () => false,
    runTask: () => assert.fail('no headless run is started'),
    continueTask: () => assert.fail('no headless run is continued'),
    read: () => assert.fail('no output is read'),
    openSession: (opening) => {
      opened.push(opening);
      const { session, model, effort, firstMessage, rules, settingsFile, cwd, rights, env } =
        opening;
      return {
        args: [
          'talk',
          session.kind,
          session.id,
          model,
          effort,
          ...(firstMessage === undefined ? [] : [firstMessage]),
        ],
        env: { ...env, OTHER_MODE: 'session' },
        settings: {
          file: `${settingsFile}.other`,
          content: { writable_roots: [cwd], may: rights.allow },
        },
        ...(rules === undefined
          ? {}
          : { systemPrompt: { file: `${rules.file}.other`, text: `other: ${rules.text}` } }),
      };
    },
    takesSessionId: (id) => /^other-[0-9]+$/.test(id),
    hasSession: (id, { home, exists }) => {
      looked.push(id);
      return exists(join(home, '.other', id));
    },
    insideSession: (env) => ({
      keepsTerminal: env.OTHER_IN_SESSION === 'yes',
      id: env.OTHER_SESSION,
    }),
    sessionVariables: ['OTHER_IN_SESSION', 'OTHER_SESSION'],
    canServe: () => assert.fail('it is not asked whether it can serve'),
    cannot: () => [],
  };
  return { agent, opened, looked };
};

/**
 * Makes the second agent, with `over` on top, a kind Foedrum knows for the test `t`, beside claude,
 * which stays in use.
 */
export const knowSecondAgent = (t: TestContext, over: Partial<AgentProgram> = {}): void => {
  const known = AGENTS as AgentProgram[];
  const agent = { ...sessionAgent().agent, ...over };
  known.push(agent);
  t.after(() => {
    known.splice(known.indexOf(agent), 1);
  });
};

/**
 * Puts `value` in the field `name` of claude's object for the test `t`, so a test can tell what
 * reads the object from what holds a copy of its own.
 */
export const onClaude = (t: TestContext, name: string, value: unknown): void => {
  const claude = claudeAgent as unknown as Record<string, unknown>;
  const had = Object.hasOwn(claude, name);
  const before = claude[name];
  claude[name] = value;
  t.after(() => {
    if (had) claude[name] = before;
    else delete claude[name];
  });
};

/** What a fake ResumeShell gives for claude's object: claude, on a disk that keeps every session. */
export const claudeOnDisk = {
  agent: claudeAgent,
  disk: { home: '/home/ada', folders: () => ['work'], exists: () => true },
  /** The shell's own lookup of a transcript, which finds every session too. */
  sessionFound: () => true,
};
