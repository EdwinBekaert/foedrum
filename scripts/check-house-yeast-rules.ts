// Part of `npm run check`: fails while the session rule files in .claude/rules/house-yeast/ are not
// what `npm run house-yeast:rules` would write (#1380, ADR 1380). It writes nothing. It reads the rules
// folder of this checkout, not of the working folder, as the generator does.

import { checkCheckoutSessionRules, processDeps } from './house-yeast.ts';

process.exitCode = checkCheckoutSessionRules(import.meta.dirname, processDeps);
