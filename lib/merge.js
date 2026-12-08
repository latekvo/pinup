// Three-way merge of canvases by node and edge id, so edits made in the viewer survive the file changing on disk
// (a git pull, another editor) between two saves.

/** @typedef {import('./canvas.js').Canvas} Canvas */

const same = (/** @type {unknown} */ a, /** @type {unknown} */ b) => JSON.stringify(a) === JSON.stringify(b)

/**
 * @template {{ id: string }} T
 * @param {T[]} base @param {T[]} mine @param {T[]} theirs
 * @returns {T[]} theirs, with every item mine changed, added or removed since base changed, added or removed the same
 *   way; an item both changed takes mine, and one side removed while the other changed stays, changed
 */
function mergeList(base, mine, theirs) {
  const b = new Map(base.map((it) => [it.id, it]))
  const m = new Map(mine.map((it) => [it.id, it]))
  /** @type {T[]} */
  const out = []
  for (const t of theirs) {
    const was = b.get(t.id)
    const now = m.get(t.id)
    if (!was) out.push(now && !same(now, t) ? now : t)
    else if (!now) {
      if (!same(was, t)) out.push(t) // they changed what I removed: keep theirs
    } else out.push(same(now, was) ? t : now)
  }
  const have = new Set(out.map((it) => it.id))
  // added by me, or changed by me where they removed it: after the item that precedes it in mine, so it keeps its
  // z-order among its neighbours
  mine.forEach((it, i) => {
    const was = b.get(it.id)
    if (have.has(it.id) || (was && same(it, was))) return
    const before = mine
      .slice(0, i)
      .reverse()
      .find((p) => have.has(p.id))
    out.splice(before ? out.findIndex((p) => p.id === before.id) + 1 : 0, 0, it)
    have.add(it.id)
  })
  return out
}

/** @param {Canvas} base @param {Canvas} mine @param {Canvas} theirs @returns {Canvas} */
export function merge(base, mine, theirs) {
  /** @type {Canvas} */
  const out = { ...theirs }
  for (const key of new Set([...Object.keys(base), ...Object.keys(mine)])) {
    if (key === 'nodes' || key === 'edges') continue
    if (same(base[key], mine[key])) continue
    if (key in mine) out[key] = mine[key]
    else delete out[key]
  }
  for (const key of /** @type {const} */ (['nodes', 'edges'])) {
    /** @type {{ id: string }[][]} */
    const [b, m, t] = [base[key] ?? [], mine[key] ?? [], theirs[key] ?? []]
    const list = mergeList(b, m, t)
    if (list.length || key in theirs || key in mine) out[key] = /** @type {any} */ (list)
  }
  return out
}
