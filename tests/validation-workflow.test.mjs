import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'

const workflow = await readFile(new URL('../.github/workflows/validate.yml', import.meta.url), 'utf8')

test('validation workflow keeps security branch and dependency-audit coverage', () => {
  assert.match(workflow, /push:\s*\n\s*branches:\s*\[main, "security\/\*\*", "ci\/\*\*"\]/)
  assert.match(workflow, /pull_request:\s*\n\s*types:\s*\[opened, synchronize, reopened, ready_for_review\]\s*\n\s*branches:\s*\[main, "security\/\*\*", "ci\/\*\*"\]/)
  assert.match(workflow, /workflow_dispatch:/)
  assert.match(workflow, /permissions:\s*\n\s*contents: read/)
  assert.match(workflow, /os:\s*\[ubuntu-latest, windows-latest\]/)
  assert.match(workflow, /run: npm audit --audit-level=high/)
  assert.match(workflow, /run: npm test/)
  assert.match(workflow, /run: npm run lint/)
  assert.match(workflow, /run: npm run build/)
})
