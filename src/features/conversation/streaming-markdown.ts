export const streamingMarkdownIntervalMs = 33

/**
 * Split only at blank lines between independent blocks. The last slice may still grow;
 * earlier slices keep their exact source so React can skip their Markdown parser.
 */
export function streamingMarkdownBlocks(source: string): string[] {
  const blocks: string[] = []
  let start = 0
  let hasContent = false
  let blank = false
  let inList = false
  let fence = ''
  for (const match of source.matchAll(/([^\r\n]*)(?:\r\n?|\n|$)/g)) {
    const line = match[1]
    if (fence) {
      const marker = line.trimEnd()
      if (/^ {0,3}(`+|~+)$/.test(marker) && marker.trimStart().startsWith(fence)) fence = ''
      continue
    }
    if (/^[ \t]*$/.test(line)) {
      blank = hasContent
      continue
    }
    hasContent = true
    // Link definitions and GFM footnotes can change the rendering of distant paragraphs.
    if (line.includes(']:')) return [source]
    const listItem = /^ {0,3}(?:[-+*]|\d{1,9}[.)])(?:[ \t]|$)/.test(line)
    if (blank && !/^[ \t]/.test(line) && !(inList && listItem)) {
      blocks.push(source.slice(start, match.index))
      start = match.index
      inList = false
    }
    inList ||= listItem
    // Raw HTML and fences inside list containers can span blank lines with different rules.
    if (/^\s*</.test(line) || (listItem && /`{3}|~{3}/.test(line))) return [source]
    const opening = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line)
    if (opening && !(opening[1][0] === '`' && opening[2].includes('`'))) fence = opening[1]
    blank = false
  }
  blocks.push(source.slice(start))
  return blocks
}
