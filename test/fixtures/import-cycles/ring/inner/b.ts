// Loads c.ts, which loads a.ts, which loads this file.
import { c } from '../c.ts';

export const b = (): number => c();
