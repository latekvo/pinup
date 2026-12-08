import assert from 'node:assert/strict'
import { test } from 'node:test'
import { serializeCanvas } from '../src/server.js'

const data = {
  nodes: [
    { id: 'a', type: 'text', text: 'A', x: 0, y: 0, width: 10, height: 10 },
    { id: 'b', type: 'text', text: 'B', x: 20, y: 0, width: 10, height: 10 },
  ],
  edges: [],
}

test("Obsidian's one line per node stays one line per node, and an empty list stays on its line", () => {
  const old = '{\n\t"nodes":[\n\t\t{"id":"a","type":"text","text":"A","x":0,"y":0,"width":10,"height":10}\n\t],\n\t"edges":[]\n}'
  assert.equal(
    serializeCanvas(data, old),
    '{\n\t"nodes":[\n\t\t{"id":"a","type":"text","text":"A","x":0,"y":0,"width":10,"height":10},\n\t\t{"id":"b","type":"text","text":"B","x":20,"y":0,"width":10,"height":10}\n\t],\n\t"edges":[]\n}',
  )
})

test('a save of a file in its own layout changes only the changed line', () => {
  const old =
    '{\n\t"nodes":[\n\t\t{"id":"a","type":"text","text":"A","x":0,"y":0,"width":10,"height":10},\n\t\t{"id":"b","type":"text","text":"B","x":20,"y":0,"width":10,"height":10}\n\t],\n\t"edges":[]\n}\n'
  const moved = structuredClone(data)
  moved.nodes[1].x = 40
  const changed = serializeCanvas(moved, old)
    .split('\n')
    .filter((line, i) => line !== old.split('\n')[i])
  assert.deepEqual(changed, ['\t\t{"id":"b","type":"text","text":"B","x":40,"y":0,"width":10,"height":10}'])
})

test('pretty-printed files keep their indentation; CRLF and the final newline are kept', () => {
  const old = '{\r\n  "nodes": [],\r\n  "edges": []\r\n}\r\n'
  const out = serializeCanvas(data, old)
  assert.equal(out, JSON.stringify(data, null, '  ').replace(/\n/g, '\r\n') + '\r\n')
  assert.equal(serializeCanvas({ nodes: [] }, '{\n\t"nodes": []\n}'), '{\n\t"nodes": []\n}')
})
