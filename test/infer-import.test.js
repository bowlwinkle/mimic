import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { inferField, inferRelationTarget, singular, plural } from '../src/infer.js';
import { normalize, readMockFile, buildDataset, analyze, resolveFakerPath, createMockServer } from '../src/index.js';
import { importSource, resourceNameFor } from '../src/import.js';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const fixture = (f) => path.join(ROOT, 'test', 'fixtures', f);
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'mimic-test-'));
const fakerOf = (p) => (p ? (typeof p.faker === 'string' ? p.faker : p.faker && Object.keys(p.faker)[0]) : null);

test('inferField picks generators from names and context', () => {
  const s = { type: 'string' };
  assert.equal(fakerOf(inferField('firstName', s)), 'person.firstName');
  assert.equal(fakerOf(inferField('last_name', s)), 'person.lastName');
  assert.equal(inferField('email', s).format, 'email');
  assert.equal(inferField('createdAt', s).format, 'date-time');
  assert.equal(inferField('updated_at', s).format, 'date-time');
  assert.equal(inferField('expiresAt', s).format, 'future-date-time');
  assert.equal(inferField('dueDate', s).format, 'future-date');
  assert.equal(inferField('dob', s).format, 'birthdate');
  assert.equal(fakerOf(inferField('name', s, ['users'])), 'person.fullName');
  assert.equal(fakerOf(inferField('name', s, ['products'])), 'commerce.productName');
  assert.equal(fakerOf(inferField('name', s, ['company', 'users'])), 'company.name');
  assert.equal(fakerOf(inferField('title', s, ['employees'])), 'person.jobTitle');
  assert.equal(fakerOf(inferField('title', s, ['posts'])), 'lorem.sentence');
  assert.equal(fakerOf(inferField('avatarUrl', s)), 'image.avatar');
  assert.equal(fakerOf(inferField('externalId', s)), 'string.uuid');
  // numbers respect real bounds and ignore meaningless ones
  assert.deepEqual(inferField('age', { type: 'integer' }).faker, { 'number.int': [{ min: 18, max: 90 }] });
  assert.deepEqual(inferField('likes', { type: 'integer', minimum: 0, maximum: 50 }).faker, { 'number.int': [{ min: 0, max: 50 }] });
  assert.equal(fakerOf(inferField('price', { type: 'number', exclusiveMinimum: 0 })), 'number.float');
  // refines generic formats only with something more specific
  assert.equal(fakerOf(inferField('avatar', { type: 'string', format: 'uri' })), 'image.avatar');
  assert.equal(inferField('website', { type: 'string', format: 'uri' }), null);
  assert.equal(inferField('expiresAt', { type: 'string', format: 'date-time' }).format, 'future-date-time');
});

test('inferField leaves decided or unknown fields alone', () => {
  for (const node of [{ type: 'string', faker: 'lorem.word' }, { enum: ['a'] }, { type: 'string', pattern: 'x' }, { type: 'string', format: 'email' }, { $ref: '#/$defs/X' }, { type: 'boolean' }]) {
    assert.equal(inferField('firstName', node), null, JSON.stringify(node));
  }
  for (const name of ['ethnicity', 'hotel', 'valid', 'status', 'format', 'update']) {
    assert.equal(inferField(name, { type: 'string' }), null, name);
  }
});

test('every faker path the rules can produce exists', () => {
  const names = ['id', 'uuid', 'firstName', 'lastName', 'middleName', 'fullName', 'displayName', 'username', 'password', 'phone', 'avatar', 'photo', 'image', 'website', 'domain', 'ip', 'ipv6', 'userAgent', 'mac', 'street', 'address2', 'city', 'state', 'countryCode', 'country', 'zip', 'lat', 'lng', 'timezone', 'company', 'jobTitle', 'department', 'product', 'bio', 'description', 'body', 'message', 'title', 'slug', 'color', 'hex', 'currency', 'iban', 'bic', 'cardNumber', 'accountNumber', 'isbn', 'version', 'fileName', 'mimeType', 'path', 'sha', 'token', 'jwt', 'gender', 'emoji', 'locale', 'tag', 'name', 'externalId'];
  const contexts = [[], ['users'], ['products'], ['companies'], ['cities'], ['tags'], ['pets']];
  for (const n of names) for (const c of contexts) {
    const p = fakerOf(inferField(n, { type: 'string' }, c));
    if (p) assert.ok(resolveFakerPath(p), `${n} -> ${p}`);
  }
  for (const n of ['age', 'price', 'rating', 'score', 'quantity', 'likes', 'year', 'lat', 'port', 'weight', 'duration', 'position', 'id', 'userId']) {
    const p = fakerOf(inferField(n, { type: 'integer' }));
    assert.ok(p && resolveFakerPath(p), `${n} -> ${p}`);
  }
});

test('relation targets and pluralization', () => {
  const rs = [{ name: 'users' }, { name: 'categories' }, { name: 'order-items' }, { name: 'boxes' }];
  assert.equal(inferRelationTarget('userId', rs, 'posts'), 'users');
  assert.equal(inferRelationTarget('user_id', rs, 'posts'), 'users');
  assert.equal(inferRelationTarget('categoryIds', rs, 'posts'), 'categories');
  assert.equal(inferRelationTarget('orderItemId', rs, 'x'), 'order-items');
  assert.equal(inferRelationTarget('boxId', rs, 'x'), 'boxes');
  assert.equal(inferRelationTarget('userId', rs, 'users'), null);
  assert.equal(inferRelationTarget('authorId', rs, 'posts'), null);
  assert.equal(singular('categories'), 'category');
  assert.equal(plural('box'), 'boxes');
  assert.equal(resourceNameFor('OrderItemSchema'), 'order-items');
});

test('inference fills plain schemas, links ids, avoids cycles, and can be turned off', async () => {
  const def = normalize({
    resources: {
      users: { count: 4, schema: { type: 'object', properties: { firstName: { type: 'string' }, bestFriendId: { type: 'integer' }, favoritePostId: { type: 'integer' } } } },
      posts: { count: 12, schema: { type: 'object', properties: { userId: { type: 'integer' }, title: { type: 'string' }, tagIds: { type: 'array', items: { type: 'integer' } } } } },
      tags: { count: 3, schema: { type: 'object', properties: { name: { type: 'string' } } } },
    },
  });
  const { inferred } = analyze(def);
  assert.ok(inferred.some((i) => i.resource === 'posts' && i.what === 'from users'));
  assert.ok(inferred.some((i) => i.ptr.endsWith('tagIds/items') && i.what === 'from tags'));
  // users.favoritePostId -> posts would create users <-> posts cycle, so it stays a plain number
  assert.ok(!inferred.some((i) => i.resource === 'users' && i.what.startsWith('from')));

  const { data } = await buildDataset(def);
  const userIds = new Set(data.users.map((u) => u.id));
  assert.ok(data.posts.every((p) => userIds.has(p.userId)));
  assert.ok(data.posts.every((p) => p.tagIds.every((t) => t >= 1 && t <= 3)));
  assert.ok(data.users.every((u) => /^[A-Z][a-z]+/.test(u.firstName)));

  const off = await buildDataset(def, { infer: false });
  assert.ok(off.data.posts.some((p) => !userIds.has(p.userId)));
});

test('import OpenAPI: wrapped lists, nested routes, allOf, writeOnly, x-faker, base path', async () => {
  const { mock, warnings, kind } = await importSource(fixture('api.yaml'));
  assert.equal(kind, 'openapi');
  assert.deepEqual(Object.keys(mock.resources), ['users', 'posts']);
  const users = mock.resources.users;
  assert.equal(users.path, '/v1/users');
  assert.deepEqual(Object.keys(users.schema.properties), ['id', 'createdAt', 'firstName', 'email', 'motto', 'address']);
  assert.equal(users.schema.properties.motto.faker, 'company.catchPhrase');
  assert.ok(users.schema.$defs.Address);
  assert.equal(mock.resources.posts.schema.properties.userId.from, 'users');
  assert.ok(warnings.some((w) => w.includes('{ data: [...]')));
  assert.ok(warnings.some((w) => w.includes('/users/search')));

  const dir = tmp();
  const file = path.join(dir, 'mimic.json');
  fs.writeFileSync(file, JSON.stringify(mock));
  const server = await createMockServer(() => readMockFile(file), { log: null });
  const { port } = await server.listen(0);
  try {
    const posts = await (await fetch(`http://127.0.0.1:${port}/v1/users/1/posts`)).json();
    assert.ok(posts.length > 0 && posts.every((p) => p.userId === 1));
    const user = await (await fetch(`http://127.0.0.1:${port}/v1/users/1`)).json();
    assert.match(user.email, /@/);
    assert.equal(user.password, undefined);
  } finally {
    await server.close();
  }
});

test('import JSON Schema $defs: entities become resources, value types stay nested', async () => {
  const { mock } = await importSource(fixture('defs.json'));
  assert.deepEqual(Object.keys(mock.resources), ['customers', 'order-items']);
  const def = normalize(mock);
  const { data } = await buildDataset(def);
  assert.ok(data['order-items'].every((o) => data.customers.some((c) => c.id === o.customerId)));
  assert.equal(typeof data.customers[0].billing.city, 'string');
});

test('import zod: writes a live config that loads in a commonjs-typed folder', async () => {
  const dir = tmp();
  // Simulate a project whose package.json says commonjs while its .ts files use import/export.
  fs.writeFileSync(path.join(dir, 'package.json'), '{ "type": "commonjs" }');
  for (const f of ['schemas.ts', 'money.ts']) fs.copyFileSync(fixture(f), path.join(dir, f));
  fs.symlinkSync(path.join(ROOT, 'node_modules'), path.join(dir, 'node_modules'), 'junction');
  const out = path.join(dir, 'mocks', 'mimic.config.ts');
  const result = await importSource(path.join(dir, 'schemas.ts'), { out, count: 5 });
  assert.equal(result.kind, 'zod');
  assert.deepEqual(result.resources, ['accounts', 'transfers']);
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, result.source);

  const { data } = await buildDataset(await readMockFile(out));
  assert.equal(data.accounts.length, 5);
  assert.match(data.accounts[0].avatar, /portrait|avatar/);
  assert.ok(data.transfers.every((t) => data.accounts.some((a) => a.id === t.accountId)));
  assert.ok(data.transfers.every((t) => typeof t.note === 'string' && t.note.length > 10));
});
