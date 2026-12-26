export function formatBytes(bytes: number): string {
  if (!bytes || bytes <= 0) return '0 KB'
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  let i = 0
  let value = bytes
  while (value >= 1000 && i < units.length - 1) {
    value /= 1024
    i++
  }
  return `${value >= 100 || i === 0 ? Math.round(value) : value.toFixed(1)} ${units[i]}`
}

export const formatSpeed = (bps: number) => `${formatBytes(bps)}/s`

export function formatDuration(seconds: number): string {
  const s = Math.max(0, Math.round(seconds))
  if (s < 60) return `${s} s`
  if (s < 3600) return `${Math.floor(s / 60)} min ${s % 60} s`
  return `${Math.floor(s / 3600)} h ${Math.floor((s % 3600) / 60)} min`
}

export function formatWhen(timestamp: number): string {
  const date = new Date(timestamp)
  const time = date.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
  return date.toDateString() === new Date().toDateString()
    ? time
    : `${date.toLocaleDateString([], { day: 'numeric', month: 'short' })}, ${time}`
}

/** Every distinct http(s) link in a piece of text. */
export const findLinks = (text: string): string[] => [
  ...new Set(text.match(/https?:\/\/[^\s"'<>]+/gi) ?? [])
]

/** Drops the "Error invoking remote method" wrapper Electron puts around errors. */
export const errorText = (err: unknown): string =>
  (err instanceof Error ? err.message : String(err)).replace(
    /^Error invoking remote method '[^']*': (\w*Error: )?/,
    ''
  )

export const laneColor = (slot: number | undefined) => `var(--lane-${slot ?? 0})`
