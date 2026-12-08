import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { markdown } from '../lib/markdown.js'

describe('markdown: escaping', () => {
  test('HTML in the source stays text', () => {
    assert.equal(markdown('<script>alert(1)</script>'), '<p>&lt;script&gt;alert(1)&lt;/script&gt;</p>')
    assert.equal(markdown('<img src=x onerror=alert(1)>'), '<p>&lt;img src=x onerror=alert(1)&gt;</p>')
  })
  test('quotes and ampersands are escaped', () => {
    assert.equal(markdown('a "b" & c'), '<p>a &quot;b&quot; &amp; c</p>')
  })
})

describe('markdown: links', () => {
  test('an address keeps the underscores and asterisks emphasis would take', () => {
    assert.equal(
      markdown('[x](https://a.b/_draft_/y*z*) and _this_'),
      '<p><a href="https://a.b/_draft_/y*z*" target="_blank" rel="noopener">x</a> and <em>this</em></p>',
    )
  })
  test('http, mailto, anchors and relative paths are linked, opening beside the canvas', () => {
    for (const href of [
      'https://example.com/a?b=1',
      'http://x.org',
      'mailto:a@b.c',
      '#top',
      '/abs',
      './rel.md',
      '../up.html',
      'docs/a.md',
      'a.html',
    ])
      assert.equal(markdown(`[go](${href})`), `<p><a href="${href}" target="_blank" rel="noopener">go</a></p>`, href)
  })
  test('script and data URLs are not linked', () => {
    for (const src of ['[x](javascript:alert(1))', '[x](JavaScript:void)', '[x](data:text/html,hi)', '[x](vbscript:msgbox)'])
      assert.equal(markdown(src).includes('<a '), false, src)
    assert.equal(markdown('[x](javascript:void)'), '<p>[x](javascript:void)</p>')
  })
  test('a quote in an href stays escaped', () => {
    assert.equal(
      markdown('[x](https://a.b/"onclick=1)'),
      '<p><a href="https://a.b/&quot;onclick=1" target="_blank" rel="noopener">x</a></p>',
    )
  })
})

describe('markdown: blocks', () => {
  test('headings h1 to h6, with closing hashes dropped', () => {
    assert.equal(markdown('# One'), '<h1>One</h1>')
    assert.equal(markdown('###### Six'), '<h6>Six</h6>')
    assert.equal(markdown('## Two ##'), '<h2>Two</h2>')
    assert.equal(markdown('####### Seven'), '<p>####### Seven</p>')
    assert.equal(markdown('#nospace'), '<p>#nospace</p>')
  })
  test('paragraphs, and line breaks within one', () => {
    assert.equal(markdown('a\nb\n\nc'), '<p>a<br>b</p><p>c</p>')
    assert.equal(markdown('a\r\nb'), '<p>a<br>b</p>')
  })
  test('unordered and ordered lists', () => {
    assert.equal(markdown('- a\n* b\n+ c'), '<ul><li>a</li><li>b</li><li>c</li></ul>')
    assert.equal(markdown('1. a\n2) b'), '<ol><li>a</li><li>b</li></ol>')
    assert.equal(markdown('text\n- item'), '<p>text</p><ul><li>item</li></ul>')
  })
  test('task items, checked and not', () => {
    assert.equal(
      markdown('- [x] done\n- [X] also\n- [ ] todo'),
      '<ul><li class="task"><input type="checkbox" disabled checked> done</li>' +
        '<li class="task"><input type="checkbox" disabled checked> also</li>' +
        '<li class="task"><input type="checkbox" disabled> todo</li></ul>',
    )
  })
  test('fenced code keeps its content escaped and literal', () => {
    assert.equal(markdown('```js\n<b>*x*</b>\n  _y_\n```'), '<pre><code>&lt;b&gt;*x*&lt;/b&gt;\n  _y_</code></pre>')
    assert.equal(markdown('~~~\n# not a heading\n~~~\nafter'), '<pre><code># not a heading</code></pre><p>after</p>')
  })
  test('quotes', () => {
    assert.equal(markdown('> a\n>b\nc'), '<blockquote>a<br>b</blockquote><p>c</p>')
  })
  test('rules', () => {
    for (const r of ['---', '***', '___', '- - -']) assert.equal(markdown(r), '<hr>', r)
  })
})

describe('markdown: inline', () => {
  test('strong, emphasis and strikethrough', () => {
    assert.equal(markdown('**b** __b__ *i* _i_ ~~d~~'), '<p><strong>b</strong> <strong>b</strong> <em>i</em> <em>i</em> <del>d</del></p>')
  })
  test('a star inside a word is still emphasis', () => {
    assert.equal(markdown('foo*bar*baz'), '<p>foo<em>bar</em>baz</p>')
  })
  test('underscores inside a word are not emphasis', () => {
    assert.equal(markdown('a snake_case_words b'), '<p>a snake_case_words b</p>')
    assert.equal(markdown('pół_x_ść'), '<p>pół_x_ść</p>')
    // only one side inside a word is enough
    for (const s of ['foo_bar_ baz', '_foo_bar', 'foo__bar__ baz', '__foo__bar']) assert.equal(markdown(s), `<p>${s}</p>`, s)
    assert.equal(markdown('__dunder__init__'), '<p><strong>dunder__init</strong></p>')
    assert.equal(markdown('_a snake_case b_'), '<p><em>a snake_case b</em></p>')
    assert.equal(markdown('(_x_), __y__.'), '<p>(<em>x</em>), <strong>y</strong>.</p>')
  })
  test('inline code is escaped and shielded from emphasis', () => {
    assert.equal(
      markdown('`*not em*` and `<b>` and `snake_case_x`'),
      '<p><code>*not em*</code> and <code>&lt;b&gt;</code> and <code>snake_case_x</code></p>',
    )
  })
  test('inline markup in headings, items and quotes', () => {
    assert.equal(markdown('# **Big** `x`'), '<h1><strong>Big</strong> <code>x</code></h1>')
    assert.equal(markdown('- *i*'), '<ul><li><em>i</em></li></ul>')
    assert.equal(markdown('> [l](#a)'), '<blockquote><a href="#a" target="_blank" rel="noopener">l</a></blockquote>')
  })
})
