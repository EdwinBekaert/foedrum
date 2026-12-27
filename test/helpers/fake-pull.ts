// A pull request the fake GitHub API (fake-github-api.ts) holds from the start, as a person or a bot
// opened it: defaults the fake answers, and only the fields a test cares about.

import { type FakeApiHeadChecks, type FakeApiPull, headOf } from './fake-github-api.ts';

/** One successful check run. */
export const GREEN_CHECKS: FakeApiHeadChecks = { runs: [{ name: 'unit' }] };

export type FakePullFields = Partial<Omit<FakeApiPull, 'repo' | 'number' | 'checks'>> & {
  /** The checks on its head; by default GREEN_CHECKS. */
  checks?: FakeApiHeadChecks;
};

export const fakePull = (
  repo: string,
  number: number,
  fields: FakePullFields = {},
): FakeApiPull => {
  const { checks = GREEN_CHECKS, ...given } = fields;
  return {
    repo,
    number,
    author: 'zed',
    head: `feature/${number}`,
    base: 'main',
    title: `Pull ${number}`,
    body: '',
    checks: { [given.sha ?? headOf(number)]: checks },
    ...given,
  };
};
