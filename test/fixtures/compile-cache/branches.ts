// A module with branches and functions the fixture test reaches only in part, so node's coverage of
// it has lines, branches and functions both hit and missed.

export const sign = (value: number): string => {
  if (value > 0) return 'positive';
  if (value < 0) return 'negative';
  return 'zero';
};

export const parity = (value: number): string => (value % 2 === 0 ? 'even' : 'odd');

export const unused = (value: number): number => {
  if (value > 10) return value - 10;
  return value + 10;
};
