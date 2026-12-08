import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

const run = promisify(execFile)

/** @returns {Promise<{ token: string, source: string } | null>} the GH_TOKEN or GITHUB_TOKEN, else the GitHub CLI's login */
export async function findToken() {
  for (const name of ['GH_TOKEN', 'GITHUB_TOKEN']) {
    const token = process.env[name]?.trim()
    if (token) return { token, source: name }
  }
  try {
    const { stdout } = await run('gh', ['auth', 'token', '--hostname', 'github.com'])
    return stdout.trim() ? { token: stdout.trim(), source: 'gh auth token' } : null
  } catch {
    return null
  }
}

export class GitHubError extends Error {
  /** @param {number} status @param {string} message */
  constructor(status, message) {
    super(message)
    this.status = status
  }
}

/** A GitHub REST client that revalidates every GET with its ETag, so polling an unchanged list costs no rate limit. */
export class GitHub {
  /** @param {{ token: string, api?: string }} options */
  constructor({ token, api = process.env.GITHUB_API_URL || 'https://api.github.com' }) {
    this.token = token
    this.api = api.replace(/\/$/, '')
    /** @type {Map<string, { etag: string, body: any, next: string | null }>} */
    this.cache = new Map()
  }

  /**
   * @param {string} method @param {string} path a path under the API or a full URL from a Link header
   * @param {{ body?: unknown, accept?: string }} [options]
   * @returns {Promise<{ body: any, next: string | null }>}
   */
  async send(method, path, { body, accept = 'application/vnd.github+json' } = {}) {
    const url = path.startsWith('http') ? path : this.api + path
    const key = `${accept} ${url}`
    const cached = method === 'GET' ? this.cache.get(key) : undefined
    const res = await fetch(url, {
      method,
      headers: {
        authorization: `Bearer ${this.token}`,
        accept,
        'x-github-api-version': '2022-11-28',
        'user-agent': 'pinup',
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        ...(cached ? { 'if-none-match': cached.etag } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
    if (res.status === 304 && cached) return cached
    const text = await res.text()
    let json = null
    let parsed = !text
    try {
      json = text ? JSON.parse(text) : null
      parsed = true
    } catch {
      // a proxy's or an outage's HTML page
    }
    if (!res.ok) {
      const reset = res.headers.get('x-ratelimit-reset')
      const limited = res.headers.get('x-ratelimit-remaining') === '0' && reset
      throw new GitHubError(
        res.status,
        limited
          ? `GitHub's rate limit is used up until ${new Date(Number(reset) * 1000).toLocaleTimeString()}`
          : `GitHub answered ${res.status} to ${method} ${new URL(url).pathname}: ${json?.message ?? res.statusText}`,
      )
    }
    if (!parsed) throw new GitHubError(502, `GitHub answered ${method} ${new URL(url).pathname} with something other than JSON`)
    const next = /<([^>]+)>;\s*rel="next"/.exec(res.headers.get('link') ?? '')?.[1] ?? null
    const etag = res.headers.get('etag')
    const out = { body: json, next }
    if (method === 'GET' && etag) this.cache.set(key, { etag, ...out })
    return out
  }

  /** @param {string} path @param {string} [accept] @returns {Promise<any>} */
  async get(path, accept) {
    return (await this.send('GET', path, { accept })).body
  }

  /** @param {string} path @param {string} [accept] @returns {Promise<any[]>} every page */
  async all(path, accept) {
    const items = []
    for (let url = /** @type {string | null} */ (path); url;) {
      const page = await this.send('GET', url, { accept })
      items.push(...page.body)
      url = page.next
    }
    return items
  }

  /** @param {string} method @param {string} path @param {unknown} [body] @param {string} [accept] */
  async write(method, path, body, accept) {
    return (await this.send(method, path, { body, accept })).body
  }
}
