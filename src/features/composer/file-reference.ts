export interface FileReference {
  start: number
  end: number
  directory: string
  filter: string
}

/** Only complete the token at the caret, never an @ inside an email address. */
export function fileReferenceAt(text: string, caret: number): FileReference | undefined {
  const match = /(?:^|\s)@("[^"\r\n]*|[^"\s]*)$/.exec(text.slice(0, caret))
  if (!match) return
  const token = match[1]
  const path = token.replace(/^"/, '')
  const split = path.lastIndexOf('/') + 1
  return {
    start: caret - token.length - 1,
    end: caret,
    directory: path.slice(0, split),
    filter: path.slice(split),
  }
}

/** Keep directory references open, including the opening quote needed for spaces. */
export function completeFileReference(text: string, reference: FileReference, name: string) {
  const directory = name.endsWith('/')
  const path = reference.directory + name
  const quoted = /\s/.test(path) ? `"${path}${directory ? '' : '"'}` : path
  const after = text.slice(reference.end)
  const prefix = `${text.slice(0, reference.start)}@${quoted}`
  const space = !directory && !/^\s/.test(after) ? ' ' : ''
  return { text: prefix + space + after, caret: prefix.length + space.length, directory }
}

/** Prioritize prefixes but also allow searching by part of a filename. */
export function matchingEntries(names: string[], filter: string): string[] {
  const query = filter.toLowerCase()
  const prefixes: string[] = []
  const others: string[] = []
  for (const name of names) {
    const lower = name.toLowerCase()
    if (lower.startsWith('.') && !query.startsWith('.')) continue
    if (lower.startsWith(query)) prefixes.push(name)
    else if (lower.includes(query)) others.push(name)
    if (prefixes.length === 30) break
  }
  return [...prefixes, ...others].slice(0, 30)
}
