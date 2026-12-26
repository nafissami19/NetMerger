import { promises as fs } from 'node:fs'
import path from 'node:path'
import type { ChunkInfo, DownloadTask, NetworkInterfaceInfo } from '../../shared/types'
import {
  downloadChunkToFile,
  FatalDownloadError,
  HttpStatusError,
  RangeIgnoredError
} from './chunkDownloader'

const MAX_CONCURRENT_PER_INTERFACE = 4
const TICK_MS = 500
const MAX_BACKOFF_MS = 10000
const DEAD_AFTER_STRIKES = 6
const NO_ADAPTER_GRACE_MS = 20000
/** A dropped connection that delivered this much is flaky, not dead */
const USEFUL_PROGRESS_BYTES = 256 * 1024

/** One network adapter's share of a transfer. */
interface Lane {
  iface: NetworkInterfaceInfo
  attempts: Set<Attempt>
  maxWorkers: number
  /** Consecutive failures; an adapter with DEAD_AFTER_STRIKES is only retried occasionally. */
  strikes: number
  cooldownUntil: number
  /** Bytes per second of the last completed chunk, 0 until one completes. */
  rate: number
}

interface Attempt {
  chunk: ChunkInfo
  lane: Lane
  abort: AbortController
  startedAt: number
  bytes: number
}

export interface TransferHooks {
  getInterfaces: () => NetworkInterfaceInfo[]
  /** May return a number of ms to stop reading for */
  onBytes: (iface: NetworkInterfaceInfo, bytes: number) => number | void
  onChange: () => void
}

export const partPath = (tempDir: string, index: number) => path.join(tempDir, `part_${index}.part`)

const fileSize = (file: string) =>
  fs.stat(file).then(
    (s) => s.size,
    () => 0
  )

/** Makes chunk progress match what is really on disk. */
export async function syncChunksWithDisk(task: DownloadTask, tempDir: string): Promise<void> {
  if (!task.supportsRange || task.totalBytes <= 0) return
  await Promise.all(
    task.chunks.map(async (chunk) => {
      const size = await fileSize(partPath(tempDir, chunk.index))
      chunk.downloadedBytes = size <= chunk.totalBytes ? size : 0
      chunk.status = size === chunk.totalBytes ? 'completed' : 'pending'
    })
  )
  updateTotal(task)
}

function updateTotal(task: DownloadTask) {
  task.downloadedBytes = task.chunks.reduce((sum, c) => sum + c.downloadedBytes, 0)
}

/**
 * Downloads every unfinished chunk of a task over all enabled adapters. Adapters may be
 * switched on or off while it runs. Rejects when no adapter can make progress.
 */
export async function transferChunks(
  task: DownloadTask,
  tempDir: string,
  signal: AbortSignal,
  hooks: TransferHooks
): Promise<void> {
  const ranged = task.supportsRange && task.totalBytes > 0
  const lanes = new Map<string, Lane>()
  const running = new Set<Promise<void>>()
  let fatal: Error | null = null
  let lastError: Error | null = null
  let noAdapterSince = 0
  let hadAdapter = false
  let wake: () => void = () => {}

  const syncLanes = () => {
    const active = hooks.getInterfaces()
    const activeIds = new Set(active.map((i) => i.id))
    for (const [id, lane] of lanes) {
      if (activeIds.has(id)) continue
      lanes.delete(id)
      for (const attempt of lane.attempts) attempt.abort.abort()
    }
    for (const iface of active) {
      const lane = lanes.get(iface.id)
      if (lane) lane.iface = iface
      else {
        lanes.set(iface.id, {
          iface,
          attempts: new Set(),
          maxWorkers: ranged ? MAX_CONCURRENT_PER_INTERFACE : 1,
          strikes: 0,
          cooldownUntil: 0,
          rate: 0
        })
      }
    }
    if (active.length > 0) {
      hadAdapter = true
      noAdapterSince = 0
    } else {
      noAdapterSince ||= Date.now()
      if (!hadAdapter || Date.now() - noAdapterSince > NO_ADAPTER_GRACE_MS) {
        throw new Error('No network adapter is enabled. Switch one on and retry.')
      }
    }
  }

  const recordFailure = (lane: Lane, err: Error) => {
    lastError = err
    const status = err instanceof HttpStatusError ? err.status : 0

    // The probed address may be a signed link that expired or is locked to another adapter's
    // IP. The link the user pasted hands out a fresh one.
    if (status >= 400 && status < 500 && task.sourceUrl && task.url !== task.sourceUrl) {
      task.url = task.sourceUrl
      return
    }
    // Too many connections for this server: use fewer instead of giving up
    if (status === 429 || status === 503) lane.maxWorkers = Math.max(1, lane.maxWorkers - 1)

    // Parallel workers fail together, so count one strike per cooldown period
    if (Date.now() < lane.cooldownUntil) return
    const permanent = status >= 400 && status < 500 && status !== 408 && status !== 429
    lane.strikes += permanent ? 2 : 1
    lane.cooldownUntil = Date.now() + Math.min(1000 * 2 ** (lane.strikes - 1), MAX_BACKOFF_MS)
  }

  const runAttempt = async (attempt: Attempt) => {
    const { chunk, lane } = attempt
    const part = partPath(tempDir, chunk.index)
    const abort = () => attempt.abort.abort()
    signal.addEventListener('abort', abort)
    try {
      // Continue from whatever an earlier attempt left on disk
      let have = ranged ? await fileSize(part) : 0
      if (have > chunk.totalBytes) have = 0
      chunk.downloadedBytes = have
      updateTotal(task)

      if (!ranged || have < chunk.totalBytes) {
        attempt.startedAt = Date.now()
        await downloadChunkToFile({
          url: task.url,
          range: ranged
            ? { start: chunk.start + have, end: chunk.end, fileSize: task.totalBytes }
            : undefined,
          localAddress: lane.iface.ip,
          partFilePath: part,
          append: have > 0,
          signal: attempt.abort.signal,
          onProgress: (bytes) => {
            attempt.bytes += bytes
            chunk.downloadedBytes += bytes
            task.downloadedBytes += bytes
            return hooks.onBytes(lane.iface, bytes)
          }
        })
        lane.rate = attempt.bytes / Math.max(0.05, (Date.now() - attempt.startedAt) / 1000)
      }
      chunk.status = 'completed'
      lane.strikes = 0
      lane.cooldownUntil = 0
    } catch (err) {
      chunk.downloadedBytes = ranged ? await fileSize(part) : 0
      chunk.status = 'pending'
      chunk.assignedInterfaceId = undefined
      updateTotal(task)

      if (!attempt.abort.signal.aborted) {
        const error = err as Error
        console.warn(`Chunk ${chunk.index} failed on ${lane.iface.name}: ${error.message}`)
        if (error instanceof FatalDownloadError || error instanceof RangeIgnoredError) fatal ||= error
        else {
          if (attempt.bytes >= USEFUL_PROGRESS_BYTES) lane.strikes = 0
          recordFailure(lane, error)
        }
      }
    } finally {
      signal.removeEventListener('abort', abort)
      lane.attempts.delete(attempt)
    }
  }

  const launch = (chunk: ChunkInfo, lane: Lane) => {
    chunk.status = 'downloading'
    chunk.assignedInterfaceId = lane.iface.id
    chunk.adapter = lane.iface.name
    const attempt: Attempt = {
      chunk,
      lane,
      abort: new AbortController(),
      startedAt: Date.now(),
      bytes: 0
    }
    lane.attempts.add(attempt)
    const run = runAttempt(attempt).finally(() => {
      running.delete(run)
      hooks.onChange()
      wake()
    })
    running.add(run)
  }

  const isReady = (lane: Lane) =>
    lane.attempts.size < lane.maxWorkers && Date.now() >= lane.cooldownUntil

  /** With nothing left in the queue, moves chunks off adapters that would hold up the finish. */
  const rescueSlowChunks = () => {
    if (!ranged) return
    for (const fast of lanes.values()) {
      if (!isReady(fast) || fast.rate === 0) continue
      let slowest: Attempt | null = null
      let slowestSecs = 0
      for (const lane of lanes.values()) {
        if (lane === fast) continue
        for (const attempt of lane.attempts) {
          const elapsed = (Date.now() - attempt.startedAt) / 1000
          if (elapsed < 3 || attempt.abort.signal.aborted) continue
          const remaining = attempt.chunk.totalBytes - attempt.chunk.downloadedBytes
          const secs = remaining / Math.max(1, attempt.bytes / elapsed)
          if (secs > 2 * (remaining / fast.rate) + 2 && secs > slowestSecs) {
            slowest = attempt
            slowestSecs = secs
          }
        }
      }
      // Aborting returns the chunk to the queue; its finished bytes stay on disk
      slowest?.abort.abort()
    }
  }

  const assignChunks = () => {
    let pending = task.chunks.filter((c) => c.status === 'pending')
    if (pending.length === 0) return rescueSlowChunks()
    for (const chunk of pending) {
      // Least-busy adapter first, so even a small file is spread over all of them
      const lane = [...lanes.values()]
        .filter(isReady)
        .sort((a, b) => a.attempts.size - b.attempts.size || b.rate - a.rate)[0]
      if (!lane) return
      launch(chunk, lane)
    }
  }

  try {
    while (!signal.aborted && !fatal && !task.chunks.every((c) => c.status === 'completed')) {
      syncLanes()
      const all = [...lanes.values()]
      if (all.length > 0 && all.every((l) => l.strikes >= DEAD_AFTER_STRIKES && l.attempts.size === 0)) {
        throw lastError || new Error('Download failed')
      }
      assignChunks()
      hooks.onChange()
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, TICK_MS)
        wake = () => {
          clearTimeout(timer)
          resolve()
        }
      })
    }
    if (fatal) throw fatal
  } finally {
    // Never return while a part file is still open
    for (const lane of lanes.values()) for (const a of lane.attempts) a.abort.abort()
    await Promise.all(running)
  }
}
