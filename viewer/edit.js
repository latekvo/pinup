// Pointer and wheel handling on the canvas: panning, zooming, selecting, moving, resizing, and editing text nodes.

import { contains, rectOf } from '../lib/canvas.js'

const GRID = 10 // moves and resizes go in steps of this many canvas px; Alt moves freely
const DRAG = 3 // screen px a press moves before it is a drag
const NOTCH = 1.15 // zoom per mouse wheel notch
const PINCH = 0.01 // a pinch's px step d zooms by e^(-PINCH d)

/** @typedef {import('../lib/canvas.js').CanvasNode} CanvasNode */

/** @returns {string} a JSON Canvas id: 16 hex digits, as Obsidian makes them */
export const newId = () => [...crypto.getRandomValues(new Uint8Array(8))].map((b) => b.toString(16).padStart(2, '0')).join('')

/**
 * @param {{
 *   stage: HTMLElement,
 *   camera: import('./camera.js').Camera,
 *   scene: import('./scene.js').Scene,
 *   data: () => import('../lib/canvas.js').Canvas,
 *   selection: Set<string>,
 *   tool: () => 'select' | 'comment',
 *   interacting: () => string | null,
 *   setInteracting: (id: string | null) => void,
 *   snapshot: () => void,
 *   dropSnapshot: () => void,
 *   changed: () => void,
 *   selectionChanged: () => void,
 *   comment: (p: { x: number, y: number }, sx: number, sy: number) => void,
 * }} app
 */
export function attach(app) {
  const { stage, camera, scene } = app
  const marquee = /** @type {HTMLElement} */ (document.getElementById('marquee'))
  let space = false

  addEventListener('keydown', (e) => {
    if (e.code === 'Space' && !isTyping(e)) {
      space = true
      stage.classList.add('grab')
      e.preventDefault()
    }
  })
  addEventListener('keyup', (e) => {
    if (e.code === 'Space') {
      space = false
      stage.classList.remove('grab')
    }
  })

  stage.addEventListener(
    'wheel',
    (e) => {
      if (/** @type {HTMLElement} */ (e.target).closest('.interacting, textarea')) return
      e.preventDefault()
      const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? stage.clientHeight : 1
      const r = stage.getBoundingClientRect()
      const [sx, sy] = [e.clientX - r.left, e.clientY - r.top]
      // A wheel notch comes as 6 lines (Firefox) or one px step of 100 or more (Chromium: 120 on Linux), and glides; a
      // pinch or a touchpad sends a stream of small px steps, followed as they come, each at most a notch.
      if (e.ctrlKey || e.metaKey) {
        const max = Math.log(NOTCH)
        if (e.deltaMode === 0 && Math.abs(e.deltaY) < 40) camera.zoomAt(Math.exp(Math.max(-max, Math.min(max, -e.deltaY * PINCH))), sx, sy)
        else {
          const notches =
            e.deltaMode === 1
              ? e.deltaY / 6
              : e.deltaMode === 2
                ? e.deltaY
                : Math.sign(e.deltaY) * Math.max(1, Math.round(Math.abs(e.deltaY) / 100))
          camera.glideAt(NOTCH ** -notches, sx, sy)
        }
      } else if (e.shiftKey && !e.deltaX) camera.pan(-e.deltaY * unit, 0)
      else camera.pan(-e.deltaX * unit, -e.deltaY * unit)
    },
    { passive: false },
  )

  /** @param {PointerEvent | MouseEvent} e */
  const world = (e) => {
    const r = stage.getBoundingClientRect()
    return camera.toWorld(e.clientX - r.left, e.clientY - r.top)
  }

  /** @param {number} d @param {boolean} free */
  const snap = (d, free) => (free ? Math.round(d) : Math.round(d / GRID) * GRID)

  // a gesture finds its nodes by id at each step: a reload mid-gesture replaces the canvas's node objects
  /** @param {string} id */
  const nodeOf = (id) => (app.data().nodes ?? []).find((n) => n.id === id)

  stage.addEventListener('pointerdown', (e) => {
    const target = /** @type {HTMLElement} */ (e.target)
    if (target.closest('.pin-wrap, .composer, .text-editor') || e.button === 2) return
    const nodeEl = /** @type {HTMLElement | null} */ (target.closest('.node'))
    const id = nodeEl?.dataset.id ?? null
    if (app.interacting() && id !== app.interacting()) app.setInteracting(null)
    if (id && id === app.interacting()) return

    const start = { x: e.clientX, y: e.clientY }
    const at = world(e)
    const node = id ? nodeOf(id) : undefined
    const panning = space || e.button === 1

    if (!panning && app.tool() === 'comment' && e.button === 0) {
      e.preventDefault() // else the press's mousedown takes the focus from the comment box it opens
      const r = stage.getBoundingClientRect()
      app.comment(at, e.clientX - r.left, e.clientY - r.top)
      return
    }

    // groups are grabbed by their label; a press inside one is a press on the canvas
    const grabbed = node && (node.type !== 'group' || target.closest('.label')) ? node : undefined
    /** @type {(e: PointerEvent) => void} */
    let move
    /** @type {(e: PointerEvent, moved: boolean) => void} */
    let end = () => {}

    if (panning || (!grabbed && !e.shiftKey)) {
      let last = start
      stage.classList.add('panning')
      move = (ev) => {
        camera.pan(ev.clientX - last.x, ev.clientY - last.y)
        last = { x: ev.clientX, y: ev.clientY }
      }
      end = (_, moved) => {
        stage.classList.remove('panning')
        if (!moved && !panning && app.selection.size) {
          app.selection.clear()
          app.selectionChanged()
        }
      }
    } else if (!grabbed) {
      // Shift-drag on the canvas: select what the box fully holds
      const before = new Set(app.selection)
      move = (ev) => {
        const p = world(ev)
        const box = { x: Math.min(at.x, p.x), y: Math.min(at.y, p.y), w: Math.abs(p.x - at.x), h: Math.abs(p.y - at.y) }
        const s0 = camera.toScreen(box.x, box.y)
        Object.assign(marquee.style, {
          left: `${s0.x}px`,
          top: `${s0.y}px`,
          width: `${box.w * camera.z}px`,
          height: `${box.h * camera.z}px`,
        })
        marquee.hidden = false
        app.selection.clear()
        for (const sid of before) app.selection.add(sid)
        for (const n of app.data().nodes ?? []) if (contains(box, rectOf(n))) app.selection.add(n.id)
        app.selectionChanged()
      }
      end = () => (marquee.hidden = true)
    } else if (target.closest('.handle')) {
      const { id: resized, width: w0, height: h0 } = grabbed
      let snapped = false
      move = (ev) => {
        const n = nodeOf(resized)
        if (!n) return
        const p = world(ev)
        let w = Math.max(GRID * 4, w0 + snap(p.x - at.x, ev.altKey))
        let hh = Math.max(GRID * 4, h0 + snap(p.y - at.y, ev.altKey))
        if (ev.shiftKey) hh = Math.max(GRID * 4, Math.round((w * h0) / w0))
        if (n.width === w && n.height === hh) return
        if (!snapped) app.snapshot()
        snapped = true
        n.width = w
        n.height = hh
        app.changed()
      }
    } else {
      const n = grabbed
      if (e.shiftKey) {
        if (app.selection.has(n.id)) app.selection.delete(n.id)
        else app.selection.add(n.id)
      } else if (!app.selection.has(n.id)) {
        app.selection.clear()
        app.selection.add(n.id)
      }
      app.selectionChanged()
      // a moved group carries what lies inside it
      const nodes = app.data().nodes ?? []
      const moving = new Set(app.selection)
      for (const g of nodes)
        if (moving.has(g.id) && g.type === 'group') for (const m of nodes) if (contains(rectOf(g), rectOf(m))) moving.add(m.id)
      const origin = new Map(nodes.filter((m) => moving.has(m.id)).map((m) => [m.id, { x: m.x, y: m.y }]))
      let snapped = false
      move = (ev) => {
        const p = world(ev)
        const dx = snap(p.x - at.x, ev.altKey)
        const dy = snap(p.y - at.y, ev.altKey)
        // within one grid step nothing changes: no save, no undo step
        const carried = (app.data().nodes ?? []).flatMap((m) => {
          const o = origin.get(m.id)
          return o ? [{ m, x: o.x + dx, y: o.y + dy }] : []
        })
        if (carried.every((c) => c.m.x === c.x && c.m.y === c.y)) return
        if (!snapped) app.snapshot()
        snapped = true
        for (const c of carried) Object.assign(c.m, { x: c.x, y: c.y })
        app.changed()
      }
    }

    let moved = false
    /** @param {PointerEvent} ev */
    const onMove = (ev) => {
      if (!moved && Math.hypot(ev.clientX - start.x, ev.clientY - start.y) < DRAG) return
      // captured once it is a drag, not at the press: a captured press's click and dblclick go to the stage
      if (!moved) stage.setPointerCapture(ev.pointerId)
      moved = true
      move(ev)
    }
    /** @param {PointerEvent} ev */
    const onUp = (ev) => {
      stage.removeEventListener('pointermove', onMove)
      stage.removeEventListener('pointerup', onUp)
      stage.removeEventListener('pointercancel', onUp)
      end(ev, moved)
    }
    stage.addEventListener('pointermove', onMove)
    stage.addEventListener('pointerup', onUp)
    stage.addEventListener('pointercancel', onUp)
  })

  stage.addEventListener('dblclick', (e) => {
    const target = /** @type {HTMLElement} */ (e.target)
    if (app.tool() !== 'select' || target.closest('.pin-wrap, .composer, .text-editor')) return
    const id = /** @type {HTMLElement | null} */ (target.closest('.node'))?.dataset.id
    const node = id ? nodeOf(id) : undefined
    if (node?.type === 'text') return editText(node)
    if (node && node.type !== 'group' && (scene.page(node) || node.type === 'link')) return app.setInteracting(node.id)
    if (node && node.type !== 'group') return
    // on the canvas: a new note
    const p = world(e)
    app.snapshot()
    /** @type {CanvasNode} */
    const n = { id: newId(), type: 'text', text: '', x: snap(p.x, false), y: snap(p.y, false), width: 260, height: 120 }
    const nodes = (app.data().nodes ??= [])
    // above the groups around it, so it isn't hidden behind them
    nodes.push(n)
    app.selection.clear()
    app.selection.add(n.id)
    app.changed()
    app.selectionChanged()
    editText(n, true)
  })

  /** @param {CanvasNode} node @param {boolean} [fresh] a note just made, dropped if left empty */
  function editText(node, fresh = false) {
    const view = scene.views.get(node.id)
    if (!view) return
    const was = node.text ?? ''
    const area = Object.assign(document.createElement('textarea'), { className: 'text-editor', value: was, spellcheck: true })
    view.el.append(area)
    area.focus()
    let done = false
    const finish = (/** @type {boolean} */ keep) => {
      if (done) return
      done = true
      area.remove()
      const text = area.value
      const now = nodeOf(node.id)
      // deleted on disk while being edited: the deletion wins (this runs in the render that removed the editor)
      if (!now) return
      if (fresh && !text.trim()) {
        app.dropSnapshot()
        const nodes = app.data().nodes ?? []
        nodes.splice(nodes.indexOf(now), 1)
        app.selection.delete(node.id)
        app.changed()
        return
      }
      if (!keep || text === was) return fresh ? app.changed() : undefined
      if (!fresh) app.snapshot()
      now.text = text
      app.changed()
    }
    area.addEventListener('blur', () => finish(true))
    area.addEventListener('keydown', (e) => {
      e.stopPropagation()
      if (e.key === 'Escape' || (e.key === 'Enter' && (e.ctrlKey || e.metaKey))) {
        e.preventDefault()
        finish(e.key !== 'Escape' || fresh)
      }
    })
  }
}

/** @param {KeyboardEvent} e */
export const isTyping = (e) => {
  const t = /** @type {HTMLElement} */ (e.target)
  return t.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(t.tagName)
}
