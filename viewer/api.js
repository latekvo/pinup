/** @param {string} path @param {{ method?: string, body?: unknown }} [options] @returns {Promise<any>} */
export async function api(path, { method = 'GET', body } = {}) {
  const res = await fetch(path, {
    method,
    headers: { 'x-pinup': '1', ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  }).catch(() => {
    throw Object.assign(new Error(`pinup isn't running on port ${location.port}`), { offline: true })
  })
  const json = await res.json().catch(() => ({}))
  if (!res.ok) throw Object.assign(new Error(json.error ?? `${method} ${path} answered ${res.status}`), { status: res.status, body: json })
  return json
}
