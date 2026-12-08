#!/usr/bin/env node
import { spawn } from 'node:child_process'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { validate } from '../lib/canvas.js'
import { GitHub, findToken } from '../src/github.js'
import { githubRepo, repoRoot } from '../src/repo.js'
import { findCanvases, serve } from '../src/server.js'
import { Threads } from '../src/threads.js'

const HELP = `pinup: design canvases in git, comments in GitHub issues

  pinup [serve] [path]   open the canvases under path (a directory or a .canvas file) in the browser
      --port <n>           the port to try first (default 4280)
      --no-open            don't open a browser
  pinup check [path]     validate the canvases under path; exits 1 on a problem
  pinup threads [path]   list the comment threads
      --state <s>          open (default), closed or all
      --json               as JSON

  --repo <owner/name>    the GitHub repository holding the comments (default: the origin remote's)
  --label <name>         the label marking comment issues (default: design-comment)

Comments use GH_TOKEN, GITHUB_TOKEN or the GitHub CLI's login (gh auth login).`

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    port: { type: 'string' },
    'no-open': { type: 'boolean' },
    repo: { type: 'string' },
    label: { type: 'string' },
    state: { type: 'string', default: 'open' },
    json: { type: 'boolean' },
    help: { type: 'boolean', short: 'h' },
    version: { type: 'boolean', short: 'v' },
  },
})

const [command, path = '.'] = ['serve', 'check', 'threads'].includes(positionals[0]) ? positionals : ['serve', ...positionals]

if (values.help) {
  console.log(HELP)
} else if (values.version) {
  console.log(JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version)
} else if (command === 'check') {
  const target = resolve(path)
  const files = target.endsWith('.canvas') ? [target] : findCanvases(target)
  if (!files.length) {
    console.error(`pinup: no .canvas file under ${path}`)
    process.exit(1)
  }
  let bad = 0
  for (const file of files) {
    let problems
    try {
      problems = validate(
        JSON.parse(readFileSync(file, 'utf8')),
        (f) => existsSync(join(dirname(file), f)) && statSync(join(dirname(file), f)).isFile(),
      )
    } catch (e) {
      problems = [`not JSON: ${/** @type {Error} */ (e).message}`]
    }
    const name = relative(process.cwd(), file).startsWith('..') ? file : relative(process.cwd(), file)
    if (problems.length) bad++
    console.log(problems.length ? `${name}:\n${problems.map((p) => `  ${p}`).join('\n')}` : `${name}: ok`)
  }
  process.exit(bad ? 1 : 0)
} else if (command === 'threads') {
  const root = await repoRoot(resolve(path))
  const repo = await githubRepo(root, values.repo)
  const token = await findToken()
  if (!repo || !token) {
    console.error(`pinup: ${!repo ? 'no GitHub remote named origin; pass --repo owner/name' : 'no GitHub token: run `gh auth login`'}`)
    process.exit(1)
  }
  const all = await new Threads(new GitHub({ token: token.token }), repo, values.label ?? 'design-comment').list()
  const shown = values.state === 'all' ? all : all.filter((t) => t.state === values.state)
  if (values.json) console.log(JSON.stringify(shown, null, 2))
  else
    for (const t of shown) {
      const a = t.anchor
      const where = !a
        ? 'not pinned'
        : a.file
          ? `${a.file} @ ${a.x},${a.y}`
          : a.node
            ? `${a.canvas} node ${a.node} @ ${a.x},${a.y}`
            : `${a.canvas} @ ${a.x},${a.y}`
      console.log(
        `#${t.number} ${t.state === 'open' ? 'open    ' : 'resolved'} ${where}  ${t.title} (${t.replies} ${t.replies === 1 ? 'reply' : 'replies'}) ${t.url}`,
      )
    }
} else {
  const app = await serve({
    path,
    port: values.port === undefined ? undefined : Number(values.port),
    repo: values.repo,
    label: values.label,
  })
  const list = app.canvases()
  console.log(`pinup: ${app.origin}  (${list.length} ${list.length === 1 ? 'canvas' : 'canvases'} in ${app.root})`)
  console.log(
    app.commentsOff
      ? `pinup: comments are off: ${app.commentsOff}`
      : `pinup: comments are issues labelled "${app.label}" in ${app.repo?.owner}/${app.repo?.name}`,
  )
  app.prerender()
  const first = list[0]
  if (!values['no-open']) {
    const url = first ? `${app.origin}/#canvas=${encodeURIComponent(first)}` : app.origin
    const opener = process.platform === 'darwin' ? 'open' : process.platform === 'win32' ? 'explorer' : 'xdg-open'
    spawn(opener, [url], { stdio: 'ignore', detached: true })
      .on('error', () => {})
      .unref()
  }
  const stop = async () => {
    await app.close()
    process.exit(0)
  }
  process.on('SIGINT', stop)
  process.on('SIGTERM', stop)
}
