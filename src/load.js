import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { enableTsHooks } from './ts-hooks.js';

const DEFAULT_COUNT = 10;

/**
 * Read a mock definition from disk (.json, .js, .mjs, .cjs, .ts, .mts).
 * JS modules are re-imported on every call so `serve --watch` picks up edits.
 */
export async function readMockFile(file) {
  const abs = path.resolve(file);
  if (!fs.existsSync(abs)) throw new Error(`File not found: ${file}`);
  const ext = path.extname(abs);
  let raw;
  if (ext === '.json') {
    try {
      raw = JSON.parse(fs.readFileSync(abs, 'utf8'));
    } catch (e) {
      throw new Error(`Invalid JSON in ${file}: ${e.message}`);
    }
  } else if (['.js', '.mjs', '.cjs', '.ts', '.mts'].includes(ext)) {
    if (/\.m?ts$/.test(ext)) enableTsHooks();
    const url = pathToFileURL(abs);
    url.searchParams.set('t', String(fs.statSync(abs).mtimeMs));
    const mod = await import(url.href);
    raw = mod.default ?? mod;
    if (typeof raw === 'function') raw = await raw();
  } else {
    throw new Error(`Unsupported file type "${ext}" (use .json, .js, .mjs, .cjs, .ts or .mts)`);
  }
  return normalize(raw, path.basename(abs, ext));
}

const looksLikeSchema = (v) =>
  v && typeof v === 'object' &&
  ('type' in v || 'properties' in v || '$ref' in v || 'allOf' in v || 'oneOf' in v || 'anyOf' in v);

const nameFromPath = (p) => p.replace(/^\/+|\/+$/g, '').split('/').pop() || 'items';

/**
 * Normalize any supported shape into:
 *   { seed, options, resources: [{ name, path, count, schema, idField }] }
 *
 * Supported shapes:
 *   1. { resources: { users: { count, schema, path?, idField? } | <schema> } }   (mimic v2)
 *   2. A bare JSON Schema                                                      (resource named after the file)
 *   3. { rootPath, amount, schema } or an array of them                        (mimic v0.x, legacy)
 */
export function normalize(raw, fallbackName = 'items') {
  if (!raw || typeof raw !== 'object') throw new Error('Mock definition must be an object');

  let seed = raw.seed;
  let options = raw.options ?? {};
  let entries;

  if (raw.resources && typeof raw.resources === 'object' && !Array.isArray(raw.resources)) {
    entries = Object.entries(raw.resources).map(([name, def]) =>
      looksLikeSchema(def) && !def.schema ? { name, schema: def } : { name, ...def });
  } else if (Array.isArray(raw) || ('rootPath' in raw && 'schema' in raw)) {
    const list = Array.isArray(raw) ? raw : [raw];
    seed = undefined;
    options = {};
    entries = list.map((r) => ({ name: nameFromPath(r.rootPath ?? fallbackName), path: r.rootPath, count: r.amount, schema: r.schema }));
  } else if (looksLikeSchema(raw)) {
    entries = [{ name: fallbackName, schema: raw }];
  } else {
    throw new Error('Unrecognized mock definition: expected { resources: {...} }, a JSON Schema, or a legacy { rootPath, amount, schema } object');
  }

  const resources = entries.map((r) => {
    if (!/^[A-Za-z0-9_-]+$/.test(r.name)) throw new Error(`Invalid resource name "${r.name}" (letters, digits, - and _ only)`);
    if (!looksLikeSchema(r.schema)) throw new Error(`Resource "${r.name}" is missing a schema`);
    const count = r.count ?? DEFAULT_COUNT;
    if (!Number.isInteger(count) || count < 0) throw new Error(`Resource "${r.name}": count must be a non-negative integer`);
    let p = r.path ?? `/${r.name}`;
    if (!p.startsWith('/')) p = `/${p}`;
    return { name: r.name, path: p.replace(/\/+$/, ''), count, schema: r.schema, idField: r.idField ?? 'id' };
  });

  const names = new Set();
  for (const r of resources) {
    if (names.has(r.name)) throw new Error(`Duplicate resource name "${r.name}"`);
    names.add(r.name);
  }
  return { seed, refDate: raw.refDate, infer: raw.infer, options, resources };
}
