import { createHash } from 'node:crypto'
import { existsSync, readFileSync, readdirSync, realpathSync, renameSync, statSync, watch, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { homedir } from 'node:os'
import { basename, dirname, extname, join, posix, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { MAX_PAGE_HEIGHT, frameHeight, pageView, undrawable, validate } from '../lib/canvas.js'
import { GitHub, GitHubError, findToken } from './github.js'
import { githubRepo, repoRoot, revision } from './repo.js'
import { Thumbnails } from './thumbs.js'
import { Threads } from './threads.js'

const TOOL = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const SKIP = new Set(['node_modules', '.git'])

const TYPES = /** @type {Record<string, string>} */ ({
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.canvas': 'application/json; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.pdf': 'application/pdf',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
})
const IMAGE = /\.(png|jpe?g|gif|webp|avif|svg)$/i

/** @param {string} text */
export const versionOf = (text) => createHash('sha1').update(text).digest('hex').slice(0, 12)

/**
 * @param {string} dir @param {number} [limit] directories to look in
 * @returns {string[]} every .canvas file under dir, skipping node_modules, .git and hidden directories
 */
export function findCanvases(dir, limit = 2000) {
  const found = []
  const todo = [dir]
  for (let n = 0; todo.length && n < limit; n++) {
    const d = /** @type {string} */ (todo.shift())
    let entries
    try {
      entries = readdirSync(d, { withFileTypes: true })
    } catch {
      continue
    }
    for (const e of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      if (e.isDirectory() && !SKIP.has(e.name) && !e.name.startsWith('.')) todo.push(join(d, e.name))
      else if (e.isFile() && e.name.endsWith('.canvas')) found.push(join(d, e.name))
    }
  }
  return found
}

/**
 * A canvas as JSON in the layout of its file, when that is Obsidian's (a line per node and edge) or JSON.stringify's
 * with any indent, so a save changes only the lines of what changed. Line endings are kept too; any other layout
 * becomes JSON.stringify's.
 * @param {any} data @param {string} old the file as it is
 */
export function serializeCanvas(data, old) {
  const indent = /^\{\s*\n([ \t]+)"/.exec(old)?.[1] ?? '\t'
  const eol = old.includes('\r\n') ? '\r\n' : '\n'
  const oneLine = /^[ \t]*\{\s*"id"\s*:.*\},?\r?$/m.test(old)
  const text = oneLine
    ? `{\n${Object.entries(data)
        .map(([k, v]) =>
          Array.isArray(v) && (k === 'nodes' || k === 'edges')
            ? `${indent}${JSON.stringify(k)}:[${v.length ? `\n${v.map((it) => indent + indent + JSON.stringify(it)).join(',\n')}\n${indent}` : ''}]`
            : `${indent}${JSON.stringify(k)}:${JSON.stringify(v)}`,
        )
        .join(',\n')}\n}`
    : JSON.stringify(data, null, indent)
  return text.replace(/\n/g, eol) + (/\r?\n$/.test(old) ? eol : '')
}

/**
 * @param {string} html @returns {{ title?: string, width?: number }} the page's title and fixed design width
 */
export function pageMeta(html) {
  const title = /<title[^>]*>([^<]*)<\/title>/i.exec(html)?.[1].trim()
  const viewport = /<meta\s[^>]*name=["']?viewport["']?[^>]*>/i.exec(html)?.[0]
  const width = viewport ? /content=["'][^"']*\bwidth\s*=\s*(\d+)/i.exec(viewport)?.[1] : undefined
  return { ...(title ? { title } : {}), ...(width ? { width: Number(width) } : {}) }
}

/**
 * @typedef {{ path?: string, port?: number, repo?: string, label?: string, cacheDir?: string, log?: (msg: string) => void }} Options
 * @param {Options} options
 */
export async function serve(options = {}) {
  const log = options.log ?? ((/** @type {string} */ m) => console.log(m))
  if (!existsSync(resolve(options.path ?? '.'))) throw new Error(`${resolve(options.path ?? '.')} does not exist`)
  // real, as root is: a path through a symlink would otherwise lie outside it
  const start = realpathSync(resolve(options.path ?? '.'))
  const startDir = statSync(start).isDirectory() ? start : dirname(start)
  const root = realpathSync(await repoRoot(startDir).catch(() => startDir))
  /** @param {string} abs */
  const rel = (abs) => relative(root, abs).split(sep).join('/')
  /** @param {string} p absolute */
  const inside = (p) => (p === root || p.startsWith(root + sep)) && !relative(root, p).split(sep).includes('.git')
  /**
   * @param {string} r @returns {string | null} the absolute path of a repo-relative path, if it stays inside, symlinks
   *   followed: a committed link to / would otherwise serve the whole disk
   */
  const abs = (r) => {
    const p = resolve(root, r)
    return inside(p) && inside(real(p)) ? p : null
  }
  /** @param {string} p @returns {string} p with symlinks resolved, as far as it exists */
  const real = (p) => {
    try {
      return realpathSync(p)
    } catch {
      return dirname(p) === p ? p : join(real(dirname(p)), basename(p))
    }
  }

  const canvases = () => {
    const found = findCanvases(startDir).map(rel)
    const first = start.endsWith('.canvas') ? rel(start) : null
    return first && !found.includes(first) ? [first, ...found] : found
  }

  // comments
  const repo = await githubRepo(root, options.repo)
  const label = options.label ?? 'design-comment'
  const token = repo ? await findToken() : null
  const gh = token ? new GitHub({ token: token.token }) : null
  const threads = gh && repo ? new Threads(gh, repo, label) : null
  const commentsOff = !repo
    ? `${root} has no GitHub remote named origin; pass --repo owner/name`
    : !token
      ? 'no GitHub token: run `gh auth login`, or set GH_TOKEN'
      : null

  // live reload: watch the directories the canvases and their files live in
  /** @type {Set<import('node:http').ServerResponse>} */
  const clients = new Set()
  /** @type {Map<string, import('node:fs').FSWatcher>} */
  const watchers = new Map()
  /** @type {Set<string>} */
  let changed = new Set()
  /** @type {Map<string, Set<string>>} each file served to a board, and the files whose requests named it as Referer */
  const usedBy = new Map()
  /** @type {NodeJS.Timeout | undefined} */
  let flush
  /** @param {string} dir absolute */
  const watchDir = (dir) => {
    if (watchers.has(dir) || watchers.size >= 1000 || !existsSync(dir)) return
    try {
      const w = watch(dir, (_, name) => {
        if (!name) return
        changed.add(rel(join(dir, name.toString())))
        clearTimeout(flush)
        flush = setTimeout(() => {
          // and every file that used a changed one, through stylesheets and scripts, so its frames reload
          for (const p of changed) for (const user of usedBy.get(p) ?? []) changed.add(user)
          const paths = [...changed]
          changed = new Set()
          for (const res of clients) res.write(`data: ${JSON.stringify({ type: 'changed', paths })}\n\n`)
        }, 80)
      })
      w.on('error', () => {
        w.close()
        watchers.delete(dir)
      })
      watchers.set(dir, w)
    } catch {
      // a directory that vanished between the check and the watch
    }
  }
  /** @param {string} dir absolute */
  const watchTree = (dir) => {
    watchDir(dir)
    let entries
    try {
      entries = readdirSync(dir, { withFileTypes: true })
    } catch {
      return // unreadable, as findCanvases skips it
    }
    for (const e of entries) if (e.isDirectory() && !SKIP.has(e.name) && !e.name.startsWith('.')) watchTree(join(dir, e.name))
  }
  watchTree(startDir)

  const cacheDir = options.cacheDir ?? join(process.env.XDG_CACHE_HOME || join(homedir(), '.cache'), 'pinup')
  /** @type {Thumbnails} */
  let thumbs

  /**
   * @param {string} canvasRel
   * @returns {{ path: string, version: string, data: any, problems: string[], files: Record<string, any> }}
   */
  const loadCanvas = (canvasRel) => {
    const p = abs(canvasRel)
    if (!p || !p.endsWith('.canvas')) throw new HttpError(400, `${canvasRel} is not a .canvas file in the repository`)
    if (!existsSync(p)) throw new HttpError(404, `${canvasRel} does not exist`)
    const text = readFileSync(p, 'utf8')
    let data
    try {
      data = JSON.parse(text)
    } catch (e) {
      throw new HttpError(422, `${canvasRel} is not JSON: ${/** @type {Error} */ (e).message}`)
    }
    const broken = undrawable(data)
    if (broken.length)
      throw new HttpError(
        422,
        `${canvasRel} can't be drawn: ${broken.slice(0, 3).join('; ')}${broken.length > 3 ? '; …' : ''} (pinup check lists every problem)`,
      )
    const dir = posix.dirname(canvasRel)
    /** @type {Record<string, any>} */
    const files = {}
    for (const n of Array.isArray(data?.nodes) ? data.nodes : []) {
      if (n?.type !== 'file' && !(n?.type === 'group' && typeof n.background === 'string')) continue
      const f = n.type === 'file' ? n.file : n.background
      if (typeof f !== 'string' || f in files) continue
      const fileRel = posix.normalize(posix.join(dir, f))
      const fileAbs = abs(fileRel)
      const exists = !!fileAbs && existsSync(fileAbs) && statSync(fileAbs).isFile()
      const kind = /\.html?$/i.test(f) ? 'html' : IMAGE.test(f) ? 'image' : /\.md$/i.test(f) ? 'markdown' : 'other'
      files[f] = {
        path: fileRel,
        exists,
        kind,
        ...(exists && kind === 'html' ? pageMeta(readFileSync(/** @type {string} */ (fileAbs), 'utf8')) : {}),
      }
      if (fileAbs) watchDir(dirname(fileAbs))
    }
    const problems = validate(data, (f) => files[f]?.exists ?? true)
    return { path: canvasRel, version: versionOf(text), data, problems, files }
  }

  /** @param {import('node:http').IncomingMessage} req @returns {Promise<any>} */
  const body = async (req) => {
    let s = ''
    for await (const chunk of req) {
      s += chunk
      if (s.length > 16 << 20) throw new HttpError(413, 'the request is over 16 MB')
    }
    try {
      return JSON.parse(s)
    } catch {
      throw new HttpError(400, 'the request body is not JSON')
    }
  }

  /** @returns {Threads} */
  const needThreads = () => {
    if (!threads) throw new HttpError(503, `comments are off: ${commentsOff}`)
    return threads
  }

  /**
   * @param {import('node:http').IncomingMessage} req @param {import('node:http').ServerResponse} res
   * @returns {Promise<unknown>}
   */
  const handle = async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://x')
    const path = safeDecode(url.pathname)
    if (path === null) throw new HttpError(400, 'the path is not valid percent-encoding')
    const method = req.method ?? 'GET'
    /** @param {number} status @param {unknown} value */
    const json = (status, value) => {
      res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
      res.end(JSON.stringify(value))
    }
    /** @param {string} file @param {Record<string, string>} [headers] */
    const sendFile = (file, headers = {}) => {
      res.writeHead(200, {
        'content-type': TYPES[extname(file).toLowerCase()] ?? 'application/octet-stream',
        'cache-control': 'no-cache',
        ...headers,
      })
      res.end(readFileSync(file))
    }

    // Only this machine's browser, on this server's own pages: the server posts with the user's GitHub token and writes
    // canvases, so a page from another site (directly or by DNS rebinding) must not reach it, and neither must a board,
    // which is served from the files server's origin.
    const host = req.headers.host ?? ''
    if (!viewerHosts.includes(host)) return json(403, { error: 'unknown host' })
    const site = req.headers['sec-fetch-site']
    if (site && site !== 'same-origin' && site !== 'none') return json(403, { error: 'cross-site request' })
    if (method !== 'GET' && (req.headers['x-pinup'] !== '1' || (req.headers.origin && req.headers.origin !== `http://${host}`)))
      return json(403, { error: 'a write must come from the viewer' })

    if (method === 'GET' && (path === '/' || path === '/index.html')) return sendFile(join(TOOL, 'viewer/index.html'))
    if (method === 'GET' && (path.startsWith('/viewer/') || path.startsWith('/lib/'))) {
      const file = resolve(TOOL, '.' + path)
      if (file.startsWith(join(TOOL, path.split('/')[1]) + sep) && existsSync(file) && statSync(file).isFile()) return sendFile(file)
      return json(404, { error: 'not found' })
    }
    if (path === '/api/state' && method === 'GET')
      return json(200, {
        root: basename(root),
        repo: repo && `${repo.owner}/${repo.name}`,
        label,
        canvases: canvases(),
        comments: commentsOff ? { off: commentsOff } : { source: token?.source },
        thumbnails: thumbs.unavailable,
        files: portOf(filesServer),
      })

    if (path === '/api/events' && method === 'GET') {
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', connection: 'keep-alive' })
      res.write(': connected\n\n')
      clients.add(res)
      req.on('close', () => clients.delete(res))
      return undefined
    }

    if (path === '/api/canvas') {
      const canvasRel = url.searchParams.get('path') ?? ''
      if (method === 'GET') return json(200, loadCanvas(canvasRel))
      if (method === 'PUT') {
        const { data, version } = await body(req)
        const current = loadCanvas(canvasRel)
        if (current.version !== version) return json(409, current)
        const broken = undrawable(data)
        if (broken.length) throw new HttpError(400, `the canvas can't be drawn: ${broken[0]}`)
        const file = /** @type {string} */ (abs(canvasRel))
        const old = readFileSync(file, 'utf8')
        const text = serializeCanvas(data, old)
        writeFileSync(`${file}.pinup-tmp`, text)
        renameSync(`${file}.pinup-tmp`, file)
        return json(200, loadCanvas(canvasRel))
      }
    }

    if (path === '/api/thumb' && method === 'GET') {
      const file = url.searchParams.get('file') ?? ''
      const width = Number(url.searchParams.get('width'))
      const height = Number(url.searchParams.get('height'))
      const size = url.searchParams.get('size') === 'small' ? 'small' : 'full'
      const p = abs(file)
      if (!p || !/\.html?$/i.test(p) || !existsSync(p)) return json(404, { error: `${file} is not an HTML file in the repository` })
      if (!Number.isInteger(width) || width < 100 || width > 4000)
        return json(400, { error: 'width is not a whole number of px from 100 to 4000' })
      if (!Number.isInteger(height) || height < 1 || height > MAX_PAGE_HEIGHT)
        return json(400, { error: `height is not a whole number of px from 1 to ${MAX_PAGE_HEIGHT}` })
      if (thumbs.unavailable) return json(503, { error: thumbs.unavailable })
      const entry = await thumbs.get(file, width, height, url.searchParams.has('urgent'))
      for (const dep of Object.keys(entry.deps)) {
        const d = abs(dep)
        if (d) watchDir(dirname(d))
      }
      if (req.headers['if-none-match'] === `"${entry.key}"`) {
        res.writeHead(304)
        return res.end()
      }
      return sendFile(`${entry.base}-${size}.jpg`, {
        etag: `"${entry.key}"`,
        'x-page-height': String(entry.height),
        'x-viewport-height': entry.viewportHeight === null ? 'any' : String(entry.viewportHeight),
      })
    }

    if (path === '/api/me' && method === 'GET') return json(200, await needThreads().me())
    if (path === '/api/threads' && method === 'GET') return json(200, await needThreads().list())
    if (path === '/api/threads' && method === 'POST') {
      const t = needThreads()
      const { canvas, file, node, x, y, text, context } = await body(req)
      if (typeof text !== 'string' || !text.trim()) throw new HttpError(400, 'the comment is empty')
      if (typeof canvas !== 'string' || !abs(canvas)) throw new HttpError(400, 'the canvas is not a path in the repository')
      if (!Number.isFinite(x) || !Number.isFinite(y)) throw new HttpError(400, 'x and y are not numbers')
      if (file !== undefined && (typeof file !== 'string' || !abs(file)))
        throw new HttpError(400, 'the file is not a path in the repository')
      const { commit, dirty } = await revision(root, file ?? canvas)
      const anchor = {
        v: /** @type {const} */ (1),
        canvas,
        ...(file ? { file } : {}),
        ...(typeof node === 'string' ? { node } : {}),
        x: Math.round(x),
        y: Math.round(y),
        commit,
      }
      const first = text.trim().split('\n')[0].trim()
      const title = (typeof context === 'string' && context ? `${context}: ${first}` : first).slice(0, 120)
      return json(201, await t.create({ title, text, anchor, dirty }))
    }
    const thread = /^\/api\/threads\/(\d+)(\/replies)?$/.exec(path)
    if (thread) {
      const t = needThreads()
      const n = Number(thread[1])
      if (!thread[2] && method === 'GET') return json(200, await t.get(n))
      if (!thread[2] && method === 'PATCH') {
        const { state, text } = await body(req)
        if (state === 'open' || state === 'closed') return json(200, await t.setState(n, state))
        if (typeof text === 'string' && text.trim()) return json(200, await t.edit(n, text))
        throw new HttpError(400, 'nothing to change: send state "open" or "closed", or a non-empty text')
      }
      if (thread[2] && method === 'GET') return json(200, await t.replies(n))
      if (thread[2] && method === 'POST') {
        const { text } = await body(req)
        if (typeof text !== 'string' || !text.trim()) throw new HttpError(400, 'the reply is empty')
        return json(201, await t.reply(n, text))
      }
    }
    const reply = /^\/api\/replies\/(\d+)$/.exec(path)
    if (reply) {
      const t = needThreads()
      if (method === 'PATCH') {
        const { text } = await body(req)
        if (typeof text !== 'string' || !text.trim()) throw new HttpError(400, 'the reply is empty')
        return json(200, await t.editReply(Number(reply[1]), text))
      }
      if (method === 'DELETE') {
        await t.deleteReply(Number(reply[1]))
        return json(200, {})
      }
    }
    return json(404, { error: `no ${method} ${path}` })
  }

  /**
   * The repository's files, for the boards: on an origin of their own, so a script in a board can't reach the viewer or
   * its API. Each request's Referer records which page or stylesheet used the file, so a change reloads the frames
   * that use it.
   * @param {import('node:http').IncomingMessage} req @param {import('node:http').ServerResponse} res
   */
  const handleFiles = async (req, res) => {
    const path = safeDecode(new URL(req.url ?? '/', 'http://x').pathname)
    if (path === null) throw new HttpError(400, 'the path is not valid percent-encoding')
    const port = portOf(filesServer)
    const no = (/** @type {number} */ status, /** @type {string} */ error) => {
      res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' })
      res.end(JSON.stringify({ error }))
    }
    if (!hostsOf(port).includes(req.headers.host ?? '')) return no(403, 'unknown host')
    if (req.headers['sec-fetch-site'] === 'cross-site') return no(403, 'cross-site request')
    if (req.method !== 'GET' && req.method !== 'HEAD') return no(405, 'only GET')
    const r = path.startsWith('/files/') ? path.slice('/files/'.length) : null
    const file = r === null ? null : abs(r)
    if (!file || !existsSync(file) || !statSync(file).isFile()) return no(404, 'not found')
    const from = req.headers.referer && URL.parse(req.headers.referer)
    if (from && from.host === req.headers.host && from.pathname.startsWith('/files/')) {
      const user = abs(safeDecode(from.pathname.slice('/files/'.length)) ?? '')
      if (user) usedBy.set(rel(file), (usedBy.get(rel(file)) ?? new Set()).add(rel(user)))
    }
    const viewer = req.headers.origin
    res.writeHead(200, {
      'content-type': TYPES[extname(file).toLowerCase()] ?? 'application/octet-stream',
      'cache-control': 'no-cache',
      // the viewer reads .md files
      ...(viewer && viewerHosts.some((h) => viewer === `http://${h}`) ? { 'access-control-allow-origin': viewer, vary: 'origin' } : {}),
    })
    res.end(req.method === 'HEAD' ? undefined : readFileSync(file))
  }

  /** @param {(req: import('node:http').IncomingMessage, res: import('node:http').ServerResponse) => Promise<unknown>} h */
  const listener = (h) =>
    /** @type {import('node:http').RequestListener} */ (
      (req, res) => {
        h(req, res).catch((/** @type {any} */ e) => {
          const status = e instanceof HttpError || e instanceof GitHubError ? e.status : 500
          if (status === 500) log(`pinup: ${e.stack ?? e}`)
          if (!res.headersSent) res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' })
          res.end(JSON.stringify({ error: e.message ?? String(e) }))
        })
      }
    )
  const server = createServer(listener(handle))
  const filesServer = createServer(listener(handleFiles))

  const wanted = options.port ?? 4280
  await new Promise((done, fail) => {
    let tries = 0
    server.on('error', (/** @type {NodeJS.ErrnoException} */ e) => {
      if (e.code === 'EADDRINUSE' && wanted !== 0 && ++tries < 20) server.listen(wanted + tries, '127.0.0.1')
      else fail(e)
    })
    server.listen(wanted, '127.0.0.1', () => done(undefined))
  })
  const port = portOf(server)
  const origin = `http://127.0.0.1:${port}`
  const viewerHosts = hostsOf(port)
  // next to the viewer's port when it is free, so a restarted server keeps an open viewer's frames working
  await new Promise((done, fail) => {
    filesServer.once('error', (/** @type {NodeJS.ErrnoException} */ e) => {
      if (e.code === 'EADDRINUSE') filesServer.once('error', fail).listen(0, '127.0.0.1')
      else fail(e)
    })
    filesServer.listen(wanted === 0 ? 0 : port + 1, '127.0.0.1', () => done(undefined))
  })
  const filesOrigin = `http://127.0.0.1:${portOf(filesServer)}`
  thumbs = new Thumbnails({ cacheDir, root, origin: filesOrigin, log })

  return {
    origin,
    filesOrigin,
    root,
    repo,
    label,
    commentsOff,
    canvases,
    thumbs,
    /** Renders every page the canvases show that has no current screenshot, behind any a viewer asks for. */
    prerender() {
      for (const c of canvases()) {
        let loaded
        try {
          loaded = loadCanvas(c)
        } catch {
          continue
        }
        for (const n of loaded.data.nodes ?? []) {
          const f = loaded.files[n.file]
          if (n.type !== 'file' || f?.kind !== 'html' || !f.exists) continue
          const { viewport, y, h } = pageView(n, f.width)
          thumbs.get(f.path, Math.round(viewport), frameHeight(y, h)).catch(() => {})
        }
      }
    },
    async close() {
      for (const res of clients) res.end()
      for (const w of watchers.values()) w.close()
      clearTimeout(flush)
      await thumbs.close()
      const closed = [server, filesServer].map((s) => new Promise((done) => s.close(done)))
      server.closeAllConnections()
      filesServer.closeAllConnections()
      await Promise.all(closed)
    },
  }
}

/** @param {import('node:net').Server} server */
const portOf = (server) => /** @type {import('node:net').AddressInfo} */ (server.address()).port

/** @param {number} port @returns {string[]} the Host headers this machine's browser sends to the port */
const hostsOf = (port) => [`127.0.0.1:${port}`, `localhost:${port}`, `[::1]:${port}`]

/** @param {string} s @returns {string | null} */
function safeDecode(s) {
  try {
    return decodeURIComponent(s)
  } catch {
    return null
  }
}

export class HttpError extends Error {
  /** @param {number} status @param {string} message */
  constructor(status, message) {
    super(message)
    this.status = status
  }
}
