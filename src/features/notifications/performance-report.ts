import type { SessionSummary } from '../../../shared/types.ts'

/** A snapshot of the browser's bounded resource buffer, not totals since the server started. */
export function performanceReport(
  sessions: SessionSummary[],
  resources: { name: string; duration: number; encodedBodySize: number; decodedBodySize: number }[],
  origin: string,
) {
  const live = sessions.filter(session => session.status !== 'exited')
  const lines = [
    'Performance · relevé ponctuel',
    `Sessions Pi : ${live.length} dont ${live.filter(s => s.status === 'running').length} en cours`,
    'Requêtes en mémoire dans cet onglet',
    'Nombre · corps encodés → décodés · délai moyen',
  ]
  const categories = [
    ['Conversations', /^\/api\/sessions\/[^/]+\/snapshot$/],
    ['Pages', /^\/api\/sessions\/[^/]+\/history$/],
    ['Transcriptions', /^\/api\/sessions\/transcript$/],
    ['Sessions', /^\/api\/sessions(?:\/recent)?$/],
  ] as const
  const requests = resources.filter(resource => resource.name.startsWith(`${origin}/api/sessions`))
  for (const [label, pattern] of categories) {
    const entries = requests.filter(entry => pattern.test(new URL(entry.name).pathname))
    if (!entries.length) continue
    let encoded = 0, decoded = 0, duration = 0
    for (const entry of entries) {
      encoded += entry.encodedBodySize
      decoded += entry.decodedBodySize
      duration += entry.duration
    }
    lines.push(
      `${label} : ${entries.length} · ${Math.ceil(encoded / 1024)} → ${
        Math.ceil(decoded / 1024)
      } Kio · ${Math.round(duration / entries.length)} ms`,
    )
  }
  if (lines.length === 4) lines.push('Aucune mesure disponible.')
  return lines.join('\n')
}
