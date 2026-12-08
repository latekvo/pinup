// An in-memory GitHub REST API: exactly the endpoints src/github.js and src/threads.js call, with GitHub's ETags,
// Link pagination and full+json bodies, for tests to point GITHUB_API_URL at.

import { createHash } from 'node:crypto'
import { createServer } from 'node:http'

/**
 * @typedef {{ login: string, id: number, avatar_url: string, html_url: string }} User
 * @typedef {{ number: number, title: string, body: string | null, body_html?: string, state: 'open' | 'closed',
 *   state_reason: string | null, labels: string[], user: User, created_at: string, updated_at: string,
 *   closed_at: string | null, closed_by: User | null, pull_request?: object }} Issue
 * @typedef {{ id: number, issue: number, body: string, user: User, created_at: string, updated_at: string }} Comment
 * @typedef {{ method: string, path: string, query: URLSearchParams, accept: string, ifNoneMatch: string | undefined,
 *   body: any, status: number }} Request
 * @typedef {{ status: number, body?: unknown, text?: string, headers?: Record<string, string> }} Answer text: a body that isn't JSON
 */

/**
 * The HTML GitHub renders a comment as, for what pinup writes: paragraphs, line breaks, links, code spans and `<sub>`;
 * HTML comments removed.
 * @param {string} md
 */
export function render(md) {
  const inline = (/** @type {string} */ s) =>
    s
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/&lt;(\/?)sub&gt;/g, '<$1sub>')
      .replace(/`([^`]+)`/g, '<code>$1</code>')
      .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
      .replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, '<a href="$2" rel="nofollow">$1</a>')
  return md
    .replace(/<!--[\s\S]*?-->/g, '')
    .split(/\n{2,}/)
    .map((b) => b.trim())
    .filter(Boolean)
    .map((b) => `<p dir="auto">${inline(b).replace(/\n/g, '<br>\n')}</p>`)
    .join('\n')
}

const sha = (/** @type {string} */ s) => createHash('sha1').update(s).digest('hex')

/**
 * @param {{ owner?: string, name?: string, token?: string, login?: string,
 *   permissions?: Record<string, boolean>, dropLabels?: boolean }} [options]
 *   dropLabels: create issues without the labels asked for, as GitHub does for a user without push access; labelling an
 *   issue afterwards takes triage
 */
export async function fakeGitHub(options = {}) {
  const { owner = 'acme', name = 'demo', token = 'fake', login = 'octo' } = options
  const settings = { permissions: options.permissions ?? { pull: true, triage: true, push: true }, dropLabels: !!options.dropLabels }
  /** @type {User} */
  const me = { login, id: 1, avatar_url: `https://avatars.example/${login}`, html_url: `https://github.com/${login}` }
  /** @type {Map<string, { name: string, color: string, description: string }>} */
  const labels = new Map()
  /** @type {Issue[]} */
  const issues = []
  /** @type {Comment[]} */
  const comments = []
  /** @type {Request[]} */
  const requests = []
  /** @type {((r: Request) => Answer | undefined) | null} answers a request instead of the fake, when it returns one */
  let hook = null
  let clock = Date.UTC(2026, 0, 1)
  let commentIds = 1000
  const now = () => new Date((clock += 1000)).toISOString()
  const repoUrl = `https://github.com/${owner}/${name}`

  /** @param {Issue} i @param {boolean} full */
  const issueJson = (i, full) => ({
    number: i.number,
    title: i.title,
    body: i.body,
    ...(full ? { body_html: i.body_html ?? render(i.body ?? ''), body_text: i.body ?? '' } : {}),
    state: i.state,
    state_reason: i.state_reason,
    labels: i.labels.map((l) => ({ name: l, color: labels.get(l)?.color ?? 'ededed' })),
    user: i.user,
    comments: comments.filter((c) => c.issue === i.number).length,
    created_at: i.created_at,
    updated_at: i.updated_at,
    closed_at: i.closed_at,
    closed_by: i.closed_by,
    html_url: `${repoUrl}/issues/${i.number}`,
    ...(i.pull_request ? { pull_request: i.pull_request } : {}),
  })
  /** @param {Comment} c @param {boolean} full */
  const commentJson = (c, full) => ({
    id: c.id,
    body: c.body,
    ...(full ? { body_html: render(c.body), body_text: c.body } : {}),
    user: c.user,
    created_at: c.created_at,
    updated_at: c.updated_at,
    html_url: `${repoUrl}/issues/${c.issue}#issuecomment-${c.id}`,
  })

  /**
   * @param {Partial<Issue> & { title: string }} fields
   * @returns {Issue} an issue made directly, without a request
   */
  const addIssue = (fields) => {
    const at = now()
    /** @type {Issue} */
    const issue = {
      number: issues.length + 1,
      body: null,
      state: 'open',
      state_reason: null,
      labels: [],
      user: me,
      created_at: at,
      updated_at: at,
      closed_at: null,
      closed_by: null,
      ...fields,
    }
    issues.push(issue)
    return issue
  }

  /**
   * @param {Request} r @param {URL} url
   * @returns {Answer}
   */
  const route = (r, url) => {
    const full = r.accept.includes('full+json')
    const { method, path } = r
    if (path === '/user' && method === 'GET') return { status: 200, body: me }
    const m = /^\/repos\/([^/]+)\/([^/]+)(\/.*)?$/.exec(path)
    if (!m || m[1] !== owner || m[2] !== name) return { status: 404, body: { message: 'Not Found' } }
    const rest = m[3] ?? ''
    /** @type {RegExpExecArray | null} */
    let p
    if (rest === '' && method === 'GET')
      return {
        status: 200,
        body: { full_name: `${owner}/${name}`, permissions: { admin: false, maintain: false, ...settings.permissions } },
      }
    if ((p = /^\/labels\/([^/]+)$/.exec(rest)) && method === 'GET') {
      const label = labels.get(decodeURIComponent(p[1]))
      return label ? { status: 200, body: label } : { status: 404, body: { message: 'Not Found' } }
    }
    if (rest === '/labels' && method === 'POST') {
      if (labels.has(r.body.name)) return { status: 422, body: { message: 'Validation Failed' } }
      const label = { name: r.body.name, color: r.body.color, description: r.body.description }
      labels.set(label.name, label)
      return { status: 201, body: label }
    }
    if (rest === '/issues' && method === 'GET') {
      const want = (r.query.get('labels') ?? '').split(',').filter(Boolean)
      const state = r.query.get('state') ?? 'open'
      const per = Math.min(100, Number(r.query.get('per_page') ?? 30))
      const page = Number(r.query.get('page') ?? 1)
      const matching = issues
        .filter((i) => want.every((l) => i.labels.includes(l)) && (state === 'all' || i.state === state))
        .sort((a, b) => b.number - a.number)
      const last = Math.max(1, Math.ceil(matching.length / per))
      /** @param {number} n */
      const link = (n) => {
        const q = new URLSearchParams(r.query)
        q.set('page', String(n))
        return `${url.origin}${path}?${q}`
      }
      const headers = page < last ? { link: `<${link(page + 1)}>; rel="next", <${link(last)}>; rel="last"` } : undefined
      return { status: 200, body: matching.slice((page - 1) * per, page * per).map((i) => issueJson(i, full)), headers }
    }
    if (rest === '/issues' && method === 'POST') {
      const issue = addIssue({
        title: r.body.title,
        body: r.body.body ?? null,
        labels: settings.dropLabels ? [] : (r.body.labels ?? []),
      })
      for (const l of issue.labels) if (!labels.has(l)) labels.set(l, { name: l, color: 'ededed', description: '' })
      return { status: 201, body: issueJson(issue, full) }
    }
    if ((p = /^\/issues\/comments\/(\d+)$/.exec(rest))) {
      const id = Number(p[1])
      const c = comments.find((x) => x.id === id)
      if (!c) return { status: 404, body: { message: 'Not Found' } }
      if (method === 'PATCH') {
        Object.assign(c, { body: r.body.body, updated_at: now() })
        return { status: 200, body: commentJson(c, full) }
      }
      if (method === 'DELETE') {
        comments.splice(comments.indexOf(c), 1)
        return { status: 204 }
      }
    }
    if ((p = /^\/issues\/(\d+)\/labels$/.exec(rest)) && method === 'POST') {
      const n = Number(p[1])
      const issue = issues.find((i) => i.number === n)
      if (!issue) return { status: 404, body: { message: 'Not Found' } }
      if (!settings.permissions.triage && !settings.permissions.push)
        return { status: 403, body: { message: 'Resource not accessible by personal access token' } }
      for (const l of r.body.labels) if (!issue.labels.includes(l)) issue.labels.push(l)
      issue.updated_at = now()
      return { status: 200, body: issue.labels.map((l) => ({ name: l, color: labels.get(l)?.color ?? 'ededed' })) }
    }
    if ((p = /^\/issues\/(\d+)(\/comments)?$/.exec(rest))) {
      const n = Number(p[1])
      const issue = issues.find((i) => i.number === n)
      if (!issue) return { status: 404, body: { message: 'Not Found' } }
      if (!p[2] && method === 'GET') return { status: 200, body: issueJson(issue, full) }
      if (!p[2] && method === 'PATCH') {
        const { body, state, state_reason, title } = r.body
        if (body !== undefined) Object.assign(issue, { body, body_html: undefined })
        if (title !== undefined) issue.title = title
        if (state === 'closed' && issue.state === 'open') Object.assign(issue, { closed_at: now(), closed_by: me })
        if (state === 'open') Object.assign(issue, { closed_at: null, closed_by: null })
        if (state) Object.assign(issue, { state, state_reason: state === 'closed' ? (state_reason ?? 'completed') : 'reopened' })
        issue.updated_at = now()
        return { status: 200, body: issueJson(issue, full) }
      }
      if (p[2] && method === 'GET') {
        const per = Math.min(100, Number(r.query.get('per_page') ?? 30))
        return {
          status: 200,
          body: comments
            .filter((c) => c.issue === issue.number)
            .slice(0, per)
            .map((c) => commentJson(c, full)),
        }
      }
      if (p[2] && method === 'POST') {
        const at = now()
        /** @type {Comment} */
        const c = { id: ++commentIds, issue: issue.number, body: r.body.body, user: me, created_at: at, updated_at: at }
        comments.push(c)
        issue.updated_at = at
        return { status: 201, body: commentJson(c, full) }
      }
    }
    return { status: 404, body: { message: 'Not Found' } }
  }

  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', `http://${req.headers.host}`)
    let text = ''
    for await (const chunk of req) text += chunk
    const ifNoneMatch = req.headers['if-none-match']
    /** @type {Request} */
    const r = {
      method: req.method ?? 'GET',
      path: url.pathname,
      query: url.searchParams,
      accept: req.headers.accept ?? '',
      ifNoneMatch: Array.isArray(ifNoneMatch) ? ifNoneMatch[0] : ifNoneMatch,
      body: text ? JSON.parse(text) : undefined,
      status: 0,
    }
    requests.push(r)
    const answer =
      req.headers.authorization !== `Bearer ${token}` ? { status: 401, body: { message: 'Bad credentials' } } : (hook?.(r) ?? route(r, url))
    /** @type {Record<string, string>} */
    const headers = { ...answer.headers }
    const json = answer.text ?? (answer.body === undefined ? '' : JSON.stringify(answer.body))
    if (r.method === 'GET' && answer.status === 200) {
      // GitHub's ETag depends on the representation, so the same issue asked for as full+json has another
      headers.etag = `W/"${sha(`${r.accept}\0${json}`)}"`
      if (r.ifNoneMatch === headers.etag) {
        r.status = 304
        res.writeHead(304, { etag: headers.etag })
        return res.end()
      }
    }
    r.status = answer.status
    res.writeHead(answer.status, json ? { 'content-type': 'application/json; charset=utf-8', ...headers } : headers)
    res.end(json)
  })
  await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)))
  const port = /** @type {import('node:net').AddressInfo} */ (server.address()).port

  return {
    url: `http://127.0.0.1:${port}`,
    settings,
    labels,
    issues,
    comments,
    requests,
    addIssue,
    /** @param {((r: Request) => Answer | undefined) | null} fn */
    setHook(fn) {
      hook = fn
    },
    close() {
      server.closeAllConnections()
      return new Promise((done) => server.close(() => done(undefined)))
    },
  }
}
