![logo](https://user-images.githubusercontent.com/2514697/47020644-ae5edd00-d10e-11e8-959b-05fbb4f0aba9.png)

# mimic

**Describe your data once and get a working fake REST API, fixture files, or a seeded backend in seconds.**

mimic takes one mock file: a list of resources, each with a [JSON Schema](https://json-schema.org/) and a count. You can write the file yourself or **import it from an OpenAPI spec, JSON Schema or zod schemas you already have**. mimic generates realistic, reproducible data with [faker](https://fakerjs.dev/) and [json-schema-faker](https://github.com/json-schema-faker/json-schema-faker). It **picks realistic values from field names** (`email`, `createdAt`, `price`, ...) and links `userId`-style fields to real records. Then you can:

| | |
|---|---|
| `mimic serve` | Run a CRUD REST API with filtering, sorting, pagination, nested routes and CORS |
| `mimic generate` | Write JSON or NDJSON fixtures, the same every time for a given seed |
| `mimic push` | Seed a real API by POSTing (or PUT/PATCHing) every record |

```bash
npx -y github:bowlwinkle/mimic import openapi.yaml   # or schema.json, or src/schemas.ts (zod)
npx -y github:bowlwinkle/mimic serve --watch         # http://127.0.0.1:3000/... every collection in the spec
```

No spec? `mimic init` writes a starter file (users → posts → comments).

Requires Node 24 or newer (26 LTS recommended). Its dependencies are `@faker-js/faker`, `json-schema-faker` and `yaml`.

## Install

```bash
npm i -g github:bowlwinkle/mimic     # or: git clone … && cd mimic && npm i && npm link
mimic --help
```

### Claude Code skill

```bash
mimic skill install            # for you, in ~/.claude/skills/mimic
mimic skill install --project  # for the team, in ./.claude/skills/mimic (commit it)
```

Then ask Claude something like *"give me a mock API for the orders page"*. It reads your types or API client, writes `mocks/mimic.json`, validates it with `mimic check`, starts `mimic serve --watch` in the background and points your dev config at it. See [skill/mimic/SKILL.md](skill/mimic/SKILL.md).

## The mock file

```json
{
  "seed": 42,
  "resources": {
    "users": {
      "count": 10,
      "schema": {
        "type": "object",
        "properties": {
          "name":  { "type": "string", "faker": "person.fullName" },
          "email": { "type": "string", "format": "email" },
          "role":  { "enum": ["admin", "editor", "viewer"] }
        }
      }
    },
    "posts": {
      "count": 30,
      "path": "/api/v1/posts",
      "schema": {
        "type": "object",
        "properties": {
          "userId": { "from": "users.id" },
          "title":  { "type": "string", "faker": "lorem.sentence" },
          "likes":  { "type": "integer", "minimum": 0, "maximum": 500 },
          "publishedAt": { "type": "string", "format": "date-time" }
        }
      }
    }
  }
}
```

- **ids are automatic.** Records get 1..n unless you declare your own `id` (a uuid, for example). Use `idField` for other names such as `_id`.
- **`"from": "users.id"`** creates a real foreign key. It also gives you `GET /users/:id/posts`.
- **`faker`** accepts any [@faker-js/faker](https://fakerjs.dev/api/) method: `"person.fullName"`, or with arguments, `{ "finance.amount": [{ "min": 5, "max": 50 }] }`. List them with `mimic fakers <filter>`.
- **`format`** values such as `email`, `uri`, `uuid`, `date-time` and `date` are realistic without any faker key.
- Everything else is standard JSON Schema: `enum`, `pattern`, `$ref`/`$defs`, `oneOf`, `template`, and so on.

`mimic check` validates the file and prints one sample record per resource. Unknown faker methods, broken `from` references and cycles are all reported together.

### Smart defaults

You don't have to annotate every field. When a field has no `faker`, `format`, `enum` or `pattern`, mimic picks a generator from its name and from what it's the name *of*:

| Field | Generates |
|---|---|
| `firstName`, `last_name`, `email`, `phone`, `username`, `avatarUrl` | person data |
| `name` | a person's name under `users`/`customers`/`author`, a product name under `products`, a company under `company`, a pet name under `pets` |
| `title` | a job title for people, a short sentence otherwise |
| `createdAt`, `updated_at`, `publishedOn` | recent date-times; `expiresAt` and `dueDate` are in the future; `dob` is a birthdate |
| `street`, `city`, `zip`, `country`, `lat`/`lng` | address parts |
| `price`, `total`, `amount` · `age` · `rating` · `quantity` · `likes` | money · 18–90 · 1–5 · 1–10 · counts (inside any bounds you set) |
| `description`, `body`, `bio`, `slug`, `sku`, `currency`, `token`, ... | sensible text and codes |
| `userId`, `user_id`, `tagIds` | **links to the `users` / `tags` resource** (skipped if it would create a cycle) |

`mimic check` lists every inferred field. To override one, give it a `faker` or `format`; to turn inference off, set `"infer": false` in the file or pass `--no-infer`.

## Import what you already have

```bash
mimic import openapi.yaml            # OpenAPI 3.x or Swagger 2.0, JSON or YAML  -> mocks/mimic.json
mimic import schema.json             # JSON Schema; each entity in $defs becomes a resource
mimic import src/schemas.ts          # a module exporting zod 4 schemas          -> mocks/mimic.config.ts
```

- **OpenAPI:** resources come from the *paths* (`/pets` + `/pets/{id}`), so you get the spec's real routes, base path (`servers`) and id params. `$ref`s, `allOf`, `x-faker` and wrapped lists (`{ data: [...] }`) are handled. `writeOnly` fields like passwords are left out of responses. Search/action endpoints (`/pets/findByStatus`) and non-entity types (`Error`) are skipped, and nested routes (`/users/{id}/posts`) become a linked resource. Everything it decided is printed.
- **zod:** mimic writes a *live* `mimic.config.ts` that imports your schemas and converts them each time it loads (`schema.toJSONSchema()`), so the mock always matches the app's types. Add hints with `.meta({ faker: 'person.fullName' })`. It works in `"type": "commonjs"` projects and with extensionless imports; path aliases (`@/...`) and enums aren't supported by Node's TypeScript loader.
- The imported file is an ordinary mock file. Edit counts, add `faker` hints, and commit it.



Full reference: [skill/mimic/reference.md](skill/mimic/reference.md). Examples: [examples/](examples).

## Commands

```bash
mimic serve    [file] -p 3000 --watch --delay 200 --base /api -n users=500
mimic generate [file] -o fixtures/db.json            # several resources -> { users: [...], posts: [...] }
mimic generate [file] -r users -n 5                  # one resource -> bare array, to stdout
mimic push     [file] --url http://localhost:8080 -H "Authorization: Bearer $TOKEN" --dry-run
mimic check    [file]                               # validate, list inferred fields, show a sample
mimic import   openapi.yaml -o mocks/mimic.json -n 50
mimic fakers   price
mimic init     [file] --template blog|sources
```

When `[file]` is left out, mimic uses the first of these that exists: `mimic.json`, `mimic.config.ts`, `mimic.config.js`, `mimic.config.mjs`, `mocks/mimic.json`, `mocks/mimic.config.ts`, `.mimic/mimic.json`.

### Server API

| | |
|---|---|
| `GET /users?role=admin&likes_gte=10&q=ann&_sort=-id&_page=2&_limit=20` | Filter, search, sort and paginate. The `X-Total-Count` header holds the total. |
| `GET /users/1`, `POST /users`, `PUT/PATCH/DELETE /users/1` | Full CRUD, held in memory |
| `GET /users/1/posts` | Nested routes, taken from `from` relations |
| `GET /` · `GET /__db` · `POST /__reset` | Route list · dump the database · regenerate it |

## How it compares (2026)

| Tool | Best at | Where mimic differs |
|---|---|---|
| [json-server](https://github.com/typicode/json-server) | REST over a hand-written `db.json` | mimic *generates* the data, with relations, at any count. `mimic generate` output works as a json-server `db.json`. |
| [Prism](https://github.com/stoplightio/prism) | Mocking an existing **OpenAPI** spec | Data is stateful (a POST shows up in the next GET) and linked across resources. You can start from the spec (`mimic import`) or without one. |
| [Mockoon](https://mockoon.com) | GUI-designed mocks, templated responses | One small JSON file that you or Claude can edit, diff and review |
| [MSW](https://mswjs.io) | Intercepting requests inside the browser or tests | mimic is a real HTTP server any client can call. You can use both. |
| [Mockaroo](https://mockaroo.com) | Hosted data generator with a UI | Local, free, reproducible with a seed, and scriptable |
| Raw `@faker-js/faker` / `jsf` | Data in code | mimic adds resources, relations, ids, a server, seeding and validation |

## TypeScript mock files

Node 24+ runs `.ts` mock files directly, with no build step. Wrap the file in `defineMock` to get autocomplete, and checking of the mock file's own fields (`count`, `path` and so on) and of the main schema keywords:

```ts
// mimic.config.ts
import { defineMock } from 'mimic-mock';

export default defineMock({
  resources: {
    users: { count: 20, schema: { type: 'object', properties: { name: { type: 'string', faker: 'person.fullName' } } } },
  },
});
```

Because it's code, you can share helpers between resources. See [examples/shop.config.ts](examples/shop.config.ts).

## Programmatic use

```js
import { readMockFile, buildDataset, createMockServer } from 'mimic-mock';

const { data } = await buildDataset(await readMockFile('mocks/mimic.json'), { seed: 1 });

const mock = await createMockServer(() => readMockFile('mocks/mimic.json'), { log: null });
const { port } = await mock.listen(0);
// ...tests against http://127.0.0.1:<port>...
await mock.close();
```

## Upgrading from v0.x

- `mimic file -f out.json -s schema.js -a 100` is now `mimic generate schema.js -o out.json -n 100`
- `mimic http -h host -p port -r path -s schema.js` is now `mimic push schema.js --url http://host:port`
- `mimic serve -p 9998 -s schema.js` is now `mimic serve schema.js -p 9998`

Old `{ rootPath, amount, schema }` files still load. faker v4 method names such as `random.uuid` and `name.firstName` are mapped to their current names, with a warning. See [examples/legacy](examples/legacy).

## Development

```bash
npm i && npm test
npm start          # serves examples/blog.json
```

MIT © Lucas Gansberg
