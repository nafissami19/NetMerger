import type { ChunkInfo, DownloadTask, DownloadView, MapCell } from '../../shared/types'

export const MAP_CELLS = 160 // 4 rows x 40 columns

/** Squeezes any number of chunks into a fixed grid. Each cell covers an equal share of the file. */
export function buildMap(chunks: ChunkInfo[], totalBytes: number): MapCell[] {
  if (totalBytes <= 0) return []
  const cellBytes = totalBytes / MAP_CELLS
  let c = 0
  return Array.from({ length: MAP_CELLS }, (_, i) => {
    const from = i * cellBytes
    const to = from + cellBytes
    while (c < chunks.length - 1 && chunks[c].end < from) c++

    let filled = 0
    let active = false
    let adapter: string | undefined
    let most = 0
    for (let k = c; k < chunks.length && chunks[k].start < to; k++) {
      const chunk = chunks[k]
      // A chunk fills from its start, so its bytes occupy [start, start + downloaded)
      const head = chunk.start + chunk.downloadedBytes
      const overlap = Math.min(to, head) - Math.max(from, chunk.start)
      if (overlap > 0) filled += overlap
      if (overlap > most) {
        most = overlap
        adapter = chunk.adapter
      }
      if (chunk.status === 'downloading' && head >= from && head < to) {
        active = true
        adapter ??= chunk.adapter
      }
    }
    return { fill: Math.min(1, Math.round((filled / cellBytes) * 100) / 100), active, adapter }
  })
}

export function toView(task: DownloadTask, slotOf: (adapter: string) => number): DownloadView {
  const { chunks, etag: _etag, lastModified: _lastModified, ...rest } = task
  const map = task.status === 'completed' ? [] : buildMap(chunks, task.totalBytes)
  const adapters = new Set(Object.keys(task.adapterBytes ?? {}))
  for (const cell of map) if (cell.adapter) adapters.add(cell.adapter)
  return { ...rest, map, slots: Object.fromEntries([...adapters].map((a) => [a, slotOf(a)])) }
}
