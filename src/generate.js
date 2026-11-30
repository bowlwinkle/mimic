import { createGenerator, define } from 'json-schema-faker';
import { faker } from '@faker-js/faker';
import { inferField, inferRelationTarget, isUndecided, dropMeaninglessBounds, numericFallback, primaryType, singular } from './infer.js';

// faker.js v4 (what mimic v0.x shipped with) -> @faker-js/faker v10 renames.
// Lets old schemas keep working; `mimic check` reports each rewrite.
const LEGACY_FAKER = {
  'random.uuid': 'string.uuid',
  'random.number': 'number.int',
  'random.float': 'number.float',
  'random.boolean': 'datatype.boolean',
  'random.word': 'lorem.word',
  'random.words': 'lorem.words',
  'random.alphaNumeric': 'string.alphanumeric',
  'random.arrayElement': 'helpers.arrayElement',
  'random.image': 'image.url',
  'name.findName': 'person.fullName',
  'name.firstName': 'person.firstName',
  'name.lastName': 'person.lastName',
  'name.jobTitle': 'person.jobTitle',
  'name.jobType': 'person.jobType',
  'name.jobArea': 'person.jobArea',
  'name.prefix': 'person.prefix',
  'name.suffix': 'person.suffix',
  'name.title': 'person.jobTitle',
  'address.zipCode': 'location.zipCode',
  'address.city': 'location.city',
  'address.cityName': 'location.city',
  'address.streetAddress': 'location.streetAddress',
  'address.streetName': 'location.street',
  'address.country': 'location.country',
  'address.countryCode': 'location.countryCode',
  'address.state': 'location.state',
  'address.stateAbbr': 'location.state',
  'address.latitude': 'location.latitude',
  'address.longitude': 'location.longitude',
  'company.companyName': 'company.name',
  'company.catchPhrase': 'company.catchPhrase',
  'phone.phoneNumber': 'phone.number',
  'internet.userName': 'internet.username',
  'internet.avatar': 'image.avatar',
  'internet.color': 'color.rgb',
  'commerce.color': 'color.human',
  'finance.account': 'finance.accountNumber',
  'date.between': 'date.between',
  'lorem.lines': 'lorem.lines',
  'image.imageUrl': 'image.url',
};

export function resolveFakerPath(p) {
  let fn = faker;
  for (const part of p.split('.')) {
    fn = fn?.[part];
    if (fn === undefined) return null;
  }
  return typeof fn === 'function' ? fn : null;
}

const SCHEMA_MAPS = ['properties', 'patternProperties', '$defs', 'definitions', 'dependentSchemas'];
const SCHEMA_LISTS = ['allOf', 'anyOf', 'oneOf', 'prefixItems'];
const SCHEMA_SINGLE = ['items', 'additionalProperties', 'not', 'if', 'then', 'else', 'contains', 'propertyNames'];

/** Walk every schema node (not property-name maps) and call visit(node, pointer). */
function walk(node, visit, ptr = '#') {
  if (!node || typeof node !== 'object' || Array.isArray(node)) return;
  visit(node, ptr);
  for (const k of SCHEMA_MAPS) {
    if (node[k] && typeof node[k] === 'object') {
      for (const [name, child] of Object.entries(node[k])) walk(child, visit, `${ptr}/${k}/${name}`);
    }
  }
  for (const k of SCHEMA_LISTS) {
    if (Array.isArray(node[k])) node[k].forEach((child, i) => walk(child, visit, `${ptr}/${k}/${i}`));
  }
  for (const k of SCHEMA_SINGLE) {
    if (Array.isArray(node[k])) node[k].forEach((child, i) => walk(child, visit, `${ptr}/${k}/${i}`));
    else walk(node[k], visit, `${ptr}/${k}`);
  }
}

/**
 * From a JSON pointer, work out the field's name and its naming context (nearest first).
 *   #/properties/author/properties/name  -> { name: 'name', context: ['author'] }
 *   #/properties/tags/items              -> { name: 'tag',  context: ['tags'] }
 */
function fieldAt(ptr) {
  const seg = ptr.split('/').slice(1).map((s) => s.replace(/~1/g, '/').replace(/~0/g, '~'));
  const steps = [];
  for (let i = 0; i < seg.length; i++) {
    if (['properties', 'patternProperties', '$defs', 'definitions'].includes(seg[i]) && i + 1 < seg.length) {
      steps.push({ kind: seg[i] === 'properties' ? 'prop' : 'def', name: seg[++i] });
    } else if (seg[i] === 'items') {
      steps.push({ kind: 'items' });
    }
  }
  const last = steps.at(-1);
  let name = null;
  let ctxSteps = steps.slice(0, -1);
  if (last?.kind === 'prop') name = last.name;
  else if (last?.kind === 'items' && steps.at(-2)?.kind === 'prop') {
    name = singular(steps.at(-2).name);
    ctxSteps = steps.slice(0, -1);
  }
  return { name, context: ctxSteps.filter((s) => s.name).map((s) => s.name).reverse() };
}

const describePatch = (p) =>
  p.from ? `from ${p.from}` : p.format ? `format ${p.format}` : p.pattern ? `pattern ${p.pattern}` : typeof p.faker === 'string' ? p.faker : `${Object.keys(p.faker)[0]}(${JSON.stringify(Object.values(p.faker)[0]).slice(1, -1)})`;

/**
 * Clone a resource schema, upgrade legacy faker paths, infer smart defaults, report problems.
 * Returns { schema, deps, errors, warnings, inferred, candidates }.
 */
export function prepareSchema(resource, allResources, { infer = true } = {}) {
  const resourceNames = allResources.map((r) => (typeof r === 'string' ? r : r.name));
  const resourceObjs = resourceNames.map((name) => ({ name }));
  const schema = structuredClone(resource.schema);
  const deps = new Set();
  const errors = [];
  const warnings = [];
  const inferred = [];
  const candidates = [];
  const where = (ptr) => `${resource.name}: ${ptr}`;

  walk(schema, (node, ptr) => {
    dropMeaninglessBounds(node);
    // Prism / OpenAPI vendor extension
    if (node['x-faker'] !== undefined && node.faker === undefined) { node.faker = node['x-faker']; delete node['x-faker']; }
    // draft-04 `definitions` -> 2020-12 `$defs` (before inference so context names are right)
    if (node.definitions && !node.$defs) { node.$defs = node.definitions; delete node.definitions; }
    if (infer && ptr !== '#' && isUndecided(node, { refinable: true })) {
      const { name, context } = fieldAt(ptr);
      const isOwnId = ptr === `#/properties/${resource.idField}` && primaryType(node) !== 'string';
      if (name && !isOwnId) {
        const target = isUndecided(node) && ['string', 'integer', 'number', undefined].includes(primaryType(node))
          ? inferRelationTarget(name, resourceObjs, resource.name) : null;
        const fallback = inferField(name, node, [...context, resource.name]);
        if (target) candidates.push({ node, ptr, name, target, fallback });
        else if (fallback) {
          Object.assign(node, fallback);
          if (fallback.format === undefined && 'format' in fallback) delete node.format;
          inferred.push({ resource: resource.name, ptr, name, what: describePatch(fallback) });
        }
      }
      if (!isOwnId && !candidates.some((c) => c.node === node)) Object.assign(node, numericFallback(node) ?? {});
    }
    let legacyNumber = false;
    if ('faker' in node) {
      const f = node.faker;
      legacyNumber = f === 'random.number';
      const isCall = f && typeof f === 'object' && !Array.isArray(f);
      const paths = typeof f === 'string' ? [f] : isCall ? Object.keys(f) : [];
      if (!paths.length) errors.push(`${where(ptr)} faker must be "module.method" or { "module.method": [args] }`);
      for (const p of paths) {
        if (resolveFakerPath(p)) continue;
        const alias = LEGACY_FAKER[p];
        if (alias && resolveFakerPath(alias)) {
          warnings.push(`${where(ptr)} faker "${p}" is a faker v4 name; using "${alias}"`);
          if (typeof f === 'string') node.faker = alias;
          else { node.faker = { [alias]: f[p] }; }
        } else {
          errors.push(`${where(ptr)} unknown faker method "${p}" (run \`mimic fakers ${p.split('.')[0]}\`)`);
        }
      }
    }
    // draft-04 style boolean exclusive bounds -> numeric (2020-12)
    for (const [ex, bound] of [['exclusiveMinimum', 'minimum'], ['exclusiveMaximum', 'maximum']]) {
      if (typeof node[ex] === 'boolean') {
        if (node[ex] && typeof node[bound] === 'number') { node[ex] = node[bound]; delete node[bound]; }
        else delete node[ex];
      }
    }
    // number.int / number.float ignore schema bounds unless passed as args
    if (typeof node.faker === 'string' && /^number\.(int|float)$/.test(node.faker)) {
      const step = node.faker === 'number.int' ? 1 : 0;
      const min = node.minimum ?? (typeof node.exclusiveMinimum === 'number' ? node.exclusiveMinimum + step : undefined);
      const max = node.maximum ?? (typeof node.exclusiveMaximum === 'number' ? node.exclusiveMaximum - step : (legacyNumber ? 99999 : undefined));
      if (min !== undefined || max !== undefined) {
        node.faker = { [node.faker]: [{ ...(min !== undefined && { min }), ...(max !== undefined && { max }) }] };
      }
    }
    if (typeof node.$ref === 'string') node.$ref = node.$ref.replace(/^#\/definitions\//, '#/$defs/');
    if (typeof node.from === 'string') {
      const [target] = node.from.split('.');
      if (!resourceNames.includes(target)) errors.push(`${where(ptr)} "from": "${node.from}" refers to unknown resource "${target}"`);
      else if (target === resource.name) errors.push(`${where(ptr)} "from" cannot reference its own resource`);
      else deps.add(target);
    }
  });
  return { schema, deps, errors, warnings, inferred, candidates };
}

/** Would adding the edge from -> to create a cycle in deps? */
function createsCycle(depsByName, from, to) {
  const stack = [to];
  const seen = new Set();
  while (stack.length) {
    const n = stack.pop();
    if (n === from) return true;
    if (seen.has(n)) continue;
    seen.add(n);
    stack.push(...(depsByName.get(n) ?? []));
  }
  return false;
}

function topoSort(resources, depsByName) {
  const order = [];
  const state = new Map();
  const visit = (name, trail) => {
    if (state.get(name) === 'done') return;
    if (state.get(name) === 'visiting') throw new Error(`Circular "from" references: ${[...trail, name].join(' -> ')}`);
    state.set(name, 'visiting');
    for (const d of depsByName.get(name)) visit(d, [...trail, name]);
    state.set(name, 'done');
    order.push(name);
  };
  for (const r of resources) visit(r.name, []);
  return order;
}

// faker returns Date objects for date.*; jsf would String() them. Hand back ISO strings instead.
const fakerISO = new Proxy(faker, {
  get(target, mod) {
    const m = target[mod];
    if (!m || typeof m !== 'object') return m;
    return new Proxy(m, {
      get(t, fn) {
        const f = t[fn];
        if (typeof f !== 'function') return f;
        return (...args) => {
          const out = f.apply(t, args);
          if (out instanceof Date) return out.toISOString();
          if (Array.isArray(out) && out[0] instanceof Date) return out.map((d) => d.toISOString());
          return out;
        };
      },
    });
  },
});

// `from` keyword: pick a value from an already-generated resource.
let relationPool = {};
let idFields = {};
define('from', function (value, _schema, ctx) {
  const [target, field = idFields[target]] = String(value).split('.');
  const rows = relationPool[target];
  if (!rows || rows.length === 0) return null;
  return ctx.random.pick(rows)?.[field] ?? null;
});

/** Throw one readable error listing every schema problem, or return prepared resources. */
export function analyze(def, { infer } = {}) {
  const names = def.resources.map((r) => r.name);
  const useInfer = infer ?? def.infer ?? true;
  const prepared = new Map();
  const errors = [];
  const warnings = [];
  const inferred = [];
  for (const r of def.resources) {
    const p = prepareSchema(r, names, { infer: useInfer });
    prepared.set(r.name, p);
    errors.push(...p.errors);
    warnings.push(...p.warnings);
    inferred.push(...p.inferred);
  }
  // Inferred relations (`userId` -> users) are added only where they don't create a cycle;
  // otherwise the field falls back to a plain inferred value.
  const depsByName = new Map([...prepared].map(([n, p]) => [n, p.deps]));
  for (const r of def.resources) {
    for (const c of prepared.get(r.name).candidates) {
      const patch = createsCycle(depsByName, r.name, c.target) ? c.fallback : { from: c.target };
      if (!patch) continue;
      Object.assign(c.node, patch);
      if ('format' in patch && patch.format === undefined) delete c.node.format;
      if (patch.from) depsByName.get(r.name).add(c.target);
      inferred.push({ resource: r.name, ptr: c.ptr, name: c.name, what: describePatch(patch) });
    }
  }
  const order = errors.length ? names : topoSort(def.resources, depsByName);
  return { prepared, order, errors, warnings, inferred };
}

// Realistic values for standard `format`s (seeded via faker, so still reproducible).
function realisticFormats(refDate) {
  const from = new Date(refDate.getTime() - 2 * 365 * 864e5);
  const dt = () => faker.date.between({ from, to: refDate });
  return {
    'date-time': () => dt().toISOString(),
    date: () => dt().toISOString().slice(0, 10),
    time: () => dt().toISOString().slice(11, 19),
    email: () => faker.internet.email().toLowerCase(),
    uri: () => faker.internet.url(),
    url: () => faker.internet.url(),
    hostname: () => faker.internet.domainName(),
    ipv4: () => faker.internet.ipv4(),
    ipv6: () => faker.internet.ipv6(),
    uuid: () => faker.string.uuid(),
    'future-date-time': () => faker.date.between({ from: refDate, to: new Date(refDate.getTime() + 365 * 864e5) }).toISOString(),
    'future-date': () => faker.date.between({ from: refDate, to: new Date(refDate.getTime() + 365 * 864e5) }).toISOString().slice(0, 10),
    birthdate: () => faker.date.birthdate({ min: 18, max: 80, mode: 'age', refDate }).toISOString().slice(0, 10),
    phone: () => faker.phone.number(),
  };
}

const hashName = (s) => [...s].reduce((h, c) => (Math.imul(h, 31) + c.charCodeAt(0)) | 0, 7) >>> 0;

/**
 * Generate a full dataset: { data: { [resource]: object[] }, warnings }.
 *   seed:   number for reproducible output (default: def.seed ?? 1)
 *   counts: { [resource]: n } overrides
 */
export async function buildDataset(def, { seed, counts = {}, only, infer } = {}) {
  const { prepared, order, errors, warnings } = analyze(def, { infer });
  if (errors.length) {
    const err = new Error(`Schema problems:\n  - ${errors.join('\n  - ')}`);
    err.problems = errors;
    throw err;
  }
  const baseSeed = Number(seed ?? def.seed ?? 1);
  if (!Number.isFinite(baseSeed)) throw new Error(`seed must be a number`);
  // Relative dates (date.past, date.recent...) are anchored to the start of today (UTC)
  // unless the mock pins "refDate", so output is stable for a given seed + day.
  const refDate = def.refDate ? new Date(def.refDate) : new Date(new Date().toISOString().slice(0, 10));
  const byName = new Map(def.resources.map((r) => [r.name, r]));
  const data = {};
  relationPool = data;
  idFields = Object.fromEntries(def.resources.map((r) => [r.name, r.idField]));

  for (const name of order) {
    const resource = byName.get(name);
    const resSeed = (baseSeed + hashName(name)) >>> 0;
    faker.seed(resSeed);
    faker.setDefaultRefDate(refDate);
    const gen = createGenerator({
      alwaysFakeOptionals: true,
      maxDefaultItems: 5,
      ...def.options,
      seed: resSeed,
      formats: { ...realisticFormats(refDate), ...(def.options?.formats ?? {}) },
      extensions: { faker: fakerISO },
    });
    const count = counts[name] ?? resource.count;
    const { schema } = prepared.get(name);
    const rows = [];
    for (let i = 0; i < count; i++) rows.push(await gen.generate(schema));
    data[name] = assignIds(rows, resource, schema);
  }
  relationPool = {};
  if (only) return { data: { [only]: data[only] }, warnings };
  // Preserve declaration order in the output
  return { data: Object.fromEntries(def.resources.map((r) => [r.name, data[r.name]])), warnings };
}

/** Ensure every object row has a unique id so the REST server can address it. */
function assignIds(rows, resource, schema) {
  const { idField } = resource;
  if (!rows.every((r) => r && typeof r === 'object' && !Array.isArray(r))) return rows;
  const idSchema = schema.properties?.[idField];
  const numeric = !idSchema || ['integer', 'number'].includes(idSchema.type);
  if (numeric) return rows.map((r, i) => ({ [idField]: i + 1, ...r, [idField]: i + 1 }));
  const seen = new Set();
  return rows.map((r, i) => {
    let id = r[idField] ?? String(i + 1);
    if (seen.has(id)) id = `${id}-${i + 1}`;
    seen.add(id);
    return { ...r, [idField]: id };
  });
}

/** List faker methods, optionally filtered by "module" or substring. */
export function listFakers(filter = '') {
  const out = [];
  const skip = new Set(['rawDefinitions', 'definitions', 'helpers', '_randomizer', 'faker', 'fakerCore']);
  for (const mod of Object.keys(faker).sort()) {
    if (skip.has(mod) || mod.startsWith('_')) continue;
    const m = faker[mod];
    if (!m || typeof m !== 'object') continue;
    const proto = Object.getPrototypeOf(m);
    const methods = new Set([...Object.keys(m), ...(proto ? Object.getOwnPropertyNames(proto) : [])]);
    for (const fn of [...methods].sort()) {
      if (fn === 'constructor' || fn.startsWith('_') || typeof m[fn] !== 'function') continue;
      const p = `${mod}.${fn}`;
      if (!filter || p.toLowerCase().includes(filter.toLowerCase())) out.push(p);
    }
  }
  return out;
}

export { faker };
