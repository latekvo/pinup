// Screenshots of pages, so a zoomed-out canvas shows images instead of dozens of live pages. One per page and viewport
// width, at full and quarter size, cached with the hash of every local file the page loaded. A page whose layout
// depends on the viewport height (vh, a footer fixed to the bottom) gets one per frame height, matching its live frame.

import { createHash } from 'node:crypto'
import { createRequire } from 'node:module'
import { mkdirSync, readFileSync, statSync, writeFileSync, renameSync } from 'node:fs'
import { join } from 'node:path'
import { MAX_PAGE_HEIGHT } from '../lib/canvas.js'

const VERSION = 2 // bump when a render would come out different for the same files
// the version pinup runs: another Playwright may expect another Chromium build
const PLAYWRIGHT = createRequire(import.meta.url)('playwright/package.json').version
const SMALL = 4 // the small image's width is the page's over this
const PAGES = 3

/** @param {string | Buffer} s */
const sha = (s) => createHash('sha256').update(s).digest('hex')

export class Thumbnails {
  /**
   * @param {{ cacheDir: string, root: string, origin: string, log: (msg: string) => void }} options
   *   origin: the server the pages load from, so they render as they do in the viewer
   */
  constructor({ cacheDir, root, origin, log }) {
    this.cacheDir = cacheDir
    this.root = root
    this.origin = origin
    this.log = log
    mkdirSync(cacheDir, { recursive: true })
    /** @type {Map<string, { mtimeMs: number, size: number, hash: string }>} */
    this.hashes = new Map()
    /** @type {Map<string, Promise<Entry>>} */
    this.pending = new Map()
    /** @type {{ high: (() => void)[], low: (() => void)[] }} */
    this.queue = { high: [], low: [] }
    this.running = 0
    /** @type {Promise<import('playwright').Browser> | null} */
    this.browser = null
    /** @type {string | null} why screenshots can't be made, once known */
    this.unavailable = null
    /** @type {NodeJS.Timeout | undefined} */
    this.idle = undefined
  }

  /** @param {string} rel repo-relative @returns {string | null} */
  hashOf(rel) {
    const path = join(this.root, rel)
    try {
      const { mtimeMs, size } = statSync(path)
      const known = this.hashes.get(rel)
      if (known && known.mtimeMs === mtimeMs && known.size === size) return known.hash
      const hash = sha(readFileSync(path))
      this.hashes.set(rel, { mtimeMs, size, hash })
      return hash
    } catch {
      return null
    }
  }

  /** @param {string} rel @param {number} width @param {number | null} height null: a layout any height gives */
  base(rel, width, height) {
    return join(this.cacheDir, sha(`${VERSION}\0${rel}\0${width}\0${height ?? 'any'}`).slice(0, 32))
  }

  /**
   * The cached screenshot of a page, if every file it loaded is unchanged.
   * @param {string} rel @param {number} width @param {number} height @returns {Entry | null}
   */
  cached(rel, width, height) {
    for (const base of [this.base(rel, width, null), this.base(rel, width, height)]) {
      try {
        /** @type {Entry} */
        const entry = JSON.parse(readFileSync(`${base}.json`, 'utf8'))
        if (Object.entries(entry.deps).every(([path, hash]) => this.hashOf(path) === hash)) return { ...entry, base }
      } catch {}
    }
    return null
  }

  /**
   * @param {string} rel a repo-relative HTML file
   * @param {number} width @param {number} height the viewport to lay it out in
   * @param {boolean} [urgent] ahead of pre-rendering
   * @returns {Promise<Entry>}
   */
  get(rel, width, height, urgent = false) {
    const hit = this.cached(rel, width, height)
    if (hit) return Promise.resolve(hit)
    // one render per page and width at a time: a page's crops ask at their own heights, and most pages lay out the
    // same at any
    const key = `${rel}\0${width}`
    const running = this.pending.get(key)
    if (running) {
      if (urgent) this.promote()
      return running.then((e) => (e.viewportHeight === null || e.viewportHeight === height ? e : this.get(rel, width, height, urgent)))
    }
    const job = this.schedule(urgent, () => this.render(rel, width, height)).finally(() => this.pending.delete(key))
    this.pending.set(key, job)
    return job
  }

  promote() {
    // a queued pre-render a viewer now waits for: run the low queue's head next
    const head = this.queue.low.shift()
    if (head) this.queue.high.push(head)
  }

  /** @template T @param {boolean} urgent @param {() => Promise<T>} task @returns {Promise<T>} */
  schedule(urgent, task) {
    return new Promise((resolve, reject) => {
      const start = () => {
        this.running++
        task()
          .then(resolve, reject)
          .finally(() => {
            this.running--
            const next = this.queue.high.shift() ?? this.queue.low.shift()
            if (next) next()
            else if (!this.running) this.closeWhenIdle()
          })
      }
      if (this.running < PAGES) start()
      else (urgent ? this.queue.high : this.queue.low).push(start)
    })
  }

  closeWhenIdle() {
    clearTimeout(this.idle)
    this.idle = setTimeout(() => this.close(), 60_000)
    this.idle.unref()
  }

  async launch() {
    clearTimeout(this.idle)
    if (!this.browser)
      this.browser = import('playwright')
        .then(({ chromium }) => chromium.launch())
        .catch((e) => {
          this.browser = null
          this.unavailable = /Executable doesn't exist|install/i.test(String(e))
            ? `Chromium for Playwright is not installed: run \`npx playwright@${PLAYWRIGHT} install chromium\``
            : `Playwright could not start Chromium: ${String(e.message ?? e).split('\n')[0]}`
          throw new Error(this.unavailable)
        })
    return this.browser
  }

  /** @param {string} rel @param {number} width @param {number} viewportHeight @returns {Promise<Entry>} */
  async render(rel, width, viewportHeight) {
    const browser = await this.launch()
    const page = await browser.newPage({ viewport: { width, height: viewportHeight }, deviceScaleFactor: 1 })
    try {
      const local = new Set([rel])
      let failed = false
      const prefix = `${this.origin}/files/`
      page.on('request', (r) => {
        if (!r.url().startsWith(prefix)) return
        try {
          local.add(decodeURIComponent(new URL(r.url()).pathname.slice('/files/'.length)))
        } catch {
          failed = true // not a file the server can name, so not one the cache can check
        }
      })
      page.on('requestfailed', () => (failed = true))
      const deps = Object.fromEntries([rel].map((p) => [p, this.hashOf(p)]))
      const res = await page.goto(prefix + rel.split('/').map(encodeURIComponent).join('/'), { waitUntil: 'networkidle', timeout: 30_000 })
      if (!res?.ok()) throw new Error(`${rel} answered ${res?.status()}`)
      await page.evaluate(() => document.fonts.ready)
      const layout = () =>
        page.evaluate(async () => {
          await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)))
          // the boxes, not the scroll height, which a page shorter than the window takes from the window
          return [...document.querySelectorAll('html, body, body *')]
            .map((el) => {
              const r = el.getBoundingClientRect()
              return `${r.top},${r.height}`
            })
            .join()
        })
      const before = await layout()
      await page.setViewportSize({ width, height: viewportHeight + 211 })
      const anyHeight = (await layout()) === before
      await page.setViewportSize({ width, height: viewportHeight })
      await layout()
      const height = Math.min(await page.evaluate(() => document.documentElement.scrollHeight), MAX_PAGE_HEIGHT)
      const full = await page.screenshot({
        type: 'jpeg',
        quality: 85,
        clip: { x: 0, y: 0, width, height },
        fullPage: height > viewportHeight,
      })
      const small = await page.evaluate(
        async ({ b64, w, h }) => {
          // halve repeatedly: one big step drops pixels instead of averaging them
          const img = new Image()
          img.src = `data:image/jpeg;base64,${b64}`
          await img.decode()
          /** @type {CanvasImageSource} */
          let src = img
          let [sw, sh] = [img.width, img.height]
          while (sw / 2 >= w) {
            const c = new OffscreenCanvas(Math.round(sw / 2), Math.round(sh / 2))
            const ctx = /** @type {OffscreenCanvasRenderingContext2D} */ (c.getContext('2d'))
            ctx.imageSmoothingQuality = 'high'
            ctx.drawImage(src, 0, 0, c.width, c.height)
            ;[src, sw, sh] = [c, c.width, c.height]
          }
          const out = new OffscreenCanvas(w, h)
          const ctx = /** @type {OffscreenCanvasRenderingContext2D} */ (out.getContext('2d'))
          ctx.imageSmoothingQuality = 'high'
          ctx.drawImage(src, 0, 0, w, h)
          const blob = await out.convertToBlob({ type: 'image/jpeg', quality: 0.85 })
          const bytes = new Uint8Array(await blob.arrayBuffer())
          let s = ''
          for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
          return btoa(s)
        },
        { b64: full.toString('base64'), w: Math.round(width / SMALL), h: Math.max(1, Math.round(height / SMALL)) },
      )
      for (const p of local) deps[p] = this.hashOf(p)
      const base = this.base(rel, width, anyHeight ? null : viewportHeight)
      /** @type {Entry} */
      const entry = {
        deps: /** @type {Record<string, string>} */ (deps),
        width,
        height,
        viewportHeight: anyHeight ? null : viewportHeight,
        key: sha(JSON.stringify([deps, anyHeight || viewportHeight])).slice(0, 16),
        base,
      }
      writeFileSync(`${base}-full.jpg`, full)
      writeFileSync(`${base}-small.jpg`, Buffer.from(small, 'base64'))
      // a page that lost a font or stylesheet to the network renders again next time instead of staying wrong
      if (!failed && Object.values(deps).every(Boolean)) {
        writeFileSync(`${base}.json.tmp`, JSON.stringify({ ...entry, base: undefined }))
        renameSync(`${base}.json.tmp`, `${base}.json`)
      }
      return entry
    } finally {
      await page.close()
    }
  }

  async close() {
    clearTimeout(this.idle)
    const browser = this.browser
    this.browser = null
    if (browser) await (await browser.catch(() => null))?.close()
  }
}

/**
 * @typedef {{ deps: Record<string, string>, width: number, height: number, viewportHeight: number | null, key: string,
 *   base: string }} Entry height: the page's; viewportHeight: what it was laid out at, null if any height lays it out
 *   the same
 */
