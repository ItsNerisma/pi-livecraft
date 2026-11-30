const automaticRefreshIntervalMs = 30_000

/** Usage endpoints that meter a plan tolerate few requests, so they keep their last reading longer. */
export const usageMeterIntervalMs = 180_000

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
