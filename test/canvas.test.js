import assert from 'node:assert/strict'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { describe, test } from 'node:test'
import { PRESET_COLORS, canvasToPage, cssColor, edgePath, pageToCanvas, pageView, parseXywh, undrawable, validate } from '../lib/canvas.js'

/** @typedef {import('../lib/canvas.js').CanvasNode} CanvasNode */

/** @param {Partial<CanvasNode>} props @returns {CanvasNode} */
const node = (props) => ({ id: 'n', type: 'file', file: 'a.html', x: 0, y: 0, width: 100, height: 100, ...props })

// the demo's cropped node: the lower 380 px of home.html, laid out 1280 px wide
const homeGrid = node({ id: 'home-grid', subpath: '#xywh=0,520,1280,380', x: 1480, y: 0, width: 1280, height: 380 })

describe('parseXywh', () => {
  test('reads x, y, w, h', () => {
    assert.deepEqual(parseXywh('#xywh=10,20,300,400'), { x: 10, y: 20, w: 300, h: 400 })
  })
  test('accepts the pixel: unit', () => {
    assert.deepEqual(parseXywh('#xywh=pixel:0,520,1280,380'), { x: 0, y: 520, w: 1280, h: 380 })
  })
  test('rejects the percent: unit', () => {
    assert.equal(parseXywh('#xywh=percent:0,0,50,50'), null)
  })
  test('rejects a zero width or height', () => {
    assert.equal(parseXywh('#xywh=0,0,0,10'), null)
    assert.equal(parseXywh('#xywh=0,0,10,0'), null)
  })
  test('rejects junk', () => {
    for (const s of [undefined, '', 'xywh=1,2,3,4', '#xywh=1,2,3', '#xywh=1.5,2,3,4', '#xywh=-1,2,3,4', '#xywh=1,2,3,4 ', '#page=2'])
      assert.equal(parseXywh(s), null, String(s))
  })
})

describe('pageView', () => {
  test('a declared design width lays the page out at it and scales it to the node', () => {
    assert.deepEqual(pageView(node({ width: 640, height: 450 }), 1280), { viewport: 1280, x: 0, y: 0, w: 1280, h: 900, k: 0.5 })
  })
  test('a crop without a design width lays the page out to the right edge of the crop', () => {
    const n = node({ subpath: '#xywh=100,200,400,300', width: 200, height: 150 })
    assert.deepEqual(pageView(n, undefined), { viewport: 500, x: 100, y: 200, w: 400, h: 300, k: 0.5 })
  })
  test('a crop with a design width keeps the design width', () => {
    const n = node({ subpath: '#xywh=100,200,400,300', width: 800, height: 600 })
    assert.deepEqual(pageView(n, 1440), { viewport: 1440, x: 100, y: 200, w: 400, h: 300, k: 2 })
  })
  test('neither: the page is laid out at the node width, unscaled', () => {
    assert.deepEqual(pageView(node({ width: 800, height: 600 }), undefined), { viewport: 800, x: 0, y: 0, w: 800, h: 600, k: 1 })
  })
})

describe('pageToCanvas and canvasToPage', () => {
  test('round trip on a scaled page', () => {
    const n = node({ x: 10, y: 20, width: 640, height: 450 })
    const view = pageView(n, 1280)
    assert.deepEqual(pageToCanvas(n, view, { x: 300, y: 400 }), { x: 160, y: 220 })
    assert.deepEqual(canvasToPage(n, view, { x: 160, y: 220 }), { x: 300, y: 400 })
  })
  test('round trip on the cropped home-grid node', () => {
    const view = pageView(homeGrid, 1280)
    assert.deepEqual(pageToCanvas(homeGrid, view, { x: 100, y: 600 }), { x: 1580, y: 80 })
    assert.deepEqual(canvasToPage(homeGrid, view, { x: 1580, y: 80 }), { x: 100, y: 600 })
    // the crop's top left corner is page (0, 520)
    assert.deepEqual(canvasToPage(homeGrid, view, { x: 1480, y: 0 }), { x: 0, y: 520 })
  })
  test('canvasToPage rounds to whole page px', () => {
    const n = node({ width: 640, height: 450 })
    assert.deepEqual(canvasToPage(n, pageView(n, 1280), { x: 0.7, y: 10.2 }), { x: 1, y: 20 })
  })
  test('a point the node does not show is null', () => {
    const view = pageView(homeGrid, 1280)
    assert.equal(pageToCanvas(homeGrid, view, { x: 100, y: 519 }), null, 'above the crop')
    assert.equal(pageToCanvas(homeGrid, view, { x: -1, y: 600 }), null, 'left of it')
    assert.equal(pageToCanvas(homeGrid, view, { x: 1281, y: 600 }), null, 'right of it')
    assert.equal(pageToCanvas(homeGrid, view, { x: 100, y: 901 }), null, 'below it')
    const cropped = node({ subpath: '#xywh=100,200,400,300', width: 400, height: 300 })
    assert.equal(pageToCanvas(cropped, pageView(cropped, undefined), { x: 99, y: 250 }), null, 'left of a crop not at 0')
  })
  test('the edges of the region are on it', () => {
    const view = pageView(homeGrid, 1280)
    assert.deepEqual(pageToCanvas(homeGrid, view, { x: 0, y: 520 }), { x: 1480, y: 0 })
    assert.deepEqual(pageToCanvas(homeGrid, view, { x: 1280, y: 900 }), { x: 2760, y: 380 })
  })
})

describe('undrawable', () => {
  const ok = { id: 'a', type: 'text', text: 'a', x: 0, y: 0, width: 10, height: 10 }
  test('what the viewer draws around is left to validate', () => {
    const canvas = {
      nodes: [
        { ...ok, x: 0.5, color: 'teal' },
        { ...ok, id: 'b', type: 'link', url: 'javascript:alert(1)' },
        { ...ok, id: 'c', type: 'frame' },
        { ...ok, id: 'f', type: 'file', file: 'gone.html', subpath: 'top' },
      ],
      edges: [{ id: 'e', fromNode: 'a', toNode: 'zz', fromSide: 'middle', toEnd: 'circle', color: 'x' }],
    }
    assert.deepEqual(undrawable(canvas), [])
    assert.equal(validate(canvas, () => false).length, 10)
  })
  test('what stops it drawing', () => {
    assert.deepEqual(
      undrawable({
        nodes: [
          null,
          { ...ok, id: '' },
          { ...ok, x: '1', height: 0 },
          { ...ok, id: 'b', text: 5 },
          { ...ok, id: 'c', type: 'link', url: 7 },
          { ...ok, id: 'd', type: 'group', label: 1 },
          { ...ok, id: 'e', type: 'file', file: '', subpath: 4 },
        ],
        edges: [{ id: 'a', fromNode: 'b', toNode: 'b', label: 2 }],
      }),
      [
        'node #0 is not an object',
        'node "": "id" is not a non-empty string',
        'node "a": "x" is not an integer',
        'node "a": "height" is not positive',
        'node "b": "text" is not a string',
        'node "c": "url" is not a string',
        'node "d": "label" is not a string',
        'node "e": "file" is not a non-empty string',
        'node "e": "subpath" does not start with #',
        'edge "a": the id is not unique',
        'edge "a": "label" is not a string',
      ],
    )
  })
})

describe('validate', () => {
  /** @param {Record<string, unknown>} props */
  const text = (props = {}) => ({ id: 'a', type: 'text', text: '', x: 0, y: 0, width: 10, height: 10, ...props })
  /** @param {Record<string, unknown>} props */
  const file = (props = {}) => ({ id: 'f', type: 'file', file: 'a.html', x: 0, y: 0, width: 10, height: 10, ...props })
  /** @param {Record<string, unknown>} props */
  const group = (props = {}) => ({ id: 'g', type: 'group', x: 0, y: 0, width: 10, height: 10, ...props })
  /** @param {Record<string, unknown>} props */
  const edge = (props = {}) => ({ id: 'e', fromNode: 'a', toNode: 'b', ...props })
  /** @param {unknown[]} edges */
  const withEdges = (edges) => ({ nodes: [text(), text({ id: 'b' })], edges })

  test('a valid canvas has no problems', () => {
    assert.deepEqual(validate({}), [])
    assert.deepEqual(validate({ nodes: [], edges: [] }), [])
    const full = {
      nodes: [
        text({ color: '3' }),
        file({ subpath: '#xywh=0,0,10,10' }),
        file({ id: 'f2', subpath: '#page=2' }),
        group({ label: 'G', background: 'bg.png', backgroundStyle: 'ratio', color: '#abc' }),
        { id: 'l', type: 'link', url: 'https://example.com', x: -5, y: -5, width: 1, height: 1 },
      ],
      edges: [edge({ toNode: 'f', fromSide: 'top', toSide: 'left', fromEnd: 'none', toEnd: 'arrow', color: '6', label: 'x' })],
    }
    assert.deepEqual(
      validate(full, () => true),
      [],
    )
  })
  test('the demo canvas is valid', () => {
    const dir = new URL('../examples/', import.meta.url)
    const canvas = JSON.parse(readFileSync(new URL('demo.canvas', dir), 'utf8'))
    const exists = (/** @type {string} */ f) => existsSync(new URL(f, dir)) && statSync(new URL(f, dir)).isFile()
    assert.deepEqual(validate(canvas, exists), [])
  })
  test('not an object', () => {
    for (const c of [null, [], 'x', 1]) assert.deepEqual(validate(c), ['the canvas is not a JSON object'])
  })
  test('nodes or edges not an array', () => {
    assert.deepEqual(validate({ nodes: {} }), ['"nodes" is not an array'])
    assert.deepEqual(validate({ edges: 'x' }), ['"edges" is not an array'])
  })
  test('a node that is not an object', () => {
    assert.deepEqual(validate({ nodes: [null, 5] }), ['node #0 is not an object', 'node #1 is not an object'])
  })
  test('a missing or empty id', () => {
    assert.deepEqual(validate({ nodes: [text({ id: undefined })] }), ['node #0: "id" is not a non-empty string'])
    assert.deepEqual(validate({ nodes: [text({ id: '' })] }), ['node "": "id" is not a non-empty string'])
  })
  test('a repeated id, among nodes and between a node and an edge', () => {
    assert.deepEqual(validate({ nodes: [text(), text()] }), ['node "a": the id is not unique'])
    assert.deepEqual(validate(withEdges([edge({ id: 'b' })])), ['edge "b": the id is not unique'])
  })
  test('an unknown type', () => {
    assert.deepEqual(validate({ nodes: [text({ type: 'frame' })] }), ['node "a": "type" "frame" is not one of text, file, link, group'])
  })
  test('a coordinate or size that is not an integer', () => {
    assert.deepEqual(validate({ nodes: [text({ x: 1.5, y: undefined, width: '10' })] }), [
      'node "a": "x" is not an integer',
      'node "a": "y" is not an integer',
      'node "a": "width" is not an integer',
    ])
  })
  test('a size that is not positive', () => {
    assert.deepEqual(validate({ nodes: [text({ width: 0, height: -5 })] }), [
      'node "a": "width" is not positive',
      'node "a": "height" is not positive',
    ])
  })
  test('a colour that is neither a preset nor hex', () => {
    assert.deepEqual(validate({ nodes: [text({ color: 'red' }), text({ id: 'b', color: '7' })] }), [
      'node "a": "color" "red" is not "1"-"6" or a hex colour',
      'node "b": "color" "7" is not "1"-"6" or a hex colour',
    ])
  })
  test('a text node without text, a link node without url', () => {
    assert.deepEqual(validate({ nodes: [text({ text: undefined })] }), ['node "a": "text" is not a string'])
    assert.deepEqual(validate({ nodes: [text({ type: 'link', text: undefined })] }), ['node "a": "url" is not a string'])
    assert.deepEqual(validate({ nodes: [text({ type: 'link', url: 'javascript:alert(1)' })] }), [
      'node "a": "url" "javascript:alert(1)" is not an http or https address',
    ])
    assert.deepEqual(validate({ nodes: [text({ type: 'link', url: 'HTTPS://example.com' })] }), [])
  })
  test("a group's label, background and backgroundStyle", () => {
    assert.deepEqual(validate({ nodes: [group({ label: 1, background: 2, backgroundStyle: 'tile' })] }), [
      'node "g": "label" is not a string',
      'node "g": "background" is not a string',
      'node "g": "backgroundStyle" is not cover, ratio or repeat',
    ])
  })
  test('a file node without a file', () => {
    assert.deepEqual(validate({ nodes: [file({ file: undefined })] }), ['node "f": "file" is not a non-empty string'])
    assert.deepEqual(validate({ nodes: [file({ file: '' })] }), ['node "f": "file" is not a non-empty string'])
  })
  test('a file that does not exist, only when asked to check', () => {
    assert.deepEqual(
      validate({ nodes: [file()] }, (f) => f !== 'a.html'),
      ['node "f": the file "a.html" does not exist'],
    )
    assert.deepEqual(validate({ nodes: [file()] }), [])
  })
  test('a subpath without # or with a bad xywh fragment', () => {
    assert.deepEqual(validate({ nodes: [file({ subpath: 'xywh=0,0,1,1' }), file({ id: 'f2', subpath: 5 })] }), [
      'node "f": "subpath" does not start with #',
      'node "f2": "subpath" does not start with #',
    ])
    assert.deepEqual(validate({ nodes: [file({ subpath: '#xywh=0,0,0,10' })] }), [
      'node "f": "subpath" "#xywh=0,0,0,10" is not #xywh=x,y,w,h in whole pixels with w and h above 0',
    ])
  })
  test('an edge that is not an object or has no id', () => {
    assert.deepEqual(validate(withEdges([null])), ['edge #0 is not an object'])
    assert.deepEqual(validate(withEdges([edge({ id: undefined })])), ['edge #0: "id" is not a non-empty string'])
  })
  test('an edge to a node that does not exist', () => {
    assert.deepEqual(validate(withEdges([edge({ fromNode: 'zz', toNode: undefined })])), [
      'edge "e": "fromNode" "zz" is not a node',
      'edge "e": "toNode" undefined is not a node',
    ])
  })
  test("an edge's sides, ends, colour and label", () => {
    assert.deepEqual(validate(withEdges([edge({ fromSide: 'middle', toSide: 'top', fromEnd: 'arrow', toEnd: 'circle' })])), [
      'edge "e": "fromSide" is not top, right, bottom or left',
      'edge "e": "toEnd" is not none or arrow',
    ])
    assert.deepEqual(validate(withEdges([edge({ color: 'blue', label: 5 })])), [
      'edge "e": "color" is not "1"-"6" or a hex colour',
      'edge "e": "label" is not a string',
    ])
  })
})

describe('edgePath', () => {
  const a = { x: 0, y: 0, w: 100, h: 100 }
  test('side by side: leaves the right side, enters the left', () => {
    const p = edgePath(a, { x: 300, y: 0, w: 100, h: 100 }, undefined, undefined)
    assert.deepEqual(
      [p.p0, p.p1, p.p2, p.p3],
      [
        { x: 100, y: 50 },
        { x: 200, y: 50 },
        { x: 200, y: 50 },
        { x: 300, y: 50 },
      ],
    )
    assert.equal(p.d, 'M100,50 C200,50 200,50 300,50')
    assert.deepEqual(p.mid, { x: 200, y: 50 })
  })
  test('to the left: leaves the left side, enters the right', () => {
    const p = edgePath({ x: 300, y: 0, w: 100, h: 100 }, a, undefined, undefined)
    assert.deepEqual(
      [p.p0, p.p3],
      [
        { x: 300, y: 50 },
        { x: 100, y: 50 },
      ],
    )
  })
  test('one above the other: bottom to top, and top to bottom going up', () => {
    const b = { x: 0, y: 400, w: 100, h: 100 }
    const down = edgePath(a, b, undefined, undefined)
    assert.deepEqual(
      [down.p0, down.p1, down.p2, down.p3],
      [
        { x: 50, y: 100 },
        { x: 50, y: 250 },
        { x: 50, y: 250 },
        { x: 50, y: 400 },
      ],
    )
    const up = edgePath(b, a, undefined, undefined)
    assert.deepEqual(
      [up.p0, up.p3],
      [
        { x: 50, y: 400 },
        { x: 50, y: 100 },
      ],
    )
  })
  test('the facing side weighs the offset by the node shape', () => {
    // 300 right and 200 down of a wide node's centre: the bottom faces it, though the offset is mostly sideways
    const wide = { x: 0, y: 0, w: 400, h: 100 }
    const b = { x: 450, y: 200, w: 100, h: 100 }
    const p = edgePath(wide, b, undefined, undefined)
    assert.deepEqual(
      [p.p0, p.p3],
      [
        { x: 200, y: 100 },
        { x: 450, y: 250 },
      ],
    )
  })
  test('explicit sides are kept', () => {
    const p = edgePath(a, { x: 300, y: 0, w: 100, h: 100 }, 'top', 'top')
    assert.deepEqual(
      [p.p0, p.p1, p.p2, p.p3],
      [
        { x: 50, y: 0 },
        { x: 50, y: -150 },
        { x: 350, y: -150 },
        { x: 350, y: 0 },
      ],
    )
  })
  test('the control points reach at least 40 and at most 300', () => {
    const near = edgePath(a, { x: 110, y: 0, w: 100, h: 100 }, undefined, undefined)
    assert.deepEqual(
      [near.p1, near.p2],
      [
        { x: 140, y: 50 },
        { x: 70, y: 50 },
      ],
    )
    const far = edgePath(a, { x: 1000, y: 0, w: 100, h: 100 }, undefined, undefined)
    assert.deepEqual(
      [far.p1, far.p2],
      [
        { x: 400, y: 50 },
        { x: 700, y: 50 },
      ],
    )
  })
})

describe('cssColor', () => {
  test('presets 1-6', () => {
    assert.deepEqual(['1', '2', '3', '4', '5', '6'].map(cssColor), ['#e93147', '#ec7500', '#e0ac00', '#08b94e', '#00bfbc', '#7852ee'])
    assert.equal(cssColor('4'), PRESET_COLORS[4])
  })
  test('3- and 6-digit hex, either case', () => {
    assert.equal(cssColor('#abc'), '#abc')
    assert.equal(cssColor('#A1B2C3'), '#A1B2C3')
  })
  test('anything else is undefined', () => {
    for (const c of [undefined, '', '0', '7', 'red', '#abcd', '#ggg', 'abc', '#abcdef0']) assert.equal(cssColor(c), undefined, String(c))
  })
})
