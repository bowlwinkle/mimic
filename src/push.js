/**
 * Send generated records to a real API, one request per record.
 *   url:         base URL; each resource goes to `${url}${resource.path}`.
 *                Use "{resource}" in the URL to place the name yourself.
 *   method:      POST (default) | PUT | PATCH
 *   headers:     { name: value }
 *   concurrency: parallel requests per resource (default 4)
 *   keepIds:     send ids mimic invented (default false for POST: the backend assigns ids;
 *                ids your schema defines itself, e.g. uuids, are always sent)
 *   onResult:    ({ resource, index, status, ok, error }) => void
 */
export async function push(def, data, { url, method = 'POST', headers = {}, concurrency = 4, keepIds = false, onResult = () => {} }) {
  if (!url) throw new Error('push needs a target url');
  method = method.toUpperCase();
  if (!['POST', 'PUT', 'PATCH'].includes(method)) throw new Error(`Unsupported method ${method} (use POST, PUT or PATCH)`);
  const summary = {};

  for (const resource of def.resources) {
    const rows = data[resource.name];
    if (!rows) continue;
    const target = url.includes('{resource}')
      ? url.replaceAll('{resource}', resource.name)
      : `${url.replace(/\/+$/, '')}${resource.path}`;
    const stats = { target, ok: 0, failed: 0 };
    const inventedIds = !resource.schema?.properties?.[resource.idField];
    const strip = method === 'POST' && inventedIds && !keepIds;
    summary[resource.name] = stats;

    let next = 0;
    const worker = async () => {
      while (next < rows.length) {
        const index = next++;
        const row = rows[index];
        // PUT/PATCH address the record; POST goes to the collection
        const dest = method === 'POST' ? target : `${target}/${encodeURIComponent(row?.[resource.idField] ?? index + 1)}`;
        try {
          const res = await fetch(dest, {
            method,
            headers: { 'Content-Type': 'application/json', Accept: 'application/json', ...headers },
            body: JSON.stringify(strip ? omit(row, resource.idField) : row),
          });
          const ok = res.ok;
          let error;
          if (!ok) error = (await res.text()).slice(0, 300);
          ok ? stats.ok++ : stats.failed++;
          onResult({ resource: resource.name, index, status: res.status, ok, error, url: dest });
        } catch (e) {
          stats.failed++;
          onResult({ resource: resource.name, index, status: 0, ok: false, error: e.cause?.message ?? e.message, url: dest });
        }
      }
    };
    await Promise.all(Array.from({ length: Math.max(1, Math.min(concurrency, rows.length)) }, worker));
  }
  return summary;
}

function omit(row, key) {
  if (!row || typeof row !== 'object') return row;
  const { [key]: _drop, ...rest } = row;
  return rest;
}
