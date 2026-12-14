// Loads the ring, and only c.ts's import type comes back: not in it.
import { a } from './a.ts';

export type Tail = number;
export const tail = a;
