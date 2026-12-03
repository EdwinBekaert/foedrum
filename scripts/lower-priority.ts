// Loaded with --import by npm run test:integration and by the coverage runs of /brew-review, which
// cannot load npm test's preload (it refuses process starts): lowers the process's priority
// outside CI, and every process it starts inherits it (scripts/below-normal-priority.ts, #140);
// without coverage, it runs with Node's compile cache (scripts/compile-cache.ts, ADR 0521).

import { lowerOwnPriority } from './below-normal-priority.ts';
import { useOwnCompileCache } from './compile-cache.ts';

lowerOwnPriority(process.env);
useOwnCompileCache(process.env);
