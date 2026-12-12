// A driver lock for engine tests on an in-memory store: held until released, with no file (the
// real lock is tested in driver-lock.test.ts). `recorded` lists the counts it was given for its holder
// file, in the order of the calls.

import type { DriverLock, HolderCounts } from '../../src/engine/driver-lock.ts';

export const fakeLock = (owner = 'driver-1'): DriverLock & { recorded: HolderCounts[] } => {
  let held = true;
  const recorded: HolderCounts[] = [];
  return {
    owner,
    path: 'fake.lock',
    get held() {
      return held;
    },
    recorded,
    record(counts) {
      if (held) recorded.push(counts);
    },
    release() {
      held = false;
    },
  };
};
