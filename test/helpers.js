import { execFileSync } from 'node:child_process'
import { cpSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

export const EXAMPLES = join(dirname(fileURLToPath(import.meta.url)), '..', 'examples')

/** @param {string} cwd @param {...string} args */
export const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim()

/**
 * A git repository in a temporary directory with one commit.
 * @param {{ origin?: string, examples?: string, files?: Record<string, string> }} [options]
 *   examples: a directory in the repository to copy examples/ into; files: more files, by repo-relative path
 */
export function tempRepo({ origin, examples, files = {} } = {}) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'pinup-test-')))
  git(dir, 'init', '-q', '-b', 'main')
  git(dir, 'config', 'user.email', 'test@example.com')
  git(dir, 'config', 'user.name', 'test')
  git(dir, 'config', 'commit.gpgsign', 'false')
  if (origin) git(dir, 'remote', 'add', 'origin', origin)
  if (examples !== undefined) cpSync(EXAMPLES, join(dir, examples), { recursive: true })
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true })
    writeFileSync(join(dir, path), text)
  }
  git(dir, 'add', '-A')
  git(dir, 'commit', '-q', '-m', 'init')
  return { dir, remove: () => rmSync(dir, { recursive: true, force: true }) }
}
