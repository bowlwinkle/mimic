// Smart defaults: pick a realistic faker method / format from a field's name and context,
// and link `<thing>Id` fields to a `things` resource. Only applies to fields that don't
// already say how to generate them (no faker, format, enum, pattern, $ref, ...).

/** Keywords that mean "the author already decided how to generate this". */
const DECIDED = ['faker', 'chance', 'enum', 'const', 'pattern', 'template', 'from', '$ref', 'allOf', 'anyOf', 'oneOf', 'not', 'if', 'properties', 'patternProperties', 'prefixItems', 'default'];
// Numeric/encoding formats carry no semantic meaning; anything else (email, date-time, uuid...) does.
const NEUTRAL_FORMATS = new Set(['int32', 'int64', 'float', 'double', 'decimal', 'number', 'integer', 'byte', 'binary', 'password', 'string']);
const HUGE = 2 ** 31 - 1;

const norm = (s) => String(s).toLowerCase().replace(/[^a-z0-9]/g, '');

export function singular(word) {
  const w = String(word);
  if (/ies$/i.test(w)) return w.slice(0, -3) + 'y';
  if (/(ss|sh|ch|x|z)es$/i.test(w)) return w.slice(0, -2);
  if (/(?<!s)s$/i.test(w)) return w.slice(0, -1);
  return w;
}

export function plural(word) {
  const w = String(word);
  if (/[^aeiou]y$/i.test(w)) return w.slice(0, -1) + 'ies';
  if (/(s|sh|ch|x|z)$/i.test(w)) return w + 'es';
  return w + 's';
}

/** The schema type, ignoring "null" in type arrays (OpenAPI 3.1 / nullable). */
export function primaryType(node) {
  const t = Array.isArray(node.type) ? node.type.find((x) => x !== 'null') : node.type;
  return t;
}

// Formats that are right but generic: a field name can make them more specific
// (avatarUrl -> a portrait, expiresAt -> a future date). Value: which patches may refine it.
const REFINABLE = {
  uri: (p) => /^image\./.test(fakerPath(p)),
  url: (p) => /^image\./.test(fakerPath(p)),
  'date-time': (p) => p.format === 'future-date-time',
  date: (p) => p.format === 'future-date' || p.format === 'birthdate',
};
const fakerPath = (p) => (typeof p.faker === 'string' ? p.faker : p.faker ? Object.keys(p.faker)[0] : '');

export function isUndecided(node, { refinable = false } = {}) {
  if (!node || typeof node !== 'object') return false;
  // zod emits a regex `pattern` next to formats like date/email; the format wins at generation anyway.
  if (DECIDED.some((k) => k in node && !(k === 'pattern' && node.format))) return false;
  if (node.format && !NEUTRAL_FORMATS.has(node.format) && !(refinable && REFINABLE[node.format])) return false;
  if (node.type === 'array' || node.type === 'object' || node.type === 'boolean') return false;
  return true;
}

/** Drop the ±2^53 / ±2^63 "bounds" zod and some OpenAPI generators emit; they mean "no bound". */
export function dropMeaninglessBounds(node) {
  for (const k of ['minimum', 'maximum', 'exclusiveMinimum', 'exclusiveMaximum']) {
    if (typeof node[k] === 'number' && Math.abs(node[k]) >= HUGE) delete node[k];
  }
}

// ---------------------------------------------------------------- context

const CONTEXTS = {
  person: /^(user|customer|author|owner|member|employee|person|people|contact|profile|student|teacher|patient|driver|assignee|reviewer|sender|recipient|creator|admin|staff|guest|client|player|participant|attendee|speaker|manager|subscriber|follower|friend|account|signer|buyer|seller|tenant|agent)s?$/,
  company: /^(company|companies|organization|organisation|org|vendor|supplier|brand|employer|business|merchant|partner|publisher|agency|firm|store|shop)s?$/,
  product: /^(product|item|listing|sku|variant|book|article|good|offer|plan)s?$/,
  place: /^(city|cities|location|place|venue|office|warehouse|site|branch|region|address)(es|s)?$/,
  category: /^(category|categories|tag|label|genre|topic|keyword|collection|group)s?$/,
  animal: /^(pet|animal|dog|cat|horse|bird|fish|breed|puppy|kitten)s?$/,
};

/** Find the nearest context ("person", "product", ...) walking outwards from the field. */
function contextOf(words) {
  for (const w of words) {
    const n = norm(w);
    for (const [name, re] of Object.entries(CONTEXTS)) if (re.test(n) || re.test(norm(singular(w)))) return name;
  }
  return null;
}

// ---------------------------------------------------------------- rules

const f = (path, ...args) => ({ faker: args.length ? { [path]: args } : path });
const fmt = (format) => ({ format });

// [test on normalized name, generator (ctx, raw name) => patch | null]
const STRING_RULES = [
  [/^(id|uuid|guid)$|(uuid|guid)$/, () => f('string.uuid')],
  [/email(address)?$/, () => fmt('email')],
  [/^(first|given|fore)name$/, () => f('person.firstName')],
  [/^(last|family|sur)name$|^surname$/, () => f('person.lastName')],
  [/^middlename$/, () => f('person.middleName')],
  [/^fullname$|^(contact|customer|author|owner)name$/, () => f('person.fullName')],
  [/^displayname$|^nickname$/, () => f('internet.displayName')],
  [/^(user|login|screen|account)name$|^(handle|login)$/, () => f('internet.username')],
  [/password|passwd|passphrase/, () => f('internet.password')],
  [/^tel$|(phone|mobile|cellphone|fax|telephone)(number|no)?$/, () => f('phone.number')],
  [/avatar|profile(image|photo|picture|pic)(url)?$/, () => f('image.avatar')],
  [/^(photo|picture|pic)(url)?$/, (ctx) => (ctx === 'person' ? f('image.avatar') : f('image.url'))],
  [/(image|img|thumbnail|thumb|cover|banner|logo|icon|poster)(url|src|uri)?$/, () => f('image.url')],
  [/(website|homepage|url|uri|link|href)$/, () => f('internet.url')],
  [/^domain(name)?$|^hostname$/, () => f('internet.domainName')],
  [/^ip(address|addr|v4)?$/, () => f('internet.ipv4')],
  [/^ipv6$/, () => f('internet.ipv6')],
  [/^useragent$/, () => f('internet.userAgent')],
  [/^mac(address)?$/, () => f('internet.mac')],
  [/^(street|streetaddress|address|address1|addressline1|line1)$/, () => f('location.streetAddress')],
  [/^(address2|addressline2|line2|suite|apartment|unit)$/, () => f('location.secondaryAddress')],
  [/^(city|town|cityname|hometown|homecity|birthcity)$/, () => f('location.city')],
  [/^(state|province|region|county)$/, () => f('location.state')],
  [/^countrycode$|^country(iso|iso2)$/, () => f('location.countryCode')],
  [/^country(name)?$|^nationality$/, () => f('location.country')],
  [/^(zip|zipcode|postalcode|postcode)$/, () => f('location.zipCode')],
  [/^(lat|latitude)$/, () => f('location.latitude')],
  [/^(lng|lon|long|longitude)$/, () => f('location.longitude')],
  [/^(timezone|tz)$/, () => f('location.timeZone')],
  [/^(company|companyname|organization|organisation|org|orgname|employer|business|businessname|vendor|brand)$/, () => f('company.name')],
  [/^(jobtitle|occupation|profession)$/, () => f('person.jobTitle')],
  [/^department$/, () => f('commerce.department')],
  [/^(product|productname)$/, () => f('commerce.productName')],
  [/^(bio|about|biography|aboutme)$/, () => f('person.bio')],
  [/^(description|summary|excerpt|overview|details|blurb)$/, (ctx) => (ctx === 'product' ? f('commerce.productDescription') : f('lorem.sentences', { min: 1, max: 3 }))],
  [/^(body|content|text|html|markdown|article|post)$/, () => f('lorem.paragraphs', { min: 1, max: 3 })],
  [/^(message|comment|note|notes|feedback|review|reply|caption|remark)$/, () => f('lorem.sentences', { min: 1, max: 2 })],
  [/^(title|jobtitle)$/, (ctx) => (ctx === 'person' ? f('person.jobTitle') : null)],
  [/^(title|headline|subject|heading|subtitle)$/, () => f('lorem.sentence', { min: 3, max: 8 })],
  [/^slug$/, () => f('lorem.slug')],
  [/^(color|colour)$/, () => f('color.human')],
  [/^(hexcolor|colorhex|hex)$/, () => f('color.rgb')],
  [/^(currency|currencycode)$/, () => f('finance.currencyCode')],
  [/^iban$/, () => f('finance.iban')],
  [/^(bic|swift|swiftcode)$/, () => f('finance.bic')],
  [/^(creditcard|creditcardnumber|cardnumber|ccnumber)$/, () => f('finance.creditCardNumber')],
  [/^(accountnumber|bankaccount)$/, () => f('finance.accountNumber')],
  [/^isbn$/, () => f('commerce.isbn')],
  [/^(version|semver|appversion)$/, () => f('system.semver')],
  [/^(filename|file)$/, () => f('system.fileName')],
  [/^(mimetype|contenttype|mime)$/, () => f('system.mimeType')],
  [/^(filepath|path)$/, () => f('system.filePath')],
  [/^(sha|hash|commit|commitsha|checksum)$/, () => f('git.commitSha')],
  [/^(token|apikey|accesstoken|refreshtoken|secret|apisecret)$/, () => f('string.alphanumeric', 32)],
  [/^jwt$/, () => f('internet.jwt')],
  [/^(gender|sex)$/, () => f('person.sex')],
  [/^emoji$/, () => f('internet.emoji')],
  [/^(locale|language|lang)$/, () => f('helpers.arrayElement', ['en-US', 'en-GB', 'es-ES', 'fr-FR', 'de-DE', 'ja-JP', 'pt-BR'])],
  [/^(tag|category|keyword|label|genre|topic)$/, () => f('word.noun')],
  [/^sku$/, () => ({ pattern: '^[A-Z]{3}-[0-9]{5}$' })],
  [/^(ssn)$/, () => ({ pattern: '^[0-9]{3}-[0-9]{2}-[0-9]{4}$' })],
  // Generic "name": depends on what it's the name of.
  [/^name$/, (ctx) => ({
    person: f('person.fullName'),
    company: f('company.name'),
    product: f('commerce.productName'),
    place: f('location.city'),
    category: f('word.noun'),
    animal: f('animal.petName'),
  })[ctx] ?? f('word.words', { count: { min: 1, max: 3 } })],
];

const NOT_DATES = /^(update|candidate|mandate|validate|runtime|lifetime|uptime|downtime|overtime|anytime|timestamptz|format|status|data)$/;

function dateRule(raw, n) {
  if (/^(dob|birthdate|birthday|dateofbirth)$/.test(n)) return fmt('birthdate');
  if (NOT_DATES.test(n)) return null;
  const isDateish = /[a-z0-9](At|On)$|_(at|on)$/.test(raw) || /(date|time|timestamp)$/.test(n) || /^(date|time|when)$/.test(n);
  if (!isDateish) return null;
  const future = /^(expires|expiry|expiration|due|deadline|ends|end|scheduled|starts|start|renews|next|eta|until|valid)/.test(n);
  const dateOnly = /date$/.test(n) && !/time/.test(n);
  return fmt(`${future ? 'future-' : ''}${dateOnly ? 'date' : 'date-time'}`);
}

// [test, [min, max], kind] -- kind: 'int' | 'money' | 'float'
const NUMBER_RULES = [
  [/^id$/, [1, 1000], 'int'],
  [/^age$/, [18, 90], 'int'],
  [/(price|cost|amount|total|subtotal|balance|salary|fee|revenue|tax|discount|budget|spend|income|payment)$/, [1, 1000], 'money'],
  [/^(rating|stars)$/, [1, 5], 'rating'],
  [/^(score|percent|percentage|progress|completion|confidence)$|(percent|percentage)$/, [0, 100], 'int'],
  [/(quantity|qty)$/, [1, 10], 'int'],
  [/^(likes|views|followers|following|shares|downloads|votes|upvotes|clicks|visits|impressions|stock|inventory)$|count$/, [0, 5000], 'int'],
  [/^year$/, [1990, 2026], 'int'],
  [/^(lat|latitude)$/, [-90, 90], 'float'],
  [/^(lng|lon|long|longitude)$/, [-180, 180], 'float'],
  [/^port$/, [1024, 65535], 'int'],
  [/^(weight|kg|lbs)$/, [1, 100], 'float'],
  [/^(duration|seconds|minutes|elapsed)$/, [1, 3600], 'int'],
  [/^(position|rank|order|sortorder|index|priority|level|step)$/, [1, 100], 'int'],
];

// `<thing>Id` / `thing_id` with no matching resource: an opaque identifier.
const ID_SUFFIX = /[a-z0-9](Id|ID|Key|Ref)$|_(id|key|ref)$/;

function numberRule(n, node, raw) {
  const type = primaryType(node);
  for (const [re, [lo, hi], kind] of NUMBER_RULES) {
    if (!re.test(n)) continue;
    // Respect any real bounds the schema has.
    let min = Math.max(lo, node.minimum ?? -Infinity, typeof node.exclusiveMinimum === 'number' ? node.exclusiveMinimum + (type === 'integer' ? 1 : 0.01) : -Infinity);
    let max = Math.min(hi, node.maximum ?? Infinity, typeof node.exclusiveMaximum === 'number' ? node.exclusiveMaximum - (type === 'integer' ? 1 : 0.01) : Infinity);
    if (min > max) return null;
    if (type === 'integer' || kind === 'int') return f('number.int', { min: Math.ceil(min), max: Math.floor(max) });
    const fractionDigits = kind === 'money' ? 2 : kind === 'rating' ? 1 : 4;
    return f('number.float', { min, max, fractionDigits });
  }
  if (ID_SUFFIX.test(raw)) return f('number.int', { min: 1, max: 1000 });
  return null;
}

/** Bare integers/numbers with no bounds: keep them small and non-negative (APIs rarely return -7342). */
export function numericFallback(node) {
  const type = primaryType(node);
  if ((type !== 'integer' && type !== 'number') || !isUndecided(node)) return null;
  if (['minimum', 'maximum', 'exclusiveMinimum', 'exclusiveMaximum', 'multipleOf'].some((k) => k in node)) return null;
  return type === 'integer' ? { minimum: 0, maximum: 1000 } : { minimum: 0, maximum: 1000, multipleOf: 0.01 };
}

/**
 * Suggest a generation patch for an undecided field, or null.
 *   name:    the property name (raw, e.g. "createdAt")
 *   node:    the schema node
 *   context: names from nearest to farthest (parent property, $defs name, resource name)
 */
export function inferField(name, node, context = []) {
  if (!name || !isUndecided(node, { refinable: true })) return null;
  const patch = inferFieldRaw(name, node, context);
  if (patch && node.format && REFINABLE[node.format]) {
    if (!REFINABLE[node.format](patch)) return null;
    // the patch's own format (if any) replaces the generic one
    return patch.format ? patch : { ...patch, format: undefined };
  }
  return patch;
}

function inferFieldRaw(name, node, context) {
  const n = norm(name);
  const type = primaryType(node);
  const ctx = contextOf(context);
  if (type === 'integer' || type === 'number') return numberRule(n, node, name);
  if (type !== undefined && type !== 'string') return null;
  const date = dateRule(name, n);
  if (date) return date;
  for (const [re, gen] of STRING_RULES) {
    if (!re.test(n)) continue;
    const patch = gen(ctx, name);
    if (patch) return patch;
  }
  if (ID_SUFFIX.test(name)) return f('string.uuid');
  return null;
}

/**
 * If `name` looks like a foreign key (`userId`, `author_id`, `tagIds`) and a resource with
 * that name exists, return the resource name. `resources` is [{ name }].
 */
export function inferRelationTarget(name, resources, self) {
  const m = /^(.+?)(?:_?ids?|Ids?|IDs?)$/.exec(String(name));
  if (!m) return null;
  const stem = norm(m[1]);
  if (!stem) return null;
  for (const r of resources) {
    if (r.name === self) continue;
    const candidates = [r.name, singular(r.name)].map(norm);
    if (candidates.includes(stem) || candidates.includes(norm(plural(m[1])))) return r.name;
  }
  return null;
}
