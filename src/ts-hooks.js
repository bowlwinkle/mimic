// Make Node's built-in TypeScript support forgiving enough for real projects, for the files
// mimic loads (mock configs and the schema modules they import). Two common breakages:
//   1. package.json says "type": "commonjs" (npm init's default) but the .ts files use import/export
//   2. extensionless relative imports (`import { User } from './models'`) that bundlers allow
// Path aliases (@/...) and non-erasable TS (enums, namespaces) are still unsupported.
import { registerHooks } from 'node:module';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

const TS = /\.(ts|mts|cts|tsx)$/;
const ESM_SYNTAX = /^\s*(import\s[^(]|export\s)/m;
let registered = false;

export function enableTsHooks() {
  if (registered || typeof registerHooks !== 'function') return;
  registered = true;
  registerHooks({
    resolve(specifier, context, nextResolve) {
      try {
        return nextResolve(specifier, context);
      } catch (e) {
        const fromTs = context.parentURL && TS.test(context.parentURL.split('?')[0]);
        if (e.code !== 'ERR_MODULE_NOT_FOUND' || !fromTs || !/^\.\.?\//.test(specifier)) throw e;
        const bare = specifier.replace(/\.js$/, '');
        for (const candidate of [`${bare}.ts`, `${bare}.tsx`, `${bare}/index.ts`, `${specifier}.js`, `${specifier}/index.js`]) {
          try {
            return nextResolve(candidate, context);
          } catch {}
        }
        throw e;
      }
    },
    load(url, context, nextLoad) {
      const file = url.split('?')[0];
      if (url.startsWith('file:') && /\.(ts|tsx)$/.test(file) && !file.includes('/node_modules/')) {
        const source = fs.readFileSync(fileURLToPath(file), 'utf8');
        if (ESM_SYNTAX.test(source)) return nextLoad(url, { ...context, format: 'module-typescript' });
      }
      return nextLoad(url, context);
    },
  });
}
