import assert from 'node:assert/strict'
import { after, before, beforeEach, describe, test } from 'node:test'
import { GitHub, GitHubError } from '../src/github.js'
import { Threads, commentText, footer, parseAnchor } from '../src/threads.js'
import { fakeGitHub } from './fake-github.js'

const repo = { owner: 'acme', name: 'demo' }
const LABEL = 'design-comment'
/** @type {import('../src/threads.js').Anchor} */
const onPage = {
  v: 1,
  canvas: 'boards/demo.canvas',
  file: 'boards/home page.html',
  node: 'home',
  x: 12,
  y: 540,
  commit: 'abcdef0123456789',
}

describe('footer and parseAnchor', () => {
  test('a footer reads back as the anchor it was made from', () => {
    for (const anchor of [
      onPage,
      { v: /** @type {const} */ (1), canvas: 'demo.canvas', node: 'intro', x: 3, y: 4, commit: null },
      { v: /** @type {const} */ (1), canvas: 'demo.canvas', x: -120, y: 80 },
    ])
      assert.deepEqual(parseAnchor(`Some text\n\n${footer(repo, anchor, false)}`), anchor)
  })

  test('the readable line links the file and canvas at the commit and says the file was dirty', () => {
    assert.equal(
      footer(repo, onPage, true),
      '<sub>Pinned on [`boards/home page.html`](https://github.com/acme/demo/blob/abcdef0123456789/boards/home%20page.html) at 12, 540, ' +
        'on the canvas [`boards/demo.canvas`](https://github.com/acme/demo/blob/abcdef0123456789/boards/demo.canvas), ' +
        'commit abcdef0 with uncommitted changes</sub>\n' +
        `<!-- pinup ${JSON.stringify(onPage)} -->`,
    )
  })

  test('a node or canvas anchor without a commit names no commit and links nothing', () => {
    assert.equal(
      footer(repo, { v: 1, canvas: 'demo.canvas', node: 'intro', x: 3.4, y: 4.6 }, true).split('\n')[0],
      '<sub>Pinned to the node `intro` at 3, 5, on the canvas `demo.canvas`</sub>',
    )
    assert.equal(
      footer(repo, { v: 1, canvas: 'demo.canvas', x: -1, y: 2, commit: null }, false).split('\n')[0],
      '<sub>Pinned on the canvas `demo.canvas` at -1, 2</sub>',
    )
  })

  test('a body without a usable anchor has none', () => {
    assert.equal(parseAnchor(null), null)
    assert.equal(parseAnchor(''), null)
    assert.equal(parseAnchor('Just a comment'), null)
    assert.equal(parseAnchor('<!-- pinup {not json} -->'), null)
    assert.equal(parseAnchor('<!-- pinup {"v":1,"x":1,"y":2} -->'), null, 'no canvas')
    assert.equal(parseAnchor('<!-- pinup {"v":1,"canvas":"a.canvas","x":"1","y":2} -->'), null, 'x not a number')
    assert.equal(parseAnchor('<!-- pinup {"v":1,"canvas":"a.canvas","x":1} -->'), null, 'no y')
  })

  test('commentText strips exactly the footer', () => {
    const text = 'First line\n\n- a list\n- <sub>small</sub> print\n\n```\ncode\n```'
    assert.equal(commentText(`${text}\n\n${footer(repo, onPage, false)}`), text)
    assert.equal(commentText(`${text}\n\n${footer(repo, onPage, false)}\n`), text, 'a trailing newline GitHub may add')
    assert.equal(commentText('No anchor here\n\n<sub>Pinned on nothing</sub>'), 'No anchor here\n\n<sub>Pinned on nothing</sub>')
    assert.equal(commentText(null), '')
  })
})

describe('Threads against GitHub', () => {
  /** @type {Awaited<ReturnType<typeof fakeGitHub>>} */
  let fake
  /** @type {Threads} */
  let threads
  before(async () => {
    fake = await fakeGitHub()
  })
  after(() => fake.close())
  beforeEach(() => {
    fake.issues.length = 0
    fake.comments.length = 0
    fake.labels.clear()
    fake.requests.length = 0
    fake.settings.dropLabels = false
    fake.settings.permissions = { pull: true, triage: true, push: true }
    fake.setHook(null)
    threads = new Threads(new GitHub({ token: 'fake', api: fake.url }), repo, LABEL)
  })

  /** @param {string} text @param {Partial<import('../src/threads.js').Anchor>} [at] */
  const create = (text, at = {}) => threads.create({ title: text.split('\n')[0], text, anchor: { ...onPage, ...at }, dirty: false })
  const calls = (/** @type {string} */ method, /** @type {RegExp} */ path) =>
    fake.requests.filter((r) => r.method === method && path.test(r.path))

  test('create opens a labelled issue whose body ends with the footer, and lists it', async () => {
    const t = await create('Too tall?\nThe hero, I mean.  ')
    assert.equal(fake.issues.length, 1)
    const issue = fake.issues[0]
    assert.deepEqual(issue.labels, [LABEL])
    assert.equal(issue.title, 'Too tall?')
    assert.equal(issue.body, `Too tall?\nThe hero, I mean.\n\n${footer(repo, onPage, false)}`)
    assert.equal(t.number, issue.number)
    assert.deepEqual(t.anchor, onPage)
    assert.equal(t.text, 'Too tall?\nThe hero, I mean.')
    assert.equal(t.html, '<p dir="auto">Too tall?<br>\nThe hero, I mean.</p>', 'the rendered footer is cut')
    assert.equal(t.state, 'open')
    assert.equal(t.author?.login, 'octo')

    const [listed, ...rest] = await threads.list()
    assert.equal(rest.length, 0)
    assert.deepEqual(listed, t)
  })

  test('the label is made once, on the first thread', async () => {
    await create('one')
    await create('two')
    assert.equal(calls('POST', /\/labels$/).length, 1)
    assert.deepEqual(fake.labels.get(LABEL), { name: LABEL, color: 'c5def5', description: 'A comment pinned on a design canvas' })
    assert.equal(fake.issues.length, 2)
  })

  test('a label made meanwhile by someone else (422) is not an error', async () => {
    fake.setHook((r) =>
      r.method === 'POST' && r.path.endsWith('/labels') ? { status: 422, body: { message: 'Validation Failed' } } : undefined,
    )
    await create('raced')
    assert.equal(calls('POST', /\/labels$/).length, 1)
    assert.equal(fake.issues.length, 1)
  })

  test('a label that cannot be made fails the thread before an issue is opened', async () => {
    fake.setHook((r) => (r.method === 'POST' && r.path.endsWith('/labels') ? { status: 403, body: { message: 'Forbidden' } } : undefined))
    await assert.rejects(create('nope'), { name: 'Error', status: 403 })
    assert.equal(fake.issues.length, 0)
  })

  test('an issue GitHub opened without the label gets it added after, which takes triage', async () => {
    fake.settings.dropLabels = true
    fake.settings.permissions = { pull: true, triage: true, push: false }
    const t = await create('labelled after')
    assert.deepEqual(fake.issues[0].labels, [LABEL])
    assert.deepEqual(
      calls('POST', /^\/repos\/acme\/demo\/issues\/1\/labels$/).map((r) => [r.status, r.body]),
      [[200, { labels: [LABEL] }]],
    )
    assert.equal(t.number, 1)
    assert.deepEqual(t.anchor, onPage)
    assert.deepEqual(
      (await threads.list()).map((x) => x.number),
      [1],
    )
  })

  test('an issue GitHub opened without the label, for a user without triage, is an error naming it', async () => {
    fake.settings.dropLabels = true
    fake.settings.permissions = { pull: true, triage: false, push: false }
    const err = await create('unlabelled').then(
      () => null,
      (e) => e,
    )
    assert.ok(err instanceof GitHubError)
    assert.equal(err.status, 403)
    assert.equal(
      err.message,
      'GitHub made issue #1 but not its label "design-comment", which takes triage access to the repository; without the label the thread is not listed',
    )
    assert.deepEqual(fake.issues[0].labels, [])
  })

  test('labelling after failing for another reason reports that reason, not access', async () => {
    fake.settings.dropLabels = true
    fake.setHook((r) =>
      r.method === 'POST' && /\/issues\/\d+\/labels$/.test(r.path) ? { status: 502, body: { message: 'Bad Gateway' } } : undefined,
    )
    const err = await create('unlabelled').then(
      () => null,
      (e) => e,
    )
    assert.ok(err instanceof GitHubError)
    assert.equal(err.status, 502)
    assert.match(err.message, /Bad Gateway/)
  })

  test('list skips pull requests and issues without the label, and keeps resolved threads', async () => {
    const kept = await create('kept')
    fake.addIssue({ title: 'unlabelled', body: 'x' })
    fake.addIssue({ title: 'a pull request', body: 'x', labels: [LABEL], pull_request: { url: 'x' } })
    const closed = await create('closed')
    await threads.setState(closed.number, 'closed')
    const list = await threads.list()
    assert.deepEqual(
      list.map((t) => [t.number, t.state]),
      [
        [closed.number, 'closed'],
        [kept.number, 'open'],
      ],
    )
  })

  test('list follows the Link header past 100 issues', async () => {
    for (let i = 0; i < 230; i++) fake.addIssue({ title: `t${i}`, body: `c${i}`, labels: [LABEL] })
    const list = await threads.list()
    assert.equal(list.length, 230)
    assert.equal(new Set(list.map((t) => t.number)).size, 230)
    const pages = calls('GET', /\/issues$/)
    assert.deepEqual(
      pages.map((r) => [r.query.get('page'), r.query.get('per_page'), r.query.get('state'), r.query.get('labels')]),
      [
        [null, '100', 'all', LABEL],
        ['2', '100', 'all', LABEL],
        ['3', '100', 'all', LABEL],
      ],
    )
  })

  test('listing again revalidates every page with its ETag and costs 304s until something changes', async () => {
    for (let i = 0; i < 120; i++) fake.addIssue({ title: `t${i}`, body: `c${i}`, labels: [LABEL] })
    const first = await threads.list()
    const firstCalls = calls('GET', /\/issues$/)
    assert.deepEqual(
      firstCalls.map((r) => [r.status, !!r.ifNoneMatch]),
      [
        [200, false],
        [200, false],
      ],
    )

    fake.requests.length = 0
    const second = await threads.list()
    assert.deepEqual(second, first)
    assert.deepEqual(
      calls('GET', /\/issues$/).map((r) => [r.query.get('page'), r.status, !!r.ifNoneMatch]),
      [
        [null, 304, true],
        ['2', 304, true],
      ],
    )

    fake.requests.length = 0
    await threads.setState(120, 'closed')
    const third = await threads.list()
    assert.equal(third.find((t) => t.number === 120)?.state, 'closed')
    assert.deepEqual(
      calls('GET', /\/issues$/).map((r) => r.status),
      [200, 304],
      'only the page that changed comes back whole',
    )
  })

  test('replies: post, list, edit and delete', async () => {
    const t = await create('opening')
    const r1 = await threads.reply(t.number, 'first `reply`')
    const r2 = await threads.reply(t.number, 'second')
    assert.equal(r1.text, 'first `reply`')
    assert.equal(r1.html, '<p dir="auto">first <code>reply</code></p>')
    assert.equal(r1.author?.login, 'octo')
    assert.deepEqual(
      (await threads.replies(t.number)).map((r) => [r.id, r.text]),
      [
        [r1.id, 'first `reply`'],
        [r2.id, 'second'],
      ],
    )
    assert.equal((await threads.get(t.number)).replies, 2)

    const edited = await threads.editReply(r1.id, 'first, edited')
    assert.equal(edited.id, r1.id)
    assert.equal(edited.text, 'first, edited')
    assert.equal(fake.comments.find((c) => c.id === r1.id)?.body, 'first, edited')

    await threads.deleteReply(r2.id)
    assert.deepEqual(
      fake.comments.map((c) => c.id),
      [r1.id],
    )
    assert.deepEqual(
      (await threads.replies(t.number)).map((r) => r.text),
      ['first, edited'],
    )
  })

  test('editing the opening comment keeps where it is pinned', async () => {
    const t = await create('before')
    const edited = await threads.edit(t.number, 'after\n\n')
    assert.equal(fake.issues[0].body, `after\n\n${footer(repo, onPage, false)}`)
    assert.equal(edited.text, 'after')
    assert.deepEqual(edited.anchor, onPage)
  })

  test('editing an issue with no anchor replaces its whole body', async () => {
    const issue = fake.addIssue({ title: 'plain', body: 'old', labels: [LABEL] })
    const edited = await threads.edit(issue.number, 'new')
    assert.equal(issue.body, 'new')
    assert.equal(edited.anchor, null)
  })

  test('resolving closes the issue as completed and reopening opens it', async () => {
    const t = await create('resolve me')
    const closed = await threads.setState(t.number, 'closed')
    assert.equal(closed.state, 'closed')
    assert.equal(closed.closedBy?.login, 'octo')
    assert.ok(closed.closedAt)
    const patch = calls('PATCH', /\/issues\/\d+$/).at(-1)
    assert.deepEqual(patch?.body, { state: 'closed', state_reason: 'completed' })

    const reopened = await threads.setState(t.number, 'open')
    assert.equal(reopened.state, 'open')
    assert.equal(reopened.closedAt, null)
    assert.deepEqual(calls('PATCH', /\/issues\/\d+$/).at(-1)?.body, { state: 'open' })
  })

  test('the rendered footer is cut from body_html as GitHub shapes it', async () => {
    const anchor = { ...onPage, file: 'home.html', canvas: 'demo.canvas' }
    const issue = fake.addIssue({
      title: 'x',
      labels: [LABEL],
      body: `Looks **off**\n\n${footer(repo, anchor, false)}`,
      body_html:
        '<p dir="auto">Looks <strong>off</strong></p>\n' +
        '<p dir="auto"><sub>Pinned on <a href="https://github.com/acme/demo/blob/abcdef0123456789/home.html"><code>home.html</code></a> at 12, 540, ' +
        'on the canvas <a href="https://github.com/acme/demo/blob/abcdef0123456789/demo.canvas"><code>demo.canvas</code></a>, commit abcdef0</sub></p>\n',
    })
    const t = await threads.get(issue.number)
    assert.equal(t.html, '<p dir="auto">Looks <strong>off</strong></p>')
    assert.equal(t.text, 'Looks **off**')
    assert.deepEqual(t.anchor, anchor)
  })

  test('an issue with no anchor keeps its whole body and HTML', async () => {
    const issue = fake.addIssue({ title: 'x', labels: [LABEL], body: 'hello\n\n<sub>a footnote</sub>' })
    const t = await threads.get(issue.number)
    assert.equal(t.anchor, null)
    assert.equal(t.text, 'hello\n\n<sub>a footnote</sub>')
    assert.equal(t.html, '<p dir="auto">hello</p>\n<p dir="auto"><sub>a footnote</sub></p>')
  })

  test('me: the login, and whether it can pin (triage or push)', async () => {
    assert.deepEqual(await threads.me(), {
      login: 'octo',
      avatarUrl: 'https://avatars.example/octo',
      url: 'https://github.com/octo',
      canPin: true,
    })
    for (const [permissions, canPin] of /** @type {const} */ ([
      [{ pull: true, triage: false, push: false }, false],
      [{ pull: true, triage: true, push: false }, true],
      [{ pull: true, triage: false, push: true }, true],
    ])) {
      fake.settings.permissions = permissions
      assert.equal((await threads.me()).canPin, canPin, JSON.stringify(permissions))
    }
  })

  test('GitHub errors carry the status and say what was asked', async () => {
    const other = new Threads(new GitHub({ token: 'fake', api: fake.url }), { owner: 'acme', name: 'nope' }, LABEL)
    await assert.rejects(other.list(), {
      status: 404,
      message: 'GitHub answered 404 to GET /repos/acme/nope/issues: Not Found',
    })
    const unauthorised = new Threads(new GitHub({ token: 'wrong', api: fake.url }), repo, LABEL)
    await assert.rejects(unauthorised.me(), { status: 401 })
    fake.setHook(() => ({
      status: 403,
      body: { message: 'rate limited' },
      headers: { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': '1800000000' },
    }))
    await assert.rejects(threads.list(), { status: 403, message: /^GitHub's rate limit is used up until / })
    // an outage page, not JSON
    fake.setHook(() => ({ status: 502, text: '<!DOCTYPE html><html><body>Unicorn!</body></html>' }))
    await assert.rejects(threads.list(), { status: 502, message: 'GitHub answered 502 to GET /repos/acme/demo/issues: Bad Gateway' })
    fake.setHook(() => ({ status: 200, text: '<html>a captive portal</html>' }))
    await assert.rejects(threads.list(), {
      status: 502,
      message: 'GitHub answered GET /repos/acme/demo/issues with something other than JSON',
    })
  })
})
