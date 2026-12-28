import assert from 'node:assert/strict'
import { mkdtemp, realpath, rm, symlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import test from 'node:test'
import {
  listWorkspaceEntries,
  readWorkspaceFile,
  resolveWorkspaceFilePath,
  WorkspaceFileError,
} from '../server/workspace-file.ts'

test('suggests only immediate workspace children and marks directories for completion', async () => {
  const root = await listWorkspaceEntries(process.cwd(), '')
  assert.ok(root.includes('src/'))
  assert.ok(root.includes('package.json'))
  assert.ok(!root.includes('.git/'))
  assert.ok(!root.includes('src/App.tsx'))
  assert.ok((await listWorkspaceEntries(process.cwd(), 'src/')).includes('App.tsx'))
  assert.deepEqual(await listWorkspaceEntries(process.cwd(), 'nonexistent/'), [])
})

test('rejects absolute paths, traversal and Git metadata in directory suggestions', async () => {
  for (const path of [process.cwd(), '../', 'src/../../', '..\\', '.git/']) {
    await assert.rejects(listWorkspaceEntries(process.cwd(), path), WorkspaceFileError)
  }
})

test('does not follow a directory symlink even when typed directly', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'workspace-entries-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  await symlink(process.cwd(), join(root, 'outside'), 'junction')
  assert.deepEqual(await listWorkspaceEntries(root, ''), [])
  assert.deepEqual(await listWorkspaceEntries(root, 'outside/src/'), [])
})

test('reads a text file from the workspace and rejects its root', async () => {
  const path = await resolveWorkspaceFilePath(process.cwd(), 'package.json')
  const file = await readWorkspaceFile(process.cwd(), 'package.json')
  assert.equal(path, file.path)
  assert.equal(relative(process.cwd(), file.path), 'package.json')
  assert.match(file.content, /"name": "pi-livecraft"/)
  await assert.rejects(readWorkspaceFile(process.cwd(), '.'), (error: unknown) => {
    assert.equal(error instanceof WorkspaceFileError, true)
    assert.equal((error as WorkspaceFileError).status, 403)
    return true
  })
})

test('allows opening an absolute file outside the workspace without widening reads', async () => {
  const workspacePath = await realpath('src')
  const externalPath = await realpath('package.json')
  assert.equal(
    await resolveWorkspaceFilePath(workspacePath, externalPath, true),
    externalPath,
  )
  await assert.rejects(
    resolveWorkspaceFilePath(workspacePath, externalPath),
    (error: unknown) => {
      assert.equal(error instanceof WorkspaceFileError, true)
      assert.equal((error as WorkspaceFileError).status, 403)
      return true
    },
  )
})
