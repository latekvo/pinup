import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { request } from 'node:http'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { after, before, test } from 'node:test'
import { serve, versionOf } from '../src/server.js'
import { parseAnchor } from '../src/threads.js'
import { fakeGitHub } from './fake-github.js'
import { git, tempRepo } from './helpers.js'

const board = {
  nodes: [
    { id: 'page', type: 'file', file: 'page.html', x: 0, y: 0, width: 640, height: 400 },
    { id: 'notes', type: 'file', file: 'notes.md', x: 700, y: 0, width: 300, height: 200 },
    { id: 'note', type: 'text', text: 'Hi', x: 0, y: 500, width: 200, height: 100 },
  ],
  edges: [{ id: 'e1', fromNode: 'page', toNode: 'note' }],
}
const spaced = { nodes: [{ id: 'gone', type: 'file', file: 'missing.html', x: 0, y: 0, width: 100, height: 100 }], edges: [] }
const PAGE = '<!doctype html><html><head><meta name="viewport" content="width=1280"><title> Page </title></head><body>Hi</body></html>'
const SECRET = 'pinup-test-secret-4f1c'

/** @type {Awaited<ReturnType<typeof fakeGitHub>>} */
let fake
/** @type {ReturnType<typeof tempRepo>} */
let repo
/** @type {Awaited<ReturnType<typeof serve>>} */
let app
/** @type {string} */
let cacheDir
/** @type {string} */
let secret
/** @type {number} */
let port
/** @type {number} */
let filesPort

before(async () => {
  fake = await fakeGitHub()
  process.env.GITHUB_API_URL = fake.url
  process.env.GH_TOKEN = 'fake'
  repo = tempRepo({
    origin: 'https://github.com/acme/demo.git',
    files: {
      'board.canvas': JSON.stringify(board, null, '\t') + '\n',
      'spaced.canvas': JSON.stringify(spaced, null, '  '),
      'page.html': PAGE,
      'page.css': 'body { color: red }\n',
      'live.html': '<p>live</p>\n',
      'notes.md': '# Notes\n',
      'sub/keep.txt': 'kept\n',
    },
  })
  secret = join(dirname(repo.dir), `${basename(repo.dir)}-secret.txt`)
  writeFileSync(secret, SECRET)
  cacheDir = mkdtempSync(join(tmpdir(), 'pinup-cache-'))
  app = await serve({ path: repo.dir, port: 0, cacheDir, log: () => {} })
  port = Number(new URL(app.origin).port)
  filesPort = Number(new URL(app.filesOrigin).port)
})

after(async () => {
  await app?.close()
  await fake?.close()
  repo?.remove()
  rmSync(secret, { force: true })
  rmSync(cacheDir, { recursive: true, force: true })
})

/**
 * A request through fetch, as the viewer sends it.
 * @param {string} path @param {{ method?: string, body?: unknown }} [options]
 */
async function api(path, { method = 'GET', body } = {}) {
  const res = await fetch(app.origin + path, {
    method,
    headers: { 'x-pinup': '1', ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  return { status: res.status, headers: res.headers, json: await res.json() }
}

/**
 * A request with exactly these headers and path, which fetch would normalise or refuse to send.
 * @param {string} path @param {{ method?: string, headers?: Record<string, string>, body?: unknown, to?: number }} [options]
 *   `to`: the port, by default the viewer's
 * @returns {Promise<{ status: number | undefined, headers: import('node:http').IncomingHttpHeaders, text: string }>}
 */
function raw(path, { method = 'GET', headers = {}, body, to = port } = {}) {
  return new Promise((done, fail) => {
    const req = request({ host: '127.0.0.1', port: to, path, method, headers: { host: `127.0.0.1:${to}`, ...headers } }, (res) => {
      let text = ''
      res.setEncoding('utf8')
      res.on('data', (c) => (text += c))
      res.on('end', () => done({ status: res.statusCode, headers: res.headers, text }))
    })
    req.on('error', fail)
    req.end(body === undefined ? undefined : JSON.stringify(body))
  })
}

const sha1 = (/** @type {string} */ s) => createHash('sha1').update(s).digest('hex').slice(0, 12)
const read = (/** @type {string} */ rel) => readFileSync(join(repo.dir, rel), 'utf8')

test('GET /api/state names the repository, the label, every canvas, where the token came from and the files port', async () => {
  const { status, json } = await api('/api/state')
  assert.equal(status, 200)
  assert.deepEqual(json, {
    root: basename(repo.dir),
    repo: 'acme/demo',
    label: 'design-comment',
    canvases: ['board.canvas', 'spaced.canvas'],
    comments: { source: 'GH_TOKEN' },
    thumbnails: null,
    files: filesPort,
  })
})

test('GET /api/canvas answers the canvas, its version and what its files are', async () => {
  const text = read('board.canvas')
  const { status, json } = await api('/api/canvas?path=board.canvas')
  assert.equal(status, 200)
  assert.equal(json.version, sha1(text))
  assert.equal(json.version, versionOf(text))
  assert.deepEqual(json, {
    path: 'board.canvas',
    version: sha1(text),
    data: board,
    problems: [],
    files: {
      'page.html': { path: 'page.html', exists: true, kind: 'html', title: 'Page', width: 1280 },
      'notes.md': { path: 'notes.md', exists: true, kind: 'markdown' },
    },
  })
})

test('GET /api/canvas reports a missing file as a problem', async () => {
  const { status, json } = await api('/api/canvas?path=spaced.canvas')
  assert.equal(status, 200)
  assert.deepEqual(json.problems, ['node "gone": the file "missing.html" does not exist'])
  assert.deepEqual(json.files, { 'missing.html': { path: 'missing.html', exists: false, kind: 'html' } })
})

test('GET /api/canvas refuses a missing canvas (404), a path that is not a canvas (400) and a canvas that is not JSON (422)', async () => {
  assert.deepEqual(await api('/api/canvas?path=nope.canvas').then((r) => [r.status, r.json]), [
    404,
    { error: 'nope.canvas does not exist' },
  ])
  assert.deepEqual(await api('/api/canvas?path=page.html').then((r) => [r.status, r.json]), [
    400,
    { error: 'page.html is not a .canvas file in the repository' },
  ])
  assert.equal((await api('/api/canvas?path=../x.canvas')).status, 400)
  assert.equal((await api('/api/canvas?path=.git/x.canvas')).status, 400)
  writeFileSync(join(repo.dir, 'broken.canvas'), '{ "nodes": [')
  try {
    const { status, json } = await api('/api/canvas?path=broken.canvas')
    assert.equal(status, 422)
    assert.match(json.error, /^broken\.canvas is not JSON: /)
  } finally {
    rmSync(join(repo.dir, 'broken.canvas'))
  }
})

test('PUT /api/canvas with the current version writes the file in its own indentation and final newline', async () => {
  for (const [path, indent, end] of [
    ['board.canvas', '\t', '\n'],
    ['spaced.canvas', '  ', ''],
  ]) {
    const before = await api(`/api/canvas?path=${path}`)
    const data = structuredClone(before.json.data)
    data.nodes[0].x += 10
    data.nodes.push({ id: `added-${path}`, type: 'text', text: 'new', x: 5, y: 5, width: 50, height: 50 })
    const { status, json } = await api(`/api/canvas?path=${path}`, { method: 'PUT', body: { data, version: before.json.version } })
    assert.equal(status, 200, path)
    const expected = JSON.stringify(data, null, indent) + end
    assert.equal(read(path), expected, path)
    assert.equal(json.version, sha1(expected), path)
    assert.notEqual(json.version, before.json.version, path)
    assert.deepEqual(json.data, data, path)
  }
})

test('PUT /api/canvas with a stale version answers 409 with the canvas on disk and leaves it alone', async () => {
  const onDisk = read('board.canvas')
  const data = { nodes: [], edges: [] }
  const { status, json } = await api('/api/canvas?path=board.canvas', { method: 'PUT', body: { data, version: 'stale0000000' } })
  assert.equal(status, 409)
  assert.equal(json.version, sha1(onDisk))
  assert.deepEqual(json.data, JSON.parse(onDisk))
  assert.equal(json.path, 'board.canvas')
  assert.equal(read('board.canvas'), onDisk)
})

test('PUT /api/canvas refuses a canvas the viewer could not draw and leaves the file alone', async () => {
  const onDisk = read('board.canvas')
  for (const [data, error] of [
    [[], "the canvas can't be drawn: the canvas is not a JSON object"],
    [{ nodes: [null] }, "the canvas can't be drawn: node #0 is not an object"],
  ]) {
    const { status, json } = await api('/api/canvas?path=board.canvas', { method: 'PUT', body: { data, version: sha1(onDisk) } })
    assert.deepEqual([status, json], [400, { error }])
  }
  assert.equal(read('board.canvas'), onDisk)
})

test('GET /files/ serves a file in the repository with its type, on the files port', async () => {
  const res = await raw('/files/page.html', { to: filesPort })
  assert.equal(res.status, 200)
  assert.equal(res.headers['content-type'], 'text/html; charset=utf-8')
  assert.equal(res.text, PAGE)
})

test('GET /files/ refuses anything outside the repository and anything in .git', async () => {
  const name = basename(secret)
  const paths = [
    `/files/../${name}`,
    `/files/%2e%2e/${name}`,
    `/files/..%2f${name}`,
    `/files/sub/%2e%2e/%2e%2e/${name}`,
    `/files/sub/..%2f..%2f${name}`,
    `/files/${encodeURIComponent(secret)}`,
    '/files/../x',
    '/files/../../etc/passwd',
    '/files/%2e%2e/%2e%2e/etc/passwd',
    '/files/.git/config',
    '/files/%2egit/config',
    '/files/.git%2fconfig',
    '/files/sub/..%2f.git%2fconfig',
  ]
  for (const path of paths) {
    const res = await raw(path, { to: filesPort })
    assert.equal(res.status, 404, path)
    assert.ok(!res.text.includes(SECRET), path)
    assert.ok(!res.text.includes('[core]'), path)
  }
  // it exists, so each 404 above is a refusal, not a missing file
  assert.equal(readFileSync(secret, 'utf8'), SECRET)
})

test('a path that is not valid percent-encoding is a bad request', async () => {
  for (const [path, to] of /** @type {[string, number][]} */ ([
    ['/files/%E0%A4%A', filesPort],
    ['/files/%', filesPort],
    ['/api/canvas%zz', port],
  ])) {
    const res = await raw(path, { to })
    assert.equal(res.status, 400, path)
    assert.equal(JSON.parse(res.text).error, 'the path is not valid percent-encoding')
  }
})

test('GET /viewer/ and /lib/ serve only the viewer and the shared library', async () => {
  assert.equal((await raw('/viewer/main.js')).status, 200)
  assert.equal((await raw('/lib/canvas.js')).status, 200)
  for (const path of [
    '/viewer/../src/server.js',
    '/lib/../package.json',
    '/viewer/..%2fsrc%2fserver.js',
    '/lib/..%2fpackage.json',
    '/viewer/%2e%2e%2fpackage.json',
    '/lib/..%2f..%2fpackage.json',
    '/viewer/',
  ]) {
    const res = await raw(path)
    assert.equal(res.status, 404, path)
    assert.ok(!res.text.includes('pinup-canvas') && !res.text.includes('createServer'), path)
  }
})

test('a Host other than 127.0.0.1 or localhost on this port is refused', async () => {
  for (const host of ['evil.example', `evil.example:${port}`, `127.0.0.1.evil.example:${port}`, `localhost:${port + 1}`, '127.0.0.1']) {
    const res = await raw('/api/state', { headers: { host } })
    assert.deepEqual([res.status, JSON.parse(res.text)], [403, { error: 'unknown host' }], host)
  }
  for (const host of [`127.0.0.1:${port}`, `localhost:${port}`])
    assert.equal((await raw('/api/state', { headers: { host } })).status, 200, host)
})

test('a request another site started is refused', async () => {
  for (const site of ['cross-site', 'same-site']) {
    const res = await raw('/api/state', { headers: { 'sec-fetch-site': site } })
    assert.deepEqual([res.status, JSON.parse(res.text)], [403, { error: 'cross-site request' }], site)
  }
  for (const site of ['same-origin', 'none'])
    assert.equal((await raw('/api/state', { headers: { 'sec-fetch-site': site } })).status, 200, site)
  // a page another site serves can't read the repository's files either
  assert.equal((await raw('/files/page.html', { to: filesPort, headers: { 'sec-fetch-site': 'cross-site' } })).status, 403)
})

test("the boards are served apart from the viewer, so a board's script can't reach the API", async () => {
  assert.equal((await raw('/files/page.html')).status, 404)
  // what a board's fetch of the API sends: the files origin is the same site, not the same origin
  const board = { 'sec-fetch-site': 'same-site', origin: app.filesOrigin, 'x-pinup': '1', 'content-type': 'application/json' }
  assert.equal((await raw('/api/state', { headers: board })).status, 403)
  assert.equal((await raw('/api/threads', { method: 'POST', headers: board, body: { text: 'x' } })).status, 403)
  assert.equal(fake.issues.length, 0)
  // and the files port is only files, only read
  assert.equal((await raw('/api/state', { to: filesPort })).status, 404)
  assert.equal((await raw('/files/page.html', { to: filesPort, method: 'PUT', body: 'x' })).status, 405)
  assert.equal((await raw('/files/page.html', { to: filesPort, headers: { host: 'evil.example' } })).status, 403)
  assert.equal(read('page.html'), PAGE)
})

test('the viewer, and only the viewer, may read a file it fetches (CORS)', async () => {
  for (const origin of [`http://127.0.0.1:${port}`, `http://localhost:${port}`]) {
    const res = await raw('/files/notes.md', { to: filesPort, headers: { origin, 'sec-fetch-site': 'same-site' } })
    assert.equal(res.headers['access-control-allow-origin'], origin)
  }
  for (const origin of ['http://evil.example', `http://127.0.0.1:${filesPort}`, `http://127.0.0.1:${port + 7}`]) {
    const res = await raw('/files/notes.md', { to: filesPort, headers: { origin } })
    assert.equal(res.headers['access-control-allow-origin'], undefined, origin)
  }
})

test('a write without x-pinup: 1 or from another origin is refused', async () => {
  const onDisk = read('board.canvas')
  const put = { data: { nodes: [], edges: [] }, version: sha1(onDisk) }
  const refused = { error: 'a write must come from the viewer' }
  /** @param {Record<string, string>} headers */
  const send = async (headers) => {
    const res = await raw('/api/canvas?path=board.canvas', {
      method: 'PUT',
      headers: { 'content-type': 'application/json', ...headers },
      body: put,
    })
    return [res.status, JSON.parse(res.text)]
  }
  assert.deepEqual(await send({}), [403, refused])
  assert.deepEqual(await send({ 'x-pinup': 'true' }), [403, refused])
  assert.deepEqual(await send({ 'x-pinup': '1', origin: 'http://evil.example' }), [403, refused])
  assert.deepEqual(await send({ 'x-pinup': '1', origin: `http://localhost:${port}` }), [403, refused])
  const post = await raw('/api/threads', { method: 'POST', headers: { 'content-type': 'application/json' }, body: { text: 'x' } })
  assert.deepEqual([post.status, JSON.parse(post.text)], [403, refused])
  assert.equal(read('board.canvas'), onDisk)
  assert.equal(fake.issues.length, 0)
  // the viewer's own origin gets through to the canvas (a stale version here, so nothing is written)
  const ok = await raw('/api/canvas?path=board.canvas', {
    method: 'PUT',
    headers: { 'content-type': 'application/json', 'x-pinup': '1', origin: `http://127.0.0.1:${port}` },
    body: { ...put, version: 'stale0000000' },
  })
  assert.equal(ok.status, 409)
})

test('GET /api/thumb checks the file, the width and the height before rendering anything', async () => {
  assert.deepEqual(await api('/api/thumb?file=notes.md&width=1280').then((r) => [r.status, r.json]), [
    404,
    { error: 'notes.md is not an HTML file in the repository' },
  ])
  assert.equal((await api('/api/thumb?file=../x.html&width=1280')).status, 404)
  for (const width of ['99', '4001', '12.5', 'x'])
    assert.deepEqual(await api(`/api/thumb?file=page.html&width=${width}`).then((r) => [r.status, r.json]), [
      400,
      { error: 'width is not a whole number of px from 100 to 4000' },
    ])
  for (const height of ['0', '16001', '12.5', 'x', ''])
    assert.deepEqual(await api(`/api/thumb?file=page.html&width=1280&height=${height}`).then((r) => [r.status, r.json]), [
      400,
      { error: 'height is not a whole number of px from 1 to 16000' },
    ])
  assert.equal(app.thumbs.browser, null)
})

test('POST /api/threads opens an issue pinned where the comment was made, on the commit it was made on', async () => {
  const head = git(repo.dir, 'rev-parse', 'HEAD')
  const blob = (/** @type {string} */ p) => `[\`${p}\`](https://github.com/acme/demo/blob/${head}/${p})`
  const { status, json } = await api('/api/threads', {
    method: 'POST',
    body: {
      canvas: 'board.canvas',
      file: 'page.html',
      node: 'page',
      x: 10.4,
      y: 20.6,
      text: 'First line\nsecond line',
      context: 'Screens',
    },
  })
  assert.equal(status, 201)
  const anchor = { v: 1, canvas: 'board.canvas', file: 'page.html', node: 'page', x: 10, y: 21, commit: head }
  assert.deepEqual(json.anchor, anchor)
  const issue = fake.issues.at(-1)
  assert.equal(issue?.title, 'Screens: First line')
  assert.deepEqual(issue?.labels, ['design-comment'])
  assert.equal(
    issue?.body,
    `First line\nsecond line\n\n<sub>Pinned on ${blob('page.html')} at 10, 21, on the canvas ${blob('board.canvas')}, commit ${head.slice(0, 7)}</sub>\n` +
      `<!-- pinup ${JSON.stringify(anchor)} -->`,
  )
  assert.deepEqual(parseAnchor(issue?.body ?? null), anchor)

  // a file with uncommitted changes says so; a long first line makes a title of 120 characters
  writeFileSync(join(repo.dir, 'notes.md'), '# Changed\n')
  try {
    const long = 'x'.repeat(200)
    const res = await api('/api/threads', { method: 'POST', body: { canvas: 'board.canvas', file: 'notes.md', x: 1, y: 2, text: long } })
    assert.equal(res.status, 201)
    assert.match(fake.issues.at(-1)?.body ?? '', new RegExp(`, commit ${head.slice(0, 7)} with uncommitted changes</sub>`))
    assert.equal(fake.issues.at(-1)?.title, long.slice(0, 120))
  } finally {
    git(repo.dir, 'checkout', '--', 'notes.md')
  }
})

test('POST /api/threads refuses an empty comment and a file outside the repository', async () => {
  const count = fake.issues.length
  const post = (/** @type {object} */ body) =>
    api('/api/threads', { method: 'POST', body: { canvas: 'board.canvas', x: 1, y: 2, ...body } })
  assert.deepEqual(await post({ text: '  \n' }).then((r) => [r.status, r.json]), [400, { error: 'the comment is empty' }])
  assert.deepEqual(await post({ text: 'hi', file: '../x' }).then((r) => [r.status, r.json]), [
    400,
    { error: 'the file is not a path in the repository' },
  ])
  assert.deepEqual(await post({ text: 'hi', canvas: '../x.canvas' }).then((r) => [r.status, r.json]), [
    400,
    { error: 'the canvas is not a path in the repository' },
  ])
  assert.deepEqual(await post({ text: 'hi', x: 'a' }).then((r) => [r.status, r.json]), [400, { error: 'x and y are not numbers' }])
  assert.equal(fake.issues.length, count)
})

test('GET /api/me says who is signed in and whether they can pin', async () => {
  const { status, json } = await api('/api/me')
  assert.equal(status, 200)
  assert.deepEqual(json, { login: 'octo', avatarUrl: 'https://avatars.example/octo', url: 'https://github.com/octo', canPin: true })
})

test('GET /api/events sends a changed event naming each file changed on disk, and each page that used one', async () => {
  const ctrl = new AbortController()
  const res = await fetch(app.origin + '/api/events', { signal: ctrl.signal })
  assert.equal(res.headers.get('content-type'), 'text/event-stream')
  const reader = /** @type {ReadableStream<Uint8Array>} */ (res.body).getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  /** @type {Set<string>} */
  const paths = new Set()
  /** @type {NodeJS.Timeout | undefined} */
  let timer
  const deadline = new Promise(
    (_, fail) => (timer = setTimeout(() => fail(new Error(`no event naming all four files: ${[...paths]}`)), 3000)),
  )
  try {
    /** @param {(text: string) => boolean} until */
    const readUntil = async (until) => {
      while (!until(buffer)) {
        const { value, done } = await Promise.race([reader.read(), deadline])
        if (done) throw new Error('the event stream ended')
        buffer += decoder.decode(value, { stream: true })
      }
    }
    await readUntil((b) => b.includes(': connected\n\n'))
    assert.match(buffer, /^retry: 1000\n\n/)
    // page.html's stylesheet, as the browser asks for it
    await raw('/files/page.css', { to: filesPort, headers: { referer: `${app.filesOrigin}/files/page.html` } })
    writeFileSync(join(repo.dir, 'page.css'), 'body { color: blue }\n')
    writeFileSync(join(repo.dir, 'live.html'), '<p>changed</p>\n')
    writeFileSync(join(repo.dir, 'board.canvas'), read('board.canvas'))
    await readUntil((b) => {
      for (const m of b.matchAll(/^data: (.*)\n\n/gm)) {
        const msg = JSON.parse(m[1])
        assert.equal(msg.type, 'changed')
        for (const p of msg.paths) paths.add(p)
      }
      return ['live.html', 'board.canvas', 'page.css', 'page.html'].every((p) => paths.has(p))
    })
  } finally {
    clearTimeout(timer)
    ctrl.abort()
    await reader.cancel().catch(() => {})
  }
  // page.html isn't written: it is there because its stylesheet is
  for (const p of ['live.html', 'board.canvas', 'page.css', 'page.html']) assert.ok(paths.has(p), p)
})

test('comments are off on a repository without a GitHub remote', async () => {
  const bare = tempRepo({ files: { 'a.canvas': '{"nodes":[],"edges":[]}' } })
  const cache = mkdtempSync(join(tmpdir(), 'pinup-cache-'))
  const other = await serve({ path: bare.dir, port: 0, cacheDir: cache, log: () => {} })
  try {
    const off = `${bare.dir} has no GitHub remote named origin; pass --repo owner/name`
    const state = await fetch(`${other.origin}/api/state`).then((r) => r.json())
    assert.deepEqual([state.repo, state.comments, state.canvases], [null, { off }, ['a.canvas']])
    const res = await fetch(`${other.origin}/api/threads`)
    assert.deepEqual([res.status, await res.json()], [503, { error: `comments are off: ${off}` }])
  } finally {
    await other.close()
    bare.remove()
    rmSync(cache, { recursive: true, force: true })
  }
})
