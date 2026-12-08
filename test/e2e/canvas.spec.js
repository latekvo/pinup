import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { cameraOf, expect, open, test } from './fixtures.js'

const node = (/** @type {import('@playwright/test').Page} */ page, /** @type {string} */ id) => page.locator(`.node[data-id="${id}"]`)

test('the canvas renders every node and edge', async ({ page, app }) => {
  await open(page, app)
  await expect(page.locator('.node')).toHaveCount(6)
  for (const n of app.read().nodes ?? []) {
    const box = await node(page, n.id).evaluate((el) => {
      const s = /** @type {HTMLElement} */ (el).style
      return [s.left, s.top, s.width, s.height]
    })
    expect(box).toEqual([`${n.x}px`, `${n.y}px`, `${n.width}px`, `${n.height}px`])
  }
  await expect(node(page, 'intro').locator('h1')).toHaveText('Demo')
  await expect(node(page, 'intro').locator('strong')).toHaveText('C')
  await expect(node(page, 'notes').locator('h2')).toHaveText('Open questions')
  await expect(node(page, 'notes').locator('li.task input[checked]')).toHaveCount(1)
  await expect(node(page, 'mark').locator('img')).toHaveAttribute('src', '/files/examples/mark.svg')
  await expect(node(page, 'home').locator('.label')).toHaveText('Home')
  await expect(node(page, 'screens').locator('.label')).toHaveText('Screens')
  await expect(page.locator('.edge[data-id="e1"] text')).toHaveText('cropped')
  await expect(page.locator('#where')).toHaveText('acme/demo')
})

test('screenshots replace the placeholders of pages, cropped to the region a node shows', async ({ page, app }) => {
  await open(page, app)
  for (const id of ['home', 'home-grid']) {
    const thumb = node(page, id).locator('img.thumb')
    await expect(thumb).toBeVisible()
    await expect(node(page, id).locator('.placeholder')).toHaveCount(0)
    expect(await thumb.evaluate((img) => /** @type {HTMLImageElement} */ (img).naturalWidth)).toBe(1280)
  }
  // home-grid shows the page from y 520 at scale 1: its screenshot sits 520 px up
  await expect(node(page, 'home-grid').locator('img.thumb')).toHaveCSS('top', '-520px')
  await expect(node(page, 'home').locator('img.thumb')).toHaveCSS('top', '0px')
  await expect(page.locator('iframe')).toHaveCount(0)
})

test('zooming in past 40% makes the pages live and zooming out takes them down', async ({ page, app }) => {
  await open(page, app)
  await expect(page.locator('iframe')).toHaveCount(0)
  await page.click('#zoom-in')
  await expect(page.locator('#zoom')).toHaveText('49%')
  await expect(node(page, 'home').locator('iframe.ready')).toHaveCount(1)
  await expect(node(page, 'home-grid').locator('iframe.ready')).toHaveCount(1)
  await expect(node(page, 'home').locator('iframe')).toHaveAttribute('src', '/files/examples/home.html')
  // the cropped node's frame is the page shifted up by the crop
  await expect(node(page, 'home-grid').locator('iframe')).toHaveCSS('transform', 'matrix(1, 0, 0, 1, 0, -520)')
  await page.click('#zoom-out')
  await expect(page.locator('#zoom')).toHaveText('39%')
  await expect(page.locator('iframe')).toHaveCount(0)
})

/** @param {import('@playwright/test').Page} page @param {string} id @param {number} dx @param {number} dy screen px */
async function drag(page, id, dx, dy) {
  const box = /** @type {{ x: number, y: number, width: number, height: number }} */ (await node(page, id).boundingBox())
  const from = { x: Math.round(box.x + box.width / 2), y: Math.round(box.y + box.height / 2) }
  await page.mouse.move(from.x, from.y)
  await page.mouse.down()
  await page.mouse.move(from.x + dx, from.y + dy, { steps: 6 })
  await page.mouse.up()
}

/** Where a drag by (dx, dy) screen px puts a node: in steps of 10 canvas px. @param {number} d @param {number} z */
const snapped = (d, z) => Math.round(d / z / 10) * 10

test('dragging a node changes its one line of the .canvas file, and Ctrl+Z puts it back', async ({ page, app }) => {
  await open(page, app)
  const before = app.read()
  const text = app.canvasText()
  const { z } = await cameraOf(page)
  await drag(page, 'intro', 100, 50)

  const intro = /** @type {import('../../lib/canvas.js').CanvasNode} */ (before.nodes?.find((n) => n.id === 'intro'))
  const moved = { ...intro, x: intro.x + snapped(100, z), y: intro.y + snapped(50, z) }
  expect(moved.x).not.toBe(intro.x)
  await expect.poll(() => app.read().nodes?.find((n) => n.id === 'intro')).toEqual(moved)
  expect(app.read()).toEqual({ ...before, nodes: before.nodes?.map((n) => (n.id === 'intro' ? moved : n)) })
  const lines = text.split('\n')
  const line = /** @type {string} */ (lines.find((l) => l.includes('"id":"intro"')))
  const changed = app
    .canvasText()
    .split('\n')
    .filter((l, i) => l !== lines[i])
  expect(changed).toEqual([line.replace(JSON.stringify(intro), JSON.stringify(moved))])
  await expect(node(page, 'intro')).toHaveCSS('left', `${moved.x}px`)

  await page.keyboard.press('Control+z')
  await expect.poll(() => app.canvasText()).toBe(text)
  await expect(node(page, 'intro')).toHaveCSS('left', `${intro.x}px`)
})

test('editing a page on disk reloads its live frames', async ({ page, app }) => {
  await open(page, app)
  await page.click('#zoom-in')
  for (const id of ['home', 'home-grid']) await expect(node(page, id).locator('iframe.ready')).toHaveCount(1)
  const heading = page.frameLocator('.node[data-id="home"] iframe').locator('h1')
  await expect(heading).toHaveText('Lorem ipsum dolor sit amet')

  const file = join(app.dir, 'examples/home.html')
  writeFileSync(file, readFileSync(file, 'utf8').replace('Lorem ipsum dolor sit amet', 'Edited on disk'))
  await expect(heading).toHaveText('Edited on disk')
  await expect(page.frameLocator('.node[data-id="home-grid"] iframe').locator('h1')).toHaveText('Edited on disk')
})

test('a canvas changed on disk while a drag is being saved keeps both changes (409, then merge)', async ({ page, app }) => {
  await open(page, app)
  const before = app.read()
  const nodes = before.nodes ?? []
  /** @type {import('../../lib/canvas.js').Canvas} */
  const theirs = {
    ...before,
    nodes: [
      ...nodes.map((n) => (n.id === 'notes' ? { ...n, color: '1' } : n.id === 'mark' ? { ...n, x: 1500 } : n)),
      { id: 'theirs', type: 'text', text: 'From another editor', x: 1480, y: -560, width: 400, height: 200 },
    ],
  }
  // the first save finds the file already changed: another editor wrote it after the viewer read it
  let wrote = false
  /** @type {number[]} */
  const statuses = []
  page.on('response', (r) => {
    if (r.request().method() === 'PUT') statuses.push(r.status())
  })
  await page.route('**/api/canvas?*', async (route) => {
    if (route.request().method() === 'PUT' && !wrote) {
      wrote = true
      app.write(theirs)
    }
    await route.continue()
  })

  const { z } = await cameraOf(page)
  await drag(page, 'intro', 100, 50)
  const intro = /** @type {import('../../lib/canvas.js').CanvasNode} */ (nodes.find((n) => n.id === 'intro'))
  const moved = { ...intro, x: intro.x + snapped(100, z), y: intro.y + snapped(50, z) }

  const merged = { ...theirs, nodes: theirs.nodes?.map((n) => (n.id === 'intro' ? moved : n)) }
  await expect.poll(() => app.read()).toEqual(merged)
  expect(statuses[0]).toBe(409)
  expect(statuses.at(-1)).toBe(200)
  await expect(node(page, 'theirs')).toHaveText('From another editor')
  await expect(node(page, 'mark')).toHaveCSS('left', '1500px')
  await expect(node(page, 'intro')).toHaveCSS('left', `${moved.x}px`)
})
