import http from 'node:http';
import { randomUUID } from 'node:crypto';
import { analyze, buildDataset } from './generate.js';

const RESERVED = new Set(['_page', '_limit', '_per_page', '_sort', '_order', '_start', '_end', 'q', 'page', 'perPage', 'startIndex', 'endIndex']);
const OPS = ['_gte', '_lte', '_gt', '_lt', '_ne', '_like'];

const getPath = (obj, p) => p.split('.').reduce((o, k) => (o == null ? undefined : o[k]), obj);

function matches(row, key, values) {
  const op = OPS.find((o) => key.endsWith(o));
  const field = op ? key.slice(0, -op.length) : key;
  const v = getPath(row, field);
  return values.some((want) => {
    switch (op) {
      case '_gte': return Number(v) >= Number(want);
      case '_lte': return Number(v) <= Number(want);
      case '_gt': return Number(v) > Number(want);
      case '_lt': return Number(v) < Number(want);
      case '_ne': return String(v) !== want;
      case '_like': return String(v ?? '').toLowerCase().includes(want.toLowerCase());
      default: return Array.isArray(v) ? v.map(String).includes(want) : String(v) === want;
    }
  });
}

/** Filter, search, sort and paginate a collection based on query params. */
export function query(rows, params) {
  let out = rows;
  const keys = new Set([...params.keys()].filter((k) => !RESERVED.has(k)));
  for (const k of keys) out = out.filter((r) => matches(r, k, params.getAll(k)));

  const q = params.get('q');
  if (q) {
    const needle = q.toLowerCase();
    out = out.filter((r) => JSON.stringify(r).toLowerCase().includes(needle));
  }

  const sort = params.get('_sort');
  if (sort) {
    const orders = (params.get('_order') ?? '').split(',');
    const fields = sort.split(',').map((f, i) => {
      const desc = f.startsWith('-') || orders[i] === 'desc';
      return { f: f.replace(/^-/, ''), dir: desc ? -1 : 1 };
    });
    out = [...out].sort((a, b) => {
      for (const { f, dir } of fields) {
        const x = getPath(a, f), y = getPath(b, f);
        if (x === y) continue;
        if (x === undefined) return 1;
        if (y === undefined) return -1;
        return (typeof x === 'number' && typeof y === 'number' ? x - y : String(x).localeCompare(String(y))) * dir;
      }
      return 0;
    });
  }

  const total = out.length;
  const num = (k) => (params.has(k) ? Number(params.get(k)) : undefined);
  const page = num('_page') ?? num('page');
  const limit = num('_limit') ?? num('_per_page') ?? num('perPage');
  const start = num('_start') ?? num('startIndex');
  const end = num('_end') ?? num('endIndex');
  for (const [k, v] of [['page', page], ['limit', limit], ['start', start], ['end', end]]) {
    if (v !== undefined && (!Number.isInteger(v) || v < 0)) throw httpError(400, `"${k}" must be a non-negative integer`);
  }
  if (page !== undefined) {
    const size = limit ?? 10;
    out = out.slice((Math.max(page, 1) - 1) * size, Math.max(page, 1) * size);
  } else if (start !== undefined || end !== undefined) {
    out = out.slice(start ?? 0, end ?? (limit !== undefined ? (start ?? 0) + limit : undefined));
  } else if (limit !== undefined) {
    out = out.slice(0, limit);
  }
  return { rows: out, total };
}

function httpError(status, message) {
  return Object.assign(new Error(message), { status });
}

async function readBody(req) {
  const chunks = [];
  for await (const c of req) chunks.push(c);
  const text = Buffer.concat(chunks).toString('utf8');
  if (!text) return undefined;
  try {
    return JSON.parse(text);
  } catch {
    throw httpError(400, 'Request body must be valid JSON');
  }
}

/** Find top-level `from` relations: [{ child, field, parent, parentField }] */
function relationsOf(def, infer) {
  const { prepared } = analyze(def, { infer });
  const out = [];
  for (const r of def.resources) {
    const props = prepared.get(r.name)?.schema?.properties ?? {};
    for (const [field, s] of Object.entries(props)) {
      if (typeof s?.from !== 'string') continue;
      const [parent, parentField] = s.from.split('.');
      const p = def.resources.find((x) => x.name === parent);
      if (p) out.push({ child: r.name, field, parent, parentField: parentField ?? p.idField });
    }
  }
  return out;
}

/**
 * Create (but don't start) a mock REST server.
 *   load:    async () => normalized definition (re-called on reset/reload)
 *   options: { seed, counts, delay, base, log }
 */
export async function createMockServer(load, { seed, counts, infer, delay = 0, base = '', log = console.log } = {}) {
  let def, db, routes, relations;
  base = base ? `/${base.replace(/^\/+|\/+$/g, '')}` : '';

  async function reset() {
    const nextDef = await load();
    const { data } = await buildDataset(nextDef, { seed, counts, infer });
    def = nextDef;
    db = data;
    routes = def.resources.map((r) => ({ ...r, full: `${base}${r.path}` }));
    relations = relationsOf(def, infer);
    return { def, db };
  }
  await reset();

  const send = (res, status, body, headers = {}) => {
    const payload = body === undefined ? '' : JSON.stringify(body, null, 2);
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', ...headers });
    res.end(payload);
  };

  const nextId = (rows, idField) => {
    const ids = rows.map((r) => r[idField]);
    if (ids.length === 0 || ids.every((x) => typeof x === 'number')) return Math.max(0, ...ids) + 1;
    return randomUUID();
  };

  async function handle(req, res) {
    const url = new URL(req.url, 'http://x');
    const pathname = url.pathname.replace(/\/+$/, '') || '/';
    const method = req.method.toUpperCase();

    if (method === 'OPTIONS') return send(res, 204);

    if (pathname === (base || '/') || pathname === `${base}/__routes`) {
      return send(res, 200, {
        resources: routes.map((r) => ({ name: r.name, path: r.full, count: db[r.name].length })),
        nested: relations.map((rel) => `${routes.find((r) => r.name === rel.parent).full}/:${rel.parentField}/${rel.child}`),
      });
    }
    if (pathname === `${base}/__db` && method === 'GET') return send(res, 200, db);
    if (pathname === `${base}/__reset` && method === 'POST') {
      await reset();
      return send(res, 200, { reset: true, counts: Object.fromEntries(Object.entries(db).map(([k, v]) => [k, v.length])) });
    }

    // Longest matching route prefix wins (so /v1/sources/x doesn't hit /v1)
    const route = [...routes]
      .sort((a, b) => b.full.length - a.full.length)
      .find((r) => pathname === r.full || pathname.startsWith(`${r.full}/`));
    if (!route) throw httpError(404, `No resource at ${pathname}. GET ${base || '/'} lists them.`);

    const rest = pathname.slice(route.full.length).split('/').filter(Boolean).map(decodeURIComponent);
    const rows = db[route.name];
    const { idField } = route;
    const findIndex = (id) => rows.findIndex((r) => String(r?.[idField]) === id);

    if (rest.length === 0) {
      if (method === 'GET') {
        const { rows: page, total } = query(rows, url.searchParams);
        return send(res, 200, page, { 'X-Total-Count': String(total) });
      }
      if (method === 'POST') {
        const body = await readBody(req);
        if (!body || typeof body !== 'object' || Array.isArray(body)) throw httpError(400, 'POST body must be a JSON object');
        if (body[idField] !== undefined && findIndex(String(body[idField])) !== -1) throw httpError(409, `${route.name} ${body[idField]} already exists`);
        const row = { [idField]: body[idField] ?? nextId(rows, idField), ...body };
        rows.push(row);
        return send(res, 201, row, { Location: `${route.full}/${row[idField]}` });
      }
      throw httpError(405, `${method} not allowed on a collection (use GET or POST)`);
    }

    const idx = findIndex(rest[0]);
    if (rest.length === 2) {
      const rel = relations.find((x) => x.parent === route.name && x.child === rest[1]);
      if (!rel || method !== 'GET') throw httpError(404, `No nested resource ${rest[1]} under ${route.name}`);
      if (idx === -1) throw httpError(404, `${route.name} ${rest[0]} not found`);
      const key = rows[idx][rel.parentField];
      const children = db[rel.child].filter((c) => c[rel.field] === key);
      const { rows: page, total } = query(children, url.searchParams);
      return send(res, 200, page, { 'X-Total-Count': String(total) });
    }
    if (rest.length > 2) throw httpError(404, `Unknown path ${pathname}`);
    if (idx === -1) throw httpError(404, `${route.name} ${rest[0]} not found`);

    switch (method) {
      case 'GET':
        return send(res, 200, rows[idx]);
      case 'PUT':
      case 'PATCH': {
        const body = await readBody(req);
        if (!body || typeof body !== 'object' || Array.isArray(body)) throw httpError(400, `${method} body must be a JSON object`);
        const id = rows[idx][idField];
        rows[idx] = method === 'PUT' ? { [idField]: id, ...body, [idField]: id } : { ...rows[idx], ...body, [idField]: id };
        return send(res, 200, rows[idx]);
      }
      case 'DELETE':
        rows.splice(idx, 1);
        return send(res, 204);
      default:
        throw httpError(405, `${method} not allowed`);
    }
  }

  const server = http.createServer(async (req, res) => {
    const started = Date.now();
    res.setHeader('Access-Control-Allow-Origin', req.headers.origin ?? '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PUT,PATCH,DELETE,OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', req.headers['access-control-request-headers'] ?? '*');
    res.setHeader('Access-Control-Expose-Headers', 'X-Total-Count, Location');
    res.setHeader('Vary', 'Origin');
    try {
      if (delay > 0) await new Promise((r) => setTimeout(r, delay));
      await handle(req, res);
    } catch (e) {
      const status = e.status ?? 500;
      if (!res.headersSent) send(res, status, { error: e.message });
      if (status === 500) log?.(`  ! ${e.stack}`);
    } finally {
      log?.(`${req.method} ${req.url} ${res.statusCode} ${Date.now() - started}ms`);
    }
  });

  return {
    server,
    reset,
    get db() { return db; },
    get routes() { return routes; },
    get relations() { return relations; },
    listen(port = 3000, host = '127.0.0.1') {
      return new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(port, host, () => resolve(server.address()));
      });
    },
    close() { return new Promise((r) => server.close(r)); },
  };
}
