import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { merge } from '../lib/merge.js'

/** @typedef {import('../lib/canvas.js').Canvas} Canvas */
/** @typedef {import('../lib/canvas.js').CanvasNode} CanvasNode */

/** @param {string} id @param {Partial<CanvasNode>} [props] @returns {CanvasNode} */
const n = (id, props = {}) => ({ id, type: 'text', text: id, x: 0, y: 0, width: 100, height: 100, ...props })
/** @param {CanvasNode[]} nodes @returns {Canvas} */
const c = (...nodes) => ({ nodes, edges: [] })
/** @param {Canvas} canvas */
const ids = (canvas) => (canvas.nodes ?? []).map((m) => m.id)
/** @param {Canvas} canvas @param {string} id */
const get = (canvas, id) => (canvas.nodes ?? []).find((m) => m.id === id)

describe('merge: nodes', () => {
  const base = c(n('a'), n('b'), n('c'))

  test('a change only I made is kept', () => {
    const out = merge(base, c(n('a', { x: 50 }), n('b'), n('c')), base)
    assert.equal(get(out, 'a')?.x, 50)
    assert.deepEqual(ids(out), ['a', 'b', 'c'])
  })
  test('a change only they made is kept', () => {
    const out = merge(base, base, c(n('a'), n('b', { y: 70 }), n('c')))
    assert.equal(get(out, 'b')?.y, 70)
  })
  test('changes to different nodes are both kept', () => {
    const out = merge(base, c(n('a', { x: 50 }), n('b'), n('c')), c(n('a'), n('b', { y: 70 }), n('c')))
    assert.deepEqual(out.nodes, [n('a', { x: 50 }), n('b', { y: 70 }), n('c')])
  })
  test('a node both changed takes mine whole', () => {
    const out = merge(base, c(n('a', { x: 50 }), n('b'), n('c')), c(n('a', { y: 70, text: 'theirs' }), n('b'), n('c')))
    assert.deepEqual(get(out, 'a'), n('a', { x: 50 }))
  })
  test('a node I removed and they changed is kept as they have it', () => {
    const out = merge(base, c(n('b'), n('c')), c(n('a', { text: 'edited' }), n('b'), n('c')))
    assert.deepEqual(ids(out), ['a', 'b', 'c'])
    assert.equal(get(out, 'a')?.text, 'edited')
  })
  test('a node I removed and they left alone is removed', () => {
    assert.deepEqual(ids(merge(base, c(n('b'), n('c')), base)), ['b', 'c'])
  })
  test('a node they removed and I left alone is removed', () => {
    assert.deepEqual(ids(merge(base, base, c(n('a'), n('c')))), ['a', 'c'])
  })
  test('a node they removed and I changed stays, changed, where it was', () => {
    const out = merge(base, c(n('a'), n('b', { x: 999 }), n('c')), c(n('a'), n('c')))
    assert.deepEqual(ids(out), ['a', 'b', 'c'])
    assert.equal(get(out, 'b')?.x, 999)
  })
  test('a node I added goes right after the node before it in mine', () => {
    // they reordered: x follows a wherever a now is
    const out = merge(base, c(n('a'), n('x'), n('b'), n('c')), c(n('c'), n('a'), n('b')))
    assert.deepEqual(ids(out), ['c', 'a', 'x', 'b'])
  })
  test('nodes I added in a row keep their order', () => {
    const out = merge(base, c(n('a'), n('x'), n('z'), n('b'), n('c')), base)
    assert.deepEqual(ids(out), ['a', 'x', 'z', 'b', 'c'])
  })
  test('a node I added with nothing before it goes first', () => {
    assert.deepEqual(ids(merge(base, c(n('y'), n('a'), n('b'), n('c')), c(n('c'), n('b'), n('a')))), ['y', 'c', 'b', 'a'])
  })
  test('a node I added after one they removed goes first', () => {
    assert.deepEqual(ids(merge(base, c(n('a'), n('x'), n('b'), n('c')), c(n('b'), n('c')))), ['x', 'b', 'c'])
  })
  test('a node they added is kept where they put it', () => {
    assert.deepEqual(ids(merge(base, base, c(n('a'), n('t'), n('b'), n('c')))), ['a', 't', 'b', 'c'])
  })
  test('a node we both added under one id takes mine', () => {
    const out = merge(base, c(n('a'), n('b'), n('c'), n('d', { text: 'mine' })), c(n('a'), n('b'), n('c'), n('d', { text: 'theirs' })))
    assert.deepEqual(ids(out), ['a', 'b', 'c', 'd'])
    assert.equal(get(out, 'd')?.text, 'mine')
  })
})

describe('merge: edges', () => {
  const e = (/** @type {string} */ id, /** @type {Record<string, unknown>} */ props = {}) => ({ id, fromNode: 'a', toNode: 'b', ...props })
  const nodes = [n('a'), n('b')]
  test('merge by id the same way as nodes', () => {
    const base = { nodes, edges: [e('e1'), e('e2'), e('e3')] }
    const mine = { nodes, edges: [e('e1', { label: 'mine' }), e('e3'), e('e4')] }
    const theirs = { nodes, edges: [e('e1', { label: 'theirs' }), e('e2'), e('e3', { color: '1' }), e('e5')] }
    assert.deepEqual(merge(base, mine, theirs).edges, [e('e1', { label: 'mine' }), e('e3', { color: '1' }), e('e4'), e('e5')])
  })
})

describe('merge: top-level keys', () => {
  test('a key I changed takes mine', () => {
    assert.equal(merge({ v: 1 }, { v: 3 }, { v: 2 }).v, 3)
  })
  test('a key only they changed takes theirs', () => {
    assert.equal(merge({ v: 1 }, { v: 1 }, { v: 2 }).v, 2)
  })
  test('a key I deleted is deleted, even if they changed it', () => {
    assert.equal('v' in merge({ v: 1 }, {}, { v: 1 }), false)
    assert.equal('v' in merge({ v: 1 }, {}, { v: 2 }), false)
  })
  test('a key I added is added, a key they added is kept', () => {
    assert.deepEqual(merge({}, { mine: 1 }, { theirs: 2 }), { theirs: 2, mine: 1 })
  })
  test('nodes and edges appear only when some side has them', () => {
    assert.deepEqual(merge({ nodes: [] }, {}, {}), {})
    assert.deepEqual(merge({}, { nodes: [] }, {}), { nodes: [] })
  })
})

test('merge leaves its inputs as they were', () => {
  const base = c(n('a'), n('b'))
  const mine = c(n('a', { x: 5 }), n('x'), n('b'))
  const theirs = c(n('b', { y: 9 }), n('a'))
  const before = structuredClone({ base, mine, theirs })
  merge(base, mine, theirs)
  assert.deepEqual({ base, mine, theirs }, before)
})
