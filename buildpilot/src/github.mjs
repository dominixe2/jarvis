import { execFileSync } from 'node:child_process'
import { lstat, readFile, realpath } from 'node:fs/promises'
import { isAbsolute, relative, resolve, sep } from 'node:path'

const API = 'https://api.github.com'
const MAX_FILES = 50
const MAX_FILE_BYTES = 256 * 1024
const MAX_TOTAL_BYTES = 2 * 1024 * 1024
const SENSITIVE = /(^|\/)(\.git|\.ssh|\.aws|\.azure|\.config|secrets?|credentials?)(\/|$)|(^|\/)(\.env(?:\..*)?|\.npmrc|\.netrc|id_(?:rsa|ed25519|ecdsa)(?:\.pub)?|[^/]*\.(?:pem|key|p12|pfx|kdbx))$/i

function fail(code) {
  const error = new Error(code)
  error.code = code
  return error
}

function git(workspace, args) {
  try {
    return execFileSync('git', ['-C', workspace, ...args], {
      encoding: 'buffer',
      stdio: ['ignore', 'pipe', 'ignore'],
      maxBuffer: 1024 * 1024,
      windowsHide: true,
    })
  } catch {
    throw fail('GIT_WORKSPACE_ERROR')
  }
}

function parsePaths(buffer) {
  return buffer.toString('utf8').split('\0').filter(Boolean)
}

function validatePath(path) {
  if (typeof path !== 'string' || !path || path.includes('\\') || isAbsolute(path)) return false
  const parts = path.split('/')
  if (parts.some((part) => !part || part === '.' || part === '..')) return false
  return !SENSITIVE.test(path)
}

export async function collectWorkspaceChanges(workspace, { repo } = {}) {
  const root = await realpath(workspace).catch(() => { throw fail('WORKSPACE_INVALID') })
  const gitRoot = git(root, ['rev-parse', '--show-toplevel']).toString('utf8').trim()
  if (resolve(gitRoot) !== root) throw fail('WORKSPACE_NOT_GIT_ROOT')
  if (repo) {
    const remote = git(root, ['remote', 'get-url', 'origin']).toString('utf8').trim()
    const normalized = remote
      .replace(/^git@github\\.com:/i, 'https://github.com/')
      .replace(/\\.git$/i, '')
      .replace(/\\/$/, '')
    if (normalized.toLowerCase() !== ('https://github.com/' + repo).toLowerCase()) {
      throw fail('GITHUB_REMOTE_REPOSITORY_MISMATCH')
    }
  }

  const deletions = parsePaths(git(root, ['diff', '--name-only', '-z', '--diff-filter=D', 'HEAD', '--']))
  if (deletions.length) throw fail('GITHUB_DELETIONS_NOT_SUPPORTED')

  const tracked = parsePaths(git(root, ['diff', '--name-only', '-z', '--diff-filter=ACM', 'HEAD', '--']))
  const untracked = parsePaths(git(root, ['ls-files', '--others', '--exclude-standard', '-z']))
  const paths = [...new Set([...tracked, ...untracked])].sort()
  if (!paths.length) return []
  if (paths.length > MAX_FILES) throw fail('GITHUB_TOO_MANY_FILES')

  const changes = []
  let total = 0
  for (const path of paths) {
    if (!validatePath(path)) throw fail('GITHUB_PROTECTED_PATH')
    const absolute = resolve(root, path)
    const rel = relative(root, absolute)
    if (!rel || rel === '..' || rel.startsWith('..' + sep) || isAbsolute(rel)) throw fail('GITHUB_PATH_ESCAPE')
    const info = await lstat(absolute).catch(() => { throw fail('GITHUB_FILE_MISSING') })
    if (!info.isFile() || info.isSymbolicLink()) throw fail('GITHUB_NON_REGULAR_FILE')
    const canonical = await realpath(absolute)
    if (canonical !== absolute) throw fail('GITHUB_SYMLINK_BLOCKED')
    if (info.size > MAX_FILE_BYTES) throw fail('GITHUB_FILE_TOO_LARGE')
    const bytes = await readFile(absolute)
    const text = bytes.toString('utf8')
    if (text.includes('\u0000') || !Buffer.from(text, 'utf8').equals(bytes)) throw fail('GITHUB_BINARY_FILE_BLOCKED')
    total += bytes.length
    if (total > MAX_TOTAL_BYTES) throw fail('GITHUB_TOTAL_SIZE_LIMIT')
    changes.push({ path, content: text })
  }
  return changes
}

function validateConfig({ token, repo, baseBranch }) {
  if (typeof token !== 'string' || token.length < 20) throw fail('GITHUB_TOKEN_MISSING')
  if (typeof repo !== 'string' || !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo)) throw fail('GITHUB_REPO_NOT_CONFIGURED')
  if (typeof baseBranch !== 'string' || !/^[A-Za-z0-9._/-]{1,100}$/.test(baseBranch) || baseBranch.includes('..')) {
    throw fail('GITHUB_BASE_BRANCH_INVALID')
  }
}

async function githubRequest(fetchImpl, token, path, { method = 'GET', body } = {}) {
  const response = await fetchImpl(API + path, {
    method,
    headers: {
      accept: 'application/vnd.github+json',
      authorization: 'Bearer ' + token,
      'x-github-api-version': '2022-11-28',
      ...(body ? { 'content-type': 'application/json' } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  })
  let data
  try { data = await response.json() } catch { throw fail('GITHUB_INVALID_RESPONSE') }
  if (!response.ok) {
    const status = Number(response.status)
    throw fail(status === 401 || status === 403 ? 'GITHUB_PERMISSION_DENIED'
      : status === 404 ? 'GITHUB_RESOURCE_NOT_FOUND'
        : status === 422 ? 'GITHUB_VALIDATION_FAILED' : 'GITHUB_API_ERROR')
  }
  return data
}

/**
 * Publish only regular text additions/modifications from one project workspace.
 * The token must be a fine-grained token limited to this repository:
 * Contents: read/write; Pull requests: read/write; Metadata: read.
 * Actions, administration, secrets, deployments and workflow permissions are not needed.
 */
export async function publishWorkspaceChanges({
  workspace,
  job,
  token = process.env.BUILDPILOT_GITHUB_TOKEN,
  repo = process.env.BUILDPILOT_GITHUB_REPO,
  baseBranch = process.env.BUILDPILOT_GITHUB_BASE_BRANCH || 'main',
  fetchImpl = fetch,
}) {
  validateConfig({ token, repo, baseBranch })
  if (!job || typeof job.id !== 'string' || !/^[0-9a-f-]{36}$/i.test(job.id)) throw fail('GITHUB_JOB_INVALID')

  const changes = await collectWorkspaceChanges(workspace, { repo })
  if (!changes.length) return { published: false, reason: 'NO_CHANGES' }

  const [owner, name] = repo.split('/')
  const prefix = '/repos/' + encodeURIComponent(owner) + '/' + encodeURIComponent(name)
  const metadata = await githubRequest(fetchImpl, token, prefix)
  if (metadata.full_name?.toLowerCase() !== repo.toLowerCase() || metadata.archived || metadata.disabled) {
    throw fail('GITHUB_REPOSITORY_NOT_ALLOWED')
  }
  const ref = await githubRequest(fetchImpl, token, prefix + '/git/ref/heads/' + encodeURIComponent(baseBranch).replace(/%2F/g, '/'))
  const baseSha = ref.object?.sha
  if (typeof baseSha !== 'string' || !/^[a-f0-9]{40}$/i.test(baseSha)) throw fail('GITHUB_BASE_REF_INVALID')
  const workspaceRoot = await realpath(workspace).catch(() => { throw fail('WORKSPACE_INVALID') })
  const localHead = git(workspaceRoot, ['rev-parse', 'HEAD']).toString('utf8').trim()
  if (localHead !== baseSha) throw fail('GITHUB_WORKSPACE_BASE_MISMATCH')
  const baseCommit = await githubRequest(fetchImpl, token, prefix + '/git/commits/' + baseSha)
  const branch = 'buildpilot/' + job.id

  await githubRequest(fetchImpl, token, prefix + '/git/refs', {
    method: 'POST',
    body: { ref: 'refs/heads/' + branch, sha: baseSha },
  })

  const tree = []
  for (const file of changes) {
    const blob = await githubRequest(fetchImpl, token, prefix + '/git/blobs', {
      method: 'POST',
      body: { content: file.content, encoding: 'utf-8' },
    })
    tree.push({ path: file.path, mode: '100644', type: 'blob', sha: blob.sha })
  }
  const createdTree = await githubRequest(fetchImpl, token, prefix + '/git/trees', {
    method: 'POST',
    body: { base_tree: baseCommit.tree.sha, tree },
  })
  const commit = await githubRequest(fetchImpl, token, prefix + '/git/commits', {
    method: 'POST',
    body: {
      message: 'BuildPilot: prepare reviewed changes for job ' + job.id,
      tree: createdTree.sha,
      parents: [baseSha],
    },
  })
  await githubRequest(fetchImpl, token, prefix + '/git/refs/heads/' + encodeURIComponent(branch).replace(/%2F/g, '/'), {
    method: 'PATCH',
    body: { sha: commit.sha, force: false },
  })
  const pull = await githubRequest(fetchImpl, token, prefix + '/pulls', {
    method: 'POST',
    body: {
      title: 'BuildPilot: ' + job.id.slice(0, 8),
      head: branch,
      base: baseBranch,
      draft: true,
      body: [
        'Automated draft created by BuildPilot.',
        '',
        'Review every changed file and required check before approval.',
        'This pull request is never merged or deployed automatically.',
        '',
        'BuildPilot job: ' + job.id,
      ].join('\n'),
    },
  })
  return {
    published: true,
    branch,
    commitSha: commit.sha,
    pullRequest: { number: pull.number, url: pull.html_url },
    changedFiles: changes.map((item) => item.path),
  }
}
