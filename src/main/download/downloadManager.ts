import { promises as fs, createReadStream, createWriteStream, existsSync } from 'node:fs'
import path from 'node:path'
import { pipeline } from 'node:stream/promises'
import { app } from 'electron'
import type { ChunkInfo, DownloadTask } from '../../shared/types'
import type { NetworkManager } from '../network/interfaces'
import { RangeIgnoredError } from './chunkDownloader'
import { sanitizeFilename, uniquePath } from './filenames'
import { downloadMedia } from './mediaExtractor'
import { probeUrl } from './probe'
import { TaskStore } from './taskStore'
import { partPath, syncChunksWithDisk, transferChunks } from './transfer'

const CHUNK_SIZE = 8 * 1024 * 1024 // 8 MB default chunk size

function planChunks(totalBytes: number, ranged: boolean): ChunkInfo[] {
  if (!ranged || totalBytes <= 0) {
    // Single chunk fallback for media platforms or servers that don't support range
    return [
      {
        index: 0,
        start: 0,
        end: Math.max(0, totalBytes - 1),
        totalBytes,
        downloadedBytes: 0,
        status: 'pending'
      }
    ]
  }
  // For small files (< 16 MB), use smaller chunks to utilize multiple interfaces
  const size =
    totalBytes < 2 * CHUNK_SIZE ? Math.max(1024 * 1024, Math.ceil(totalBytes / 4)) : CHUNK_SIZE
  const chunks: ChunkInfo[] = []
  for (let start = 0; start < totalBytes; start += size) {
    const end = Math.min(start + size, totalBytes) - 1
    chunks.push({
      index: chunks.length,
      start,
      end,
      totalBytes: end - start + 1,
      downloadedBytes: 0,
      status: 'pending'
    })
  }
  return chunks
}

export class DownloadManager {
  private tasks: Map<string, DownloadTask> = new Map()
  private abortControllers: Map<string, AbortController> = new Map()
  /** The current run of each task, so a new one never overlaps the one it replaces. */
  private runs: Map<string, Promise<void>> = new Map()
  private speedSamples: Map<string, { bytes: number; lastTime: number }> = new Map()
  private onUpdateCallback?: (tasks: DownloadTask[]) => void
  private readonly storageDir: string
  private readonly store: TaskStore

  constructor(
    private networkManager: NetworkManager,
    storageDir?: string
  ) {
    this.storageDir = storageDir || app.getPath('userData')
    this.store = new TaskStore(this.storageDir)
    this.startGlobalSpeedTicker()
  }

  public setOnUpdate(cb: (tasks: DownloadTask[]) => void) {
    this.onUpdateCallback = cb
  }

  private notify() {
    this.onUpdateCallback?.(this.getAllTasks())
  }

  /** Call whenever a task is added, removed or changes status. */
  private commit() {
    this.notify()
    void this.store.save(this.getAllTasks())
  }

  public getAllTasks(): DownloadTask[] {
    return Array.from(this.tasks.values())
  }

  public getTask(id: string): DownloadTask | undefined {
    return this.tasks.get(id)
  }

  /** Brings back the downloads of the previous session. Unfinished ones come back paused. */
  public async restore(): Promise<void> {
    for (const task of await this.store.load()) {
      if (this.tasks.has(task.id)) continue
      if (task.status !== 'completed' && task.status !== 'error') task.status = 'paused'
      task.speedBps = 0
      task.etaSeconds = null
      if (task.status !== 'completed' && !task.isMediaPlatform) {
        await syncChunksWithDisk(task, this.tempDir(task.id))
      }
      this.tasks.set(task.id, task)
      this.speedSamples.set(task.id, { bytes: 0, lastTime: Date.now() })
    }
    this.notify()
  }

  private startGlobalSpeedTicker() {
    setInterval(() => {
      const now = Date.now()
      for (const task of this.tasks.values()) {
        if (task.status !== 'downloading') {
          task.speedBps = 0
          task.etaSeconds = null
          continue
        }
        // yt-dlp reports its own speed
        if (task.isMediaPlatform) continue
        const sample = this.speedSamples.get(task.id)
        if (!sample) continue
        const seconds = (now - sample.lastTime) / 1000
        if (seconds < 0.8) continue
        task.speedBps = Math.round(sample.bytes / seconds)
        sample.bytes = 0
        sample.lastTime = now
        task.etaSeconds =
          task.speedBps > 0 && task.totalBytes > 0
            ? Math.round(Math.max(0, task.totalBytes - task.downloadedBytes) / task.speedBps)
            : null
      }
      this.notify()
    }, 1000).unref()
  }

  public async createDownload(
    url: string,
    filename: string,
    totalBytes: number,
    destinationDir: string,
    supportsRange: boolean,
    etag: string | null = null,
    lastModified: string | null = null,
    isMediaPlatform = false,
    thumbnail?: string,
    sourceUrl = url
  ): Promise<string> {
    const id = `dl_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`
    const dir =
      destinationDir && path.isAbsolute(destinationDir) ? destinationDir : app.getPath('downloads')
    const destinationPath = this.freePath(dir, sanitizeFilename(filename))

    const task: DownloadTask = {
      id,
      url,
      sourceUrl,
      filename: path.basename(destinationPath),
      destinationPath,
      totalBytes,
      downloadedBytes: 0,
      status: 'idle',
      supportsRange,
      etag,
      lastModified,
      chunks: planChunks(totalBytes, supportsRange && !isMediaPlatform),
      speedBps: 0,
      etaSeconds: null,
      createdAt: Date.now(),
      isMediaPlatform,
      thumbnail
    }

    this.tasks.set(id, task)
    this.speedSamples.set(id, { bytes: 0, lastTime: Date.now() })
    this.start(task)
    return id
  }

  /** A path no existing file and no other unfinished download is using. */
  private freePath(dir: string, filename: string, ownerId?: string): string {
    return uniquePath(dir, filename, (candidate) =>
      this.getAllTasks().some(
        (t) =>
          t.id !== ownerId &&
          t.status !== 'completed' &&
          t.destinationPath.toLowerCase() === candidate.toLowerCase()
      )
    )
  }

  private tempDir(taskId: string): string {
    return path.join(this.storageDir, 'downloads', taskId)
  }

  private start(task: DownloadTask, resuming = false) {
    const abort = new AbortController()
    const previous = this.runs.get(task.id)
    this.abortControllers.set(task.id, abort)
    task.status = 'downloading'
    task.errorMessage = undefined
    this.commit()

    const run = (async () => {
      await previous
      if (abort.signal.aborted) return
      try {
        if (task.isMediaPlatform) await this.runMedia(task, abort.signal)
        else await this.runDirect(task, abort.signal, resuming)
        if (abort.signal.aborted) return
        task.status = 'completed'
      } catch (err: any) {
        if (abort.signal.aborted) return
        task.status = 'error'
        task.errorMessage = err?.message || 'Download failed'
      }
      task.speedBps = 0
      task.etaSeconds = null
      this.commit()
    })()
    this.runs.set(task.id, run)
  }

  private async runMedia(task: DownloadTask, signal: AbortSignal) {
    const iface = await this.pickMediaInterface()
    await fs.mkdir(path.dirname(task.destinationPath), { recursive: true })
    const chunk = task.chunks[0]
    chunk.status = 'downloading'
    chunk.assignedInterfaceId = iface.id
    chunk.assignedColor = iface.color

    let counted = 0
    const finalPath = await downloadMedia(
      task.url,
      task.destinationPath,
      (prog) => {
        if (signal.aborted) return
        if (prog.downloadedBytes > counted) {
          // The first report after a resume includes bytes from the earlier session
          if (counted > 0) this.networkManager.recordBytes(iface.id, prog.downloadedBytes - counted)
          counted = prog.downloadedBytes
        }
        task.downloadedBytes = chunk.downloadedBytes = prog.downloadedBytes
        task.totalBytes = chunk.totalBytes = Math.max(prog.totalBytes, prog.downloadedBytes)
        task.speedBps = prog.speedBps
        task.etaSeconds = prog.etaSeconds
        this.notify()
      },
      signal,
      iface.ip
    )

    const { size } = await fs.stat(finalPath)
    task.destinationPath = finalPath
    task.filename = path.basename(finalPath)
    task.downloadedBytes = task.totalBytes = size
    chunk.downloadedBytes = chunk.totalBytes = size
    chunk.status = 'completed'
  }

  private async pickMediaInterface() {
    if (this.networkManager.getActiveInterfaces().length === 0) {
      await this.networkManager.refreshInterfaces()
    }
    const iface = this.networkManager.getActiveInterfaces()[0]
    if (!iface) throw new Error('No network adapter is enabled. Switch one on and retry.')
    return iface
  }

  private async runDirect(task: DownloadTask, signal: AbortSignal, resuming: boolean) {
    const tempDir = this.tempDir(task.id)
    await fs.mkdir(tempDir, { recursive: true })
    if (resuming) await this.revalidate(task, tempDir)
    if (signal.aborted) return
    await syncChunksWithDisk(task, tempDir)

    const hooks = {
      getInterfaces: () => this.networkManager.getActiveInterfaces(),
      onBytes: (interfaceId: string, bytes: number) => {
        const sample = this.speedSamples.get(task.id)
        if (sample) sample.bytes += bytes
        this.networkManager.recordBytes(interfaceId, bytes)
      },
      onChange: () => this.notify()
    }

    try {
      await transferChunks(task, tempDir, signal, hooks)
    } catch (err) {
      if (!(err instanceof RangeIgnoredError) || signal.aborted) throw err
      // The server only pretended to support ranges: start over as a single stream
      task.supportsRange = false
      await this.resetParts(task, tempDir)
      await transferChunks(task, tempDir, signal, hooks)
    }
    if (signal.aborted) return
    await this.mergeChunks(task, tempDir, signal)
  }

  private async resetParts(task: DownloadTask, tempDir: string) {
    await fs.rm(tempDir, { recursive: true, force: true, maxRetries: 5 })
    await fs.mkdir(tempDir, { recursive: true })
    task.chunks = planChunks(task.totalBytes, task.supportsRange)
    task.downloadedBytes = 0
  }

  /** Before continuing an old download, makes sure the remote file is still the same one. */
  private async revalidate(task: DownloadTask, tempDir: string) {
    let probe
    try {
      probe = await probeUrl(task.sourceUrl || task.url)
    } catch {
      return // Offline or refused: the transfer itself reports a proper error
    }
    const differs = (a?: string | null, b?: string | null) => (a && b ? a !== b : null)
    const etagDiffers = differs(task.etag, probe.etag)
    const dateDiffers = differs(task.lastModified, probe.lastModified)
    // Mirrors often disagree on ETags for identical files, so the date wins when there is one
    const changed =
      (probe.totalBytes > 0 && probe.totalBytes !== task.totalBytes) || (dateDiffers ?? etagDiffers)

    task.url = probe.url
    task.etag = probe.etag
    task.lastModified = probe.lastModified
    if (changed) {
      task.totalBytes = probe.totalBytes
      task.supportsRange = probe.supportsRange
      await this.resetParts(task, tempDir)
    }
  }

  private async mergeChunks(task: DownloadTask, tempDir: string, signal: AbortSignal) {
    task.status = 'merging'
    this.commit()

    const dir = path.dirname(task.destinationPath)
    await fs.mkdir(dir, { recursive: true })
    // Assemble under a temporary name so a half-written file never looks finished
    const assembling = `${task.destinationPath}.${task.id}.tmp`
    try {
      const readParts = async function* () {
        for (const chunk of task.chunks) yield* createReadStream(partPath(tempDir, chunk.index))
      }
      await pipeline(readParts, createWriteStream(assembling), { signal })

      const { size } = await fs.stat(assembling)
      if (task.supportsRange && task.totalBytes > 0 && size !== task.totalBytes) {
        throw new Error(`expected ${task.totalBytes} bytes but got ${size}`)
      }
      if (existsSync(task.destinationPath)) {
        task.destinationPath = this.freePath(dir, task.filename, task.id)
        task.filename = path.basename(task.destinationPath)
      }
      await fs.rename(assembling, task.destinationPath)
      task.totalBytes = task.downloadedBytes = size
      if (task.chunks.length === 1) task.chunks[0].totalBytes = task.chunks[0].downloadedBytes = size
    } catch (err: any) {
      await fs.rm(assembling, { force: true, maxRetries: 5 }).catch(() => {})
      throw new Error(`Merge failed: ${err.message}`)
    }
    await fs.rm(tempDir, { recursive: true, force: true, maxRetries: 5 }).catch(() => {})
  }

  public async pauseDownload(id: string) {
    const task = this.tasks.get(id)
    if (!task || task.status !== 'downloading') return

    task.status = 'paused'
    task.speedBps = 0
    task.etaSeconds = null
    this.abortControllers.get(id)?.abort()
    this.commit()
  }

  public async resumeDownload(id: string) {
    const task = this.tasks.get(id)
    if (!task || (task.status !== 'paused' && task.status !== 'error')) return
    this.start(task, true)
  }

  public async cancelDownload(id: string) {
    const task = this.tasks.get(id)
    if (!task) return

    const wasCompleted = task.status === 'completed'
    this.abortControllers.get(id)?.abort()
    this.tasks.delete(id)
    this.abortControllers.delete(id)
    this.speedSamples.delete(id)
    this.commit()

    // Wait until the files are closed; Windows cannot delete open ones
    await this.runs.get(id)
    this.runs.delete(id)
    await fs.rm(this.tempDir(id), { recursive: true, force: true, maxRetries: 5 }).catch(() => {})
    if (task.isMediaPlatform && !wasCompleted) await this.removeMediaLeftovers(task)
  }

  /** Deletes yt-dlp's intermediates: `name.f137.mp4`, `name.mp4.part`, `name.mp4.ytdl`, ... */
  private async removeMediaLeftovers(task: DownloadTask) {
    const { dir, name } = path.parse(task.destinationPath)
    const files = await fs.readdir(dir).catch(() => [] as string[])
    for (const file of files) {
      if (!file.startsWith(`${name}.`)) continue
      const rest = file.slice(name.length)
      if (/\.(part|ytdl)$|\.part-Frag\d+|^\.f[\w-]+\.\w+$|^\.temp\.\w+$/.test(rest)) {
        await fs.rm(path.join(dir, file), { force: true, maxRetries: 5 }).catch(() => {})
      }
    }
  }
}
