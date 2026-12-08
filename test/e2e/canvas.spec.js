import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { serve } from '../../src/server.js'
import { tempRepo } from '../helpers.js'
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
  await expect(node(page, 'mark').locator('img')).toHaveAttribute('src', `${app.filesOrigin}/files/examples/mark.svg`)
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
  await expect(node(page, 'home').locator('iframe')).toHaveAttribute('src', `${app.filesOrigin}/files/examples/home.html`)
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

test('a press that moves a node or a size by less than a grid step saves nothing and leaves nothing to undo', async ({ page, app }) => {
  // at 100%, with the node in view: the 4 px below are under half the 10 px grid
  const id = 'intro'
  const at = nodeIn(app.read(), id)
  await page.addInitScript((v) => localStorage.setItem('pinup:view:examples/demo.canvas', JSON.stringify(v)), {
    x: 200 - at.x,
    y: 200 - at.y,
    z: 1,
  })
  await page.goto(app.origin)
  await expect(page.locator('#zoom')).toHaveText('100%')
  /** @type {string[]} */
  const puts = []
  page.on('request', (r) => r.method() === 'PUT' && puts.push(r.url()))
  const text = app.canvasText()

  const box = /** @type {{ x: number, y: number, width: number, height: number }} */ (await node(page, id).boundingBox())
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
  await page.mouse.down()
  await page.mouse.move(box.x + box.width / 2 + 4, box.y + box.height / 2, { steps: 2 })
  await page.mouse.up()
  const handle = /** @type {{ x: number, y: number, width: number, height: number }} */ (
    await node(page, id).locator('.handle').boundingBox()
  )
  await page.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2)
  await page.mouse.down()
  await page.mouse.move(handle.x + handle.width / 2 + 4, handle.y + handle.height / 2, { steps: 2 })
  await page.mouse.up()
  await page.keyboard.press('Control+z')
  await page.waitForTimeout(600) // a save goes 250 ms after the last edit
  expect(puts).toEqual([])
  expect(app.canvasText()).toBe(text)
})

test('while the server is down the page says so once and keeps edits, and saves them when it is back', async ({ page, app, cacheDir }) => {
  await open(page, app)
  const { z } = await cameraOf(page)
  const intro = /** @type {import('../../lib/canvas.js').CanvasNode} */ (app.read().nodes?.find((n) => n.id === 'intro'))
  await app.close()
  const port = new URL(app.origin).port
  await expect(page.locator('#offline')).toHaveText(
    `pinup isn't running on port ${port}. Start it again and this page reconnects; edits made meanwhile are saved then.`,
  )
  await drag(page, 'intro', 100, 50)
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange', { bubbles: true }))) // the comments ask again
  await page.waitForTimeout(600)
  expect(await page.locator('#toast').isVisible()).toBe(false) // as it is now: a toast hides itself after 6 s
  // closing would lose the edit
  expect(await leave(page)).toEqual({ left: false, dialogs: ['beforeunload'] })

  const again = await serve({ path: app.dir, port: Number(port), cacheDir, log: () => {} })
  try {
    expect(again.origin).toBe(app.origin)
    await expect(page.locator('#offline')).toBeHidden({ timeout: 2500 }) // the stream retries every second
    await expect
      .poll(() => app.read().nodes?.find((n) => n.id === 'intro'))
      .toEqual({ ...intro, x: intro.x + snapped(100, z), y: intro.y + snapped(50, z) })
  } finally {
    await again.close()
  }
})

test('a reconnect leaves comments that are off as they were, with the reason they are off', async ({ page, cacheDir }) => {
  const repo = tempRepo({ examples: 'examples' }) // no GitHub remote
  let server = await serve({ path: repo.dir, port: 0, cacheDir, log: () => {} })
  try {
    await page.goto(server.origin)
    await page.click('#comments')
    const off = page.locator('#panel .empty')
    await expect(off).toContainText('Comments are off: ')
    const reason = await off.textContent()
    await server.close()
    await expect(page.locator('#offline')).toBeVisible()
    server = await serve({ path: repo.dir, port: Number(new URL(server.origin).port), cacheDir, log: () => {} })
    await expect(page.locator('#offline')).toBeHidden()
    await page.waitForTimeout(500)
    await expect(off).toHaveText(/** @type {string} */ (reason))
  } finally {
    await server.close()
    repo.remove()
  }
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

test("editing a page's stylesheet on disk reloads the frames of the page, not those of others", async ({ page, app }) => {
  // beside home, in home-grid's place, a page using nothing home uses
  writeFileSync(join(app.dir, 'examples/other.html'), '<!doctype html><meta name="viewport" content="width=1280"><h1>Other</h1>')
  const data = app.read()
  const nodes = data.nodes?.map(({ subpath, ...n }) =>
    n.id === 'home-grid' ? { ...n, id: 'other', file: 'other.html' } : { ...n, subpath },
  )
  app.write({ ...data, nodes })
  await open(page, app)
  await page.click('#zoom-in')
  for (const id of ['home', 'other']) await expect(node(page, id).locator('iframe.ready')).toHaveCount(1)
  const mark = (/** @type {string} */ id) =>
    page
      .frameLocator(`.node[data-id="${id}"] iframe`)
      .locator('body')
      .evaluate((b) => b.setAttribute('data-kept', 'yes'))
  await mark('home')
  await mark('other')

  const css = join(app.dir, 'examples/board.css')
  writeFileSync(css, readFileSync(css, 'utf8') + '\nh1 { color: rgb(1, 2, 3) }\n')
  const h1 = page.frameLocator('.node[data-id="home"] iframe').locator('h1')
  await expect(h1).toHaveCSS('color', 'rgb(1, 2, 3)')
  await expect(page.frameLocator('.node[data-id="home"] iframe').locator('body')).not.toHaveAttribute('data-kept')
  await expect(page.frameLocator('.node[data-id="other"] iframe').locator('body')).toHaveAttribute('data-kept', 'yes')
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

test("a board's script can't use the API or read the viewer, though it runs live on the canvas", async ({ page, app }) => {
  const script = `
    const out = []
    const attempt = async (name, request) => {
      try {
        out.push(name + ' ' + (await request()).status)
      } catch {
        out.push(name + ' blocked')
      }
    }
    const post = { method: 'POST', headers: { 'x-pinup': '1', 'content-type': 'application/json' }, body: '{"text":"x"}' }
    await attempt('state', () => fetch('${app.origin}/api/state'))
    await attempt('post', () => fetch('${app.origin}/api/threads', post))
    await attempt('no-cors', () => fetch('${app.origin}/api/threads', { method: 'POST', mode: 'no-cors', body: post.body }))
    try {
      out.push('viewer ' + top.document.title)
    } catch {
      out.push('viewer blocked')
    }
    document.querySelector('h1').textContent = out.join(', ')`
  writeFileSync(
    join(app.dir, 'examples/home.html'),
    `<!doctype html><meta name="viewport" content="width=1280"><h1>running</h1><script type="module">${script}</script>`,
  )
  await open(page, app)
  await page.click('#zoom-in')
  await expect(page.frameLocator('.node[data-id="home"] iframe').locator('h1')).toHaveText(
    'state blocked, post blocked, no-cors 0, viewer blocked',
  )
  expect(app.fake.issues).toEqual([])
})

/** @typedef {import('../../lib/canvas.js').Canvas} Canvas @typedef {import('../../lib/canvas.js').CanvasNode} CanvasNode */

/** @param {Canvas} data @param {string} id */
const nodeIn = (data, id) => /** @type {CanvasNode} */ (data.nodes?.find((n) => n.id === id))

/** @param {Canvas} data @param {string} id @param {Partial<CanvasNode>} change @returns {Canvas} */
const withNode = (data, id, change) => ({ ...data, nodes: data.nodes?.map((n) => (n.id === id ? { ...n, ...change } : n)) })

/** The centre of an element on screen. @param {import('@playwright/test').Locator} el */
async function centre(el) {
  const box = /** @type {{ x: number, y: number, width: number, height: number }} */ (await el.boundingBox())
  return { x: Math.round(box.x + box.width / 2), y: Math.round(box.y + box.height / 2) }
}

test('double-clicking a note opens its text for editing', async ({ page, app }) => {
  await open(page, app)
  await node(page, 'intro').dblclick()
  await expect(node(page, 'intro').locator('textarea.text-editor')).toHaveValue(/** @type {string} */ (nodeIn(app.read(), 'intro').text))
  await expect(page.locator('.node')).toHaveCount(6)
})

test('text typed in a note while the canvas changes on disk is saved along with that change', async ({ page, app }) => {
  await open(page, app)
  await node(page, 'intro').dblclick()
  const editor = page.locator('textarea.text-editor')
  await editor.fill('Typed while another editor saved')
  const theirs = withNode(app.read(), 'mark', { x: 1500 })
  app.write(theirs)
  await expect(node(page, 'mark')).toHaveCSS('left', '1500px')

  await editor.press('Control+Enter')
  await expect.poll(() => app.read()).toEqual(withNode(theirs, 'intro', { text: 'Typed while another editor saved' }))
  await expect(node(page, 'intro').locator('.body')).toHaveText('Typed while another editor saved')
})

test('a drag or a resize under way when the canvas changes on disk goes on in the canvas as it is', async ({ page, app }) => {
  await open(page, app)
  const { z } = await cameraOf(page)
  const intro = nodeIn(app.read(), 'intro')

  // half a drag, saved; another editor moves mark; the drag goes on
  const from = await centre(node(page, 'intro'))
  await page.mouse.move(from.x, from.y)
  await page.mouse.down()
  await page.mouse.move(from.x + 50, from.y, { steps: 3 })
  await expect.poll(() => nodeIn(app.read(), 'intro').x).toBe(intro.x + snapped(50, z))
  const theirs = withNode(app.read(), 'mark', { x: 1500 })
  app.write(theirs)
  await expect(node(page, 'mark')).toHaveCSS('left', '1500px')
  await page.mouse.move(from.x + 100, from.y + 50, { steps: 3 })
  await page.mouse.up()
  const dragged = withNode(theirs, 'intro', { x: intro.x + snapped(100, z), y: intro.y + snapped(50, z) })
  await expect.poll(() => app.read()).toEqual(dragged)
  await expect(node(page, 'intro')).toHaveCSS('left', `${intro.x + snapped(100, z)}px`)

  // the same with a resize from the corner of intro, which the drag left selected
  const corner = await centre(node(page, 'intro').locator('.handle'))
  await page.mouse.move(corner.x, corner.y)
  await page.mouse.down()
  await page.mouse.move(corner.x + 50, corner.y, { steps: 3 })
  await expect.poll(() => nodeIn(app.read(), 'intro').width).toBe(intro.width + snapped(50, z))
  const theirs2 = withNode(app.read(), 'mark', { y: 900 })
  app.write(theirs2)
  await expect(node(page, 'mark')).toHaveCSS('top', '900px')
  await page.mouse.move(corner.x + 100, corner.y + 50, { steps: 3 })
  await page.mouse.up()
  const resized = withNode(theirs2, 'intro', { width: intro.width + snapped(100, z), height: intro.height + snapped(50, z) })
  await expect.poll(() => app.read()).toEqual(resized)
  await expect(node(page, 'intro')).toHaveCSS('width', `${intro.width + snapped(100, z)}px`)
})

test('a node deleted on disk while being edited or resized stays deleted, and editing goes on', async ({ page, app }) => {
  /** @type {string[]} */
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  await open(page, app)
  await node(page, 'intro').dblclick()
  await page.locator('textarea.text-editor').fill('Typed into a note deleted elsewhere')
  const data = app.read()
  app.write({ ...data, nodes: data.nodes?.filter((n) => n.id !== 'intro') })
  await expect(node(page, 'intro')).toHaveCount(0)
  await expect(page.locator('textarea.text-editor')).toHaveCount(0)

  await node(page, 'mark').click()
  const corner = await centre(node(page, 'mark').locator('.handle'))
  await page.mouse.move(corner.x, corner.y)
  await page.mouse.down()
  await page.mouse.move(corner.x + 30, corner.y, { steps: 3 })
  const mark = nodeIn(data, 'mark')
  await expect.poll(() => nodeIn(app.read(), 'mark')?.width).toBeGreaterThan(mark.width)
  const left = app.read()
  const gone = { ...left, nodes: left.nodes?.filter((n) => n.id !== 'mark') }
  app.write(gone)
  await expect(node(page, 'mark')).toHaveCount(0)
  await page.mouse.move(corner.x + 60, corner.y + 30, { steps: 3 })
  await page.mouse.up()

  await node(page, 'notes').click()
  await page.keyboard.press('ArrowRight')
  await expect.poll(() => app.read()).toEqual(withNode(gone, 'notes', { x: nodeIn(gone, 'notes').x + 1 }))
  expect(errors).toEqual([])
})

test('Ctrl+Z undoes my own steps, not a change made on disk since, and Ctrl+Shift+Z redoes them', async ({ page, app }) => {
  await open(page, app)
  const intro = nodeIn(app.read(), 'intro')
  await node(page, 'intro').click()
  await page.keyboard.press('ArrowRight')
  await page.keyboard.press('ArrowDown')
  await expect.poll(() => nodeIn(app.read(), 'intro')).toEqual({ ...intro, x: intro.x + 1, y: intro.y + 1 })
  const theirs = withNode(app.read(), 'mark', { x: 1500 })
  app.write(theirs)
  await expect(node(page, 'mark')).toHaveCSS('left', '1500px')

  await page.keyboard.press('Control+z')
  await expect.poll(() => app.read()).toEqual(withNode(theirs, 'intro', { y: intro.y }))
  await page.keyboard.press('Control+z')
  await expect.poll(() => app.read()).toEqual(withNode(theirs, 'intro', { x: intro.x, y: intro.y }))
  await page.keyboard.press('Control+Shift+z')
  await expect.poll(() => app.read()).toEqual(withNode(theirs, 'intro', { y: intro.y }))
  await expect(node(page, 'mark')).toHaveCSS('left', '1500px')
})

/**
 * Opens the canvas with its timers stopped once it shows, so an edit stays unsaved (the save waits for edits to rest)
 * until the page closes. @param {import('@playwright/test').Page} page @param {import('./fixtures.js').App} app
 */
async function openStopped(page, app) {
  await page.clock.install()
  await open(page, app)
  await page.clock.pauseAt(Date.now() + 1000)
}

/** Leaves the page, answering a "Leave site?" with stay. @param {import('@playwright/test').Page} page */
async function leave(page) {
  /** @type {string[]} */
  const dialogs = []
  page.on('dialog', (d) => {
    dialogs.push(d.type())
    d.dismiss()
  })
  const left = await page.goto('about:blank').then(
    () => true,
    () => false,
  )
  return { left, dialogs }
}

test('an edit made just before the page closes reaches the file', async ({ page, app }) => {
  await openStopped(page, app)
  const mark = nodeIn(app.read(), 'mark')
  await node(page, 'mark').click()
  await page.keyboard.press('ArrowRight')
  expect(await leave(page)).toEqual({ left: true, dialogs: [] })
  await expect.poll(() => nodeIn(app.read(), 'mark').x).toBe(mark.x + 1)
})

test('an edit made just before the page closes, on a canvas over 64 KB, keeps the page open until saved', async ({ page, app }) => {
  app.write(withNode(app.read(), 'intro', { text: 'lorem '.repeat(12000) }))
  await openStopped(page, app)
  const mark = nodeIn(app.read(), 'mark')
  await node(page, 'mark').click()
  await page.keyboard.press('ArrowRight')
  expect(await leave(page)).toEqual({ left: false, dialogs: ['beforeunload'] })
  await expect.poll(() => nodeIn(app.read(), 'mark').x).toBe(mark.x + 1)
})

test('an edit made while a save is in flight, just before the page closes, keeps the page open until saved', async ({ page, app }) => {
  await openStopped(page, app)
  /** @type {import('@playwright/test').Route[]} */
  const held = []
  await page.route('**/api/canvas?*', (route) => (route.request().method() === 'PUT' && !held.length ? held.push(route) : route.continue()))
  const mark = nodeIn(app.read(), 'mark')
  await node(page, 'mark').click()
  await page.keyboard.press('ArrowRight')
  await page.clock.runFor(300)
  await expect.poll(() => held.length).toBe(1)
  await page.keyboard.press('ArrowRight')
  expect(await leave(page)).toEqual({ left: false, dialogs: ['beforeunload'] })
  await held[0].continue()
  await expect.poll(() => nodeIn(app.read(), 'mark').x).toBe(mark.x + 2)
})
