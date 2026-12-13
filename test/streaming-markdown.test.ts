import assert from 'node:assert/strict'
import test from 'node:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { streamingMarkdownBlocks } from '../src/features/conversation/streaming-markdown.ts'

function render(children: string): string {
  return renderToStaticMarkup(
    createElement(ReactMarkdown, { remarkPlugins: [remarkGfm] }, children),
  )
}

test('keeps completed Markdown slices identical across streamed updates', () => {
  const prefix = '# Title\n\nFirst **paragraph**.\n\n'
  for (const tail of ['N', 'Next', 'Next `line`']) {
    assert.deepEqual(streamingMarkdownBlocks(prefix + tail), [
      '# Title\n\n',
      'First **paragraph**.\n\n',
      tail,
    ])
  }
  assert.deepEqual(streamingMarkdownBlocks('Replacement'), ['Replacement'])
})

test('keeps blank lines inside incomplete fences and respects marker type and length', () => {
  for (const fence of ['````', '~~~']) {
    const code = fence + 'js\nconst x = { [key]: 1 }\n\n```\n\nmore'
    assert.deepEqual(streamingMarkdownBlocks(`Intro\n\n${code}`), ['Intro\n\n', code])
    const closed = `${code}\n${fence}\n\n`
    assert.deepEqual(streamingMarkdownBlocks(`${closed}After`), [closed, 'After'])
  }
})

test('matches full React-Markdown output for containers, GFM and document-wide references', () => {
  const examples = [
    'Intro\n\n- a\n\n  continuation\n\n  - nested\n\n- b\n\nEnd',
    '1. a\n\n2. b\n\n3. c',
    '> quoted\n>\n> second\n\n> new quote',
    'Intro\r\n\r\nA | B\r\n---|---\r\n1 | 2\r\n\r\nEnd',
    'A\n===\n\n    indented\n\n    code\n\nEnd',
    'Intro\n\n```ts\nfoo\n\nbar\n```\n\nEnd',
    'See [example][id].\n\nText\n\n[id]: https://example.com',
    'Note[^1].\n\nOther[^1].\n\n[^1]: Footnote',
    'Start\n\n<!-- comment\n\nstill hidden -->\n\nEnd',
  ]
  for (const source of examples) {
    const blocks = streamingMarkdownBlocks(source)
    assert.equal(blocks.join(''), source)
    assert.equal(blocks.map(render).join('\n'), render(source), source)
  }
})
