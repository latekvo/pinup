// The server on repositories that aren't tidy: symlinks, unreadable directories, canvases the viewer can't draw.

import assert from 'node:assert/strict'
import { chmodSync, symlinkSync } from 'node:fs'
import { request } from 'node:http'
import { join } from 'node:path'
import { test } from 'node:test'
import { serve } from '../src/server.js'
import { tempRepo } from './helpers.js'

const NOTE = { id: 'n', type: 'text', text: 'hi', x: 0, y: 0, width: 100, height: 100 }

/** @param {string} url @returns {Promise<{ status: number | undefined, text: string }>} */
function get(url) {
  return new Promise((done, fail) => {
    request(url, (res) => {
      let text = ''
      res.setEncoding('utf8')
      res.on('data', (c) => (text += c))
      res.on('end', () => done({ status: res.statusCode, text }))
    })
      .on('error', fail)
      .end()
  })
}

/** @param {Record<string, string>} files @param {(dir: string) => void} [setup] @param {(dir: string) => string} [at] */
async function withServer(files, setup, at = (dir) => dir) {
  const repo = tempRepo({ files })
  setup?.(repo.dir)
  const app = await serve({ path: at(repo.dir), port: 0, cacheDir: join(repo.dir, '.cache'), log: () => {} })
  return { repo, app, close: async () => (await app.close(), repo.remove()) }
}

test("a symlink out of the repository doesn't take /files/ or a canvas path out with it", async () => {
  const outside = tempRepo({ files: { 'secret.txt': 'outside-4b1e', 'far.canvas': '{"nodes":[]}' } })
  const { app, close } = await withServer({ 'in.txt': 'inside', 'a.canvas': '{"nodes":[]}' }, (dir) => {
    symlinkSync(outside.dir, join(dir, 'up'))
    symlinkSync(join(outside.dir, 'secret.txt'), join(dir, 'leak.txt'))
    symlinkSync(join(dir, 'in.txt'), join(dir, 'alias.txt'))
  })
  try {
    for (const path of ['up/secret.txt', 'leak.txt']) {
      const res = await get(`${app.filesOrigin}/files/${path}`)
      assert.equal(res.status, 404, path)
      assert.ok(!res.text.includes('outside-4b1e'), path)
    }
    for (const path of ['up/far.canvas', 'up/not-yet.canvas'])
      assert.equal((await get(`${app.origin}/api/canvas?path=${path}`)).status, 400, path)
    // a link that stays inside is followed
    assert.deepEqual(await get(`${app.filesOrigin}/files/alias.txt`), { status: 200, text: 'inside' })
  } finally {
    await close()
    outside.remove()
  }
})

test('a start path through a symlink finds and opens the canvases as in the repository', async () => {
  /** @type {string} */
  let link = ''
  const { app, close } = await withServer(
    { 'designs/a.canvas': JSON.stringify({ nodes: [NOTE] }) },
    (dir) => symlinkSync(dir, (link = `${dir}-link`)),
    () => join(link, 'designs'),
  )
  try {
    const state = JSON.parse((await get(`${app.origin}/api/state`)).text)
    assert.deepEqual(state.canvases, ['designs/a.canvas'])
    assert.equal((await get(`${app.origin}/api/canvas?path=designs/a.canvas`)).status, 200)
  } finally {
    await close()
  }
})

test('an unreadable directory is skipped, not fatal', { skip: process.getuid?.() === 0 && 'root reads everything' }, async () => {
  const { app, close } = await withServer({ 'a.canvas': '{"nodes":[]}', 'locked/x.txt': 'x' }, (dir) => chmodSync(join(dir, 'locked'), 0))
  try {
    assert.deepEqual(JSON.parse((await get(`${app.origin}/api/state`)).text).canvases, ['a.canvas'])
  } finally {
    chmodSync(join(app.root, 'locked'), 0o755)
    await close()
  }
})

test("a canvas the viewer can't draw is refused with its problems, and pre-rendering passes it by", async () => {
  const canvases = {
    'null.canvas': 'null',
    'object.canvas': '{"nodes":{}}',
    'hole.canvas': '{"nodes":[null]}',
    'text.canvas': JSON.stringify({ nodes: [{ ...NOTE, text: 5 }] }),
    'nan.canvas': JSON.stringify({ nodes: [{ ...NOTE, x: 'left' }] }),
  }
  const { app, close } = await withServer({
    ...canvases,
    // drawn, with its problems listed: a fractional coordinate, a colour it doesn't know, a missing file, a dangling edge
    'minor.canvas': JSON.stringify({
      nodes: [
        { ...NOTE, x: 0.5, color: 'teal' },
        { id: 'f', type: 'file', file: 'gone.html', x: 0, y: 0, width: 10, height: 10 },
      ],
      edges: [{ id: 'e', fromNode: 'n', toNode: 'zz' }],
    }),
  })
  try {
    assert.doesNotThrow(() => app.prerender())
    /** @type {Record<string, string>} */
    const errors = {}
    for (const name of Object.keys(canvases)) {
      const res = await get(`${app.origin}/api/canvas?path=${name}`)
      assert.equal(res.status, 422, name)
      errors[name] = JSON.parse(res.text).error
    }
    assert.deepEqual(errors, {
      'null.canvas': "null.canvas can't be drawn: the canvas is not a JSON object (pinup check lists every problem)",
      'object.canvas': `object.canvas can't be drawn: "nodes" is not an array (pinup check lists every problem)`,
      'hole.canvas': "hole.canvas can't be drawn: node #0 is not an object (pinup check lists every problem)",
      'text.canvas': `text.canvas can't be drawn: node "n": "text" is not a string (pinup check lists every problem)`,
      'nan.canvas': `nan.canvas can't be drawn: node "n": "x" is not an integer (pinup check lists every problem)`,
    })
    const minor = JSON.parse((await get(`${app.origin}/api/canvas?path=minor.canvas`)).text)
    assert.deepEqual(minor.problems, [
      'node "n": "x" is not an integer',
      'node "n": "color" "teal" is not "1"-"6" or a hex colour',
      'node "f": the file "gone.html" does not exist',
      'edge "e": "toNode" "zz" is not a node',
    ])
  } finally {
    await close()
  }
})
