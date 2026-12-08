import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

const run = promisify(execFile)

/** @param {string} cwd @param {...string} args */
export async function git(cwd, ...args) {
  const { stdout } = await run('git', args, { cwd, maxBuffer: 64 << 20 })
  return stdout.trim()
}

/** @param {string} dir @returns {Promise<string>} the root of the git work tree holding dir */
export const repoRoot = (dir) => git(dir, 'rev-parse', '--show-toplevel')

/**
 * @param {string} url a git remote URL
 * @returns {{ owner: string, name: string } | null} its GitHub repository, if it is on github.com
 */
export function parseGitHubRemote(url) {
  const m = /^(?:https:\/\/(?:[^@/]+@)?github\.com(?::\d+)?\/|(?:ssh:\/\/)?git@github\.com(?::\d+)?[:/])([^/]+)\/(.+?)(?:\.git)?\/?$/.exec(
    url.trim(),
  )
  return m ? { owner: m[1], name: m[2] } : null
}

/**
 * The GitHub repository whose issues hold the comments: `owner/name` as given, else the `origin` remote's.
 * @param {string} root @param {string} [given]
 */
export async function githubRepo(root, given) {
  if (given) {
    const m = /^([\w.-]+)\/([\w.-]+)$/.exec(given)
    if (!m) throw new Error(`--repo ${given} is not owner/name`)
    return { owner: m[1], name: m[2] }
  }
  const url = await git(root, 'remote', 'get-url', 'origin').catch(() => '')
  return url ? parseGitHubRemote(url) : null
}

/**
 * The commit a comment was made on and whether the file differed from it.
 * @param {string} root @param {string} [file] repo-relative
 */
export async function revision(root, file) {
  const commit = await git(root, 'rev-parse', 'HEAD').catch(() => null)
  const dirty = !!(commit && file && (await git(root, 'status', '--porcelain', '--', file).catch(() => '')))
  return { commit, dirty }
}
