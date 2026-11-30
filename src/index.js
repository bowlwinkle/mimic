export { readMockFile, normalize } from './load.js';
export { buildDataset, analyze, listFakers, resolveFakerPath, faker } from './generate.js';
export { createMockServer, query } from './server.js';
export { push } from './push.js';
export { importSource } from './import.js';
export { inferField } from './infer.js';

/** Identity helper so `mimic.config.ts` files get types. */
export const defineMock = (mock) => mock;

import { readMockFile } from './load.js';
import { buildDataset } from './generate.js';

/** Convenience: generate data straight from a mock file. */
export async function generateFromFile(file, opts) {
  return (await buildDataset(await readMockFile(file), opts)).data;
}
