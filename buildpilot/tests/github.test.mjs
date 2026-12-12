import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtemp, mkdir, rm, writeFile, symlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { collectWorkspaceChanges, publishWorkspaceChanges } from '../src/github.mjs'

const root = await mkdtemp(join(tmpdir(), 'buildpilot-github-'))
await mkdir(join(root, 'src'))
execFileSync('git', ['init', '-q'], { cwd: root })
execFileSync('git', ['config', 'user.email', 'worker-test@example.invalid'], { cwd: root })
execFileSync('git', ['config', 'user.name', 'BuildPilot Test'], { cwd: root })
execFileSync('git', ['remote', 'add', 'origin', 'https://github.com/owner/repo.git'], { cwd: root })
await writeFile(join(root, 'README.md'), 'before\n')
execFileSync('git', ['add', 'README.md'], { cwd: root })
execFileSync('git', ['commit', '-qm', 'fixture'], { cwd: root })

after(async () => rm(root, { recursive: true, force: true }))

test('collects only safe text modifications and new files', async () => {
  await writeFile(join(root, 'README.md'), 'after\n')
  await writeFile(join(root, 'src', 'feature.mjs'), 'export const ok = true\n')
  const changes = await collectWorkspaceChanges(root)
  assert.deepEqual(changes.map((item) => item.path), ['README.md', 'src/feature.mjs'])
})

test('fails closed when a secret-like path is changed', async () => {
  await writeFile(join(root, '.env.local'), 'TOKEN=do-not-publish\n')
  await assert.rejects(collectWorkspaceChanges(root), /GITHUB_PROTECTED_PATH/)
  await rm(join(root, '.env.local'), { force: true })
})

test('fails closed on deletions instead of silently omitting them', async () => {
  await rm(join(root, 'README.md'))
  await assert.rejects(collectWorkspaceChanges(root), /GITHUB_DELETIONS_NOT_SUPPORTED/)
})

test('publishes a bounded draft PR using the configured repository only', async () => {
  await writeFile(join(root, 'README.md'), 'draft change\n')
  const calls = []
  const fixtureHead = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim()
  const fetchImpl = async (url, options = {}) => {
    calls.push({ url: String(url), method: options.method || 'GET', body: options.body ? JSON.parse(options.body) : null })
    const path = new URL(String(url)).pathname
    let data = {}
    if (path === '/repos/owner/repo') data = { full_name: 'owner/repo', archived: false, disabled: false }
    else if (path.endsWith('/git/ref/heads/main')) data = { object: { sha: fixtureHead } }
    else if (path.endsWith('/git/commits/' + fixtureHead)) data = { tree: { sha: 'b'.repeat(40) } }
    else if (path.endsWith('/git/blobs')) data = { sha: 'c'.repeat(40) }
    else if (path.endsWith('/git/trees')) data = { sha: 'd'.repeat(40) }
    else if (path.endsWith('/git/commits') && options.method === 'POST') data = { sha: 'e'.repeat(40) }
    else if (path.endsWith('/pulls')) data = { number: 42, html_url: 'https://github.com/owner/repo/pull/42' }
    else if (path.endsWith('/git/refs') || path.includes('/git/refs/heads/')) data = { ref: 'ok' }
    else throw new Error('Unexpected mocked GitHub request: ' + path)
    return new Response(JSON.stringify(data), { status: 200, headers: { 'content-type': 'application/json' } })
  }

  const result = await publishWorkspaceChanges({
    workspace: root,
    job: { id: '123e4567-e89b-42d3-a456-426614174000' },
    token: 'test-token-' + 'x'.repeat(30),
    repo: 'owner/repo',
    baseBranch: 'main',
    fetchImpl,
  })

  assert.equal(result.published, true)
  assert.equal(result.pullRequest.number, 42)
  const prCall = calls.find((call) => call.url.endsWith('/pulls'))
  assert.equal(prCall.body.draft, true)
  assert.equal(prCall.body.base, 'main')
  assert.equal(calls.some((call) => call.method === 'PUT' || call.url.includes('/merge')), false)
  assert.equal(calls.every((call) => call.body === null || !JSON.stringify(call.body).includes('test-token-')), true)
})

test('does not publish without an explicitly configured token', async () => {
  await assert.rejects(
    publishWorkspaceChanges({ workspace: root, job: { id: '123e4567-e89b-42d3-a456-426614174000' }, token: '', repo: 'owner/repo' }),
    /GITHUB_TOKEN_MISSING/,
  )
})
