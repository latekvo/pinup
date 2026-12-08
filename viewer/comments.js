// Comment threads: pins on the canvas, the panel listing and showing them, and the box that starts one.
// The server keeps them as GitHub issues (src/threads.js).

import { canvasToPage, contains, pageToCanvas, rectOf } from '../lib/canvas.js'
import { api } from './api.js'

const POLL = 20_000

/** @typedef {import('../src/threads.js').Thread} Thread */
/** @typedef {{ id: number, author: { login: string, avatarUrl: string } | null, createdAt: string, updatedAt: string, url: string, text: string, html: string }} Reply */

/** @param {string} tag @param {Record<string, any>} [props] @param {...(Node | string)} kids */
const h = (tag, props = {}, ...kids) => {
  const el = Object.assign(document.createElement(tag), props)
  el.append(...kids)
  return el
}

const rtf = new Intl.RelativeTimeFormat(undefined, { numeric: 'auto' })
/** @param {string} iso */
const ago = (iso) => {
  const s = (new Date(iso).getTime() - Date.now()) / 1000
  for (const [unit, n] of /** @type {const} */ ([
    ['year', 31536e3],
    ['month', 2592e3],
    ['week', 604800],
    ['day', 86400],
    ['hour', 3600],
    ['minute', 60],
  ]))
    if (Math.abs(s) >= n) return rtf.format(Math.round(s / n), unit)
  return rtf.format(0, 'second')
}

/** GitHub's rendered markdown, with its links opening beside the canvas. @param {string} html */
const rendered = (html) => {
  const el = h('div', { className: 'md' })
  el.innerHTML = html
  for (const a of el.querySelectorAll('a')) Object.assign(a, { target: '_blank', rel: 'noopener' })
  return el
}

export class Comments {
  /**
   * @param {{ stage: HTMLElement, pins: HTMLElement, panel: HTMLElement, count: HTMLElement }} els
   * @param {{ camera: import('./camera.js').Camera, scene: import('./scene.js').Scene,
   *   data: () => import('../lib/canvas.js').Canvas, canvasPath: () => string | null, toast: (msg: string) => void,
   *   setTool: (tool: 'select' | 'comment') => void, onOpen: (n: number | null) => void, panelWidth: () => number }} app
   */
  constructor(els, app) {
    this.els = els
    this.app = app
    /** @type {Thread[]} */
    this.threads = []
    /** @type {{ login: string, avatarUrl: string, canPin: boolean } | null} */
    this.me = null
    /** @type {string | null} */
    this.off = null
    /** @type {'open' | 'closed' | 'all'} */
    this.filter = 'open'
    /** @type {number | null} */
    this.open = null
    /** @type {Map<number, Reply[]>} */
    this.replies = new Map()
    /** @type {{ el: HTMLElement, pin: HTMLElement, at: { x: number, y: number } } | null} */
    this.composer = null
    try {
      this.filter = /** @type {any} */ (localStorage.getItem('pinup:filter')) || 'open'
    } catch {}
  }

  /** @param {{ off?: string }} state */
  async start(state) {
    if (state.off) {
      this.off = state.off
      this.renderPanel()
      return
    }
    await this.refresh()
    setInterval(() => document.hidden || this.refresh(), POLL)
    addEventListener('visibilitychange', () => document.hidden || this.refresh())
  }

  /** Who is signed in: asked again on each refresh until GitHub answers, so a network blip doesn't leave comments off */
  async signIn() {
    try {
      this.me = await api('/api/me')
      this.off = null
    } catch (e) {
      this.off = /** @type {Error} */ (e).message
    }
  }

  async refresh() {
    if (!this.me) await this.signIn()
    if (!this.me) return this.renderPanel()
    try {
      this.threads = await api('/api/threads')
    } catch (e) {
      // the viewer's offline notice covers it
      if (!(/** @type {{ offline?: boolean }} */ (e).offline)) this.app.toast(`Comments: ${/** @type {Error} */ (e).message}`)
      return
    }
    const open = this.threads.find((t) => t.number === this.open)
    if (open && this.replies.has(open.number)) this.loadReplies(open.number)
    this.layout()
    this.renderPanel()
  }

  /** @param {Thread} t @returns {{ x: number, y: number }[]} where t shows on this canvas */
  spots(t) {
    const a = t.anchor
    if (!a) return []
    const nodes = this.app.data().nodes ?? []
    if (a.file) {
      const out = []
      for (const n of nodes) {
        const f = this.app.scene.file(n)
        if (f?.path !== a.file) continue
        const pv = this.app.scene.page(n)
        if (pv) {
          const p = pageToCanvas(n, pv, a)
          if (p) out.push(p)
          continue
        }
        const iv = this.app.scene.imageView(n)
        const p = iv && { x: n.x + iv.ox + a.x * iv.k, y: n.y + iv.oy + a.y * iv.k }
        if (p && p.x >= n.x && p.y >= n.y && p.x <= n.x + n.width && p.y <= n.y + n.height) out.push(p)
      }
      return out
    }
    if (a.canvas !== this.app.canvasPath()) return []
    if (a.node) {
      const n = nodes.find((m) => m.id === a.node)
      return n ? [{ x: n.x + Math.min(a.x, n.width), y: n.y + Math.min(a.y, n.height) }] : []
    }
    return [{ x: a.x, y: a.y }]
  }

  /** @param {Thread} t */
  shown(t) {
    return this.filter === 'all' || (this.filter === 'open' ? t.state === 'open' : t.state === 'closed')
  }

  /** Puts the pins where their threads sit on the canvas as it is now. */
  layout() {
    const pins = this.els.pins
    pins.replaceChildren(...(this.composer ? [this.composer.pin] : []))
    let open = 0
    for (const t of this.threads) {
      const spots = this.spots(t)
      if (spots.length && t.state === 'open') open++
      if (!this.shown(t) && t.number !== this.open) continue
      for (const s of spots) {
        const pin = h('button', {
          className: `pin${t.state === 'closed' ? ' resolved' : ''}${t.number === this.open ? ' active' : ''}`,
          title: `#${t.number} ${t.title}`,
          textContent: String(t.number),
        })
        pin.addEventListener('click', (e) => {
          e.stopPropagation()
          this.show(t.number, false)
        })
        pins.append(this.wrap(pin, s))
      }
    }
    this.els.count.textContent = open ? String(open) : ''
    if (this.composer) this.placeComposer()
  }

  /** @param {HTMLElement} pin @param {{ x: number, y: number }} at */
  wrap(pin, at) {
    const w = h('div', { className: 'pin-wrap' }, pin)
    Object.assign(w.style, { left: `${at.x}px`, top: `${at.y}px` })
    return w
  }

  /**
   * Starts a thread at a canvas point: on the page or image under it, else the node, else the canvas.
   * @param {{ x: number, y: number }} p
   */
  compose(p) {
    if (this.off) return this.app.toast(`Comments are off: ${this.off}`)
    if (this.me && !this.me.canPin)
      return this.app.toast(`Pinning a comment takes triage access to the repository; ${this.me.login} has none`)
    this.closeComposer()
    const pin = this.wrap(h('div', { className: 'pin draft' }), p)
    const area = h('textarea', { placeholder: 'Comment (Markdown; @name notifies them)', rows: 3 })
    const send = h('button', { className: 'primary', textContent: 'Comment', type: 'submit' })
    const cancel = h('button', { textContent: 'Cancel', type: 'button' })
    const el = h(
      'form',
      { className: 'composer' },
      area,
      h('div', { className: 'row' }, h('span', { className: 'hint', textContent: 'Ctrl+Enter' }), cancel, send),
    )
    this.composer = { el, pin, at: p }
    this.els.stage.append(el)
    this.layout()
    area.focus()
    cancel.addEventListener('click', () => this.closeComposer())
    area.addEventListener('keydown', (e) => {
      e.stopPropagation()
      if (e.key === 'Escape') this.closeComposer()
      if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) el.requestSubmit()
    })
    el.addEventListener('submit', async (e) => {
      e.preventDefault()
      if (!area.value.trim()) return
      send.disabled = true
      try {
        const t = await api('/api/threads', { method: 'POST', body: { ...this.anchorAt(p), text: area.value } })
        this.closeComposer()
        this.threads = [t, ...this.threads.filter((x) => x.number !== t.number)]
        this.app.setTool('select')
        this.show(t.number, false)
      } catch (err) {
        send.disabled = false
        this.app.toast(`Not posted: ${/** @type {Error} */ (err).message}`)
      }
    })
  }

  /** @param {{ x: number, y: number }} p */
  anchorAt(p) {
    const { scene } = this.app
    const n = scene.nodeAt(p)
    const canvas = /** @type {string} */ (this.app.canvasPath())
    const nodes = this.app.data().nodes ?? []
    // the title names the innermost group around the spot, else the node
    const groups = nodes.filter((g) => g.type === 'group' && g.label && n && g !== n && contains(rectOf(g), rectOf(n)))
    const group = groups.sort((a, b) => a.width * a.height - b.width * b.height)[0]
    const context = group?.label || (n && n.type === 'group' ? n.label : n && scene.labelOf(n)) || ''
    const f = n && scene.file(n)
    const pv = n && scene.page(n)
    if (n && f && pv) return { canvas, file: f.path, node: n.id, ...canvasToPage(n, pv, p), context }
    const iv = n && scene.imageView(n)
    if (n && f && iv)
      return {
        canvas,
        file: f.path,
        node: n.id,
        x: Math.round((p.x - n.x - iv.ox) / iv.k),
        y: Math.round((p.y - n.y - iv.oy) / iv.k),
        context,
      }
    if (n) return { canvas, node: n.id, x: Math.round(p.x - n.x), y: Math.round(p.y - n.y), context }
    return { canvas, x: Math.round(p.x), y: Math.round(p.y), context }
  }

  placeComposer() {
    if (!this.composer) return
    const s = this.app.camera.toScreen(this.composer.at.x, this.composer.at.y)
    const { el } = this.composer
    const W = this.els.stage.clientWidth - this.app.panelWidth()
    Object.assign(el.style, {
      left: `${Math.min(Math.max(8, s.x + 16), W - el.offsetWidth - 8)}px`,
      top: `${Math.min(Math.max(56, s.y - 8), this.els.stage.clientHeight - el.offsetHeight - 8)}px`,
    })
  }

  closeComposer() {
    this.composer?.el.remove()
    this.composer = null
    this.layout()
  }

  /**
   * Opens a thread in the panel.
   * @param {number | null} n @param {boolean} pan whether to bring its pin into view
   */
  show(n, pan) {
    this.open = n
    this.app.onOpen(n)
    this.els.panel.hidden = false
    if (n !== null && !this.replies.has(n)) this.loadReplies(n)
    const t = this.threads.find((x) => x.number === n)
    if (t && pan) {
      const [s] = this.spots(t)
      if (s) {
        const { camera } = this.app
        const { stage } = this.els
        const z = Math.max(camera.z, 0.5)
        const W = stage.clientWidth - this.app.panelWidth()
        camera.animateTo(W / 2 - s.x * z, stage.clientHeight / 2 - s.y * z, z)
      }
    }
    this.layout()
    this.renderPanel()
  }

  /** @param {number} n */
  async loadReplies(n) {
    try {
      this.replies.set(n, await api(`/api/threads/${n}/replies`))
    } catch (e) {
      this.app.toast(`Replies: ${/** @type {Error} */ (e).message}`)
    }
    if (this.open === n) this.renderPanel()
  }

  renderPanel() {
    const panel = this.els.panel
    const t = this.threads.find((x) => x.number === this.open)
    panel.replaceChildren(t ? this.threadView(t) : this.listView())
  }

  listView() {
    const tabs = h(
      'div',
      { className: 'tabs', role: 'tablist' },
      ...[
        ['open', 'Open'],
        ['closed', 'Resolved'],
        ['all', 'All'],
      ].map(([value, text]) => {
        const b = h('button', { textContent: text, role: 'tab', className: this.filter === value ? 'on' : '' })
        b.setAttribute('aria-selected', String(this.filter === value))
        b.addEventListener('click', () => {
          this.filter = /** @type {any} */ (value)
          try {
            localStorage.setItem('pinup:filter', value)
          } catch {}
          this.layout()
          this.renderPanel()
        })
        return b
      }),
    )
    const close = h('button', { className: 'icon', title: 'Close (Esc)', textContent: '×' })
    close.addEventListener('click', () => (this.els.panel.hidden = true))
    const head = h('header', {}, h('h2', { textContent: 'Comments' }), tabs, close)
    if (this.off) return h('div', { className: 'list' }, head, h('p', { className: 'empty', textContent: `Comments are off: ${this.off}` }))

    const here = this.threads.filter((t) => this.shown(t) && (this.spots(t).length || t.anchor?.canvas === this.app.canvasPath()))
    here.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    const items = here.map((t) => {
      const placed = this.spots(t).length > 0
      const item = h(
        'button',
        { className: `item${t.state === 'closed' ? ' resolved' : ''}` },
        h(
          'span',
          { className: 'meta' },
          `#${t.number} · ${t.author?.login ?? 'ghost'} · ${ago(t.updatedAt)}${t.replies ? ` · ${t.replies} ${t.replies === 1 ? 'reply' : 'replies'}` : ''}${placed ? '' : ' · not on the canvas'}`,
        ),
        h('span', { className: 'title', textContent: t.title }),
      )
      item.addEventListener('click', () => this.show(t.number, true))
      return item
    })
    const hint = this.me
      ? `Signed in to GitHub as ${this.me.login}. Press C, then click the canvas to pin a comment.`
      : 'Signing in to GitHub...'
    return h(
      'div',
      { className: 'list' },
      head,
      ...(items.length
        ? items
        : [
            h('p', {
              className: 'empty',
              textContent: this.filter === 'closed' ? 'No resolved comments on this canvas.' : 'No comments on this canvas yet.',
            }),
          ]),
      h('p', { className: 'hint', textContent: hint }),
    )
  }

  /** @param {Thread} t */
  threadView(t) {
    const back = h('button', { className: 'icon', title: 'All comments', textContent: '←' })
    back.addEventListener('click', () => this.show(null, false))
    const resolve = h('button', { textContent: t.state === 'open' ? 'Resolve' : 'Reopen' })
    resolve.addEventListener('click', async () => {
      resolve.disabled = true
      try {
        this.put(await api(`/api/threads/${t.number}`, { method: 'PATCH', body: { state: t.state === 'open' ? 'closed' : 'open' } }))
      } catch (e) {
        resolve.disabled = false
        this.app.toast(`Not changed: ${/** @type {Error} */ (e).message}`)
      }
    })
    const gh = h('a', { href: t.url, target: '_blank', rel: 'noopener', textContent: `#${t.number} on GitHub` })
    const head = h('header', {}, back, h('h2', { textContent: t.title }), resolve)
    const replies = this.replies.get(t.number)
    const opening = this.entry(t.author, t.createdAt, t.html, t.text, async (text) =>
      this.put(await api(`/api/threads/${t.number}`, { method: 'PATCH', body: { text } })),
    )
    const list = (replies ?? []).map((r) =>
      this.entry(
        r.author,
        r.createdAt,
        r.html,
        r.text,
        async (text) => {
          const updated = await api(`/api/replies/${r.id}`, { method: 'PATCH', body: { text } })
          this.replies.set(
            t.number,
            (this.replies.get(t.number) ?? []).map((x) => (x.id === r.id ? updated : x)),
          )
          this.renderPanel()
        },
        async () => {
          await api(`/api/replies/${r.id}`, { method: 'DELETE' })
          this.replies.set(
            t.number,
            (this.replies.get(t.number) ?? []).filter((x) => x.id !== r.id),
          )
          this.renderPanel()
        },
      ),
    )
    const area = h('textarea', { placeholder: 'Reply', rows: 3 })
    const send = h('button', { className: 'primary', textContent: 'Reply', type: 'submit' })
    const form = h(
      'form',
      { className: 'reply' },
      area,
      h('div', { className: 'row' }, h('span', { className: 'hint', textContent: 'Ctrl+Enter' }), send),
    )
    area.addEventListener('keydown', (e) => {
      e.stopPropagation()
      if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) form.requestSubmit()
      if (e.key === 'Escape') area.blur()
    })
    form.addEventListener('submit', async (e) => {
      e.preventDefault()
      if (!area.value.trim()) return
      send.disabled = true
      try {
        const r = await api(`/api/threads/${t.number}/replies`, { method: 'POST', body: { text: area.value } })
        this.replies.set(t.number, [...(this.replies.get(t.number) ?? []), r])
        t.replies++
        this.renderPanel()
      } catch (err) {
        send.disabled = false
        this.app.toast(`Not posted: ${/** @type {Error} */ (err).message}`)
      }
    })
    const where = this.spots(t).length ? '' : t.anchor ? 'Its spot is not on this canvas any more.' : 'It is not pinned anywhere.'
    return h(
      'div',
      { className: `thread${t.state === 'closed' ? ' resolved' : ''}` },
      head,
      h(
        'p',
        { className: 'meta' },
        gh,
        t.state === 'closed' ? ` · resolved${t.closedBy ? ` by ${t.closedBy.login}` : ''}` : '',
        where ? ` · ${where}` : '',
      ),
      opening,
      ...(replies ? list : [h('p', { className: 'empty', textContent: t.replies ? 'Loading replies...' : '' })]),
      form,
    )
  }

  /**
   * @param {{ login: string, avatarUrl: string } | null} author @param {string} at @param {string} html @param {string} text
   * @param {(text: string) => Promise<void>} save @param {() => Promise<void>} [remove]
   */
  entry(author, at, html, text, save, remove) {
    const mine = !!author && author.login === this.me?.login
    const avatar = h('img', { className: 'avatar', src: author?.avatarUrl ?? '', alt: '' })
    const tools = h('span', { className: 'tools' })
    const el = h(
      'article',
      { className: 'entry' },
      h('div', { className: 'meta' }, avatar, h('strong', { textContent: author?.login ?? 'ghost' }), ` · ${ago(at)}`, tools),
      rendered(html),
    )
    if (!mine) return el
    const edit = h('button', { className: 'link', textContent: 'Edit' })
    tools.append(edit)
    edit.addEventListener('click', () => {
      const area = h('textarea', { value: text, rows: 4 })
      const ok = h('button', { className: 'primary', textContent: 'Save', type: 'submit' })
      const cancel = h('button', { textContent: 'Cancel', type: 'button' })
      const form = h('form', { className: 'reply' }, area, h('div', { className: 'row' }, cancel, ok))
      el.querySelector('.md')?.replaceWith(form)
      area.focus()
      area.addEventListener('keydown', (e) => e.stopPropagation())
      cancel.addEventListener('click', () => this.renderPanel())
      form.addEventListener('submit', async (e) => {
        e.preventDefault()
        if (!area.value.trim()) return
        ok.disabled = true
        try {
          await save(area.value)
        } catch (err) {
          ok.disabled = false
          this.app.toast(`Not saved: ${/** @type {Error} */ (err).message}`)
        }
      })
    })
    if (remove) {
      const del = h('button', { className: 'link', textContent: 'Delete' })
      tools.append(del)
      del.addEventListener('click', async () => {
        if (!confirm('Delete this reply on GitHub?')) return
        try {
          await remove()
        } catch (err) {
          this.app.toast(`Not deleted: ${/** @type {Error} */ (err).message}`)
        }
      })
    }
    return el
  }

  /** @param {Thread} t a thread as GitHub now has it */
  put(t) {
    this.threads = this.threads.map((x) => (x.number === t.number ? t : x))
    this.layout()
    this.renderPanel()
  }
}
