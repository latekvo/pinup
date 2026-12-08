// The markdown of text nodes and .md file nodes, as HTML. Everything is escaped first, so the output carries no markup
// the source didn't spell as markdown: headings, paragraphs, lists, quotes, fenced code, rules, emphasis, code, links.

const esc = (/** @type {string} */ s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

/** @param {string} s escaped text */
function inline(s) {
  /** @type {string[]} */
  const codes = []
  /** @type {string[]} */
  const tags = []
  // `_` and `__` don't open or close inside a word, as in CommonMark: snake_case_words stay as written.
  // Code and link tags are set aside first, so no emphasis rule reaches into them. The address allowlist
  // admits no scheme but http, https and mailto.
  return s
    .replace(/`([^`]+)`/g, (_, c) => `\u0000${codes.push(c) - 1}\u0000`)
    .replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (m, text, href) =>
      /^(https?:|mailto:|#|\.{0,2}\/|[\w-]+(\.[\w-]+)*(\/|$))/i.test(href)
        ? `\u0001${tags.push(`<a href="${href}" target="_blank" rel="noopener">`) - 1}\u0001${text}</a>`
        : m,
    )
    .replace(
      /\*\*(?=\S)([\s\S]*?\S)\*\*|(?<![\p{L}\p{N}_])__(?=\S)([\s\S]*?\S)__(?![\p{L}\p{N}_])/gu,
      (_, a, b) => `<strong>${a ?? b}</strong>`,
    )
    .replace(/\*(?=\S)([\s\S]*?\S)\*|(?<![\p{L}\p{N}_])_(?=\S)([\s\S]*?\S)_(?![\p{L}\p{N}_])/gu, (_, a, b) => `<em>${a ?? b}</em>`)
    .replace(/~~(?=\S)([\s\S]*?\S)~~/g, '<del>$1</del>')
    .replace(/\u0000(\d+)\u0000/g, (_, i) => `<code>${codes[Number(i)]}</code>`)
    .replace(/\u0001(\d+)\u0001/g, (_, i) => tags[Number(i)])
}

/** @param {string} source @returns {string} */
export function markdown(source) {
  const lines = esc(source.replace(/\r\n?/g, '\n')).split('\n')
  /** @type {string[]} */
  const out = []
  let i = 0
  while (i < lines.length) {
    const line = lines[i]
    let m
    if (!line.trim()) i++
    else if ((m = /^(```|~~~)/.exec(line))) {
      const fence = m[1]
      const body = []
      for (i++; i < lines.length && !lines[i].startsWith(fence); i++) body.push(lines[i])
      i++
      out.push(`<pre><code>${body.join('\n')}</code></pre>`)
    } else if ((m = /^(#{1,6})\s+(.*?)\s*#*$/.exec(line))) {
      out.push(`<h${m[1].length}>${inline(m[2])}</h${m[1].length}>`)
      i++
    } else if (/^ {0,3}([-*_])( *\1){2,}\s*$/.test(line)) {
      out.push('<hr>')
      i++
    } else if (/^&gt; ?/.test(line)) {
      const body = []
      for (; i < lines.length && /^&gt; ?/.test(lines[i]); i++) body.push(lines[i].replace(/^&gt; ?/, ''))
      out.push(`<blockquote>${inline(body.join('<br>'))}</blockquote>`)
    } else if ((m = /^\s*([-*+]|\d+[.)])\s+/.exec(line))) {
      const ordered = /\d/.test(m[1])
      const items = []
      for (; i < lines.length && /^\s*([-*+]|\d+[.)])\s+/.test(lines[i]); i++) {
        const text = lines[i].replace(/^\s*([-*+]|\d+[.)])\s+/, '')
        const task = /^\[([ xX])\]\s+/.exec(text)
        items.push(
          task
            ? `<li class="task"><input type="checkbox" disabled${task[1] === ' ' ? '' : ' checked'}> ${inline(text.slice(task[0].length))}</li>`
            : `<li>${inline(text)}</li>`,
        )
      }
      out.push(ordered ? `<ol>${items.join('')}</ol>` : `<ul>${items.join('')}</ul>`)
    } else {
      const body = []
      for (; i < lines.length && lines[i].trim() && !/^(#{1,6}\s|```|~~~|&gt;|\s*([-*+]|\d+[.)])\s)/.test(lines[i]); i++)
        body.push(lines[i])
      out.push(`<p>${inline(body.join('<br>'))}</p>`)
    }
  }
  return out.join('')
}
