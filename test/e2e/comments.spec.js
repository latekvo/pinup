import { parseAnchor } from '../../src/threads.js'
import { git } from '../helpers.js'
import { CANVAS, cameraOf, expect, open, test, zoomed } from './fixtures.js'

/** @param {import('@playwright/test').Page} page */
const pins = (page) => page.locator('#pins .pin:not(.draft)')

/**
 * Pins a comment by clicking a canvas point in comment mode, and returns the point and the issue GitHub got.
 * @param {import('@playwright/test').Page} page @param {import('./fixtures.js').App} app
 * @param {{ x: number, y: number }} at a canvas point @param {string} text
 */
async function pin(page, app, at, text) {
  await page.keyboard.press('c')
  await expect(page.locator('#stage')).toHaveAttribute('data-tool', 'comment')
  const cam = await cameraOf(page)
  const s = cam.toScreen(at)
  const click = { x: Math.round(s.x), y: Math.round(s.y) }
  await page.mouse.click(click.x, click.y)
  const box = page.locator('.composer textarea')
  await expect(box).toBeFocused()
  await box.fill(text)
  await box.press('Control+Enter')
  await expect(page.locator('.composer')).toHaveCount(0)
  await expect.poll(() => app.fake.issues.length).toBe(1)
  return { cam, point: cam.toWorld(click), issue: app.fake.issues[0] }
}

/** @param {import('@playwright/test').Locator} pin @returns {Promise<{ x: number, y: number }>} the canvas point a pin marks */
const tipOf = (pin) =>
  pin.evaluate((el) => {
    const s = /** @type {HTMLElement} */ (el.parentElement).style
    return { x: parseFloat(s.left), y: parseFloat(s.top) }
  })

test('a comment on a page is pinned at the page point clicked, then replied to and resolved', async ({ page, app }) => {
  await open(page, app)
  await page.click('#zoom-in')
  await page.click('#zoom-in')
  await zoomed(page, '61%')

  // home shows its page from 0, 0 at scale 1, so a canvas point on it is the same page point
  const { point, issue, cam } = await pin(page, app, { x: 700, y: 260 }, 'The hero is too tall\nMaybe 80 px less')
  const anchor = parseAnchor(issue.body)
  expect(anchor).toMatchObject({ v: 1, canvas: CANVAS, file: 'examples/home.html', node: 'home' })
  const tolerance = 1 / cam.z
  expect(Math.abs(/** @type {any} */ (anchor).x - point.x)).toBeLessThanOrEqual(tolerance)
  expect(Math.abs(/** @type {any} */ (anchor).y - point.y)).toBeLessThanOrEqual(tolerance)
  expect(anchor?.commit).toBe(git(app.dir, 'rev-parse', 'HEAD'))
  expect(issue.title).toBe('Screens: The hero is too tall')
  expect(issue.labels).toEqual(['design-comment'])

  // the crop from y 520 doesn't show y 260: one pin
  await expect(pins(page)).toHaveCount(1)
  const tip = await tipOf(pins(page))
  expect(tip.x).toBeCloseTo(/** @type {any} */ (anchor).x, 5)
  expect(tip.y).toBeCloseTo(/** @type {any} */ (anchor).y, 5)
  await expect(pins(page)).toHaveText('1')
  await expect(page.locator('#stage')).toHaveAttribute('data-tool', 'select')

  const panel = page.locator('#panel')
  await expect(panel.locator('h2')).toHaveText('Screens: The hero is too tall')
  await expect(panel.locator('.entry .md')).toHaveText(['The hero is too tall Maybe 80 px less'])
  await panel.locator('form.reply textarea').fill('Agreed, **80** it is')
  await panel.locator('form.reply textarea').press('Control+Enter')
  await expect(panel.locator('.entry')).toHaveCount(2)
  await expect(panel.locator('.entry').nth(1).locator('.md strong')).toHaveText('80')
  expect(app.fake.comments.map((c) => [c.issue, c.body])).toEqual([[issue.number, 'Agreed, **80** it is']])

  await panel.getByRole('button', { name: 'Resolve' }).click()
  await expect(panel.getByRole('button', { name: 'Reopen' })).toBeVisible()
  expect(issue.state).toBe('closed')
  // still shown while its thread is open in the panel
  await expect(page.locator('#pins .pin.resolved')).toHaveCount(1)
  await panel.getByTitle('All comments').click()
  await expect(pins(page)).toHaveCount(0)
  await expect(page.locator('#count')).toHaveText('')
  await panel.getByRole('tab', { name: 'Resolved' }).click()
  await expect(page.locator('#pins .pin.resolved')).toHaveCount(1)
  await expect(panel.locator('.item.resolved .title')).toHaveText('Screens: The hero is too tall')
  await panel.getByRole('tab', { name: 'Open' }).click()
  await expect(pins(page)).toHaveCount(0)
})

test('a comment on the cropped node is pinned in page coordinates below the crop top, and shows on both nodes', async ({ page, app }) => {
  await open(page, app)
  await page.click('#zoom-in')
  await zoomed(page, '49%')
  const node = await page.locator('.node[data-id="home-grid"]').evaluate((el) => {
    const s = /** @type {HTMLElement} */ (el).style
    return { x: parseFloat(s.left), y: parseFloat(s.top) }
  })
  // 300, 40 into the node: page point 300, 560 of the crop #xywh=0,520,1280,380 at scale 1
  const { point, issue, cam } = await pin(page, app, { x: node.x + 300, y: node.y + 40 }, 'Grid gap')
  const anchor = /** @type {import('../../src/threads.js').Anchor} */ (parseAnchor(issue.body))
  expect(anchor).toMatchObject({ canvas: CANVAS, file: 'examples/home.html', node: 'home-grid' })
  expect(anchor.y).toBeGreaterThanOrEqual(520)
  const tolerance = 1 / cam.z
  expect(Math.abs(anchor.x - (point.x - node.x))).toBeLessThanOrEqual(tolerance)
  expect(Math.abs(anchor.y - (520 + point.y - node.y))).toBeLessThanOrEqual(tolerance)

  // the full page node shows the same page point at its own place
  await expect(pins(page)).toHaveCount(2)
  const tips = await Promise.all([0, 1].map((i) => tipOf(pins(page).nth(i))))
  tips.sort((a, b) => a.x - b.x)
  expect(tips[0].x).toBeCloseTo(anchor.x, 5)
  expect(tips[0].y).toBeCloseTo(anchor.y, 5)
  expect(tips[1].x).toBeCloseTo(node.x + anchor.x, 5)
  expect(tips[1].y).toBeCloseTo(node.y + anchor.y - 520, 5)
})

test("comments come back on the next refresh after GitHub didn't answer who is signed in", async ({ page, app }) => {
  let failed = 0
  await page.route('**/api/me', (route) =>
    failed++ ? route.continue() : route.fulfill({ status: 502, contentType: 'application/json', body: '{"error":"GitHub is down"}' }),
  )
  await open(page, app)
  await page.click('#comments')
  await expect(page.locator('#panel')).toContainText('Comments are off: GitHub is down')
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange', { bubbles: true })))
  await expect(page.locator('#panel')).not.toContainText('Comments are off')
  const home = /** @type {import('../../lib/canvas.js').CanvasNode} */ (app.read().nodes?.find((n) => n.id === 'home'))
  await pin(page, app, { x: home.x + 200, y: home.y + 200 }, 'Back on')
  expect(failed).toBe(2)
})
