# mimic: ideas and next steps

Done in v2.1: smart defaults from field names, and `mimic import` for OpenAPI, Swagger, JSON Schema and zod. Everything below is still open, roughly in priority order.

## Planned

### 1. Error and latency simulation
Frontends need to exercise their loading, empty and error states.
- `--chaos 0.05`: return a random 500 (or 503 or a timeout) on 5% of requests
- Per-resource `"latency": [100, 800]` and `"errorRate": 0.1` in the mock file
- A `?__status=404` or `X-Mimic-Status: 500` override so one request can force an outcome
- `"auth": "bearer"`: requests without `Authorization` get a 401, and `POST /__login` returns a token
- json-server can't do any of this, and it's cheap to build on the current server

### 2. Optional persistence
- `--persist .mimic/db.json` would write changes after each POST, PUT, PATCH or DELETE and reload them on start
- `POST /__reset` would still regenerate the data from scratch

### 3. OpenAPI export and docs
- `mimic openapi [file]` would write an OpenAPI 3.1 spec from the mock file, covering the CRUD routes, query params and schemas
- `GET /__docs` would serve Swagger UI or Scalar from the server
- The mock would then double as an API contract that frontends can generate clients and types from

### 4. Distribution
- Publish to npm as `mimic-mock` (the name was free when checked on 2026-11-29), so `npx mimic-mock serve` works with no GitHub step
- A Docker image (`ghcr.io/bowlwinkle/mimic`) for docker-compose dev stacks
- Close the four obsolete Dependabot PRs (#10–#13); the packages they bump are gone

## Found while building v2.1

- **Response envelopes.** `import` unwraps `{ data: [...], total }` responses, but the server always returns bare arrays, so an app that reads `res.data` breaks. Add `"envelope": { "data": "data", "total": "total" }` per resource, and have `import` set it automatically when it detects a wrapper.
- **`--watch` only watches the mock file.** Editing a zod schema file that a live `mimic.config.ts` imports doesn't reload, and Node's ESM cache would keep the old module anyway. Watch the whole import graph, and reload in a worker or with cache-busting.
- **Use spec `example` values.** OpenAPI `example` and `examples` are often realistic. They could seed `enum`-like picks for fields that inference can't place, and the same value should never repeat for every record.
- **Request validation.** Return 400 when a POST or PUT body doesn't match the resource schema (opt-in, `--validate`). This catches frontend bugs early.
- **tsconfig path aliases** (`@/models`) in the TS loader hooks. The resolve hook could read `compilerOptions.paths`.
- **More import sources:** `schema.prisma`, plain TypeScript interfaces (no zod), Drizzle/TypeORM entities, GraphQL SDL types.
- **Relation control:** `"from": { "resource": "users", "distribution": "zipf" }` to get realistic skew, so some users have many posts. Also per-parent counts, like 0–5 comments per post. And name aliases, so `authorId`/`ownerId` → users is inferred when the resource is `users`.
- **Faker locales:** `"locale": "de"` for German names, addresses and phone numbers.
- **Inference feedback loop:** `mimic check --write` would bake the inferred generators into the file as explicit `faker`/`format`, to freeze or hand-tune them.

## Maybe later
- A GraphQL endpoint generated from the same resources
- An MCP server so agents can query and change the mock while it runs (the skill + CLI cover most of this today)
- A record/replay proxy: record a real API's responses, then serve them, with mimic filling in the gaps
