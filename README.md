![logo](https://user-images.githubusercontent.com/2514697/47020644-ae5edd00-d10e-11e8-959b-05fbb4f0aba9.png)

# mimic

**Describe your data once and get a working fake REST API, fixture files, or a seeded backend in seconds.**

mimic takes one mock file: a list of resources, each with a [JSON Schema](https://json-schema.org/) and a count. It generates realistic, reproducible data with [faker](https://fakerjs.dev/) and [json-schema-faker](https://github.com/json-schema-faker/json-schema-faker), with real foreign keys between resources. Then you can:

| | |
|---|---|
| `mimic serve` | Run a CRUD REST API with filtering, sorting, pagination, nested routes and CORS |
| `mimic generate` | Write JSON or NDJSON fixtures, the same every time for a given seed |
| `mimic push` | Seed a real API by POSTing (or PUT/PATCHing) every record |

```bash
npx -y github:bowlwinkle/mimic init          # writes mimic.json (users → posts → comments)
npx -y github:bowlwinkle/mimic serve --watch # http://127.0.0.1:3000/users, /posts, /users/1/posts ...
```

Requires Node 20 or newer. Its only dependencies are `@faker-js/faker` and `json-schema-faker`.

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

Full reference: [skill/mimic/reference.md](skill/mimic/reference.md). Examples: [examples/](examples).

## Commands

```bash
mimic serve    [file] -p 3000 --watch --delay 200 --base /api -n users=500
mimic generate [file] -o fixtures/db.json            # several resources -> { users: [...], posts: [...] }
mimic generate [file] -r users -n 5                  # one resource -> bare array, to stdout
mimic push     [file] --url http://localhost:8080 -H "Authorization: Bearer $TOKEN" --dry-run
mimic check    [file]
mimic fakers   price
mimic init     [file] --template blog|sources
```

When `[file]` is left out, mimic looks for `mimic.json`, `mimic.config.js`, `mimic.config.mjs`, `mocks/mimic.json` or `.mimic/mimic.json`.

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
| [Prism](https://github.com/stoplightio/prism) | Mocking an existing **OpenAPI** spec | You need no spec, and data is stateful, so a POST shows up in the next GET. |
| [Mockoon](https://mockoon.com) | GUI-designed mocks, templated responses | One small JSON file that you or Claude can edit, diff and review |
| [MSW](https://mswjs.io) | Intercepting requests inside the browser or tests | mimic is a real HTTP server any client can call. You can use both. |
| [Mockaroo](https://mockaroo.com) | Hosted data generator with a UI | Local, free, reproducible with a seed, and scriptable |
| Raw `@faker-js/faker` / `jsf` | Data in code | mimic adds resources, relations, ids, a server, seeding and validation |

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
