# mimic reference

## Mock file shapes

mimic accepts `.json`, `.js`, `.mjs` and `.cjs` files. A JS file can export the object, or a function that returns it.

```jsonc
{
  "seed": 42,                     // optional; output is the same for a given seed (default 1)
  "refDate": "2026-01-01",        // optional; anchor for faker date.past/recent/soon (default: today, UTC)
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
mimic check    [file] -s SEED
mimic fakers   [filter]
mimic init     [file] --template blog|sources --force
mimic skill install [--project]
```

When `[file]` is left out, mimic uses the first of these that exists: `mimic.json`, `mimic.config.js`, `mimic.config.mjs`, `mocks/mimic.json`, `.mimic/mimic.json`.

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
