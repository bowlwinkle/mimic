#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { fileURLToPath } from 'node:url';
import { readMockFile } from '../src/load.js';
import { analyze, buildDataset, listFakers } from '../src/generate.js';
import { createMockServer } from '../src/server.js';
import { push } from '../src/push.js';
import { importSource } from '../src/import.js';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const VERSION = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version;
const DEFAULT_FILES = ['mimic.json', 'mimic.config.ts', 'mimic.config.js', 'mimic.config.mjs', 'mocks/mimic.json', 'mocks/mimic.config.ts', '.mimic/mimic.json'];

const tty = process.stderr.isTTY && !process.env.NO_COLOR;
const c = (code) => (s) => (tty ? `\x1b[${code}m${s}\x1b[0m` : String(s));
const [dim, red, green, yellow, cyan, bold] = [c(2), c(31), c(32), c(33), c(36), c(1)];
const info = (...a) => console.error(...a);

const HELP = `${bold('mimic')} ${VERSION} — fake REST APIs and fixture data from JSON Schema + faker

${bold('Usage')}
  mimic serve    [file] [-p 3000] [--watch] [--delay ms] [--base /api]   Run a CRUD REST API
  mimic generate [file] [-n 100] [-o out.json] [--resource name]        Write data to stdout / a file
  mimic push     [file] --url http://host/api [-H "K: V"] [-X POST]      Seed a real API (--dry-run, --keep-ids)
  mimic check    [file]                                                 Validate a mock file + show a sample
  mimic fakers   [filter]                                               List faker methods (e.g. "person")
  mimic import   <openapi.yaml|schema.json|schemas.ts> [-o out] [-n 20]   Mock file from a spec / zod
  mimic init     [file] [--template blog|sources]                       Write a starter mock file
  mimic skill install [--project]                                       Install the Claude Code skill

${bold('Common options')}
  -n, --count N | name=N   Records per resource (repeatable: -n users=5 -n posts=50)
  -s, --seed N             Seed for reproducible data (default: file "seed" or 1)
  -r, --resource NAME      Only this resource (generate / push)
  --no-infer               Don't guess faker methods / relations from field names
  -q, --quiet              Less logging

[file] defaults to the first of: ${DEFAULT_FILES.join(', ')}
Docs: https://github.com/bowlwinkle/mimic`;

const OPTIONS = {
  count: { type: 'string', short: 'n', multiple: true },
  amount: { type: 'string', short: 'a', multiple: true }, // v0.x alias
  seed: { type: 'string', short: 's' },
  port: { type: 'string', short: 'p' },
  host: { type: 'string' },
  delay: { type: 'string' },
  base: { type: 'string' },
  watch: { type: 'boolean', short: 'w' },
  out: { type: 'string', short: 'o' },
  resource: { type: 'string', short: 'r' },
  ndjson: { type: 'boolean' },
  compact: { type: 'boolean' },
  url: { type: 'string', short: 'u' },
  method: { type: 'string', short: 'X' },
  header: { type: 'string', short: 'H', multiple: true },
  concurrency: { type: 'string' },
  'dry-run': { type: 'boolean' },
  'keep-ids': { type: 'boolean' },
  template: { type: 'string', short: 't' },
  force: { type: 'boolean', short: 'f' },
  project: { type: 'boolean' },
  quiet: { type: 'boolean', short: 'q' },
  infer: { type: 'boolean' },
  help: { type: 'boolean', short: 'h' },
  version: { type: 'boolean', short: 'v' },
};

function fail(msg, code = 1) {
  info(red(`✖ ${msg}`));
  process.exit(code);
}

function findFile(given) {
  if (given) return given;
  const found = DEFAULT_FILES.find((f) => fs.existsSync(f));
  if (!found) fail(`No mock file given and none of ${DEFAULT_FILES.join(', ')} exist.\n  Create one with: mimic init`);
  return found;
}

function parseCounts(values, def) {
  const counts = {};
  for (const v of values ?? []) {
    const m = /^(?:([A-Za-z0-9_-]+)=)?(\d+)$/.exec(v);
    if (!m) fail(`Bad --count "${v}" (use N or resource=N)`);
    const [, name, n] = m;
    if (name) {
      if (!def.resources.some((r) => r.name === name)) fail(`--count: unknown resource "${name}"`);
      counts[name] = Number(n);
    } else {
      for (const r of def.resources) counts[r.name] = Number(n);
    }
  }
  return counts;
}

function int(v, name) {
  if (v === undefined) return undefined;
  const n = Number(v);
  if (!Number.isInteger(n) || n < 0) fail(`--${name} must be a non-negative integer`);
  return n;
}

async function load(file) {
  try {
    return await readMockFile(file);
  } catch (e) {
    fail(e.message);
  }
}

function only(def, name) {
  if (!name) return def;
  const r = def.resources.find((x) => x.name === name);
  if (!r) fail(`Unknown resource "${name}". Available: ${def.resources.map((x) => x.name).join(', ')}`);
  return def;
}

async function build(def, values) {
  try {
    const { data, warnings } = await buildDataset(def, {
      seed: values.seed,
      infer: values.infer,
      counts: parseCounts([...(values.count ?? []), ...(values.amount ?? [])], def),
      only: values.resource,
    });
    if (!values.quiet) warnings.forEach((w) => info(yellow(`! ${w}`)));
    return data;
  } catch (e) {
    fail(e.message);
  }
}

// ---------------------------------------------------------------- commands

async function cmdServe(file, values) {
  file = findFile(file);
  const port = int(values.port ?? process.env.PORT ?? '3000', 'port');
  const host = values.host ?? '127.0.0.1';
  const quiet = values.quiet;
  let warned = false;
  const loadDef = async () => {
    const def = await readMockFile(file);
    if (!warned && !quiet) analyze(def, { infer: values.infer }).warnings.forEach((w) => info(yellow(`! ${w}`)));
    warned = true;
    return def;
  };
  let counts = {};
  try {
    counts = parseCounts([...(values.count ?? []), ...(values.amount ?? [])], await readMockFile(file));
  } catch (e) {
    fail(e.message);
  }

  let mock;
  try {
    mock = await createMockServer(loadDef, {
      seed: values.seed,
      infer: values.infer,
      counts,
      delay: int(values.delay, 'delay') ?? 0,
      base: values.base,
      log: quiet ? null : (line) => info(dim(line)),
    });
  } catch (e) {
    fail(e.message);
  }
  let addr;
  try {
    addr = await mock.listen(port, host);
  } catch (e) {
    fail(e.code === 'EADDRINUSE' ? `Port ${port} is already in use (try -p ${port + 1} or -p 0 for any free port)` : e.message);
  }
  const shownHost = host === '0.0.0.0' || host === '::' ? 'localhost' : host;
  const origin = `http://${shownHost}:${addr.port}`;

  const banner = () => {
    info(`\n${green('●')} ${bold('mimic')} serving ${cyan(file)} at ${bold(origin)}\n`);
    for (const r of mock.routes) info(`  ${cyan(`${origin}${r.full}`)}  ${dim(`${mock.db[r.name].length} records`)}`);
    for (const rel of mock.relations) {
      const parent = mock.routes.find((r) => r.name === rel.parent);
      info(`  ${cyan(`${origin}${parent.full}/:${rel.parentField}/${rel.child}`)}`);
    }
    info(dim(`\n  GET ${mock.routes[0]?.full ?? '/'}?_page=1&_limit=10&_sort=-id&q=text&field=value`));
    info(dim(`  POST ${values.base ?? ''}/__reset regenerates · GET ${values.base ?? ''}/__db dumps everything`));
    if (values.watch) info(dim(`  watching ${file} for changes`));
    info(dim('  Ctrl+C to stop\n'));
  };
  banner();
  // Machine-readable line on stdout so scripts/agents can grab the URL.
  console.log(JSON.stringify({ mimic: 'ready', url: origin, resources: mock.routes.map((r) => r.full) }));

  if (values.watch) {
    let timer;
    fs.watch(path.resolve(file), () => {
      clearTimeout(timer);
      timer = setTimeout(async () => {
        try {
          await mock.reset();
          info(green(`↻ reloaded ${file}`));
          banner();
        } catch (e) {
          info(red(`✖ reload failed, still serving previous data:\n${e.message}`));
        }
      }, 150);
    });
  }
  const stop = () => mock.close().then(() => process.exit(0));
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
}

async function cmdGenerate(file, values) {
  file = findFile(file);
  const def = only(await load(file), values.resource);
  const data = await build(def, values);
  const names = Object.keys(data);
  // One resource -> a bare array; several -> { name: [...] } (json-server db.json compatible)
  const payload = names.length === 1 ? data[names[0]] : data;
  let text;
  if (values.ndjson) {
    const rows = names.length === 1 ? data[names[0]] : names.flatMap((n) => data[n].map((r) => ({ _resource: n, ...r })));
    text = rows.map((r) => JSON.stringify(r)).join('\n') + '\n';
  } else {
    text = JSON.stringify(payload, null, values.compact ? 0 : 2) + '\n';
  }
  if (values.out) {
    fs.mkdirSync(path.dirname(path.resolve(values.out)), { recursive: true });
    fs.writeFileSync(values.out, text);
    if (!values.quiet) info(green(`✔ wrote ${names.map((n) => `${data[n].length} ${n}`).join(', ')} to ${values.out}`));
  } else {
    process.stdout.write(text);
  }
}

async function cmdPush(file, values) {
  file = findFile(file);
  if (!values.url) fail('push needs --url, e.g. --url http://localhost:8080/api');
  const def = only(await load(file), values.resource);
  const data = await build(def, values);
  const headers = {};
  for (const h of values.header ?? []) {
    const i = h.indexOf(':');
    if (i < 1) fail(`Bad header "${h}" (use "Name: value")`);
    headers[h.slice(0, i).trim()] = h.slice(i + 1).trim();
  }
  const method = (values.method ?? 'POST').toUpperCase();
  const targets = def.resources.filter((r) => data[r.name]);
  if (values['dry-run']) {
    for (const r of targets) {
      const t = values.url.includes('{resource}') ? values.url.replaceAll('{resource}', r.name) : `${values.url.replace(/\/+$/, '')}${r.path}`;
      info(`${method} ${t}  ×${data[r.name].length}`);
    }
    info(dim('(dry run — nothing sent)'));
    return;
  }
  let firstErrors = 0;
  const summary = await push(def, data, {
    url: values.url,
    method,
    headers,
    concurrency: int(values.concurrency, 'concurrency') ?? 4,
    keepIds: values['keep-ids'],
    onResult: (r) => {
      if (!r.ok && firstErrors++ < 5) info(red(`  ${r.status || 'ERR'} ${r.url} ${r.error ?? ''}`));
    },
  });
  let failed = 0;
  for (const [name, s] of Object.entries(summary)) {
    failed += s.failed;
    info(`${s.failed ? yellow('!') : green('✔')} ${name}: ${s.ok} sent${s.failed ? `, ${s.failed} failed` : ''} → ${s.target}`);
  }
  if (failed) process.exit(1);
}

async function cmdCheck(file, values) {
  file = findFile(file);
  const def = await load(file);
  const { errors, warnings, order, inferred } = analyze(def, { infer: values.infer });
  info(`${bold(file)}: ${def.resources.length} resource(s)`);
  for (const r of def.resources) info(`  ${cyan(r.name.padEnd(16))} ${String(r.count).padStart(6)} records  at ${r.path}  ${dim(`id: ${r.idField}`)}`);
  warnings.forEach((w) => info(yellow(`! ${w}`)));
  if (errors.length) {
    errors.forEach((e) => info(red(`✖ ${e}`)));
    process.exit(1);
  }
  if (inferred.length) {
    info(`inferred ${inferred.length} field(s) from their names ${dim('(set a faker/format to override, or --no-infer)')}`);
    for (const i of inferred) info(dim(`  ${i.resource}${i.ptr.slice(1).replace(/\/properties\//g, '.').replace(/\/items/g, '[]')}  →  ${i.what}`));
  }
  info(dim(`generation order: ${order.join(' → ')}`));
  const counts = Object.fromEntries(def.resources.map((r) => [r.name, Math.min(r.count, 2)]));
  // Generate enough parents for relations, but only show one sample of each
  let data;
  try {
    ({ data } = await buildDataset(def, { seed: values.seed, counts, infer: values.infer }));
  } catch (e) {
    fail(`Generation failed: ${e.message}`);
  }
  const sample = Object.fromEntries(Object.entries(data).map(([k, v]) => [k, v[0]]));
  console.log(JSON.stringify(sample, null, 2));
  info(green('✔ looks good'));
}

function cmdFakers(filter) {
  const list = listFakers(filter);
  if (!list.length) fail(`No faker methods match "${filter}"`);
  console.log(list.join('\n'));
}

function cmdInit(file = 'mimic.json', values) {
  const template = values.template ?? 'blog';
  const src = path.join(ROOT, 'examples', `${template}.json`);
  if (!fs.existsSync(src)) fail(`Unknown template "${template}". Available: ${fs.readdirSync(path.join(ROOT, 'examples')).filter((f) => f.endsWith('.json')).map((f) => f.replace('.json', '')).join(', ')}`);
  if (fs.existsSync(file) && !values.force) fail(`${file} already exists (use --force to overwrite)`);
  fs.mkdirSync(path.dirname(path.resolve(file)), { recursive: true });
  fs.copyFileSync(src, file);
  info(green(`✔ created ${file} from the "${template}" template`));
  info(`  next: ${cyan(`mimic serve ${file === 'mimic.json' ? '' : file}`.trim())}`);
}

async function cmdImport(source, values) {
  if (!source) fail('Usage: mimic import <openapi.yaml | openapi.json | schema.json | schemas.ts> [-o out] [-n count]');
  const counts = values.count ?? values.amount ?? [];
  const count = counts.length ? int(counts[0], 'count') : 20;
  let result;
  try {
    result = await importSource(source, { count, out: values.out });
  } catch (e) {
    fail(e.message);
  }
  const out = values.out ?? (result.kind === 'zod' ? 'mocks/mimic.config.ts' : 'mocks/mimic.json');
  if (result.kind === 'zod' && !/\.(ts|mts)$/.test(out)) fail('zod imports produce a live TypeScript config: use -o <file>.ts');
  if (result.kind !== 'zod' && !out.endsWith('.json')) fail('OpenAPI / JSON Schema imports produce JSON: use -o <file>.json');
  if (fs.existsSync(out) && !values.force) fail(`${out} already exists (use --force to overwrite)`);
  if (!result.resources.length) {
    result.warnings.forEach((w) => info(yellow(`! ${w}`)));
    fail(`Nothing to import from ${source}`);
  }
  fs.mkdirSync(path.dirname(path.resolve(out)), { recursive: true });
  fs.writeFileSync(out, result.kind === 'zod' ? result.source : JSON.stringify(result.mock, null, 2) + '\n');
  if (!values.quiet) result.warnings.forEach((w) => info(yellow(`! ${w}`)));
  info(green(`✔ imported ${result.resources.length} resource(s) from ${source} (${result.kind}) into ${out}`));
  try {
    const def = await readMockFile(out);
    for (const r of def.resources) info(`  ${cyan(r.name.padEnd(16))} ${r.path}  ${dim(`id: ${r.idField}`)}`);
    const { inferred, errors } = analyze(def, { infer: values.infer });
    if (inferred.length) info(dim(`  ${inferred.length} field(s) get smart defaults from their names`));
    errors.forEach((e) => info(red(`✖ ${e}`)));
  } catch (e) {
    info(red(`✖ the imported file doesn't load yet: ${e.message}`));
  }
  info(`  next: ${cyan(`mimic check ${out}`)}  then  ${cyan(`mimic serve ${out} --watch`)}`);
}

function cmdSkill(action, values) {
  if (action !== 'install') fail('Usage: mimic skill install [--project]   (--project installs into ./.claude/skills)');
  const home = process.env.CLAUDE_CONFIG_DIR ?? path.join(process.env.HOME ?? process.env.USERPROFILE ?? '.', '.claude');
  const dest = path.join(values.project ? path.resolve('.claude') : home, 'skills', 'mimic');
  fs.mkdirSync(dest, { recursive: true });
  for (const f of fs.readdirSync(path.join(ROOT, 'skill', 'mimic'))) {
    fs.copyFileSync(path.join(ROOT, 'skill', 'mimic', f), path.join(dest, f));
  }
  info(green(`✔ installed the mimic skill to ${dest}`));
  info(dim('  Claude Code will use it when you ask for mock data or a fake API (or type /mimic).'));
}

// ---------------------------------------------------------------- main

const [major] = process.versions.node.split('.').map(Number);
if (major < 24) fail(`mimic needs Node 24 or newer (you have ${process.versions.node}). Try: nvm install 26`);

let parsed;
try {
  parsed = parseArgs({ options: OPTIONS, allowPositionals: true, strict: true, allowNegative: true });
} catch (e) {
  fail(`${e.message}\n\n${HELP}`);
}
const { values, positionals } = parsed;
const [command, arg] = positionals;

if (values.version) {
  console.log(VERSION);
} else if (values.help || !command || command === 'help') {
  console.log(HELP);
} else {
  const commands = {
    serve: () => cmdServe(arg, values),
    generate: () => cmdGenerate(arg, values),
    gen: () => cmdGenerate(arg, values),
    push: () => cmdPush(arg, values),
    check: () => cmdCheck(arg, values),
    fakers: () => cmdFakers(arg),
    init: () => cmdInit(arg, values),
    skill: () => cmdSkill(arg, values),
    import: () => cmdImport(arg, values),
    file: () => fail('`mimic file` was replaced by: mimic generate <mock-file> -o out.json -n 100'),
    http: () => fail('`mimic http` was replaced by: mimic push <mock-file> --url http://host:port -X POST'),
  };
  if (!commands[command]) fail(`Unknown command "${command}"\n\n${HELP}`);
  await commands[command]();
}
