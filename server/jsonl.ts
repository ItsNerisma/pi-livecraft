const DEFAULT_MAX_RECORD_SIZE = 4 * 1024 * 1024
/** Pi returns a complete session history in one JSONL record; keep that path bounded separately. */
// ponytail: 64 MiB bounds local RPC buffering; chunk get_entries if larger histories become common.
export const MAX_SESSION_RECORD_SIZE = 64 * 1024 * 1024

const newlineByte = 0x0a

/**
 * Decodes a strict JSONL stream without treating Unicode separators as line
 * endings, according to Pi's RPC protocol.
 *
 * Records arrive in transport-sized chunks, and Pi sends whole session
 * histories as a single record. Buffering the raw bytes and decoding each
 * record once at its newline keeps the work linear in the stream size.
 */
export class JsonLineDecoder {
  readonly #onValue: (value: unknown) => void
  /** Counts UTF-8 bytes, so the guard bounds the memory a record actually holds. */
  readonly #maxRecordSize: number
  /** Bytes of the record that has not reached its newline yet. */
  #pending: Buffer[] = []
  #pendingBytes = 0

  constructor(onValue: (value: unknown) => void, maxRecordSize = DEFAULT_MAX_RECORD_SIZE) {
    this.#onValue = onValue
    this.#maxRecordSize = maxRecordSize
  }

  push(chunk: Buffer | string): void {
    const bytes = typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : chunk
    let start = 0
    let newlineIndex = bytes.indexOf(newlineByte, start)
    while (newlineIndex !== -1) {
      this.#parse(this.#takeRecord(bytes.subarray(start, newlineIndex)))
      start = newlineIndex + 1
      newlineIndex = bytes.indexOf(newlineByte, start)
    }
    this.#append(bytes.subarray(start))
  }

  end(): void {
    if (this.#pendingBytes === 0) return
    this.#parse(this.#takeRecord(Buffer.alloc(0)))
  }

  /** Joins the buffered parts with `tail` into one record, then starts the next record. */
  #takeRecord(tail: Buffer): string {
    const pendingBytes = this.#pendingBytes + tail.length
    if (pendingBytes > this.#maxRecordSize) this.#throwRecordSizeError()
    const record = this.#pending.length === 0
      ? tail
      : Buffer.concat(tail.length === 0 ? this.#pending : [...this.#pending, tail], pendingBytes)
    this.#pending = []
    this.#pendingBytes = 0
    return record.toString('utf8')
  }

  /** Retains bytes that may still belong to an incomplete record. */
  #append(bytes: Buffer): void {
    if (bytes.length === 0) return
    this.#pending.push(bytes)
    this.#pendingBytes += bytes.length
    if (this.#pendingBytes > this.#maxRecordSize) this.#throwRecordSizeError()
  }

  #parse(record: string): void {
    const normalizedRecord = record.endsWith('\r') ? record.slice(0, -1) : record
    if (normalizedRecord.length > 0) this.#onValue(JSON.parse(normalizedRecord))
  }

  #throwRecordSizeError(): never {
    throw new Error(
      `JSONL record exceeds ${String(this.#maxRecordSize / (1024 * 1024))} MiB`,
    )
  }
}

export function encodeJsonLine(value: unknown): string {
  return `${JSON.stringify(value)}\n`
}
