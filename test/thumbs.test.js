import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

test('without Chromium, the screenshot error names the install command for the Playwright pinup runs', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'pinup-'))
  const run = spawnSync(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      `import { Thumbnails } from ${JSON.stringify(new URL('../src/thumbs.js', import.meta.url).href)}
const t = new Thumbnails({ cacheDir: ${JSON.stringify(dir)}, root: ${JSON.stringify(dir)}, origin: 'http://127.0.0.1:1', log() {} })
await t.launch().catch(() => {})
console.log(t.unavailable)`,
    ],
    { env: { ...process.env, PLAYWRIGHT_BROWSERS_PATH: dir }, encoding: 'utf8' },
  )
  const version = createRequire(import.meta.url)('playwright/package.json').version
  assert.equal(run.stdout.trim(), `Chromium for Playwright is not installed: run \`npx playwright@${version} install chromium\``)
})
