// Each test gets its own server (in-process `serve()`) on a temporary git repository holding a copy of examples/,
// with comments going to an in-memory GitHub. The screenshot cache is shared by a worker's tests: a page renders once.

import { test as base, expect } from '@playwright/test'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { serve } from '../../src/server.js'
import { fakeGitHub } from '../fake-github.js'
import { tempRepo } from '../helpers.js'

export const CANVAS = 'examples/demo.canvas'

/**
 * @typedef {Awaited<ReturnType<typeof serve>> & { fake: Awaited<ReturnType<typeof fakeGitHub>>, dir: string,
 *   read: () => import('../../lib/canvas.js').Canvas, write: (data: unknown) => void, canvasText: () => string }} App
 */

/** @typedef {import('@playwright/test').PlaywrightTestArgs & import('@playwright/test').PlaywrightTestOptions} TestArgs */
/** @typedef {import('@playwright/test').PlaywrightWorkerArgs & import('@playwright/test').PlaywrightWorkerOptions} WorkerArgs */

/** @type {import('@playwright/test').Fixtures<{ app: App }, { cacheDir: string }, TestArgs, WorkerArgs>} */
const fixtures = {
  cacheDir: [
    async ({}, use) => {
      const dir = mkdtempSync(join(tmpdir(), 'pinup-thumbs-'))
      await use(dir)
      rmSync(dir, { recursive: true, force: true })
    },
    { scope: 'worker' },
  ],
  app: async ({ cacheDir }, use) => {
    const fake = await fakeGitHub()
    process.env.GITHUB_API_URL = fake.url
    process.env.GH_TOKEN = 'fake'
    const repo = tempRepo({ origin: 'https://github.com/acme/demo.git', examples: 'examples' })
    const server = await serve({ path: repo.dir, port: 0, cacheDir, log: () => {} })
    const file = join(repo.dir, CANVAS)
    await use({
      ...server,
      fake,
      dir: repo.dir,
      canvasText: () => readFileSync(file, 'utf8'),
      read: () => JSON.parse(readFileSync(file, 'utf8')),
      write: (data) => writeFileSync(file, JSON.stringify(data, null, '\t') + '\n'),
    })
    await server.close()
    await fake.close()
    repo.remove()
  },
}

export const test = base.extend(fixtures)

export { expect }

/**
 * The view onto the canvas, from the world layer's transform: a canvas point p shows at p * z + (x, y).
 * @param {import('@playwright/test').Page} page
 */
export async function cameraOf(page) {
  const t = await page.locator('#world').evaluate((el) => /** @type {HTMLElement} */ (el).style.transform)
  const m = /translate\((\S+)px, (\S+)px\) scale\((\S+)\)/.exec(t)
  if (!m) throw new Error(`no camera in ${t}`)
  const [x, y, z] = m.slice(1).map(Number)
  return {
    x,
    y,
    z,
    /** @param {{ x: number, y: number }} p a canvas point @returns its screen point */
    toScreen: (p) => ({ x: p.x * z + x, y: p.y * z + y }),
    /** @param {{ x: number, y: number }} s @returns the canvas point at screen point s */
    toWorld: (s) => ({ x: (s.x - x) / z, y: (s.y - y) / z }),
  }
}

/**
 * Waits for the zoom to show as label, and for the view to stop: a zoom glides over a few frames.
 * @param {import('@playwright/test').Page} page @param {string} label
 */
export async function zoomed(page, label) {
  await expect(page.locator('#zoom')).toHaveText(label)
  await expect(page.locator('#stage')).not.toHaveClass(/moving/)
}

/** @param {import('@playwright/test').Page} page @param {App} app */
export async function open(page, app) {
  // fitted to the 1200 x 800 viewport the demo is at 39%: its pages show as screenshots, below the 40% that makes them live
  await page.goto(app.origin)
  await expect(page.locator('.node')).toHaveCount(6)
  await expect(page.locator('#zoom')).toHaveText('39%')
}
