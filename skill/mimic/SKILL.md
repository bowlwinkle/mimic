---
name: mimic
description: Spin up a fake REST API, fixture files, or seed data from a JSON Schema + faker mock file using the `mimic` CLI. Use when the user wants mock/fake/dummy data, a stub or mock backend for a frontend, test fixtures, sample JSON, seed data for a dev database or API, or says "mimic". Not for mocking functions inside unit tests (use the test framework's mocks) or for recording real traffic.
---

# mimic: mock APIs and fixture data

`mimic` reads one mock file that lists **resources** (users, orders, and so on), each with a JSON Schema and a record count. It generates realistic, seeded data with faker and then:

- `mimic serve` runs a CORS-enabled CRUD REST API (filtering, sorting, pagination, nested routes)
- `mimic generate` writes JSON or NDJSON fixtures
- `mimic push` sends the records to a real API to seed it

## 0. Make sure the CLI works

Run `mimic --version`. If it isn't found, use `npx -y github:bowlwinkle/mimic` in place of `mimic` in every command below, or ask the user whether to install it globally with `npm i -g github:bowlwinkle/mimic`. It needs Node 20 or newer.

## 1. Work out the data shape. Don't invent it if the code already defines it

Look in this order and stop at the first good source:
1. An existing mock file: `mimic.json`, `mocks/mimic.json`, `.mimic/mimic.json`
2. The code that will consume the API: TypeScript types and interfaces, zod or yup schemas, API client calls (`fetch('/api/...')`, axios, react-query keys), GraphQL or OpenAPI specs, ORM models (Prisma, TypeORM, SQLAlchemy, Django), existing fixture JSON
3. The user's description

Match field names, casing, nesting, id type (number or uuid string) and URL paths exactly to what the consumer expects. That is the whole point of the mock. Ask the user only if none of these sources exist and the request is ambiguous.

## 2. Write the mock file

Default location: `mocks/mimic.json`, or `mimic.json` at the repo root if `mocks/` would be odd there. Template:

```json
{
  "seed": 42,
  "resources": {
    "users": {
      "count": 20,
      "schema": {
        "type": "object",
        "properties": {
          "name":  { "type": "string", "faker": "person.fullName" },
          "email": { "type": "string", "format": "email" },
          "role":  { "enum": ["admin", "member"] }
        }
      }
    },
    "orders": {
      "count": 100,
      "path": "/api/v1/orders",
      "schema": {
        "type": "object",
        "properties": {
          "userId": { "from": "users.id" },
          "total":  { "type": "number", "faker": { "finance.amount": [{ "min": 5, "max": 500, "dec": 2 }] } },
          "items":  { "type": "array", "minItems": 1, "maxItems": 4, "items": { "type": "string", "faker": "commerce.productName" } },
          "placedAt": { "type": "string", "format": "date-time" }
        }
      }
    }
  }
}
```

Rules that matter:
- **ids are automatic.** If a schema has no `id` property, mimic assigns 1..n. Declare `"id": { "type": "string", "format": "uuid" }` only when the consumer expects string ids. Set `"idField": "_id"` on the resource for other id names.
- **Foreign keys use `"from": "resource.field"`** and always point at a real parent record. Child resources also get nested routes such as `GET /users/3/orders`. Cycles are an error.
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

This prints each resource, any errors, and one sample record per resource. Fix every error, then look at the sample: are the values plausible for each field name? Change the faker methods until they are. If it reports a faker v4 name warning, replace that path with the suggested one.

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
