// The viewer on canvases and pages that aren't tidy.

import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, test } from './fixtures.js'

/** @param {import('./fixtures.js').App} app @param {string} name @param {unknown} data */
const writeCanvas = (app, name, data) => writeFileSync(join(app.dir, 'examples', name), JSON.stringify(data, null, '\t'))

/** @param {import('@playwright/test').Page} page */
function pageErrors(page) {
  /** @type {string[]} */
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  return errors
}

test('a canvas with problems the viewer draws around opens, lists them, and draws the rest', async ({ page, app }) => {
  const errors = pageErrors(page)
  const note = { type: 'text', x: 0, y: 0, width: 300, height: 200 }
  writeCanvas(app, 'messy.canvas', {
    nodes: [
      { ...note, id: 'good', text: '# Still here' },
      { ...note, id: 'fraction', text: 'x', x: 400.5, color: 'teal' },
      { ...note, id: 'frame', type: 'frame', x: 800 },
      { ...note, id: 'gone', type: 'file', file: 'gone.html', subpath: 'top', y: 300 },
      { ...note, id: 'js', type: 'link', url: 'javascript:document.title="ran"', x: 400, y: 300 },
    ],
    edges: [{ id: 'e', fromNode: 'good', toNode: 'zz', fromSide: 'middle', toEnd: 'circle', color: 'x' }],
  })
  await page.goto(`${app.origin}/#canvas=examples/messy.canvas`)
  await expect(page.locator('.node[data-id="good"] h1')).toHaveText('Still here')
  await expect(page.locator('#toast')).toContainText('examples/messy.canvas: 10 problems')
  await expect(page.locator('.node')).toHaveCount(5)
  expect(errors).toEqual([])
})

test("a link that isn't http or https never goes live: a javascript: one would run in the viewer", async ({ page, app }) => {
  const errors = pageErrors(page)
  const link = { type: 'link', x: 0, y: 0, width: 600, height: 400 }
  writeCanvas(app, 'links.canvas', {
    nodes: [
      { ...link, id: 'js', url: 'javascript:parent.document.title="ran"' },
      { ...link, id: 'web', url: 'https://example.com/', x: 700 },
    ],
  })
  await page.goto(`${app.origin}/#canvas=examples/links.canvas`)
  await page.locator('.node[data-id="js"]').dblclick()
  await expect(page.locator('.node[data-id="web"] iframe')).toHaveAttribute('src', 'https://example.com/')
  await expect(page.locator('.node[data-id="js"] iframe')).toHaveCount(0)
  await expect(page.locator('.node[data-id="js"] .placeholder')).toHaveText('javascript:parent.document.title="ran"')
  await expect(page).toHaveTitle('links - pinup')
  expect(errors).toEqual([])
})

test("a canvas the viewer can't draw is refused with what's wrong, and the rest of the viewer works", async ({ page, app }) => {
  const errors = pageErrors(page)
  writeFileSync(join(app.dir, 'examples/broken.canvas'), '{"nodes":[null]}')
  await page.goto(`${app.origin}/#canvas=examples/broken.canvas`)
  await expect(page.locator('#toast')).toHaveText(
    "examples/broken.canvas can't be drawn: node #0 is not an object (pinup check lists every problem)",
  )
  // the canvas picker still opens the others
  await page.locator('#canvas').selectOption('examples/demo.canvas')
  await expect(page.locator('.node')).toHaveCount(6)
  expect(errors).toEqual([])
})

test('a page laid out by viewport height shows the same in its screenshot as live, at each frame height', async ({ page, app }) => {
  writeFileSync(
    join(app.dir, 'examples/tall.html'),
    '<!doctype html><meta name="viewport" content="width=800"><style>body{margin:0}.hero{height:100vh;background:#036}.after{height:200px;background:#c60}</style><div class="hero"></div><div class="after"></div>',
  )
  const node = { id: 'p', type: 'file', file: 'tall.html', x: 0, y: 0, width: 800, height: 600 }
  writeCanvas(app, 'tall.canvas', { nodes: [node] })
  /** @param {string} file @param {number} height the frame's, which the viewer asks for */
  const shot = (file, height) =>
    page
      .waitForResponse((r) => r.url().includes(`/api/thumb?file=${encodeURIComponent(file)}&`) && r.url().includes(`&height=${height}&`))
      .then((r) => [r.status(), r.headers()['x-viewport-height'], r.headers()['x-page-height']])
  const first = shot('examples/tall.html', 600)
  await page.goto(`${app.origin}/#canvas=examples/tall.canvas`)
  // laid out 600 px tall, as the frame is: the 100vh hero is 600, the page 800
  expect(await first).toEqual([200, '600', '800'])
  const frame = page.locator('.node[data-id="p"] iframe.ready')
  await expect(frame).toHaveCSS('height', '600px')
  expect(
    await page
      .frameLocator('.node[data-id="p"] iframe')
      .locator('html')
      .evaluate((el) => el.scrollHeight),
  ).toBe(800)

  // a shorter frame gets a screenshot laid out to it
  const second = shot('examples/tall.html', 500)
  writeCanvas(app, 'tall.canvas', { nodes: [{ ...node, height: 500 }] })
  expect(await second).toEqual([200, '500', '700'])

  // a page laid out the same at any height keeps one screenshot
  const home = shot('examples/home.html', 900)
  await page.locator('#canvas').selectOption('examples/demo.canvas')
  expect((await home).slice(0, 2)).toEqual([200, 'any'])
  expect(readFileSync(join(app.dir, 'examples/home.html'), 'utf8')).not.toContain('vh')
})

test('a page asking for a file name with a bare % still gets its screenshot', async ({ page, app }) => {
  writeFileSync(
    join(app.dir, 'examples/percent.html'),
    '<!doctype html><meta name="viewport" content="width=800"><h1>100%</h1><img src="100%.png">',
  )
  writeCanvas(app, 'percent.canvas', { nodes: [{ id: 'p', type: 'file', file: 'percent.html', x: 0, y: 0, width: 800, height: 600 }] })
  const shot = page.waitForResponse((r) => r.url().includes('/api/thumb?file=examples%2Fpercent.html&'))
  await page.goto(`${app.origin}/#canvas=examples/percent.canvas`)
  expect((await shot).status()).toBe(200)
})

test('the frames cropping one page wait for its one screenshot; only a page laid out by height renders again', async ({ page, app }) => {
  /** @type {string[]} */
  const renders = []
  const render = app.thumbs.render.bind(app.thumbs)
  app.thumbs.render = (rel, width, height) => (renders.push(`${rel} ${height}`), render(rel, width, height))
  const frame = { type: 'file', x: 0, width: 800, height: 300 }
  writeFileSync(
    join(app.dir, 'examples/crops.html'),
    '<!doctype html><meta name="viewport" content="width=800"><div style="height:1200px">crops</div>',
  )
  writeFileSync(
    join(app.dir, 'examples/sized.html'),
    '<!doctype html><meta name="viewport" content="width=800"><div style="height:100vh">sized</div>',
  )
  writeCanvas(app, 'crops.canvas', {
    nodes: [0, 1, 2].flatMap((i) => [
      { ...frame, id: `c${i}`, file: 'crops.html', subpath: `#xywh=0,${i * 300},800,300`, y: i * 400 },
      { ...frame, id: `s${i}`, file: 'sized.html', subpath: `#xywh=0,${i * 300},800,300`, x: 1000, y: i * 400 },
    ]),
  })
  await page.goto(`${app.origin}/#canvas=examples/crops.canvas`)
  await expect(page.locator('img.thumb')).toHaveCount(6)
  expect(renders.filter((r) => r.startsWith('examples/crops.html'))).toHaveLength(1)
  expect(renders.filter((r) => r.startsWith('examples/sized.html')).sort()).toEqual([
    'examples/sized.html 300',
    'examples/sized.html 600',
    'examples/sized.html 900',
  ])
})
