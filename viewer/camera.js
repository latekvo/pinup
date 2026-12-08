// The view onto the canvas: a canvas point p shows at p * z + (x, y) on screen.

export const MIN_ZOOM = 0.01
export const MAX_ZOOM = 8

export class Camera {
  /** @param {() => void} onChange */
  constructor(onChange) {
    this.x = 0
    this.y = 0
    this.z = 1
    this.onChange = onChange
    /** @type {number | undefined} */
    this.anim = undefined
  }

  /** @param {number} sx @param {number} sy */
  toWorld(sx, sy) {
    return { x: (sx - this.x) / this.z, y: (sy - this.y) / this.z }
  }

  /** @param {number} wx @param {number} wy */
  toScreen(wx, wy) {
    return { x: wx * this.z + this.x, y: wy * this.z + this.y }
  }

  /** @param {number} x @param {number} y @param {number} z */
  set(x, y, z) {
    if (this.anim) cancelAnimationFrame(this.anim)
    this.anim = undefined
    this.x = x
    this.y = y
    this.z = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, z))
    this.onChange()
  }

  /** @param {number} dx @param {number} dy */
  pan(dx, dy) {
    this.set(this.x + dx, this.y + dy, this.z)
  }

  /** @param {number} factor @param {number} sx the screen point that stays put @param {number} sy */
  zoomAt(factor, sx, sy) {
    const z = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, this.z * factor))
    const w = this.toWorld(sx, sy)
    this.set(sx - w.x * z, sy - w.y * z, z)
  }

  /**
   * @param {import('../lib/canvas.js').Rect} r @param {number} width @param {number} height the screen area
   * @param {{ pad?: number, maxZoom?: number, animate?: boolean, left?: number, top?: number }} [o]
   */
  fit(r, width, height, { pad = 48, maxZoom = 1, animate = false, left = 0, top = 0 } = {}) {
    const z = Math.min(maxZoom, (width - 2 * pad) / r.w, (height - 2 * pad) / r.h)
    const x = left + width / 2 - (r.x + r.w / 2) * z
    const y = top + height / 2 - (r.y + r.h / 2) * z
    if (animate) this.animateTo(x, y, z)
    else this.set(x, y, z)
  }

  /** @param {number} x @param {number} y @param {number} z */
  animateTo(x, y, z) {
    const from = { x: this.x, y: this.y, z: this.z }
    const t0 = performance.now()
    const step = () => {
      const t = Math.min(1, (performance.now() - t0) / 260)
      const e = 1 - (1 - t) ** 3
      // zoom moves geometrically so the motion looks even at every scale
      const zz = from.z * (z / from.z) ** e
      const k = from.z === z ? e : (zz - from.z) / (z - from.z)
      this.x = from.x + (x - from.x) * k
      this.y = from.y + (y - from.y) * k
      this.z = zz
      this.onChange()
      this.anim = t < 1 ? requestAnimationFrame(step) : undefined
    }
    if (this.anim) cancelAnimationFrame(this.anim)
    this.anim = requestAnimationFrame(step)
  }
}
