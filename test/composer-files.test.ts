import assert from 'node:assert/strict'
import test from 'node:test'
import {
  completeFileReference,
  fileReferenceAt,
  matchingEntries,
} from '../src/features/composer/file-reference.ts'

test('completes only the current @ reference without replacing the rest of the draft', () => {
  const draft = 'See @README.md\nthen @src/ap for details'
  const caret = draft.indexOf(' for')
  const reference = fileReferenceAt(draft, caret)
  assert.ok(reference)
  assert.equal(reference.directory, 'src/')
  assert.equal(reference.filter, 'ap')
  assert.deepEqual(completeFileReference(draft, reference, 'App.tsx'), {
    text: 'See @README.md\nthen @src/App.tsx for details',
    caret: caret + 5,
    directory: false,
  })
})

test('keeps a quoted directory open until a file is selected', () => {
  const root = fileReferenceAt('@', 1)
  assert.ok(root)
  const folder = completeFileReference('@', root, 'my docs/')
  assert.equal(folder.directory, true)
  const nested = fileReferenceAt(folder.text, folder.caret)
  assert.ok(nested)
  assert.equal(nested.directory, 'my docs/')
  const file = completeFileReference(folder.text, nested, 'user guide.md')
  assert.equal(file.text, '@"my docs/user guide.md" ')
  assert.equal(file.caret, file.text.length)
  assert.equal(fileReferenceAt(file.text, file.caret), undefined)
})

test('ignores emails, closed references and ordinary prose', () => {
  for (const draft of ['me@example.org', '@file ', '@file\n', '@"two words"', 'hello']) {
    assert.equal(fileReferenceAt(draft, draft.length), undefined)
  }
})

test('ranks case-insensitive prefixes first, hiding dotfiles until explicitly requested', () => {
  const names = ['.config/', 'MyApp.ts', 'app/', 'Apple.ts']
  assert.deepEqual(matchingEntries(names, 'APP'), ['app/', 'Apple.ts', 'MyApp.ts'])
  assert.deepEqual(matchingEntries(names, '.'), ['.config/', 'MyApp.ts', 'Apple.ts'])
  assert.equal(matchingEntries(Array.from({ length: 100 }, (_, i) => `f${i}`), '').length, 30)
})
