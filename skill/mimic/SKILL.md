---
name: mimic
description: Spin up a fake REST API, fixture files, or seed data with the `mimic` CLI, from an existing OpenAPI/Swagger spec, zod schemas, JSON Schema, or a small hand-written mock file. Use when the user wants mock/fake/dummy data, a stub or mock backend for a frontend, test fixtures, sample JSON, seed data for a dev database or API, or says "mimic". Not for mocking functions inside unit tests (use the test framework's mocks) or for recording real traffic.
---

# mimic: mock APIs and fixture data

`mimic` reads one mock file that lists **resources** (users, orders, and so on), each with a JSON Schema and a record count. `mimic import` can create that file from an OpenAPI spec, zod schemas or JSON Schema. mimic generates realistic, seeded data, choosing values from field names when the schema doesn't say, and then:

- `mimic serve` runs a CORS-enabled CRUD REST API (filtering, sorting, pagination, nested routes)
- `mimic generate` writes JSON or NDJSON fixtures
- `mimic push` sends the records to a real API to seed it

## 0. Make sure the CLI works

Run `mimic --version`. If it isn't found, use `npx -y github:bowlwinkle/mimic` in place of `mimic` in every command below, or ask the user whether to install it globally with `npm i -g github:bowlwinkle/mimic`. It needs Node 24 or newer.

## 1. Start from what the project already has

Look in this order and use the first good source:

1. **An existing mock file**: `mimic.json`, `mimic.config.ts`, `mocks/mimic.json`, `mocks/mimic.config.ts`, `.mimic/mimic.json`. Edit it; don't start over.
2. **An OpenAPI/Swagger spec** (`openapi.yaml`, `swagger.json`, `api/*.yaml`; search for `openapi:` or `"swagger"`): run `mimic import <spec>`.
3. **zod 4 schemas** the app uses for its API types: `mimic import <file-exporting-them>.ts`. This writes a live `mocks/mimic.config.ts` that stays in sync with the app. If a schema file can't load (path aliases, enums), make a tiny file that re-exports just the schemas and import that.
4. **A JSON Schema file** with `$defs`: `mimic import schema.json`.
5. **Otherwise, read the consumer code**: TypeScript types, API client calls (`fetch('/api/...')`, axios, react-query keys), ORM models (Prisma, TypeORM, SQLAlchemy, Django), existing fixtures. Write the mock file by hand (step 2).
6. **The user's description.** Ask only if none of the above exist and the request is ambiguous.

`mimic import` prints what it decided: wrapped responses, skipped search endpoints, nested routes. Check those decisions against how the app actually calls the API, and adjust `path` or `count` in the generated file if needed.

Match field names, casing, nesting, id type (number or uuid string) and URL paths exactly to what the consumer expects. That is the whole point of the mock.

## 2. Write (or touch up) the mock file

Default location: `mocks/mimic.json`. **Smart defaults do most of the work.** Fields named `firstName`, `email`, `createdAt`, `price`, `city`, `avatarUrl`, `description`, and the like get realistic values automatically. `userId`/`tagIds`-style fields link to the `users`/`tags` resource. So a plain schema is often enough:

```json
{
  "seed": 42,
  "resources": {
    "users": {
      "count": 20,
      "schema": {
        "type": "object",
        "properties": {
          "name":  { "type": "string" },
          "email": { "type": "string" },
          "role":  { "enum": ["admin", "member"] },
          "createdAt": { "type": "string" }
        }
      }
    },
    "orders": {
      "count": 100,
      "path": "/api/v1/orders",
      "schema": {
        "type": "object",
        "properties": {
          "userId": { "type": "integer" },
          "total":  { "type": "number" },
          "items":  { "type": "array", "minItems": 1, "maxItems": 4, "items": { "type": "string", "faker": "commerce.productName" } },
          "placedAt": { "type": "string", "format": "date-time" }
        }
      }
    }
  }
}
```

Add an explicit `faker` (or `enum`/`format`) **only** where the name is ambiguous or the inferred value is wrong for this domain. Examples: `items` above, a `status` field (always use an `enum`), or `name` on a resource whose type mimic can't tell (it falls back to random words).

Rules that matter:
- **ids are automatic.** If a schema has no `id` property, mimic assigns 1..n. Declare `"id": { "type": "string", "format": "uuid" }` only when the consumer expects string ids. Set `"idField": "_id"` on the resource for other id names.
- **Foreign keys:** `<thing>Id` fields link to a `things` resource automatically. Use `"from": "resource.field"` when the name doesn't match (for example `authorId` → `users`). Linked fields always point at real parent records, and children also get nested routes such as `GET /users/3/orders`. Explicit `from` cycles are an error; inferred links that would make a cycle are skipped.
- **Use `enum` for fixed sets of values**, not `pattern`.
- **Never guess faker paths.** Run `mimic fakers <word>` (for example `mimic fakers price`) to find real ones. To pass arguments, use the object form `{ "module.method": [args] }`.
- `format` (`email`, `uri`, `uuid`, `date-time`, `date`, `ipv4`, `hostname`) already produces realistic values without faker.
- `minimum`/`maximum` bound integers and numbers, including `faker: "number.int"`.
- All declared properties are generated. `required` isn't needed.
- `"path"` overrides the URL (the default is `/<resource name>`). Use it to match the app's real routes.
- `template` fills in from sibling fields: `{ "type": "string", "template": "#{firstName}.#{lastName}@acme.io" }`.
- Keep counts small (10 to 200) unless the user is testing scale.

The full schema and route details are in [reference.md](reference.md).

## 3. Validate before serving

```bash
mimic check mocks/mimic.json
```

This prints each resource, any errors, **every inferred field** (`users.createdAt → format date-time`, `orders.userId → from users`) and one sample record per resource. Fix every error. Then read the inferred list and the sample: are the values plausible for this domain? Where they aren't, add an explicit `faker`/`enum`/`format` to that field. If it reports a faker v4 name warning, replace that path with the suggested one.

## 4. Use it

**Mock API for a frontend.** Start it in the background (with the Bash tool's `run_in_background`) so it keeps running:

```bash
mimic serve mocks/mimic.json -p 3001 --watch
```

The first stdout line is JSON: `{"mimic":"ready","url":"http://127.0.0.1:3001","resources":[...]}`. Then `curl` one endpoint to confirm it responds. `--watch` reloads when you edit the file, so keep improving the schema while it runs. If the port is busy, choose another (`-p 0` picks any free port).

Point the app at it through its existing env or config mechanism (`VITE_API_URL`, `NEXT_PUBLIC_API_URL`, a dev proxy in `vite.config`/`next.config`, `.env.local`). Prefer a dev-only change, and tell the user exactly what you changed. Never point production config at the mock.

Useful options: `--delay 300` adds latency, `--base /api` adds a prefix to every route, `-n users=500` overrides a count.

**Fixtures:**
```bash
mimic generate mocks/mimic.json -o test/fixtures/db.json         # { users: [...], orders: [...] }
mimic generate mocks/mimic.json -r users -n 5 -o fixtures/users.json   # a bare array
```
Output is deterministic for a given `seed`, so tests can rely on it. Add `--ndjson` for line-delimited output.

**Seeding a real API:**
```bash
mimic push mocks/mimic.json --url http://localhost:8080 --dry-run
mimic push mocks/mimic.json --url http://localhost:8080 -H "Authorization: Bearer $TOKEN"
```
Always run `--dry-run` first. **Get the user's explicit confirmation before pushing to anything other than localhost.** POST leaves out the ids mimic invented, so the backend assigns its own. If the backend's ids differ, `from` relations won't line up. In that case push parents only (`-r users`), or use `--keep-ids` if the API accepts client ids.

## 5. Report back

Tell the user the mock file path, the base URL and the routes. Give one example `curl` and mention that `--watch` is on. Don't paste the generated data unless they ask for it.
