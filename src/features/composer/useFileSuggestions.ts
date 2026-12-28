import { useEffect, useState } from 'react'
import { matchingEntries, type FileReference } from './file-reference.ts'

export type ListEntries = (cwd: string, directory: string, signal: AbortSignal) => Promise<string[]>

/** Only the directory crosses HTTP. Keystrokes within a filename filter the same listing. */
export function useFileSuggestions(
  cwd: string,
  reference: FileReference | undefined,
  list: ListEntries,
) {
  const directory = reference?.directory
  const [listing, setListing] = useState<{ directory: string; names: string[]; failed?: boolean }>()
  useEffect(() => {
    if (directory === undefined) {
      setListing(undefined)
      return
    }
    const controller = new AbortController()
    const { signal } = controller
    void list(cwd, directory, signal).then((names) => {
      if (!signal.aborted) setListing({ directory, names })
    }, () => {
      if (!signal.aborted) setListing({ directory, names: [], failed: true })
    })
    return () => controller.abort()
  }, [cwd, directory, list])

  if (!reference) return { names: [], loading: false }
  if (!listing || listing.directory !== directory) return { names: [], loading: true }
  return {
    names: matchingEntries(listing.names, reference.filter),
    loading: false,
    failed: listing.failed,
  }
}
