import { randomBytes } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Duplex } from 'node:stream';
import type { TellMachine } from '../../src/brewers/agent.ts';
import { cuedTimers } from './load.ts';

/**
 * A Linux machine whose claude config folder is `dir`, where every address is the person's own
 * socket and each connection takes what is written to it, unless `fails` answers for its address.
 */
export const tellMachine = (dir: string, fails: (address: string) => Error | undefined) => {
  const sessions = join(dir, 'sessions');
  mkdirSync(sessions);
  const written: { address: string; text: string }[] = [];
  const machine: TellMachine = {
    env: { CLAUDE_CONFIG_DIR: dir },
    platform: 'linux',
    home: dir,
    uid: 1000,
    lstat: () => ({ uid: 1000, isSocket: () => true, isSymbolicLink: () => false }),
    connect: (address) => {
      const taken = { address, text: '' };
      written.push(taken);
      const wire = new Duplex({
        read: () => {},
        write: (chunk, _encoding, done) => {
          taken.text += String(chunk);
          done();
        },
      });
      const error = fails(address);
      if (error !== undefined) wire.destroy(error);
      return wire;
    },
    timers: cuedTimers(),
    random: randomBytes,
  };
  /** A session's record, as `sessions/<pid>.json`. */
  const record = (pid: number, sessionId: string, messagingSocketPath: string): void =>
    writeFileSync(
      join(sessions, `${pid}.json`),
      JSON.stringify({ sessionId, messagingSocketPath }),
    );
  return { machine, sessions, written, record };
};
