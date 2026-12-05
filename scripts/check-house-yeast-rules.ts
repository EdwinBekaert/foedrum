// Part of `npm run check`: fails while the session rule files in .claude/rules/house-yeast/ are not
// what `npm run house-yeast:rules` would write (#1380, ADR 1380). It writes nothing. It reads the rules
// folder of this checkout, not of the working folder, as the generator does.

import { join, sep } from 'node:path';
import { checkSessionRules, processDeps } from './house-yeast.ts';

const rules = join(import.meta.dirname, '..', '.foedrum', 'house-yeast')
  .split(sep)
  .join('/');
process.exitCode = checkSessionRules(rules, processDeps);
