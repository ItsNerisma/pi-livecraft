const automaticRefreshIntervalMs = 30_000

/** Claude's undocumented usage endpoint has a small request budget and rate-limits aggressively. */
export const claudeUsageIntervalMs = 180_000

export function quotaRefreshAllowed(
  lastRefreshAt: number,
  automatic: boolean,
  now: number,
): boolean {
  return !automatic || quotaProviderRefreshAllowed(lastRefreshAt, automaticRefreshIntervalMs, now)
}

/** Applies a minimum interval to every refresh, manual ones included. */
export function quotaProviderRefreshAllowed(
  lastRefreshAt: number,
  minimumIntervalMs: number,
  now: number,
): boolean {
  return now - lastRefreshAt >= minimumIntervalMs
}
