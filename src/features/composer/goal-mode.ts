/** True when the pi-goal extension registered its `/goal` command in this session. */
export function goalCommandAvailable(commands: Array<{ name?: unknown }>): boolean {
  return commands.some((command) => command.name === 'goal')
}

/** Collapses a goal message onto one short line for the composer banner. */
export function goalSummary(text: string): string {
  const line = text.replace(/\s+/g, ' ').trim()
  return line.length > 160 ? `${line.slice(0, 157)}…` : line
}
