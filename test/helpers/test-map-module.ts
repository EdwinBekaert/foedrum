import type { EffectiveModule } from '../../src/checks/test-map.ts';

/** A test map module whose test area is the globs `paths`, with only the fields a test of the area cares about. */
export const areaModule = (name: string, paths: string[]): EffectiveModule => ({
  module: {
    name,
    code: ['src/**'],
    tests: { paths },
    testReport: { format: 'tap', path: `${name}/out.tap` },
    coverage: 'none',
  },
  added: false,
});
