// Comment threads stored as GitHub issues: one issue per thread, carrying a label; its replies are the issue's
// comments; resolving closes it. Where the thread is pinned lives in the issue body, below the comment, as a
// readable line plus a hidden JSON anchor (docs/threads.md).

import { GitHubError } from './github.js'

/**
 * Where a thread is pinned, all paths relative to the repository root:
 * - `file` + `x`, `y`: a point on that page (CSS px) or image (natural px), shown on every node of it that shows the point;
 *   `node` is the node it was placed on
 * - `node` alone + `x`, `y`: a point on a text, link or group node, from its top left corner
 * - neither: a point on the canvas
 * @typedef {{ v: 1, canvas: string, file?: string, node?: string, x: number, y: number, commit?: string | null }} Anchor
 */

const ANCHOR = /<!-- pinup (\{.*?\}) -->/
const FOOTER = /\n*<sub>Pinned (?:on|to) [^\n]*<\/sub>\s*\n?<!-- pinup \{.*?\} -->\s*$/
const FOOTER_HTML = /\s*<p[^>]*>\s*<sub>\s*Pinned (?:on|to) [\s\S]*?<\/sub>\s*<\/p>\s*$/

/** @param {string | null} body @returns {Anchor | null} */
export function parseAnchor(body) {
  const m = body ? ANCHOR.exec(body) : null
  if (!m) return null
  try {
    const a = JSON.parse(m[1])
    return a && typeof a.canvas === 'string' && Number.isFinite(a.x) && Number.isFinite(a.y) ? a : null
  } catch {
    return null
  }
}

/** @param {string | null} body the comment a thread opened with, without where it is pinned */
export const commentText = (body) => (body ?? '').replace(FOOTER, '').trimEnd()

/**
 * @param {{ owner: string, name: string }} repo
 * @param {Anchor} anchor
 * @param {boolean} dirty whether the pinned file had uncommitted changes
 */
export function footer(repo, anchor, dirty) {
  const blob = (/** @type {string} */ path) =>
    anchor.commit ? `[\`${path}\`](https://github.com/${repo.owner}/${repo.name}/blob/${anchor.commit}/${encodeURI(path)})` : `\`${path}\``
  const at = `at ${Math.round(anchor.x)}, ${Math.round(anchor.y)}`
  const where = anchor.file
    ? `Pinned on ${blob(anchor.file)} ${at}, on the canvas ${blob(anchor.canvas)}`
    : anchor.node
      ? `Pinned to the node \`${anchor.node}\` ${at}, on the canvas ${blob(anchor.canvas)}`
      : `Pinned on the canvas ${blob(anchor.canvas)} ${at}`
  const commit = anchor.commit ? `, commit ${anchor.commit.slice(0, 7)}${dirty ? ' with uncommitted changes' : ''}` : ''
  return `<sub>${where}${commit}</sub>\n<!-- pinup ${JSON.stringify(anchor)} -->`
}

/** @param {any} user */
const person = (user) => (user ? { login: user.login, avatarUrl: user.avatar_url, url: user.html_url } : null)

/** @param {any} issue */
function thread(issue) {
  return {
    number: issue.number,
    title: issue.title,
    state: issue.state,
    author: person(issue.user),
    createdAt: issue.created_at,
    updatedAt: issue.updated_at,
    closedAt: issue.closed_at,
    closedBy: person(issue.closed_by),
    replies: issue.comments,
    url: issue.html_url,
    anchor: parseAnchor(issue.body),
    text: commentText(issue.body),
    html: (issue.body_html ?? '').replace(FOOTER_HTML, ''),
  }
}
/** @typedef {ReturnType<typeof thread>} Thread */

/** @param {any} c */
const comment = (c) => ({
  id: c.id,
  author: person(c.user),
  createdAt: c.created_at,
  updatedAt: c.updated_at,
  url: c.html_url,
  text: c.body ?? '',
  html: c.body_html ?? '',
})

const FULL = 'application/vnd.github.full+json'

export class Threads {
  /**
   * @param {import('./github.js').GitHub} gh
   * @param {{ owner: string, name: string }} repo
   * @param {string} label the label every thread's issue carries
   */
  constructor(gh, repo, label) {
    this.gh = gh
    this.repo = repo
    this.label = label
    this.base = `/repos/${repo.owner}/${repo.name}`
  }

  /** @returns {Promise<Thread[]>} every thread, open and resolved */
  async list() {
    const issues = await this.gh.all(`${this.base}/issues?labels=${encodeURIComponent(this.label)}&state=all&per_page=100`, FULL)
    return issues.filter((i) => !i.pull_request).map(thread)
  }

  /** @param {number} number */
  async get(number) {
    return thread(await this.gh.get(`${this.base}/issues/${number}`, FULL))
  }

  /**
   * @param {{ title: string, text: string, anchor: Anchor, dirty: boolean }} t
   * @returns {Promise<Thread>}
   */
  async create({ title, text, anchor, dirty }) {
    await this.ensureLabel()
    const issue = await this.gh.write(
      'POST',
      `${this.base}/issues`,
      { title, body: `${text.trimEnd()}\n\n${footer(this.repo, anchor, dirty)}`, labels: [this.label] },
      FULL,
    )
    if (issue.labels.some((/** @type {any} */ l) => (l.name ?? l) === this.label)) return thread(issue)
    // labelling an issue as it is made takes push access; labelling it afterwards takes triage
    try {
      await this.gh.write('POST', `${this.base}/issues/${issue.number}/labels`, { labels: [this.label] })
    } catch (e) {
      if (!(e instanceof GitHubError) || ![403, 404, 422].includes(e.status)) throw e
      throw new GitHubError(
        403,
        `GitHub made issue #${issue.number} but not its label "${this.label}", which takes triage access to the repository; without the label the thread is not listed`,
      )
    }
    return this.get(issue.number)
  }

  async ensureLabel() {
    try {
      await this.gh.get(`${this.base}/labels/${encodeURIComponent(this.label)}`)
    } catch (e) {
      if (!(e instanceof GitHubError) || e.status !== 404) throw e
      await this.gh
        .write('POST', `${this.base}/labels`, { name: this.label, color: 'c5def5', description: 'A comment pinned on a design canvas' })
        .catch((e) => {
          if (!(e instanceof GitHubError) || e.status !== 422) throw e // 422: made meanwhile
        })
    }
  }

  /** @param {number} number the thread's opening comment, keeping where it is pinned @param {string} text */
  async edit(number, text) {
    const issue = await this.gh.get(`${this.base}/issues/${number}`)
    const kept = FOOTER.exec(issue.body ?? '')?.[0].trimStart()
    return thread(
      await this.gh.write('PATCH', `${this.base}/issues/${number}`, { body: kept ? `${text.trimEnd()}\n\n${kept}` : text }, FULL),
    )
  }

  /** @param {number} number @param {'open' | 'closed'} state */
  async setState(number, state) {
    return thread(
      await this.gh.write(
        'PATCH',
        `${this.base}/issues/${number}`,
        { state, ...(state === 'closed' ? { state_reason: 'completed' } : {}) },
        FULL,
      ),
    )
  }

  /** @param {number} number */
  async replies(number) {
    return (await this.gh.all(`${this.base}/issues/${number}/comments?per_page=100`, FULL)).map(comment)
  }

  /** @param {number} number @param {string} text */
  async reply(number, text) {
    return comment(await this.gh.write('POST', `${this.base}/issues/${number}/comments`, { body: text }, FULL))
  }

  /** @param {number} id @param {string} text */
  async editReply(id, text) {
    return comment(await this.gh.write('PATCH', `${this.base}/issues/comments/${id}`, { body: text }, FULL))
  }

  /** @param {number} id */
  async deleteReply(id) {
    await this.gh.write('DELETE', `${this.base}/issues/comments/${id}`)
  }

  /** @returns {Promise<{ login: string, avatarUrl: string, url: string, canPin: boolean }>} */
  async me() {
    const [user, repo] = await Promise.all([this.gh.get('/user'), this.gh.get(this.base)])
    return { .../** @type {any} */ (person(user)), canPin: !!(repo.permissions?.triage || repo.permissions?.push) }
  }
}
