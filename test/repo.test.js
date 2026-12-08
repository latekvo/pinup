import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { parseGitHubRemote } from '../src/repo.js'

const demo = { owner: 'acme', name: 'demo' }

describe('parseGitHubRemote', () => {
  test('https', () => {
    assert.deepEqual(parseGitHubRemote('https://github.com/acme/demo'), demo)
  })
  test('https with credentials', () => {
    assert.deepEqual(parseGitHubRemote('https://user@github.com/acme/demo.git'), demo)
    assert.deepEqual(parseGitHubRemote('https://user:ghp_token@github.com/acme/demo.git'), demo)
  })
  test('ssh, scp-style and as a URL', () => {
    assert.deepEqual(parseGitHubRemote('git@github.com:acme/demo.git'), demo)
    assert.deepEqual(parseGitHubRemote('git@github.com:acme/demo'), demo)
    assert.deepEqual(parseGitHubRemote('ssh://git@github.com/acme/demo.git'), demo)
  })
  test('a port', () => {
    assert.deepEqual(parseGitHubRemote('ssh://git@github.com:22/acme/demo.git'), demo)
    assert.deepEqual(parseGitHubRemote('https://github.com:443/acme/demo.git'), demo)
    // scp-style has no port: a numeric owner stays the owner
    assert.deepEqual(parseGitHubRemote('git@github.com:123/demo.git'), { owner: '123', name: 'demo' })
  })
  test('a trailing .git, slash or both', () => {
    for (const url of ['https://github.com/acme/demo.git', 'https://github.com/acme/demo/', 'https://github.com/acme/demo.git/'])
      assert.deepEqual(parseGitHubRemote(url), demo, url)
    assert.deepEqual(parseGitHubRemote('git@github.com:acme/demo.git/'), demo)
  })
  test('surrounding whitespace', () => {
    assert.deepEqual(parseGitHubRemote('  https://github.com/acme/demo.git\n'), demo)
  })
  test('names with dots', () => {
    assert.deepEqual(parseGitHubRemote('https://github.com/acme/my.site.git'), { owner: 'acme', name: 'my.site' })
    assert.deepEqual(parseGitHubRemote('git@github.com:a.b/my.site'), { owner: 'a.b', name: 'my.site' })
  })
  test('not GitHub, or no repository', () => {
    for (const url of [
      'https://gitlab.com/acme/demo.git',
      'git@gitlab.com:acme/demo.git',
      'https://github.com.evil.com/acme/demo',
      'git@github.com.evil.com:acme/demo',
      'https://github.com@evil.com/acme/demo',
      'https://evil.com/github.com/acme/demo',
      'https://www.github.com/acme/demo',
      'https://github.com/acme',
      'https://github.com/acme/',
      '/home/me/demo',
      '',
    ])
      assert.equal(parseGitHubRemote(url), null, url)
  })
})
