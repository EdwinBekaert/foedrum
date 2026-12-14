// Test file names for a run whose command line is long (#1856).

/**
 * `count` test file names of 46 characters each: 1000 of them take about 47,000 characters of a
 * command line, past what Windows allows; 300 take about 14,100.
 */
export const manyFiles = (count: number): string[] =>
  Array.from(
    { length: count },
    (_, index) => `test/unit/a-file-with-a-long-name-${String(index).padStart(4, '0')}.test.ts`,
  );
