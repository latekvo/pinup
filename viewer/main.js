import { bounds, rectOf } from '../lib/canvas.js'
import { merge } from '../lib/merge.js'
import { api } from './api.js'
import { Camera } from './camera.js'
import { Comments } from './comments.js'
import { attach, isTyping } from './edit.js'
import { Scene } from './scene.js'

/** @param {string} id */
const $ = (id) => /** @type {HTMLElement} */ (document.getElementById(id))
const stage = $('stage')
const world = $('world')
const panel = $('panel')
const picker = /** @type {HTMLSelectElement} */ ($('canvas'))
const zoomLabel = $('zoom')

/** @type {import('../lib/canvas.js').Canvas} */
let data = { nodes: [], edges: [] }
/** @type {Record<string, import('./scene.js').FileInfo>} */
let files = {}
/** @type {string | null} */
let canvasPath = null
/** the canvas as last read from or written to disk; edits since are merged onto a newer file by node id */
let base = { data: /** @type {import('../lib/canvas.js').Canvas} */ ({}), version: '' }
/** @type {'select' | 'comment'} */
let tool = 'select'
/** @type {string | null} */
let interacting = null
const selection = new Set()
/**
 * @typedef {{ before: string, after?: string }} Step the canvas as JSON before and after a step; the step being made
 *   gets its after when the next one starts or it is undone
 */
/** @type {Step[]} */
let undo = []
/** @type {Step[]} */
let redo = []
let offline = false

const params = () => new URLSearchParams(location.hash.slice(1))
const setHash = (/** @type {Record<string, string | null>} */ changes) => {
  const p = params()
  for (const [k, v] of Object.entries(changes)) v === null ? p.delete(k) : p.set(k, v)
  history.replaceState(null, '', `#${p.toString().replace(/%2F/g, '/')}`)
}

/** @param {string} msg */
function toast(msg) {
  const t = $('toast')
  t.textContent = msg
  t.hidden = false
  clearTimeout(Number(t.dataset.timer))
  t.dataset.timer = String(setTimeout(() => (t.hidden = true), 6000))
}

// rendering

/** @type {ReturnType<typeof setTimeout> | undefined} */
let settle
/** @type {ReturnType<typeof setTimeout> | undefined} */
let sharpen
const camera = new Camera(() => {
  world.style.transform = `translate(${camera.x}px, ${camera.y}px) scale(${camera.z})`
  world.style.setProperty('--z', String(camera.z))
  world.style.setProperty('--iz', String(1 / camera.z))
  zoomLabel.textContent = `${Math.round(camera.z * 100)}%`
  stage.classList.add('moving')
  scene.labels(scene.view())
  comments.placeComposer()
  // screenshots sharpen while the view moves; what is live waits until it stops
  sharpen ??= setTimeout(() => {
    sharpen = undefined
    scene.lod(false)
  }, 100)
  clearTimeout(settle)
  settle = setTimeout(() => {
    stage.classList.remove('moving')
    scene.lod()
    saveView()
  }, 80)
})

const scene = new Scene(
  { stage, nodes: $('nodes'), edges: /** @type {any} */ ($('edges')) },
  // pins on an image wait for its size
  { camera, data: () => data, files: () => files, interacting: () => interacting, toast, imageLoaded: () => comments.layout() },
)

const comments = new Comments(
  { stage, pins: $('pins'), panel, count: $('count') },
  {
    camera,
    scene,
    data: () => data,
    canvasPath: () => canvasPath,
    toast,
    setTool,
    onOpen: (n) => setHash({ thread: n === null ? null : String(n) }),
    panelWidth: () => (panel.hidden ? 0 : panel.offsetWidth),
  },
)

function renderSelection() {
  for (const v of scene.views.values()) v.el.classList.toggle('selected', selection.has(v.id))
  const one = selection.size === 1 ? scene.views.get([...selection][0]) : undefined
  document.querySelectorAll('.handle').forEach((el) => el.remove())
  if (one)
    one.el.append(Object.assign(document.createElement('div'), { className: 'handle', title: 'Resize (Shift keeps the proportions)' }))
}

/** @param {string | null} id */
function setInteracting(id) {
  if (interacting) scene.views.get(interacting)?.el.classList.remove('interacting')
  interacting = id
  if (id) scene.views.get(id)?.el.classList.add('interacting')
  scene.lod()
}

/** @param {'select' | 'comment'} t */
function setTool(t) {
  tool = t
  stage.dataset.tool = t
  for (const b of document.querySelectorAll('[data-set-tool]'))
    b.classList.toggle('on', /** @type {HTMLElement} */ (b).dataset.setTool === t)
  if (t === 'comment') setInteracting(null)
}

// saving: one write at a time, each against the version it was based on

/** @type {Promise<void> | null} the save running, which goes on while edits keep coming */
let saving = null
let pending = false
let recheck = false

/** @type {ReturnType<typeof setTimeout> | undefined} */
let saveTimer

function changed() {
  scene.render()
  renderSelection()
  comments.layout()
  pending = true
  // a drag is one write, once it rests
  clearTimeout(saveTimer)
  saveTimer = setTimeout(save, 250)
}

function save() {
  clearTimeout(saveTimer)
  saving ??= write().finally(() => {
    saving = null
    if (recheck) reload()
  })
  return saving
}

async function write() {
  const path = canvasPath
  if (!path) return
  try {
    while (pending && path === canvasPath) {
      pending = false
      const sent = JSON.stringify(data)
      try {
        const c = await api(`/api/canvas?path=${encodeURIComponent(path)}`, {
          method: 'PUT',
          body: { data: JSON.parse(sent), version: base.version },
        })
        base = { data: JSON.parse(sent), version: c.version }
        files = c.files
      } catch (e) {
        const err = /** @type {Error & { status?: number, body?: any }} */ (e)
        if (err.status !== 409) throw err
        // the file changed on disk since it was read
        pending = true
        take(err.body)
        scene.render()
        comments.layout()
      }
    }
  } catch (e) {
    if (!(/** @type {{ offline?: boolean }} */ (e).offline)) return toast(`Not saved: ${/** @type {Error} */ (e).message}`)
    pending = true
    setOffline(true)
  }
}

/** While the server is down, one notice instead of an error per request; edits wait and are saved once it's back. @param {boolean} on */
function setOffline(on) {
  if (offline === on) return
  offline = on
  $('offline').textContent =
    `pinup isn't running on port ${location.port}. Start it again and this page reconnects; edits made meanwhile are saved then.`
  $('offline').hidden = !on
  if (!on) {
    reload().finally(() => pending && save())
    if (!state.comments.off) comments.refresh()
  }
}

// An edit pending at close is saved as a keepalive request. Chromium refuses one over 64 KiB (URL and headers
// included), and one behind a save in flight would 409: then the save starts now and the browser asks before closing.
const KEEPALIVE = 60 << 10 // bytes of body, leaving room for the URL and headers
const lastSave = () => JSON.stringify({ data, version: base.version })
addEventListener('beforeunload', (e) => {
  if (!pending || !canvasPath || (!saving && !offline && new Blob([lastSave()]).size <= KEEPALIVE)) return
  save()
  e.preventDefault()
})
addEventListener('pagehide', () => {
  if (!pending || !canvasPath) return
  fetch(`/api/canvas?path=${encodeURIComponent(canvasPath)}`, {
    method: 'PUT',
    keepalive: true,
    headers: { 'x-pinup': '1', 'content-type': 'application/json' },
    body: lastSave(),
  })
})

/**
 * Takes the canvas as it is on disk, keeping any edit not yet saved (mine wins on a node both changed). The step being
 * made takes it too, so undoing the step reverts only what the step changed.
 * @param {{ data: import('../lib/canvas.js').Canvas, version: string, files: Record<string, import('./scene.js').FileInfo> }} c
 */
function take(c) {
  data = pending ? merge(base.data, data, c.data) : c.data
  const last = undo.at(-1)
  if (last && last.after === undefined) last.before = JSON.stringify(merge(base.data, JSON.parse(last.before), c.data))
  base = { data: structuredClone(c.data), version: c.version }
  files = c.files
}

/** The canvas changed on disk: take it. */
async function reload() {
  recheck = false
  if (!canvasPath) return
  if (saving) return void (recheck = true)
  const path = canvasPath
  const c = await api(`/api/canvas?path=${encodeURIComponent(path)}`).catch((e) => (e.offline ? setOffline(true) : toast(e.message)))
  if (!c || path !== canvasPath || c.version === base.version) return
  take(c)
  for (const id of [...selection]) if (!(data.nodes ?? []).some((n) => n.id === id)) selection.delete(id)
  scene.render()
  renderSelection()
  comments.layout()
  if (pending) save()
}

function snapshot() {
  const now = JSON.stringify(data)
  const last = undo.at(-1)
  if (last) last.after ??= now
  undo.push({ before: now })
  if (undo.length > 200) undo.shift()
  redo = []
}

/** Undoes (back) or redoes a step: what the step changed, onto the canvas as it is. @param {boolean} back */
function step(back) {
  const [from, to] = back ? [undo, redo] : [redo, undo]
  const s = from.pop()
  if (!s) return
  s.after ??= JSON.stringify(data)
  const [was, now] = back ? [s.after, s.before] : [s.before, s.after]
  data = merge(JSON.parse(was), JSON.parse(now), data)
  to.push(s)
  for (const id of [...selection]) if (!(data.nodes ?? []).some((n) => n.id === id)) selection.delete(id)
  changed()
}

// views

const viewKey = () => `pinup:view:${canvasPath}`
function saveView() {
  try {
    if (canvasPath) localStorage.setItem(viewKey(), JSON.stringify({ x: camera.x, y: camera.y, z: camera.z }))
  } catch {}
}

/** @param {boolean} animate @param {Set<string>} [only] */
function fit(animate, only) {
  const nodes = (data.nodes ?? []).filter((n) => !only?.size || only.has(n.id))
  const r = bounds(nodes.map(rectOf))
  if (r)
    camera.fit(r, stage.clientWidth - (panel.hidden ? 0 : panel.offsetWidth), stage.clientHeight - 48, {
      top: 48,
      animate,
      maxZoom: only?.size ? 2 : 1,
    })
}

/** @param {string} path */
async function open(path) {
  await save() // the canvas being left keeps its last edit
  let c
  try {
    c = await api(`/api/canvas?path=${encodeURIComponent(path)}`)
  } catch (e) {
    toast(/** @type {Error} */ (e).message)
    return
  }
  canvasPath = path
  data = c.data
  files = c.files
  base = { data: structuredClone(c.data), version: c.version }
  undo = []
  redo = []
  selection.clear()
  interacting = null
  picker.value = path
  document.title = `${path
    .split('/')
    .pop()
    ?.replace(/\.canvas$/, '')} - pinup`
  setHash({ canvas: path })
  if (c.problems.length)
    toast(`${path}: ${c.problems.length} ${c.problems.length === 1 ? 'problem' : 'problems'}: ${c.problems.slice(0, 3).join('; ')}`)
  let view = null
  try {
    view = JSON.parse(localStorage.getItem(viewKey()) ?? 'null')
  } catch {}
  if (view) camera.set(view.x, view.y, view.z)
  scene.render()
  if (!view) fit(false)
  renderSelection()
  comments.layout()
  comments.renderPanel()
}

// controls

for (const b of document.querySelectorAll('[data-set-tool]'))
  b.addEventListener('click', () => setTool(/** @type {any} */ (/** @type {HTMLElement} */ (b).dataset.setTool)))
$('zoom-in').addEventListener('click', () => camera.glideAt(1.25, stage.clientWidth / 2, stage.clientHeight / 2))
$('zoom-out').addEventListener('click', () => camera.glideAt(0.8, stage.clientWidth / 2, stage.clientHeight / 2))
zoomLabel.addEventListener('click', () => fit(true))
$('comments').addEventListener('click', () => {
  panel.hidden = !panel.hidden
  if (!panel.hidden) comments.renderPanel()
})
picker.addEventListener('change', () => open(picker.value))

addEventListener('keydown', (e) => {
  if (isTyping(e)) return
  const mod = e.ctrlKey || e.metaKey
  const key = e.key.toLowerCase()
  if (mod && key === 'z') {
    e.preventDefault()
    step(!e.shiftKey)
  } else if (mod && key === 'y') {
    e.preventDefault()
    step(false)
  } else if (mod || e.altKey) return
  else if (key === 'v') setTool('select')
  else if (key === 'c') setTool('comment')
  else if (e.key === '!' || (e.shiftKey && e.code === 'Digit1')) fit(true)
  else if (e.key === '@' || (e.shiftKey && e.code === 'Digit2')) fit(true, selection)
  else if (e.shiftKey && e.code === 'Digit0') {
    camera.stopGlide()
    camera.zoomAt(1 / camera.z, stage.clientWidth / 2, stage.clientHeight / 2)
  } else if (key === '=' || key === '+') camera.glideAt(1.25, stage.clientWidth / 2, stage.clientHeight / 2)
  else if (key === '-') camera.glideAt(0.8, stage.clientWidth / 2, stage.clientHeight / 2)
  else if (key === 'escape') {
    if (comments.composer) comments.closeComposer()
    else if (interacting) setInteracting(null)
    else if (tool === 'comment') setTool('select')
    else if (selection.size) {
      selection.clear()
      renderSelection()
    } else if (comments.open !== null) comments.show(null, false)
    else panel.hidden = true
  } else if ((key === 'delete' || key === 'backspace') && selection.size) {
    snapshot()
    data.nodes = (data.nodes ?? []).filter((n) => !selection.has(n.id))
    data.edges = (data.edges ?? []).filter((ed) => !selection.has(ed.fromNode) && !selection.has(ed.toNode))
    selection.clear()
    changed()
  } else if (key.startsWith('arrow') && selection.size) {
    e.preventDefault()
    const d = e.shiftKey ? 10 : 1
    const [dx, dy] = { arrowleft: [-d, 0], arrowright: [d, 0], arrowup: [0, -d], arrowdown: [0, d] }[key] ?? [0, 0]
    snapshot()
    for (const n of data.nodes ?? [])
      if (selection.has(n.id)) {
        n.x += dx
        n.y += dy
      }
    changed()
  } else return
})

attach({
  stage,
  camera,
  scene,
  data: () => data,
  selection,
  tool: () => tool,
  interacting: () => interacting,
  setInteracting,
  snapshot,
  dropSnapshot: () => void undo.pop(),
  changed,
  selectionChanged: renderSelection,
  comment: (p) => comments.compose(p),
})

addEventListener('resize', () => scene.lod())

// start

const state = await api('/api/state')
picker.replaceChildren(
  ...state.canvases.map((/** @type {string} */ c) => Object.assign(document.createElement('option'), { value: c, textContent: c })),
)
picker.hidden = state.canvases.length < 2
$('where').textContent = state.repo ?? state.root
if (state.thumbnails) scene.thumbsOff = state.thumbnails
scene.filesOrigin = `${location.protocol}//${location.hostname}:${state.files}`
setTool('select')

const events = new EventSource('/api/events')
// the stream drops when the server stops and reopens by itself once it's back
events.addEventListener('error', () => setOffline(true))
events.addEventListener('open', () => setOffline(false))
events.addEventListener('message', (e) => {
  const msg = JSON.parse(e.data)
  if (msg.type !== 'changed') return
  if (canvasPath && msg.paths.includes(canvasPath)) reload()
  scene.refresh(msg.paths.filter((/** @type {string} */ p) => p !== canvasPath))
})

const first = params().get('canvas') ?? state.canvases[0]
if (first) await open(first)
else toast(`No .canvas file under ${state.root}. Make one: an empty canvas is {"nodes": [], "edges": []}`)
await comments.start(state.comments)
const thread = Number(params().get('thread'))
if (thread) comments.show(thread, true)
