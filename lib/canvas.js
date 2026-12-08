// JSON Canvas 1.0 (https://jsoncanvas.org/spec/1.0/): the shapes, the geometry of what a node shows, and validation.
// Pure ESM with no Node or DOM APIs: the server and the viewer both import it.

/**
 * @typedef {'top' | 'right' | 'bottom' | 'left'} Side
 * @typedef {{ id: string, type: string, x: number, y: number, width: number, height: number, color?: string,
 *   text?: string, file?: string, subpath?: string, url?: string, label?: string, background?: string,
 *   backgroundStyle?: string, [key: string]: unknown }} CanvasNode
 * @typedef {{ id: string, fromNode: string, toNode: string, fromSide?: Side, toSide?: Side, fromEnd?: string,
 *   toEnd?: string, color?: string, label?: string, [key: string]: unknown }} CanvasEdge
 * @typedef {{ nodes?: CanvasNode[], edges?: CanvasEdge[], [key: string]: unknown }} Canvas
 * @typedef {{ x: number, y: number, w: number, h: number }} Rect
 * @typedef {{ x: number, y: number }} Point
 */

export const NODE_TYPES = ['text', 'file', 'link', 'group']
export const SIDES = /** @type {Side[]} */ (['top', 'right', 'bottom', 'left'])
export const PRESET_COLORS = { 1: '#e93147', 2: '#ec7500', 3: '#e0ac00', 4: '#08b94e', 5: '#00bfbc', 6: '#7852ee' }

/** @param {string | undefined} color a preset "1"-"6" or a hex colour */
export function cssColor(color) {
  if (!color) return undefined
  return /** @type {Record<string, string>} */ (PRESET_COLORS)[color] ?? (/^#[0-9a-f]{3}([0-9a-f]{3})?$/i.test(color) ? color : undefined)
}

/**
 * A W3C Media Fragments spatial fragment, `#xywh=x,y,w,h` or `#xywh=pixel:x,y,w,h`: the region of a page or image
 * a file node shows, in CSS px of the page (natural px of an image).
 * @param {string | undefined} subpath
 * @returns {Rect | null}
 */
export function parseXywh(subpath) {
  const m = subpath ? /^#xywh=(?:pixel:)?(\d+),(\d+),(\d+),(\d+)$/.exec(subpath) : null
  if (!m) return null
  const [x, y, w, h] = m.slice(1).map(Number)
  return w > 0 && h > 0 ? { x, y, w, h } : null
}

/**
 * What an HTML file node shows: the page laid out at `viewport` px wide, the region from (x, y) `w` px wide scaled
 * by `k` to the node's width, `h` page px of it tall (the node's height at that scale).
 * The viewport is the page's fixed design width when it declares one (`<meta name="viewport" content="width=1440">`),
 * else the right edge of the region, else the node's width.
 * @param {CanvasNode} node
 * @param {number | undefined} designWidth
 */
export function pageView(node, designWidth) {
  const crop = parseXywh(node.subpath)
  const viewport = designWidth ?? (crop ? crop.x + crop.w : node.width)
  const x = crop?.x ?? 0
  const y = crop?.y ?? 0
  const w = crop?.w ?? viewport
  const k = node.width / w
  return { viewport, x, y, w, h: node.height / k, k }
}

/** The tallest page a frame or screenshot shows, in page px */
export const MAX_PAGE_HEIGHT = 16000

/**
 * How tall a page's live frame is, which is also the viewport height its screenshot is laid out at, so units such as
 * vh come out the same in both: down to the bottom of the region shown.
 * @param {number} y @param {number} h the region, in page px
 */
export const frameHeight = (y, h) => Math.min(MAX_PAGE_HEIGHT, Math.max(1, Math.ceil(y + h)))

/**
 * @param {CanvasNode} node
 * @param {ReturnType<typeof pageView>} view
 * @param {Point} page a point on the page
 * @returns {Point | null} that point on the canvas, or null when the node doesn't show it
 */
export function pageToCanvas(node, view, page) {
  const dx = page.x - view.x
  const dy = page.y - view.y
  if (dx < 0 || dy < 0 || dx > view.w || dy > view.h) return null
  return { x: node.x + dx * view.k, y: node.y + dy * view.k }
}

/** @param {CanvasNode} node @param {ReturnType<typeof pageView>} view @param {Point} p a point on the canvas */
export function canvasToPage(node, view, p) {
  return { x: Math.round(view.x + (p.x - node.x) / view.k), y: Math.round(view.y + (p.y - node.y) / view.k) }
}

/** @param {CanvasNode} n @returns {Rect} */
export const rectOf = (n) => ({ x: n.x, y: n.y, w: n.width, h: n.height })

/** @param {Rect} outer @param {Rect} inner */
export const contains = (outer, inner) =>
  inner.x >= outer.x && inner.y >= outer.y && inner.x + inner.w <= outer.x + outer.w && inner.y + inner.h <= outer.y + outer.h

/** @param {Rect} a @param {Rect} b */
export const intersects = (a, b) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h

/** @param {Rect[]} rects @returns {Rect | null} */
export function bounds(rects) {
  if (!rects.length) return null
  const x = Math.min(...rects.map((r) => r.x))
  const y = Math.min(...rects.map((r) => r.y))
  return { x, y, w: Math.max(...rects.map((r) => r.x + r.w)) - x, h: Math.max(...rects.map((r) => r.y + r.h)) - y }
}

/** @param {Rect} r @param {Side} side @returns {Point} */
export function sidePoint(r, side) {
  if (side === 'top') return { x: r.x + r.w / 2, y: r.y }
  if (side === 'bottom') return { x: r.x + r.w / 2, y: r.y + r.h }
  if (side === 'left') return { x: r.x, y: r.y + r.h / 2 }
  return { x: r.x + r.w, y: r.y + r.h / 2 }
}

const NORMAL = { top: { x: 0, y: -1 }, bottom: { x: 0, y: 1 }, left: { x: -1, y: 0 }, right: { x: 1, y: 0 } }

/**
 * An edge as a cubic Bezier leaving and entering its nodes perpendicular to their sides; a side left out is the one
 * facing the other node.
 * @param {Rect} from @param {Rect} to @param {Side | undefined} fromSide @param {Side | undefined} toSide
 */
export function edgePath(from, to, fromSide, toSide) {
  /** @param {Rect} a @param {Rect} b @returns {Side} */
  const facing = (a, b) => {
    const dx = b.x + b.w / 2 - (a.x + a.w / 2)
    const dy = b.y + b.h / 2 - (a.y + a.h / 2)
    return Math.abs(dx) * a.h > Math.abs(dy) * a.w ? (dx > 0 ? 'right' : 'left') : dy > 0 ? 'bottom' : 'top'
  }
  const s0 = fromSide ?? facing(from, to)
  const s1 = toSide ?? facing(to, from)
  const p0 = sidePoint(from, s0)
  const p3 = sidePoint(to, s1)
  const reach = Math.min(Math.max(Math.hypot(p3.x - p0.x, p3.y - p0.y) / 2, 40), 300)
  const p1 = { x: p0.x + NORMAL[s0].x * reach, y: p0.y + NORMAL[s0].y * reach }
  const p2 = { x: p3.x + NORMAL[s1].x * reach, y: p3.y + NORMAL[s1].y * reach }
  /** @param {number} t */
  const at = (t) => {
    const u = 1 - t
    return {
      x: u * u * u * p0.x + 3 * u * u * t * p1.x + 3 * u * t * t * p2.x + t * t * t * p3.x,
      y: u * u * u * p0.y + 3 * u * u * t * p1.y + 3 * u * t * t * p2.y + t * t * t * p3.y,
    }
  }
  return { p0, p1, p2, p3, mid: at(0.5), d: `M${p0.x},${p0.y} C${p1.x},${p1.y} ${p2.x},${p2.y} ${p3.x},${p3.y}` }
}

const isInt = (/** @type {unknown} */ v) => typeof v === 'number' && Number.isInteger(v)
const isStr = (/** @type {unknown} */ v) => typeof v === 'string'

/**
 * Checks a parsed canvas against JSON Canvas 1.0, plus the xywh fragments and web links this tool reads.
 * @param {unknown} canvas
 * @param {(file: string) => boolean} [fileExists] whether a file node's `file` exists
 * @returns {string[]} one message per problem
 */
export const validate = (canvas, fileExists) => check(canvas, fileExists).map((p) => p.text)

/**
 * The problems that stop the viewer drawing a canvas, as opposed to ones it draws around (a missing file, a colour
 * it doesn't know, a coordinate with a fraction).
 * @param {unknown} canvas @returns {string[]}
 */
export const undrawable = (canvas) =>
  check(canvas)
    .filter((p) => p.fatal)
    .map((p) => p.text)

/** @param {unknown} canvas @param {(file: string) => boolean} [fileExists] */
function check(canvas, fileExists) {
  /** @type {{ text: string, fatal: boolean }[]} */
  const problems = []
  const fatal = (/** @type {string} */ text) => problems.push({ text, fatal: true })
  const minor = (/** @type {string} */ text) => problems.push({ text, fatal: false })
  if (!canvas || typeof canvas !== 'object' || Array.isArray(canvas)) return [{ text: 'the canvas is not a JSON object', fatal: true }]
  const { nodes = [], edges = [] } = /** @type {Canvas} */ (canvas)
  if (!Array.isArray(nodes)) return [{ text: '"nodes" is not an array', fatal: true }]
  if (!Array.isArray(edges)) return [{ text: '"edges" is not an array', fatal: true }]
  const ids = new Set()
  nodes.forEach((n, i) => {
    const at = `node ${isStr(n?.id) ? JSON.stringify(n.id) : `#${i}`}`
    if (!n || typeof n !== 'object') return fatal(`node #${i} is not an object`)
    if (!isStr(n.id) || !n.id) fatal(`${at}: "id" is not a non-empty string`)
    else if (ids.has(n.id)) fatal(`${at}: the id is not unique`)
    ids.add(n.id)
    if (!NODE_TYPES.includes(n.type)) minor(`${at}: "type" ${JSON.stringify(n.type)} is not one of ${NODE_TYPES.join(', ')}`)
    for (const k of ['x', 'y', 'width', 'height'])
      if (!isInt(n[k])) (Number.isFinite(n[k]) ? minor : fatal)(`${at}: "${k}" is not an integer`)
    if (Number.isFinite(n.width) && n.width <= 0) fatal(`${at}: "width" is not positive`)
    if (Number.isFinite(n.height) && n.height <= 0) fatal(`${at}: "height" is not positive`)
    if (n.color !== undefined && !cssColor(n.color)) minor(`${at}: "color" ${JSON.stringify(n.color)} is not "1"-"6" or a hex colour`)
    if (n.type === 'text' && !isStr(n.text)) fatal(`${at}: "text" is not a string`)
    if (n.type === 'link') {
      if (!isStr(n.url)) fatal(`${at}: "url" is not a string`)
      else if (!/^https?:\/\//i.test(n.url)) minor(`${at}: "url" ${JSON.stringify(n.url)} is not an http or https address`)
    }
    if (n.type === 'group') {
      if (n.label !== undefined && !isStr(n.label)) fatal(`${at}: "label" is not a string`)
      if (n.background !== undefined && !isStr(n.background)) fatal(`${at}: "background" is not a string`)
      if (n.backgroundStyle !== undefined && !['cover', 'ratio', 'repeat'].includes(n.backgroundStyle))
        minor(`${at}: "backgroundStyle" is not cover, ratio or repeat`)
    }
    if (n.type === 'file') {
      if (!isStr(n.file) || !n.file) fatal(`${at}: "file" is not a non-empty string`)
      else if (fileExists && !fileExists(n.file)) minor(`${at}: the file ${JSON.stringify(n.file)} does not exist`)
      if (n.subpath !== undefined) {
        if (!isStr(n.subpath)) fatal(`${at}: "subpath" does not start with #`)
        else if (!n.subpath.startsWith('#')) minor(`${at}: "subpath" does not start with #`)
        else if (n.subpath.startsWith('#xywh=') && !parseXywh(n.subpath))
          minor(`${at}: "subpath" ${JSON.stringify(n.subpath)} is not #xywh=x,y,w,h in whole pixels with w and h above 0`)
      }
    }
  })
  edges.forEach((e, i) => {
    const at = `edge ${isStr(e?.id) ? JSON.stringify(e.id) : `#${i}`}`
    if (!e || typeof e !== 'object') return fatal(`edge #${i} is not an object`)
    if (!isStr(e.id) || !e.id) fatal(`${at}: "id" is not a non-empty string`)
    else if (ids.has(e.id)) fatal(`${at}: the id is not unique`)
    ids.add(e.id)
    for (const k of ['fromNode', 'toNode'])
      if (!nodes.some((n) => n?.id === e[k])) minor(`${at}: "${k}" ${JSON.stringify(e[k])} is not a node`)
    for (const k of ['fromSide', 'toSide'])
      if (e[k] !== undefined && !SIDES.includes(/** @type {any} */ (e[k]))) minor(`${at}: "${k}" is not top, right, bottom or left`)
    for (const k of ['fromEnd', 'toEnd'])
      if (e[k] !== undefined && !['none', 'arrow'].includes(/** @type {any} */ (e[k]))) minor(`${at}: "${k}" is not none or arrow`)
    if (e.color !== undefined && !cssColor(e.color)) minor(`${at}: "color" is not "1"-"6" or a hex colour`)
    if (e.label !== undefined && !isStr(e.label)) fatal(`${at}: "label" is not a string`)
  })
  return problems
}
