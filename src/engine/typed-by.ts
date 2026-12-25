// Who a command was: a person, the Barkeeper on its own (`barkeeper`), or the Barkeeper typing on
// the engineer's word (`once`). Every text that names who decided reads it here.

import type { Surface } from '../schemas/events.ts';

/** Whether the Barkeeper typed the command, on its own or on the engineer's word. */
export function typedByBarkeeper(via: Surface | undefined): boolean {
  return via === 'barkeeper' || via === 'once';
}

/** What a record keeps of the Barkeeper's command; a person's adds nothing to it. */
export function barkeepersVia(via: Surface | undefined): { via?: Surface } {
  return via !== undefined && typedByBarkeeper(via) ? { via } : {};
}

/** Who a sentence about a decision names, where `person` is how it names a person. */
export function decider(person: string, via: Surface | undefined): string {
  if (via === 'barkeeper') return 'the Barkeeper';
  return via === 'once' ? `${person}, typed by the Barkeeper` : person;
}

/** As decider, where the text says next to the name where the command came from. */
export function deciderVia(person: string, via: Surface): string {
  if (via === 'barkeeper') return 'the Barkeeper';
  return `${person} (${via === 'once' ? 'typed by the Barkeeper' : via})`;
}

/** As decider, where the text says `<person> via <surface>`. */
export function deciderBy(person: string, via: Surface): string {
  return typedByBarkeeper(via) ? decider(person, via) : `${person} via ${via}`;
}

/**
 * Who a sentence says did something that it signs with no name, and what follows the act when the
 * Barkeeper did it on the engineer's word.
 */
export function actorOf(via: Surface | undefined): { who: string; word: string } {
  return {
    who: typedByBarkeeper(via) ? 'the Barkeeper' : 'a person',
    word: via === 'once' ? " on the engineer's word" : '',
  };
}

/** As decider, for a brewer's input, which has to tell whose word it holds. */
export function promptDecider(person: string, via: Surface | undefined): string {
  return typedByBarkeeper(via) ? `the Barkeeper${actorOf(via).word}` : person;
}

/** How a terminal line ends for the Barkeeper's command; undefined for a person's own. */
export function barkeeperTail(by: string, via: Surface | undefined): string | undefined {
  if (via === 'barkeeper') return ' by barkeeper';
  return via === 'once' ? ` by ${by}, typed by barkeeper` : undefined;
}
