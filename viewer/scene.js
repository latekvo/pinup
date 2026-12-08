// The canvas's nodes and edges as DOM. Pages show as screenshots until they are big enough on screen to be worth a
// live page, and at most LIVE_MAX pages are live at once: a canvas of a hundred boards loads like a page of images.

import { cssColor, edgePath, frameHeight, intersects, pageView, parseXywh, rectOf } from '../lib/canvas.js'
import { markdown } from '../lib/markdown.js'

const LIVE_SCALE = 0.4 // screen px per page px from which a page is live
const SMALL_SCALE = 0.25 // device px per page px up to which the quarter-size screenshot is sharp
const LIVE_MAX = 12
const THUMB_FETCHES = 3 // the browser has 6 connections per host; the event stream and API calls need the rest
const LABEL_HEIGHT = 20 // screen px, as style.css draws a label

/** @typedef {import('../lib/canvas.js').CanvasNode} CanvasNode */
/**
 * @typedef {{ path: string, exists: boolean, kind: 'html' | 'image' | 'markdown' | 'other', title?: string, width?: number }} FileInfo
 * @typedef {{ id: string, el: HTMLElement, body: HTMLElement, label: HTMLElement, node: CanvasNode, key: string,
 *   contentKey: string, iframe?: HTMLIFrameElement, img?: HTMLImageElement, thumbLevel?: 'small' | 'full',
 *   thumbWant?: 'small' | 'full', thumbUrl?: string, thumbFor?: number | 'any', rethumb?: ReturnType<typeof setTimeout> }} View
 *   thumbFor: the frame height the screenshot was laid out at, or any
 */

/** @template {keyof HTMLElementTagNameMap} K @param {K} tag @param {string} [cls] */
const h = (tag, cls) => {
  const el = document.createElement(tag)
  if (cls) el.className = cls
  return el
}

export class Scene {
  /**
   * @param {{ stage: HTMLElement, nodes: HTMLElement, edges: SVGSVGElement }} els
   * @param {{ camera: import('./camera.js').Camera, data: () => import('../lib/canvas.js').Canvas,
   *   files: () => Record<string, FileInfo>, interacting: () => string | null, toast: (msg: string) => void,
   *   imageLoaded: () => void }} app
   */
  constructor(els, app) {
    this.els = els
    this.app = app
    /** @type {Map<string, View>} */
    this.views = new Map()
    /** @type {string | null} why pages show live instead of as screenshots, once a screenshot fails */
    this.thumbsOff = null
    /** where the server serves the repository's files: an origin apart from the viewer's */
    this.filesOrigin = ''
    /** @type {{ v: View, size: 'small' | 'full', reload: boolean }[]} */
    this.thumbQueue = []
    this.thumbFetches = 0
    this.measure = /** @type {OffscreenCanvasRenderingContext2D} */ (new OffscreenCanvas(1, 1).getContext('2d'))
    /** @type {Map<string, number>} */
    this.widths = new Map()
  }

  /** @param {CanvasNode} n */
  file(n) {
    return n.type === 'file' && n.file ? this.app.files()[n.file] : undefined
  }

  /** @param {CanvasNode} n @returns {ReturnType<typeof pageView> | null} what a page node shows */
  page(n) {
    const f = this.file(n)
    return f?.kind === 'html' && f.exists ? pageView(n, f.width) : null
  }

  /**
   * How an image node shows its image once loaded: canvas units per image px, and where the image's (0, 0) sits in the node.
   * @param {CanvasNode} n
   */
  imageView(n) {
    const img = this.views.get(n.id)?.img
    if (this.file(n)?.kind !== 'image' || !img?.naturalWidth || !img.naturalHeight) return null
    const crop = parseXywh(n.subpath)
    if (crop) {
      const k = n.width / crop.w
      return { k, ox: -crop.x * k, oy: -crop.y * k }
    }
    // object-fit: contain
    const k = Math.min(n.width / img.naturalWidth, n.height / img.naturalHeight)
    return { k, ox: (n.width - img.naturalWidth * k) / 2, oy: (n.height - img.naturalHeight * k) / 2 }
  }

  /** @param {CanvasNode} n */
  labelOf(n) {
    if (n.type === 'group') return n.label ?? ''
    if (n.type === 'link') return (n.url ?? '').replace(/^https?:\/\//, '')
    if (n.type === 'file') return this.file(n)?.title ?? (n.file ?? '').split('/').pop() ?? ''
    return ''
  }

  render() {
    const { nodes = [] } = this.app.data()
    const seen = new Set()
    nodes.forEach((n, i) => {
      let v = this.views.get(n.id)
      if (!v) {
        const el = h('div', 'node')
        el.dataset.id = n.id
        const label = h('div', 'label')
        const body = h('div', 'body')
        el.append(body, label)
        v = { id: n.id, el, body, label, node: n, key: '', contentKey: '' }
        this.views.set(n.id, v)
        this.els.nodes.append(el)
      }
      v.el.style.zIndex = String(i + 1)
      const f = this.file(n)
      const key = JSON.stringify(n) + JSON.stringify(f ?? null)
      if (v.key !== key) this.update(v, n, f)
      v.key = key
      seen.add(n.id)
    })
    for (const [id, v] of this.views)
      if (!seen.has(id)) {
        this.dropThumb(v)
        v.el.remove()
        this.views.delete(id)
      }
    this.renderEdges()
    this.lod()
  }

  /** @param {View} v @param {CanvasNode} n @param {FileInfo | undefined} f */
  update(v, n, f) {
    v.node = n
    const { el, body, label } = v
    el.className = `node node-${n.type}${f ? ` kind-${f.exists ? f.kind : 'missing'}` : ''}`
    Object.assign(el.style, { left: `${n.x}px`, top: `${n.y}px`, width: `${n.width}px`, height: `${n.height}px` })
    el.style.setProperty('--w', String(n.width))
    const color = cssColor(n.color)
    if (color) el.style.setProperty('--color', color)
    else el.style.removeProperty('--color')
    label.textContent = this.labelOf(n)
    label.title = n.type === 'file' ? (f?.path ?? n.file ?? '') : label.textContent

    // the content only rebuilds when what it shows changes, so moving a live page doesn't reload it
    const contentKey = JSON.stringify([n.type, n.text, n.file, n.url, n.background, n.backgroundStyle, f])
    if (v.contentKey !== contentKey) {
      v.contentKey = contentKey
      this.dropThumb(v)
      v.iframe?.remove()
      v.iframe = undefined
      body.replaceChildren()
      body.style.backgroundImage = ''
      if (n.type === 'text') body.innerHTML = markdown(n.text ?? '')
      else if (n.type === 'group' && n.background) {
        const bg = this.app.files()[n.background]
        if (bg?.exists) {
          body.style.backgroundImage = `url("${this.fileUrl(bg.path)}")`
          body.dataset.bg = n.backgroundStyle ?? 'cover'
        }
      } else if (n.type === 'file' && f && !f.exists) {
        body.append(Object.assign(h('div', 'card'), { textContent: `Missing: ${f.path}` }))
      } else if (f?.kind === 'image') {
        const img = Object.assign(h('img'), {
          src: this.fileUrl(f.path),
          alt: '',
          draggable: false,
          decoding: /** @type {const} */ ('async'),
        })
        img.addEventListener('load', () => {
          this.place(v)
          this.app.imageLoaded()
        })
        v.img = img
        body.append(img)
      } else if (f?.kind === 'markdown') {
        fetch(this.fileUrl(f.path))
          .then((r) => r.text())
          .then((t) => {
            if (v.contentKey === contentKey) body.innerHTML = markdown(t)
          })
      } else if (f?.kind === 'html') {
        body.append(Object.assign(h('div', 'card placeholder'), { textContent: this.labelOf(n) }))
      } else if (n.type === 'file' && f) {
        const a = Object.assign(h('a', 'card'), { href: this.fileUrl(f.path), target: '_blank', textContent: f.path })
        body.append(a)
      } else if (n.type === 'link') {
        body.append(Object.assign(h('div', 'card placeholder'), { textContent: n.url ?? '' }))
      }
    }
    this.place(v)
  }

  /** Positions a page's screenshot and live frame, or a cropped image, for the node's current size. @param {View} v */
  place(v) {
    const n = v.node
    const pv = this.page(n)
    if (pv) {
      const height = frameHeight(pv.y, pv.h)
      if (v.img) Object.assign(v.img.style, { width: `${pv.viewport * pv.k}px`, left: `${-pv.x * pv.k}px`, top: `${-pv.y * pv.k}px` })
      // laid out for another frame height: once a resize settles, ask for this one
      if (v.thumbLevel && v.thumbFor !== undefined && v.thumbFor !== 'any' && v.thumbFor !== height) {
        clearTimeout(v.rethumb)
        const size = v.thumbLevel
        v.rethumb = setTimeout(() => this.views.get(v.id) === v && this.thumb(v, size, true), 300)
      }
      if (v.iframe) {
        Object.assign(v.iframe.style, {
          width: `${pv.viewport}px`,
          height: `${height}px`,
          transform: `translate(${-pv.x * pv.k}px, ${-pv.y * pv.k}px) scale(${pv.k})`,
        })
      }
      return
    }
    const crop = parseXywh(n.subpath)
    if (v.img && this.file(n)?.kind === 'image') {
      if (crop && v.img.naturalWidth) {
        const k = n.width / crop.w
        Object.assign(v.img.style, {
          width: `${v.img.naturalWidth * k}px`,
          height: 'auto',
          left: `${-crop.x * k}px`,
          top: `${-crop.y * k}px`,
        })
        v.img.classList.add('cropped')
      } else v.img.classList.remove('cropped')
    }
    if (v.iframe && n.type === 'link') Object.assign(v.iframe.style, { width: '100%', height: '100%', transform: '' })
  }

  renderEdges() {
    const { edges = [], nodes = [] } = this.app.data()
    const byId = new Map(nodes.map((n) => [n.id, n]))
    const svg = this.els.edges
    svg.replaceChildren()
    const NS = 'http://www.w3.org/2000/svg'
    for (const e of edges) {
      const from = byId.get(e.fromNode)
      const to = byId.get(e.toNode)
      if (!from || !to) continue
      const p = edgePath(rectOf(from), rectOf(to), e.fromSide, e.toSide)
      const g = document.createElementNS(NS, 'g')
      g.setAttribute('class', 'edge')
      g.dataset.id = e.id
      const color = cssColor(e.color)
      if (color) g.style.setProperty('--color', color)
      const path = document.createElementNS(NS, 'path')
      path.setAttribute('d', p.d)
      g.append(path)
      /** @param {{ x: number, y: number }} tip @param {{ x: number, y: number }} from */
      const arrow = (tip, from) => {
        const a = Math.atan2(tip.y - from.y, tip.x - from.x)
        const s = 16
        const pts = [tip, ...[-0.45, 0.45].map((d) => ({ x: tip.x - s * Math.cos(a + d), y: tip.y - s * Math.sin(a + d) }))]
        const poly = document.createElementNS(NS, 'polygon')
        poly.setAttribute('points', pts.map((q) => `${q.x},${q.y}`).join(' '))
        g.append(poly)
      }
      if ((e.toEnd ?? 'arrow') === 'arrow') arrow(p.p3, p.p2)
      if (e.fromEnd === 'arrow') arrow(p.p0, p.p1)
      if (e.label) {
        const t = document.createElementNS(NS, 'text')
        t.setAttribute('x', String(p.mid.x))
        t.setAttribute('y', String(p.mid.y))
        t.textContent = e.label
        g.append(t)
      }
      svg.append(g)
    }
  }

  /** The part of the canvas on screen. */
  view() {
    const cam = this.app.camera
    const { clientWidth: W, clientHeight: H } = this.els.stage
    return { x: -cam.x / cam.z, y: -cam.y / cam.z, w: W / cam.z, h: H / cam.z }
  }

  /** Which pages are live and which screenshot each shows, for the current view. @param {boolean} [live] whether to change what is live too */
  lod(live = true) {
    const cam = this.app.camera
    const view = this.view()
    const near = { x: view.x - view.w / 4, y: view.y - view.h / 4, w: view.w * 1.5, h: view.h * 1.5 }
    const interacting = this.app.interacting()
    const dpr = window.devicePixelRatio || 1
    /** @type {{ v: View, area: number }[]} */
    const want = []
    for (const v of this.views.values()) {
      const n = v.node
      const r = rectOf(n)
      const visible = intersects(r, near)
      v.el.classList.toggle('far', !visible)
      const pv = this.page(n)
      if (!pv && n.type !== 'link') continue
      if (pv && visible && !this.thumbsOff) this.thumb(v, cam.z * pv.k * dpr <= SMALL_SCALE ? 'small' : 'full', false)
      if (!live) continue
      const big = cam.z * (pv?.k ?? 1) >= LIVE_SCALE
      if (v.id === interacting || (visible && (big || (pv && this.thumbsOff)))) {
        const ox = Math.max(0, Math.min(r.x + r.w, view.x + view.w) - Math.max(r.x, view.x))
        const oy = Math.max(0, Math.min(r.y + r.h, view.y + view.h) - Math.max(r.y, view.y))
        want.push({ v, area: v.id === interacting ? Infinity : ox * oy })
      }
    }
    if (!live) return
    want.sort((a, b) => b.area - a.area)
    const shown = new Set(want.slice(0, LIVE_MAX).map((w) => w.v))
    for (const v of this.views.values()) {
      if (v.iframe && !shown.has(v)) {
        v.iframe.remove()
        v.iframe = undefined
        v.el.classList.remove('live')
      }
    }
    for (const v of shown) if (!v.iframe) this.goLive(v)
    this.labels(view)
  }

  /**
   * Shows each label that fits: outer groups' first, and none over another label or over a node, so a zoomed-out
   * canvas reads as its biggest groups and names appear as the space for them opens up.
   * @param {import('../lib/canvas.js').Rect} view
   */
  labels(view) {
    const cam = this.app.camera
    /** @param {CanvasNode} n */
    const screen = (n) => ({ x: n.x * cam.z + cam.x, y: n.y * cam.z + cam.y, w: n.width * cam.z, h: n.height * cam.z })
    const shown = [...this.views.values()].filter((v) => intersects(rectOf(v.node), view))
    const blocks = shown.filter((v) => v.node.type !== 'group').map((v) => ({ id: v.id, ...screen(v.node) }))
    /** @type {import('../lib/canvas.js').Rect[]} */
    const placed = []
    const ordered = shown.filter((v) => v.label.textContent)
    ordered.sort(
      (a, b) =>
        Number(a.node.type !== 'group') - Number(b.node.type !== 'group') || b.node.width * b.node.height - a.node.width * a.node.height,
    )
    for (const v of this.views.values()) v.label.classList.add('hidden')
    for (const v of ordered) {
      const s = screen(v.node)
      const r = { x: s.x, y: s.y - LABEL_HEIGHT, w: Math.min(s.w, this.textWidth(v)), h: LABEL_HEIGHT }
      if (v.node.type !== 'group' && s.w < 48) continue
      if (placed.some((p) => intersects(p, r)) || blocks.some((b) => b.id !== v.id && intersects(b, r))) continue
      placed.push(r)
      v.label.classList.remove('hidden')
    }
  }

  /** @param {View} v the label's width in screen px */
  textWidth(v) {
    const font = v.node.type === 'group' ? '600 13px system-ui, sans-serif' : '12px system-ui, sans-serif'
    const key = `${font}\0${v.label.textContent}`
    let w = this.widths.get(key)
    if (w === undefined) {
      this.measure.font = font
      w = this.measure.measureText(v.label.textContent ?? '').width + 2
      this.widths.set(key, w)
    }
    return w
  }

  /** @param {View} v */
  goLive(v) {
    const n = v.node
    const f = this.file(n)
    // a javascript: link would run in the viewer
    const src = n.type === 'link' ? (/^https?:\/\//i.test(n.url ?? '') ? n.url : null) : f && this.fileUrl(f.path)
    if (!src) return
    const frame = Object.assign(h('iframe'), { src, tabIndex: -1, title: this.labelOf(n) })
    frame.addEventListener('load', () => frame.classList.add('ready'))
    v.iframe = frame
    v.el.classList.add('live')
    v.body.append(frame)
    this.place(v)
  }

  /**
   * Shows a page's screenshot at the size the view needs, never downgrading one already shown.
   * @param {View} v @param {'small' | 'full'} size @param {boolean} reload whether to ask again after a change
   */
  thumb(v, size, reload) {
    if (!reload && (v.thumbLevel === 'full' || v.thumbLevel === size || v.thumbWant === 'full' || v.thumbWant === size)) return
    v.thumbWant = size
    this.thumbQueue.push({ v, size, reload })
    this.pump()
  }

  pump() {
    while (this.thumbFetches < THUMB_FETCHES && this.thumbQueue.length) {
      // nearest first: the queue may hold pages scrolled away since
      const i = Math.max(
        0,
        this.thumbQueue.findIndex((q) => !q.v.el.classList.contains('far')),
      )
      const [{ v, size, reload }] = this.thumbQueue.splice(i, 1)
      const n = v.node
      const pv = this.page(n)
      const f = this.file(n)
      if (!pv || !f || !this.views.has(v.id)) continue
      const url = `/api/thumb?file=${encodeURIComponent(f.path)}&width=${Math.round(pv.viewport)}&height=${frameHeight(pv.y, pv.h)}&size=${size}${v.el.classList.contains('far') ? '' : '&urgent'}`
      this.thumbFetches++
      fetch(url, { cache: reload ? 'no-cache' : 'default' })
        .then(async (res) => {
          if (res.status === 503) {
            this.thumbsOff = (await res.json()).error
            this.app.toast(`Pages show live: ${this.thumbsOff}`)
            this.lod()
            return
          }
          if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error ?? `${res.status}`)
          const blob = await res.blob()
          if (v.thumbWant === 'full' && size === 'small' && v.thumbLevel === 'full') return
          if (v.thumbUrl) URL.revokeObjectURL(v.thumbUrl)
          v.thumbUrl = URL.createObjectURL(blob)
          if (!v.img) {
            v.img = Object.assign(h('img', 'thumb'), { alt: '', draggable: false, decoding: /** @type {const} */ ('async') })
            v.body.querySelector('.placeholder')?.remove()
            v.body.prepend(v.img)
          }
          v.img.src = /** @type {string} */ (v.thumbUrl)
          v.thumbLevel = size === 'small' && v.thumbLevel === 'full' ? 'full' : size
          const laidOut = res.headers.get('x-viewport-height')
          v.thumbFor = laidOut === 'any' ? 'any' : Number(laidOut)
          this.place(v)
        })
        .catch((e) => {
          v.thumbWant = v.thumbLevel
          v.body.querySelector('.placeholder')?.setAttribute('data-error', `No screenshot: ${e.message}`)
        })
        .finally(() => {
          this.thumbFetches--
          this.pump()
        })
    }
  }

  /** @param {View} v */
  dropThumb(v) {
    if (v.thumbUrl) URL.revokeObjectURL(v.thumbUrl)
    clearTimeout(v.rethumb)
    v.thumbFor = undefined
    v.img?.remove()
    v.img = undefined
    v.thumbUrl = undefined
    v.thumbLevel = undefined
    v.thumbWant = undefined
  }

  /** @param {string} path repo-relative */
  fileUrl(path) {
    return `${this.filesOrigin}/files/${path.split('/').map(encodeURIComponent).join('/')}`
  }

  /**
   * Reloads what shows a changed file: a page or image itself, or a page that loaded it (a stylesheet, a picture).
   * @param {string[]} paths repo-relative: the files that changed and, from the server, every file that used one
   */
  refresh(paths) {
    const changed = new Set(paths)
    for (const v of this.views.values()) {
      const f = this.file(v.node)
      if (!f) continue
      if (f.kind === 'image' && changed.has(f.path) && v.img) v.img.src = `${this.fileUrl(f.path)}?t=${Date.now()}`
      if (f.kind === 'markdown' && changed.has(f.path)) {
        v.contentKey = ''
        this.update(v, v.node, f)
      }
      if (f.kind !== 'html') continue
      if (changed.has(f.path) && v.iframe) {
        v.iframe.classList.remove('ready')
        v.iframe.src = `${this.fileUrl(f.path)}`
      }
      // the server knows what each screenshot loaded: asking again costs a 304 when nothing it used changed
      if (v.thumbLevel && !this.thumbsOff) this.thumb(v, v.thumbLevel, true)
    }
  }

  /**
   * The node under a canvas point: the topmost that isn't a group, else the innermost group.
   * @param {{ x: number, y: number }} p
   */
  nodeAt(p) {
    const nodes = this.app.data().nodes ?? []
    let group = null
    for (let i = nodes.length - 1; i >= 0; i--) {
      const n = nodes[i]
      if (p.x < n.x || p.y < n.y || p.x > n.x + n.width || p.y > n.y + n.height) continue
      if (n.type !== 'group') return n
      group ??= n
    }
    return group
  }
}
