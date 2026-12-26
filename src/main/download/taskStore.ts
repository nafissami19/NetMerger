import { promises as fs } from 'node:fs'
import path from 'node:path'
import type { DownloadTask } from '../../shared/types'

/** Keeps the download list on disk so it survives restarts and crashes. */
export class TaskStore {
  private readonly file: string
  private queue: Promise<void> = Promise.resolve()
  private lastSaved = ''

  constructor(dir: string) {
    this.file = path.join(dir, 'downloads.json')
  }

  public async load(): Promise<DownloadTask[]> {
    try {
      const parsed = JSON.parse(await fs.readFile(this.file, 'utf8'))
      return Array.isArray(parsed) ? parsed : []
    } catch {
      return []
    }
  }

  public save(tasks: DownloadTask[]): Promise<void> {
    const json = JSON.stringify(tasks)
    this.queue = this.queue.then(async () => {
      if (json === this.lastSaved) return
      try {
        await fs.mkdir(path.dirname(this.file), { recursive: true })
        await fs.writeFile(`${this.file}.tmp`, json)
        await fs.rename(`${this.file}.tmp`, this.file)
        this.lastSaved = json
      } catch (err) {
        console.warn('Could not save the download list:', err)
      }
    })
    return this.queue
  }
}
