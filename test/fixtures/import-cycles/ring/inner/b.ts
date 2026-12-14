// Loads c.ts, which loads a.ts, which loads this file, and leaf.ts, which is in no ring.
import { c } from '../c.ts';
import { leaf } from '../leaf.ts';

export const b = (): number => c() + leaf;
