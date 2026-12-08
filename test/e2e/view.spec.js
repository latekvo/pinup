import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { cameraOf, expect, open, test } from './fixtures.js'

/**
 * Ctrl+wheel events, dispatched one per frame; returns the zoom each frame after the last.
 * @param {import('@playwright/test').Page} page @param {Record<string, number>[]} events @param {number} [frames]
 * @param {{ x: number, y: number }} [at] the stage point zoomed about, else its centre
 */
const wheel = (page, events, frames = 30, at) =>
  page.evaluate(
    /** @type {(a: { events: Record<string, number>[], frames: number, p?: { x: number, y: number } }) => Promise<number[]>} */
    async ({ events, frames, p }) => {
      const stage = /** @type {HTMLElement} */ (document.getElementById('stage'))
      const world = /** @type {HTMLElement} */ (document.getElementById('world'))
      const z = () => Number(/scale\((\S+)\)/.exec(world.style.transform)?.[1])
      const r = stage.getBoundingClientRect()
      const at = {
        clientX: r.left + (p?.x ?? r.width / 2),
        clientY: r.top + (p?.y ?? r.height / 2),
        ctrlKey: true,
        bubbles: true,
        cancelable: true,
      }
      for (const e of events) {
        stage.dispatchEvent(new WheelEvent('wheel', { ...at, ...e }))
        await new Promise(requestAnimationFrame)
      }
      const zs = [z()]
      for (let i = 0; i < frames; i++) zs.push(await new Promise((done) => requestAnimationFrame(() => done(z()))))
      return zs
    },
    { events, frames, p: at },
  )

test('a wheel notch zooms 15% in a glide, whether it comes as 6 lines (Firefox) or 120 px (Chromium)', async ({ page, app }) => {
  await open(page, app)
  await page.keyboard.press('Shift+Digit0')
  await expect(page.locator('#zoom')).toHaveText('100%')
  for (const [notch, to] of /** @type {const} */ ([
    [{ deltaMode: 1, deltaY: -6 }, 1.15],
    [{ deltaY: -120 }, 1.15 ** 2],
    [{ deltaY: 300 }, 1.15 ** -1],
  ])) {
    const from = (await cameraOf(page)).z
    const zs = await wheel(page, [notch])
    // it moves over several frames, each a step on the way, and lands on the notch
    const between = zs.filter((z) => Math.abs(Math.log(z / from)) > 0.001 && Math.abs(Math.log(z / to)) > 0.001)
    expect(between.length).toBeGreaterThanOrEqual(3)
    expect(zs.every((z, i) => i === 0 || Math.sign(z - zs[i - 1]) !== Math.sign(from - to))).toBe(true)
    expect(zs.at(-1)).toBeCloseTo(to, 4)
  }
  // Shift+0 during a glide lands on 100%
  await wheel(page, [{ deltaY: -100 }], 0)
  await page.keyboard.press('Shift+Digit0')
  expect((await wheel(page, [], 20)).at(-1)).toBeCloseTo(1, 4)
})

test('a pinch zooms by its own steps at once, each at most a notch', async ({ page, app }) => {
  await open(page, app)
  await page.keyboard.press('Shift+Digit0')
  await expect(page.locator('#zoom')).toHaveText('100%')
  const [first] = await wheel(page, [{ deltaY: -2.5 }, { deltaY: -2.5 }], 0)
  expect(first).toBeCloseTo(Math.exp(0.05), 4)
  const [capped] = await wheel(page, [{ deltaY: 30 }], 0)
  expect(capped).toBeCloseTo(Math.exp(0.05) / 1.15, 4)
  // a pinch while a notch glides: the glide lands with the pinch added
  const zs = await wheel(page, [{ deltaY: -100 }, { deltaY: -2.5 }])
  expect(zs.at(-1)).toBeCloseTo(Math.exp(0.075), 4)
})

test('screenshots sharpen while the view still moves; the quarter-size one shows only up to its own resolution', async ({ page, app }) => {
  writeFileSync(join(app.dir, 'examples/wide.html'), '<!doctype html><meta name="viewport" content="width=800"><h1>wide</h1>')
  for (const name of ['sizes', 'far'])
    writeFileSync(
      join(app.dir, `examples/${name}.canvas`),
      JSON.stringify({ nodes: [{ id: 'w', type: 'file', file: 'wide.html', x: 0, y: 0, width: 800, height: 500 }] }),
    )
  // the page shows at 0.27 device px per page px: over the quarter-size screenshot's 0.25
  await page.addInitScript(() => {
    localStorage.setItem('pinup:view:examples/sizes.canvas', JSON.stringify({ x: 100, y: 100, z: 0.27 / devicePixelRatio }))
    const fetched = /** @type {string[]} */ (/** @type {any} */ (window).fetched = [])
    const fetch = window.fetch
    window.fetch = (url, init) => {
      if (String(url).includes('/api/thumb'))
        fetched.push(`${/size=(\w+)/.exec(String(url))?.[1]} ${document.getElementById('stage')?.classList.contains('moving')}`)
      return fetch(url, init)
    }
  })
  await page.goto(`${app.origin}/#canvas=examples/sizes.canvas`)
  await expect(page.locator('img.thumb')).toHaveCount(1)
  /** @returns {Promise<string[]>} each screenshot asked for: its size, and whether the view was moving */
  const fetched = () => page.evaluate(() => /** @type {any} */ (window).fetched)
  expect((await fetched()).map((f) => f.split(' ')[0])).toEqual(['full'])

  // zoomed out to the quarter-size one, then a run of notches in: the full one is asked for before the view stops
  await page.evaluate(() => localStorage.setItem('pinup:view:examples/far.canvas', JSON.stringify({ x: 100, y: 100, z: 0.05 })))
  await page.goto(`${app.origin}/#canvas=examples/far.canvas`)
  await page.reload()
  await expect(page.locator('img.thumb')).toHaveCount(1)
  await expect.poll(fetched).toEqual([expect.stringMatching(/^small /)])
  await wheel(page, Array(20).fill({ deltaY: -100 }), 0, { x: 120, y: 110 })
  await expect.poll(fetched).toEqual([expect.stringMatching(/^small /), 'full true'])
})
