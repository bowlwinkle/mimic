/** A JSON Schema node, plus mimic's extra keywords. */
export interface MimicSchema {
  type?: 'object' | 'array' | 'string' | 'number' | 'integer' | 'boolean' | 'null' | string[];
  properties?: Record<string, MimicSchema>;
  items?: MimicSchema;
  required?: string[];
  enum?: unknown[];
  const?: unknown;
  format?: 'email' | 'uri' | 'url' | 'uuid' | 'date-time' | 'date' | 'time' | 'ipv4' | 'ipv6' | 'hostname' | 'phone' | (string & {});
  pattern?: string;
  minimum?: number;
  maximum?: number;
  minItems?: number;
  maxItems?: number;
  uniqueItems?: boolean;
  minLength?: number;
  maxLength?: number;
  $ref?: string;
  $defs?: Record<string, MimicSchema>;
  oneOf?: MimicSchema[];
  anyOf?: MimicSchema[];
  allOf?: MimicSchema[];
  /** A @faker-js/faker method path ("person.fullName"), or { "number.int": [{ min, max }] } to pass arguments. */
  faker?: string | Record<string, unknown[]>;
  /** Foreign key: pick a value from another resource, e.g. "users.id". */
  from?: string;
  /** String built from sibling properties: "#{firstName} #{lastName}". */
  template?: string;
  [keyword: string]: unknown;
}

export interface MimicResource {
  /** Records to generate (default 10). */
  count?: number;
  /** URL path (default "/<name>"). */
  path?: string;
  /** Id property (default "id"). */
  idField?: string;
  schema: MimicSchema;
}

export interface MimicFile {
  seed?: number;
  /** Anchor for relative faker dates (default: today, UTC). */
  refDate?: string;
  /** Guess faker methods and `<thing>Id` relations from field names (default true). */
  infer?: boolean;
  /** Passed through to json-schema-faker. */
  options?: Record<string, unknown>;
  /** (The runtime also accepts a bare schema per resource; the types require { schema } so mistakes are caught.) */
  resources: Record<string, MimicResource>;
}

export interface NormalizedResource { name: string; path: string; count: number; schema: MimicSchema; idField: string }
export interface NormalizedMock { seed?: number; refDate?: string; infer?: boolean; options: Record<string, unknown>; resources: NormalizedResource[] }
export type Dataset = Record<string, Record<string, unknown>[]>;

/** Identity helper that gives a `mimic.config.ts` file types and autocomplete. */
export function defineMock<T extends MimicFile>(mock: T): T;

export function readMockFile(file: string): Promise<NormalizedMock>;
export function normalize(raw: unknown, fallbackName?: string): NormalizedMock;
export interface BuildOptions { seed?: number; counts?: Record<string, number>; only?: string; infer?: boolean }
export function buildDataset(def: NormalizedMock, opts?: BuildOptions): Promise<{ data: Dataset; warnings: string[] }>;
export function generateFromFile(file: string, opts?: BuildOptions): Promise<Dataset>;

/** Suggest a generator for an undecided field from its name, e.g. inferField('createdAt', { type: 'string' }). */
export function inferField(name: string, node: MimicSchema, context?: string[]): Partial<MimicSchema> | null;

/** Build a mock from an OpenAPI/Swagger doc, a JSON Schema, or a module exporting zod 4 schemas. */
export function importSource(file: string, opts?: { count?: number; out?: string }): Promise<
  | { kind: 'openapi' | 'swagger' | 'json-schema'; mock: MimicFile; warnings: string[]; resources: string[] }
  | { kind: 'zod'; source: string; warnings: string[]; resources: string[] }
>;
export function listFakers(filter?: string): string[];

export interface MockServer {
  readonly db: Dataset;
  reset(): Promise<unknown>;
  listen(port?: number, host?: string): Promise<{ port: number; address: string }>;
  close(): Promise<void>;
}
export function createMockServer(
  load: () => Promise<NormalizedMock>,
  opts?: { seed?: number; counts?: Record<string, number>; infer?: boolean; delay?: number; base?: string; log?: ((line: string) => void) | null },
): Promise<MockServer>;

export function push(
  def: NormalizedMock,
  data: Dataset,
  opts: { url: string; method?: 'POST' | 'PUT' | 'PATCH'; headers?: Record<string, string>; concurrency?: number; keepIds?: boolean; onResult?: (r: { resource: string; index: number; status: number; ok: boolean; error?: string; url: string }) => void },
): Promise<Record<string, { target: string; ok: number; failed: number }>>;
