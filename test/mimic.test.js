import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { normalize, readMockFile, buildDataset, createMockServer, query } from '../src/index.js';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const ex = (f) => path.join(ROOT, 'examples', f);

const blogLike = () => normalize({
  seed: 7,
  resources: {
    users: { count: 5, schema: { type: 'object', properties: { name: { type: 'string', faker: 'person.fullName' } } } },
    posts: { count: 20, schema: { type: 'object', properties: { userId: { from: 'users.id' }, title: { type: 'string', faker: 'lorem.sentence' } } } },
  },
});

test('normalize accepts v2, bare schema and legacy shapes', () => {
  assert.deepEqual(blogLike().resources.map((r) => [r.name, r.count, r.path]), [['users', 5, '/users'], ['posts', 20, '/posts']]);
  const bare = normalize({ type: 'object', properties: { a: { type: 'string' } } }, 'widgets');
  assert.equal(bare.resources[0].name, 'widgets');
  assert.equal(bare.resources[0].count, 10);
  const legacy = normalize({ rootPath: '/v1/metrics', amount: 3, schema: { type: 'object' } });
  assert.deepEqual([legacy.resources[0].name, legacy.resources[0].path, legacy.resources[0].count], ['metrics', '/v1/metrics', 3]);
  assert.throws(() => normalize({ resources: { 'bad name': { type: 'object' } } }), /Invalid resource name/);
});

test('generation is reproducible for a seed and different across seeds', async () => {
  const a = await buildDataset(blogLike());
  const b = await buildDataset(blogLike());
  const c = await buildDataset(blogLike(), { seed: 99 });
  assert.deepEqual(a.data, b.data);
  assert.notDeepEqual(a.data.users, c.data.users);
});

test('ids are sequential and relations point at real parents', async () => {
  const { data } = await buildDataset(blogLike(), { counts: { posts: 50 } });
  assert.deepEqual(data.users.map((u) => u.id), [1, 2, 3, 4, 5]);
  assert.equal(data.posts.length, 50);
  const ids = new Set(data.users.map((u) => u.id));
  assert.ok(data.posts.every((p) => ids.has(p.userId)));
  assert.ok(data.users.every((u) => typeof u.name === 'string' && u.name.includes(' ')));
});

test('schema problems are reported together', async () => {
  const def = normalize({
    resources: {
      a: { schema: { type: 'object', properties: { x: { faker: 'nope.nothing' }, y: { from: 'ghosts.id' } } } },
    },
  });
  await assert.rejects(buildDataset(def), (e) => e.problems.length === 2 && /nope\.nothing/.test(e.message) && /ghosts/.test(e.message));
  const cyclic = normalize({
    resources: {
      a: { schema: { type: 'object', properties: { b: { from: 'b.id' } } } },
      b: { schema: { type: 'object', properties: { a: { from: 'a.id' } } } },
    },
  });
  await assert.rejects(buildDataset(cyclic), /Circular/);
});

test('legacy v0.x example files still generate (faker v4 names, draft-04 refs)', async () => {
  for (const f of ['legacy/metrics.cjs', 'legacy/medium-metrics.cjs', 'legacy/complex-metrics.cjs']) {
    const def = await readMockFile(ex(f));
    const { data, warnings } = await buildDataset(def);
    assert.ok(data.metrics.length > 0, f);
    assert.ok(warnings.some((w) => w.includes('faker v4')), f);
  }
});

test('example mock files are valid', async () => {
  for (const f of ['blog.json', 'sources.json', 'shop.config.ts']) {
    const { data } = await buildDataset(await readMockFile(ex(f)));
    assert.ok(Object.values(data).every((rows) => rows.length > 0), f);
  }
});

test('query filters, searches, sorts and paginates', () => {
  const rows = Array.from({ length: 25 }, (_, i) => ({ id: i + 1, n: i % 5, tag: i % 2 ? 'odd' : 'even', nested: { k: `v${i}` } }));
  const q = (s) => query(rows, new URLSearchParams(s));
  assert.equal(q('tag=odd').total, 12);
  assert.equal(q('n_gte=3').total, 10);
  assert.equal(q('nested.k=v3').rows[0].id, 4);
  assert.deepEqual(q('_page=3&_limit=10').rows.map((r) => r.id), [21, 22, 23, 24, 25]);
  assert.equal(q('_sort=-id&_limit=1').rows[0].id, 25);
  assert.deepEqual(q('startIndex=2&endIndex=4').rows.map((r) => r.id), [3, 4]);
  assert.equal(q('q=v24').total, 1);
  assert.throws(() => q('_page=-1'), /non-negative/);
});

test('REST server supports CRUD and nested routes', async () => {
  const mock = await createMockServer(async () => blogLike(), { log: null });
  const { port } = await mock.listen(0);
  const base = `http://127.0.0.1:${port}`;
  const json = async (p, init) => {
    const res = await fetch(base + p, { ...init, headers: { 'Content-Type': 'application/json' } });
    return { status: res.status, headers: res.headers, body: res.status === 204 ? null : await res.json() };
  };
  try {
    const list = await json('/posts?_limit=5');
    assert.equal(list.body.length, 5);
    assert.equal(list.headers.get('x-total-count'), '20');

    const created = await json('/users', { method: 'POST', body: JSON.stringify({ name: 'Ada' }) });
    assert.equal(created.status, 201);
    assert.equal(created.body.id, 6);
    assert.equal((await json('/users', { method: 'POST', body: JSON.stringify({ id: 6 }) })).status, 409);

    assert.equal((await json('/users/6', { method: 'PATCH', body: JSON.stringify({ role: 'admin' }) })).body.role, 'admin');
    assert.deepEqual((await json('/users/6', { method: 'PUT', body: JSON.stringify({ name: 'Bea' }) })).body, { id: 6, name: 'Bea' });
    assert.equal((await json('/users/6', { method: 'DELETE' })).status, 204);
    assert.equal((await json('/users/6')).status, 404);

    const nested = await json('/users/1/posts');
    assert.ok(nested.body.every((p) => p.userId === 1));

    await json('/__reset', { method: 'POST' });
    assert.equal((await json('/users')).body.length, 5);
    assert.equal((await json('/nope')).status, 404);
  } finally {
    await mock.close();
  }
});

test('CLI generate prints JSON for one resource', () => {
  const out = execFileSync(process.execPath, [path.join(ROOT, 'bin/mimic.js'), 'generate', ex('blog.json'), '-r', 'users', '-n', '3', '-q']);
  const rows = JSON.parse(out);
  assert.equal(rows.length, 3);
  assert.equal(rows[2].id, 3);
});
