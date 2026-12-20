import type { MapRead } from '../../src/checks/test-map.ts';
import type { Docs } from '../../src/engine/docs-step.ts';
import type { TestMap } from '../../src/schemas/test-map.ts';
import { areaModule } from './test-map-module.ts';

/** A test map as it is read, with `part` as its docs part, or without one. */
export const docsMapOf = (part?: Docs): MapRead => ({
  kind: 'map',
  map: {
    derivedFrom: { globs: ['**/package.json'], paths: ['package.json'] },
    modules: [areaModule('api', ['test/**']).module],
    ...(part === undefined ? {} : { docs: part }),
  } as unknown as TestMap,
});
