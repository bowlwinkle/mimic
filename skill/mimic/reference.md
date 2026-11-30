# mimic reference

## Mock file shapes

mimic accepts `.json`, `.js`, `.mjs`, `.cjs`, `.ts` and `.mts` files. A JS or TS file can export the object, or a function that returns it. In TypeScript, wrap it in `defineMock(...)` from `mimic-mock` to get types. Use `.ts` only if the project already uses TypeScript; otherwise use JSON.

```jsonc
{
  "seed": 42,                     // optional; output is the same for a given seed (default 1)
  "refDate": "2026-01-01",        // optional; anchor for faker date.past/recent/soon and inferred dates (default: today, UTC)
  "infer": true,                  // optional; smart defaults from field names (default true; CLI: --no-infer)
  "options": { },                 // optional; passed to json-schema-faker (e.g. "optionalsProbability", "maxDefaultItems")
  "resources": {
    "<name>": {
      "count": 10,                // records to generate (default 10)
      "path": "/api/things",      // URL path (default "/<name>")
      "idField": "id",            // id property name (default "id")
      "schema": { /* JSON Schema for ONE record */ }
    },
    "<name2>": { "type": "object", "properties": { } }   // shorthand: the schema itself, count 10
  }
}
```

Also accepted:
- A bare JSON Schema. It becomes one resource named after the file.
- The mimic v0.x `{ rootPath, amount, schema }` format, or an array of those objects.

## Schema keywords

The schema is JSON Schema 2020-12. Draft-04 `definitions` and boolean `exclusiveMinimum` are converted automatically.

| Keyword | Example | Notes |
|---|---|---|
| `faker` | `"faker": "person.fullName"` | Any `@faker-js/faker` v10 method. Find them with `mimic fakers <filter>`. |
| `faker` with args | `"faker": { "number.int": [{ "min": 1, "max": 9 }] }` | The arguments array is spread into the call. |
| `x-faker` | `"x-faker": "person.fullName"` | Same as `faker` (the Prism / OpenAPI vendor-extension spelling). |
| `from` | `"from": "users.id"` | Picks a value from an already generated resource. `"users"` on its own means its idField. |
| `enum` / `const` | `"enum": ["a", "b"]` | Fixed set of values. |
| `format` | `email` `uri` `url` `uuid` `date-time` `date` `time` `ipv4` `ipv6` `hostname` `phone` | Realistic values, no faker key needed. |
| `template` | `"template": "#{first} #{last}"` | Fills in values from sibling properties. |
| `pattern` | `"pattern": "^[A-Z]{3}-\\d{4}$"` | Generates a string from the regex. |
| `minimum`/`maximum` | | Bounds for integers and numbers, including `faker: number.int` / `number.float`. |
| `minItems`/`maxItems`/`uniqueItems` | | Array length and uniqueness. The default max is 5 items. |
| `$ref` + `$defs` | `"$ref": "#/$defs/Address"` | Reusable sub-schemas. |
| `oneOf`/`anyOf`/`allOf`/`if`/`then`/`else` | | Polymorphic records. |

Every declared property is generated, so `required` isn't needed. To make some fields optional, set `"options": { "alwaysFakeOptionals": false }` and list the always-present fields in `required`.

Faker methods that return dates give back ISO 8601 strings.

## Smart defaults (inference)

A field gets an inferred generator only if it has none of `faker`, `enum`, `const`, `pattern`, `template`, `from`, `$ref`, `oneOf`/`anyOf`/`allOf` or `default`, and either no `format` or a purely technical one (`int32`, `int64`, `double`, `byte`, ...). Two generic formats can be made more specific by the name: `uri`/`url` becomes an image for `avatar`/`photo`/`logo`-style names, and `date`/`date-time` becomes a future date for `expiresAt`/`dueDate`-style names.

- **Context matters for `name` and `title`.** The nearest enclosing property, `$defs` name or resource name decides: person (`users`, `author`, `customer`, ...) → full name / job title; company → company name; product → product name; place → city; category/tag → a noun; pet/animal → pet name; anything else → 1–3 random words / a short sentence.
- **Numbers.** Named ranges (`age` 18–90, `price`/`total`/`amount` 1–1000 with 2 decimals, `rating` 1–5, `quantity` 1–10, `likes`/`views`/`*Count` 0–5000, `year`, `lat`/`lng`, ...) are intersected with any `minimum`/`maximum` the schema sets. Other bare integers and numbers stay in 0–1000. Bounds of ±2^31 or more (zod's `int()`, some generators) are treated as no bound.
- **Dates.** Fields ending in `At`/`_at`/`On`, or `date`/`time`/`timestamp`, get recent dates (within the 2 years before `refDate`). Names starting with `expires`, `due`, `deadline`, `ends`, `scheduled`, `starts`, `next`, ... get future dates. `dob`/`birthdate` gets an adult birthdate. Names ending in `Date` give `YYYY-MM-DD`.
- **Relations.** `fooId`, `foo_id` and `fooIds` (array items) link to a resource named `foo`/`foos`/`fooes`/`fooies` (not the field's own resource). An inferred link is skipped if it would create a dependency cycle; the field then gets a plain value.
- **Ids.** A `<thing>Id` with no matching resource gets a uuid (string) or 1–1000 (integer). The resource's own `id` is still assigned 1..n.

`mimic check` prints every inferred field. Override one by giving it a `faker`/`format`/`enum`.

## Import

```
mimic import <source> [-o out] [-n count-per-resource] [--force]
```

| Source | Detected by | Output (default) |
|---|---|---|
| OpenAPI 3.x / Swagger 2.0 | `openapi:` / `swagger:` key, `.json` / `.yaml` / `.yml` | `mocks/mimic.json` |
| JSON Schema | `$defs` / `definitions` / a root `type` | `mocks/mimic.json` |
| zod 4 module | `.ts` / `.mts` / `.js` / `.mjs` exporting zod schemas | `mocks/mimic.config.ts` (live) |

OpenAPI rules:
- A resource is a collection path (`/pets`) with an item path (`/pets/{id}`), or a GET that returns a list. Its schema comes from the GET list items, then the item GET, then the POST body.
- `path` includes the server base path (`servers[0].url` or `basePath`). `idField` is the item path's parameter when the schema has a property with that name (`/user/{username}` → `idField: "username"`), and `id` otherwise.
- `{ data: [...], total }`-style wrappers are unwrapped. mimic serves bare arrays, with `X-Total-Count`.
- A GET returning a list of a type that's already a resource (`/pets/findByStatus`, `/users/search`) is skipped.
- `/parents/{id}/children` becomes a `children` resource. A `parentId` field is added if it's missing, so `GET /parents/:id/children` works.
- `$ref`s are inlined at the root and kept under `$defs` below it. `allOf` of objects is flattened. `writeOnly` properties are dropped. `nullable` is removed (no random nulls). `x-faker` is kept.
- External `$ref`s (other files or URLs) aren't resolved; they are reported.

JSON Schema rules: every object definition becomes a resource (`OrderItem` → `order-items`), except value types, meaning definitions that other definitions reference and that have no `id` (like `Address`). Those stay nested.

zod: the generated config imports your module and calls `schema.toJSONSchema({ unrepresentable: 'any' })` on each load, so dates and transforms don't throw. Add hints with `.meta({ faker: '...' })`. mimic loads `.ts` in projects whose package.json says `"type": "commonjs"`, and resolves extensionless relative imports. Path aliases and non-erasable TypeScript (enums, namespaces) are not supported.

## Server routes

`R` is a resource path such as `/users`. `--base /api` adds a prefix to all of these.

| Method | Path | Behaviour |
|---|---|---|
| GET | `/` | Lists the resources, their counts and the nested routes |
| GET | `R` | List with filters (below). The `X-Total-Count` header holds the total before pagination. |
| POST | `R` | Creates a record. The id is the next integer, or a uuid when ids are strings. Returns 201, or 409 if the id already exists. |
| GET | `R/:id` | A single record, or 404 |
| PUT | `R/:id` | Replaces the record (the id is kept) |
| PATCH | `R/:id` | Shallow-merges the body into the record |
| DELETE | `R/:id` | Returns 204 |
| GET | `Parent/:id/child` | Children whose `from` field points at that parent |
| GET | `/__db` | The whole in-memory database |
| POST | `/__reset` | Regenerates everything from the file and the seed |

List query parameters:
- `field=value`: exact match. Repeat the parameter to OR values. Dot paths such as `author.name=x` work, and so does array membership.
- `field_gte` / `_lte` / `_gt` / `_lt` / `_ne` / `_like`: comparisons. `_like` is a case-insensitive substring match.
- `q=text`: full-text search across the whole record.
- `_sort=field,-other` or `_sort=field&_order=desc`
- `_page=2&_limit=20`, or `_start=0&_end=20`, or `_limit=5`. The v0.x names `page`, `perPage`, `startIndex` and `endIndex` still work.

Data lives in memory. Writes last until the server restarts or `/__reset` is called.

## CLI

```
mimic serve    [file] -p 3000 --host 127.0.0.1 --watch --delay 0 --base /api -n N|name=N -s SEED -q
mimic generate [file] -o out.json -r resource -n N|name=N -s SEED --ndjson --compact
mimic push     [file] --url URL -X POST|PUT|PATCH -H "K: V" --concurrency 4 --dry-run --keep-ids -r resource
mimic check    [file] -s SEED --no-infer
mimic import   <spec|schema|module> -o out -n 20 --force
mimic fakers   [filter]
mimic init     [file] --template blog|sources --force
mimic skill install [--project]
```

When `[file]` is left out, mimic uses the first of these that exists: `mimic.json`, `mimic.config.ts`, `mimic.config.js`, `mimic.config.mjs`, `mocks/mimic.json`, `mocks/mimic.config.ts`, `.mimic/mimic.json`.

## Programmatic use (tests)

```js
import { readMockFile, buildDataset, createMockServer } from 'mimic-mock';

const def = await readMockFile('mocks/mimic.json');
const { data } = await buildDataset(def, { seed: 1, counts: { users: 3 } });

const mock = await createMockServer(() => readMockFile('mocks/mimic.json'), { log: null });
const { port } = await mock.listen(0);   // random free port
// ... run tests against http://127.0.0.1:${port}
await mock.close();
```
