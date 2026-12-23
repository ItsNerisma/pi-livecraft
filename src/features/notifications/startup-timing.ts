interface Timing {
  name: string
  startTime: number
  responseStart: number
  responseEnd: number
  workerStart: number
  encodedBodySize: number
}

/** Only fixed labels and timings leave this function, never request URLs or session IDs. */
export function startupReport(
  navigation: Timing | undefined,
  resources: Timing[],
  firstPaint: number | undefined,
  mountedAt: number,
  conversationAt: number | undefined,
): string {
  const ms = (value: number) => `${Math.round(value)} ms`
  const lines = ['Démarrage · depuis la navigation']
  function request(label: string, entry?: Timing) {
    if (!entry) return
    const firstByte = entry.responseStart > 0 ? ms(entry.responseStart) : '—'
    const worker = entry.workerStart > 0 ? ' (SW)' : ''
    const size = entry.encodedBodySize ? ` · ${Math.ceil(entry.encodedBodySize / 1024)} Kio` : ''
    lines.push(
      `${label}${worker} : ${ms(entry.startTime)} → ${firstByte} → ${ms(entry.responseEnd)}${size}`,
    )
  }
  lines.push('Début → premier octet → fin')
  request('HTML', navigation)
  // Use the last dependency to finish, not a sum of overlapping downloads.
  for (const ext of ['js', 'css']) {
    const last = resources
      .filter(entry => {
        const path = new URL(entry.name).pathname
        return path.startsWith('/assets/') && path.endsWith(`.${ext}`)
          && entry.responseEnd <= mountedAt
      })
      .sort((a, b) => b.responseEnd - a.responseEnd)[0]
    request(ext.toUpperCase(), last)
  }
  lines.push(`React monté : ${ms(mountedAt)}`)
  if (firstPaint !== undefined) lines.push(`Premier contenu : ${ms(firstPaint)}`)
  request('Actives', resources.find(entry => new URL(entry.name).pathname === '/api/sessions'))
  request(
    'Historique',
    resources.find(entry => new URL(entry.name).pathname === '/api/sessions/recent'),
  )
  request(
    'Conversation',
    resources.find(entry =>
      /^\/api\/sessions\/[^/]+\/snapshot$/.test(new URL(entry.name).pathname)
    ),
  )
  lines.push(`Conversation prête : ${conversationAt === undefined ? '—' : ms(conversationAt)}`)
  return lines.join('\n')
}
