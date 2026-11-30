// `mimic import`: build a mock file from what a project already has.
//   - OpenAPI 3.x / Swagger 2.0 (JSON or YAML): resources from the paths, schemas from components
//   - JSON Schema with $defs/definitions: one resource per entity-like definition
//   - A JS/TS module exporting zod 4 schemas: a live mimic.config.ts that converts them on load
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { parse as parseYaml } from 'yaml';
import { plural, singular } from './infer.js';
import { enableTsHooks } from './ts-hooks.js';

const WRAPPER_KEYS = ['data', 'items', 'results', 'records', 'content', 'entries', 'list', 'rows', 'hits', 'values', 'nodes', 'edges'];

const clone = (v) => structuredClone(v);
const isObj = (v) => v && typeof v === 'object' && !Array.isArray(v);

/** kebab-case plural resource name from a type name: "OrderItem" -> "order-items" */
export function resourceNameFor(typeName) {
  const base = String(typeName).replace(/(Schema|Model|Dto|DTO|Entity|Type|Response|Resource)$/, '') || String(typeName);
  const kebab = base.replace(/([a-z0-9])([A-Z])/g, '$1-$2').replace(/[^A-Za-z0-9]+/g, '-').replace(/^-|-$/g, '').toLowerCase();
  return plural(kebab || 'items');
}

const safeName = (s) => String(s).replace(/[^A-Za-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '') || 'items';

function readDoc(file) {
  const text = fs.readFileSync(file, 'utf8');
  const ext = path.extname(file).toLowerCase();
  try {
    return ext === '.yaml' || ext === '.yml' ? parseYaml(text) : JSON.parse(text);
  } catch (e) {
    throw new Error(`Could not parse ${file}: ${e.message}`);
  }
}

function pointer(doc, ref) {
  if (!ref.startsWith('#/')) return undefined;
  return ref.slice(2).split('/').reduce((o, k) => o?.[decodeURIComponent(k.replace(/~1/g, '/').replace(/~0/g, '~'))], doc);
}

// ---------------------------------------------------------------- schema extraction

/**
 * Turn one schema (inline or a $ref into the document's schema collection) into a self-contained
 * resource schema: the root is inlined, nested refs point into a local $defs holding only what's used.
 */
function makeSchemaExtractor(doc, defsPrefix, warnings) {
  const defs = pointer(doc, defsPrefix.slice(0, -1)) ?? {};
  const defName = (ref) => (ref.startsWith(defsPrefix) ? decodeURIComponent(ref.slice(defsPrefix.length)) : null);

  const deref = (node, seen = new Set()) => {
    while (isObj(node) && typeof node.$ref === 'string') {
      if (seen.has(node.$ref)) break;
      seen.add(node.$ref);
      const target = pointer(doc, node.$ref);
      if (!target) {
        warnings.push(`unresolvable $ref ${node.$ref} (external files aren't supported)`);
        return {};
      }
      node = target;
    }
    return node;
  };

  /** Merge `allOf` parts that are all object schemas into one object (keeps top-level properties visible). */
  const flattenAllOf = (node) => {
    if (!Array.isArray(node?.allOf)) return node;
    const parts = node.allOf.map((p) => flattenAllOf(clone(deref(p))));
    if (!parts.every((p) => isObj(p) && (p.properties || p.type === 'object' || p.required))) return node;
    const { allOf, ...rest } = node;
    const out = { type: 'object', ...rest, properties: { ...(rest.properties ?? {}) }, required: [...(rest.required ?? [])] };
    for (const p of parts) {
      Object.assign(out.properties, p.properties ?? {});
      out.required.push(...(p.required ?? []));
    }
    if (!out.required.length) delete out.required;
    return out;
  };

  const tidy = (node) => {
    if (Array.isArray(node)) return node.forEach(tidy);
    if (!isObj(node)) return;
    delete node.xml;
    if (node['x-faker'] && !node.faker) node.faker = node['x-faker'];
    delete node['x-faker'];
    // OpenAPI 3.0 "nullable" isn't JSON Schema; mocks are more useful without random nulls.
    delete node.nullable;
    if (isObj(node.properties)) {
      for (const [k, v] of Object.entries(node.properties)) {
        if (v?.writeOnly) { // e.g. passwords: accepted on write, never returned
          delete node.properties[k];
          if (Array.isArray(node.required)) node.required = node.required.filter((r) => r !== k);
        }
      }
    }
    for (const v of Object.values(node)) tidy(v);
  };

  return {
    deref,
    flattenAllOf,
    /** returns { schema, typeName } */
    extract(schemaOrRef) {
      const typeName = isObj(schemaOrRef) && typeof schemaOrRef.$ref === 'string' ? defName(schemaOrRef.$ref) : null;
      const root = flattenAllOf(clone(deref(schemaOrRef)));
      // Collect the closure of referenced definitions and rewrite refs to the local $defs.
      const used = new Map();
      const visit = (node) => {
        if (Array.isArray(node)) return node.forEach(visit);
        if (!isObj(node)) return;
        if (typeof node.$ref === 'string') {
          const name = defName(node.$ref);
          if (name !== null) {
            node.$ref = `#/$defs/${name.replace(/~/g, '~0').replace(/\//g, '~1')}`;
            if (!used.has(name) && defs[name]) {
              const d = clone(defs[name]);
              used.set(name, d);
              visit(d);
            }
          } else if (!node.$ref.startsWith('#/$defs/')) {
            const target = pointer(doc, node.$ref);
            if (target) { delete node.$ref; Object.assign(node, clone(target)); visit(node); return; }
            warnings.push(`unresolvable $ref ${node.$ref} (external files aren't supported)`);
            delete node.$ref;
          }
        }
        for (const [k, v] of Object.entries(node)) if (k !== '$ref') visit(v);
      };
      visit(root);
      if (used.size) root.$defs = { ...(root.$defs ?? {}), ...Object.fromEntries(used) };
      tidy(root);
      return { schema: root, typeName };
    },
  };
}

// ---------------------------------------------------------------- OpenAPI

function jsonContent(content) {
  if (!isObj(content)) return undefined;
  const key = ['application/json'].find((k) => content[k]) ?? Object.keys(content).find((k) => /json/i.test(k)) ?? (content['*/*'] ? '*/*' : undefined);
  return key ? content[key]?.schema : undefined;
}

function successSchema(op, doc, isV2) {
  const responses = op?.responses;
  if (!isObj(responses)) return undefined;
  const key = ['200', '201', '2XX', '2xx'].find((k) => responses[k]) ?? Object.keys(responses).find((k) => /^2\d\d$/.test(k)) ?? (responses.default ? 'default' : undefined);
  if (!key) return undefined;
  let res = responses[key];
  if (typeof res?.$ref === 'string') res = pointer(doc, res.$ref);
  return isV2 ? res?.schema : jsonContent(res?.content);
}

function requestSchema(op, doc, isV2) {
  if (isV2) return (op?.parameters ?? []).map((p) => (p.$ref ? pointer(doc, p.$ref) : p)).find((p) => p?.in === 'body')?.schema;
  let body = op?.requestBody;
  if (typeof body?.$ref === 'string') body = pointer(doc, body.$ref);
  return jsonContent(body?.content);
}

function basePathOf(doc, isV2) {
  let p = isV2 ? doc.basePath ?? '' : '';
  if (!isV2 && doc.servers?.[0]?.url) {
    const url = doc.servers[0].url.replace(/\{[^}]+\}/g, (m) => doc.servers[0].variables?.[m.slice(1, -1)]?.default ?? 'x');
    try { p = new URL(url, 'http://placeholder').pathname; } catch { p = ''; }
  }
  return p.replace(/\/+$/, '');
}

export function fromOpenAPI(doc, { count = 20 } = {}) {
  const isV2 = String(doc.swagger ?? '').startsWith('2');
  const warnings = [];
  const ex = makeSchemaExtractor(doc, isV2 ? '#/definitions/' : '#/components/schemas/', warnings);
  const base = basePathOf(doc, isV2);
  const paths = doc.paths ?? {};
  const isParam = (seg) => /^\{.+\}$/.test(seg);
  const segs = (p) => p.split('/').filter(Boolean);

  // Index item paths: "/pets/{id}" -> "/pets"
  const itemOf = new Map();
  for (const p of Object.keys(paths)) {
    const s = segs(p);
    if (s.length >= 1 && isParam(s.at(-1)) && !s.slice(0, -1).some(isParam)) itemOf.set('/' + s.slice(0, -1).join('/'), p);
  }

  const resources = new Map(); // name -> { path, count, idField, schema, _key }
  const seenSchemaKeys = new Map();
  const nestedFKs = [];
  const add = (name, entry, origin) => {
    name = safeName(name);
    const key = entry._key;
    if (key && seenSchemaKeys.has(key)) {
      warnings.push(`skipped ${origin}: returns the same type as "${seenSchemaKeys.get(key)}" (looks like a search/action endpoint)`);
      return null;
    }
    let unique = name;
    for (let i = 2; resources.has(unique); i++) unique = `${name}-${i}`;
    resources.set(unique, entry);
    if (key) seenSchemaKeys.set(key, unique);
    return unique;
  };

  const collectionSchema = (schema, origin) => {
    const top = ex.flattenAllOf(clone(ex.deref(schema)));
    if (top?.type === 'array' || top?.items) return top.items;
    if (isObj(top?.properties)) {
      const arrays = Object.entries(top.properties).filter(([, v]) => {
        const d = ex.deref(v);
        return d?.type === 'array' || d?.items;
      });
      const pick = arrays.find(([k]) => WRAPPER_KEYS.includes(k)) ?? (arrays.length === 1 ? arrays[0] : null);
      if (pick) {
        warnings.push(`${origin} returns { ${pick[0]}: [...], ... }; mimic serves a bare array (the X-Total-Count header carries the total)`);
        return ex.deref(pick[1]).items;
      }
    }
    return undefined;
  };

  const idFieldFor = (schema, itemPath) => {
    const param = itemPath ? segs(itemPath).at(-1).slice(1, -1) : null;
    const props = ex.flattenAllOf(clone(ex.deref(schema)))?.properties ?? {};
    if (param && props[param] && param !== 'id') return param;
    if (props.id || !param) return 'id';
    if (/id$/i.test(param)) return 'id';
    return param;
  };

  const sorted = Object.keys(paths).sort((a, b) => segs(a).length - segs(b).length || a.localeCompare(b));

  // Pass 1: classic REST pairs (/things + /things/{id}) and lone item paths.
  for (const p of sorted) {
    const s = segs(p);
    if (!s.length || s.some(isParam)) continue;
    const item = itemOf.get(p);
    const ops = paths[p] ?? {};
    let schema;
    let origin = `GET ${p}`;
    if (ops.get) schema = collectionSchema(successSchema(ops.get, doc, isV2), origin);
    if (!schema && item && paths[item]?.get) { schema = successSchema(paths[item].get, doc, isV2); origin = `GET ${item}`; }
    if (!schema && ops.post) { schema = requestSchema(ops.post, doc, isV2) ?? successSchema(ops.post, doc, isV2); origin = `POST ${p}`; }
    if (!schema || (!item && !ops.get)) continue;
    if (!item && !ops.get?.responses) continue;
    if (!item) {
      // A list endpoint with no item route: only treat it as a resource if GET returns a list.
      if (!collectionSchema(successSchema(ops.get, doc, isV2), origin)) continue;
    }
    const { schema: resSchema, typeName } = ex.extract(schema);
    if (!isObj(resSchema) || !(resSchema.properties || resSchema.type === 'object')) continue;
    add(s.at(-1), { path: `${base}${p}`, count, idField: idFieldFor(schema, item), schema: resSchema, _key: typeName ?? JSON.stringify(resSchema), _type: typeName }, origin);
  }
  // Lone item paths (/things/{id} with no /things)
  for (const [collection, item] of itemOf) {
    if (paths[collection] || !paths[item]?.get) continue;
    const schema = successSchema(paths[item].get, doc, isV2);
    if (!schema) continue;
    const { schema: resSchema, typeName } = ex.extract(schema);
    if (!isObj(resSchema?.properties)) continue;
    add(segs(collection).at(-1), { path: `${base}${collection}`, count, idField: idFieldFor(schema, item), schema: resSchema, _key: typeName ?? JSON.stringify(resSchema), _type: typeName }, `GET ${item}`);
  }
  // Pass 2: nested collections (/users/{userId}/posts) -> a "posts" resource with a userId link.
  for (const p of sorted) {
    const s = segs(p);
    if (s.length < 3 || isParam(s.at(-1)) || !isParam(s.at(-2))) continue;
    const op = paths[p]?.get;
    const schema = op && collectionSchema(successSchema(op, doc, isV2), `GET ${p}`);
    if (!schema) continue;
    const { schema: resSchema, typeName } = ex.extract(schema);
    const parentSeg = s.at(-3);
    const existing = typeName && seenSchemaKeys.get(typeName);
    const childName = existing ?? add(s.at(-1), { path: `${base}/${safeName(s.at(-1))}`, count: count * 2, idField: 'id', schema: resSchema, _key: typeName ?? JSON.stringify(resSchema), _type: typeName }, `GET ${p}`);
    if (childName) nestedFKs.push({ child: childName, parentSeg, route: p });
  }
  for (const { child, parentSeg, route } of nestedFKs) {
    const parent = [...resources.keys()].find((n) => [n, singular(n)].includes(parentSeg) || [n, singular(n)].includes(singular(parentSeg)));
    const res = resources.get(child);
    if (!parent || !res?.schema?.properties) continue;
    const fk = Object.keys(res.schema.properties).find((k) => new RegExp(`^${singular(parentSeg)}_?id$`, 'i').test(k)) ?? `${singular(parentSeg)}Id`;
    res.schema.properties[fk] = { ...(res.schema.properties[fk] ?? {}), from: parent };
    warnings.push(`${route} is served as ${resources.get(parent).path}/:${resources.get(parent).idField}/${child} (linked through ${child}.${fk})`);
  }

  if (!resources.size) warnings.push('no REST-style collections found (expected paths like /things and /things/{id} returning JSON)');
  return { mock: toMock(resources, doc.info?.title), warnings };
}

// ---------------------------------------------------------------- JSON Schema with $defs

export function fromJsonSchema(doc, { count = 20, fallbackName = 'items' } = {}) {
  const warnings = [];
  const key = doc.$defs ? '$defs' : doc.definitions ? 'definitions' : null;
  const resources = new Map();
  if (!key) {
    resources.set(safeName(fallbackName), { count, schema: clone(doc) });
    return { mock: toMock(resources, doc.title), warnings };
  }
  const ex = makeSchemaExtractor(doc, `#/${key}/`, warnings);
  const defs = doc[key];
  const referenced = new Set(JSON.stringify(defs).match(/"#\/(?:\$defs|definitions)\/[^"]+"/g)?.map((r) => decodeURIComponent(r.slice(1, -1).split('/').pop())) ?? []);
  for (const [name, def] of Object.entries(defs)) {
    const d = ex.flattenAllOf(clone(ex.deref(def)));
    if (!isObj(d?.properties)) continue;
    // Nested value types (Address, Money...) are referenced and have no id: keep them as $defs only.
    if (referenced.has(name) && !d.properties.id) continue;
    const { schema } = ex.extract({ $ref: `#/${key}/${name}` });
    resources.set(resourceNameFor(name), { count, schema });
  }
  if (!resources.size) warnings.push(`no object definitions with properties under ${key}`);
  return { mock: toMock(resources, doc.title), warnings };
}

function toMock(resources, title) {
  const out = {
    $comment: `Imported${title ? ` from "${title}"` : ''} by mimic import. Fields without faker/format get smart defaults from their names: run \`mimic check\` to see them.`,
    seed: 1,
    resources: {},
  };
  for (const [name, r] of resources) {
    const entry = { count: r.count };
    if (r.path && r.path !== `/${name}`) entry.path = r.path;
    if (r.idField && r.idField !== 'id') entry.idField = r.idField;
    entry.schema = r.schema;
    out.resources[name] = entry;
  }
  return out;
}

// ---------------------------------------------------------------- zod modules

const isZod = (v) => v && typeof v === 'object' && '_zod' in v && typeof v.toJSONSchema === 'function';

/** Import a module and find its exported zod schemas: [{ exportName, name, kind: 'object'|'array' }] */
export async function findZodSchemas(file) {
  let mod;
  enableTsHooks();
  try {
    mod = await import(pathToFileURL(path.resolve(file)).href);
  } catch (e) {
    const hint = /\.tsx?$/.test(file)
      ? '\n  Node runs TypeScript by stripping types, so the file (and everything it imports) cannot use path aliases (@/...) or non-erasable syntax (enums, namespaces, parameter properties).\n  Workaround: re-export the schemas from a small file that meets those rules.'
      : '';
    throw new Error(`Could not load ${file}: ${e.message}${hint}`);
  }
  const found = [];
  for (const [exportName, value] of Object.entries(mod)) {
    if (!isZod(value)) continue;
    const json = value.toJSONSchema({ unrepresentable: 'any' });
    const kind = json.type === 'array' ? 'array' : json.type === 'object' || json.properties ? 'object' : null;
    if (!kind) continue;
    found.push({ exportName, name: resourceNameFor(exportName === 'default' ? path.basename(file).replace(/\.\w+$/, '') : exportName), kind });
  }
  return found;
}

/** Source for a live mimic.config.ts/.mjs that converts the zod schemas every time it loads. */
export function zodConfigSource(schemaFile, outFile, schemas, { count = 20 } = {}) {
  let rel = path.relative(path.dirname(path.resolve(outFile)), path.resolve(schemaFile)).split(path.sep).join('/');
  if (!rel.startsWith('.')) rel = `./${rel}`;
  const named = schemas.filter((s) => s.exportName !== 'default');
  const def = schemas.find((s) => s.exportName === 'default');
  const imports = [def && 'schemaDefault', named.length && `{ ${named.map((s) => s.exportName).join(', ')} }`].filter(Boolean).join(', ');
  const ref = (s) => (s.exportName === 'default' ? 'schemaDefault' : s.exportName);
  const lines = schemas.map((s) => `    ${JSON.stringify(s.name)}: { count: ${count}, schema: json(${ref(s)}${s.kind === 'array' ? ', true' : ''}) },`);
  return `// Generated by \`mimic import ${path.basename(schemaFile)}\`. The schemas are converted from zod on every
// load, so the mock always matches your app's types. Add faker/format hints with .meta(), e.g.
//   z.string().meta({ faker: 'person.fullName' })
// Fields without hints get smart defaults from their names (see \`mimic check\`).
import ${imports} from '${rel}';

// zod 4: schema.toJSONSchema(); "any" keeps dates/transforms from throwing.
const json = (schema: any, items = false) => {
  const s = schema.toJSONSchema({ unrepresentable: 'any' });
  return items ? s.items : s;
};

export default {
  seed: 1,
  resources: {
${lines.join('\n')}
  },
};
`;
}

// ---------------------------------------------------------------- entry

/** Detect the source type and build a mock. Returns { kind, mock?, source?, warnings, resources }. */
export async function importSource(file, { count = 20, out } = {}) {
  if (!fs.existsSync(file)) throw new Error(`File not found: ${file}`);
  const ext = path.extname(file).toLowerCase();
  if (['.ts', '.mts', '.js', '.mjs', '.cjs'].includes(ext)) {
    const schemas = await findZodSchemas(file);
    if (!schemas.length) throw new Error(`${file} exports no zod 4 object/array schemas (zod 3 isn't supported: it has no toJSONSchema)`);
    const outFile = out ?? 'mocks/mimic.config.ts';
    return { kind: 'zod', source: zodConfigSource(file, outFile, schemas, { count }), warnings: [], resources: schemas.map((s) => s.name) };
  }
  const doc = readDoc(file);
  if (!isObj(doc)) throw new Error(`${file} is not a JSON/YAML object`);
  if (doc.openapi || doc.swagger) {
    const { mock, warnings } = fromOpenAPI(doc, { count });
    return { kind: doc.swagger ? 'swagger' : 'openapi', mock, warnings, resources: Object.keys(mock.resources) };
  }
  if (doc.$defs || doc.definitions || doc.type || doc.properties) {
    const { mock, warnings } = fromJsonSchema(doc, { count, fallbackName: resourceNameFor(path.basename(file).replace(/\.\w+$/, '').replace(/\.schema$/, '')) });
    return { kind: 'json-schema', mock, warnings, resources: Object.keys(mock.resources) };
  }
  throw new Error(`Don't know how to import ${file}: expected an OpenAPI/Swagger document, a JSON Schema, or a module exporting zod schemas`);
}
