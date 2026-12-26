import { promises as fs, readFileSync } from 'node:fs'
import path from 'node:path'

/** A JSON file that is replaced atomically, with writes in order and unchanged content skipped. */
export class JsonFile<T> {
  private queue: Promise<void> = Promise.resolve()
  private lastSaved = ''

  constructor(private readonly file: string) {}

  public read(): T | null {
    try {
      return JSON.parse(readFileSync(this.file, 'utf8')) as T
    } catch {
      return null
    }
  }

  public save(value: T): Promise<void> {
    const json = JSON.stringify(value)
    this.queue = this.queue.then(async () => {
      if (json === this.lastSaved) return
      try {
        await fs.mkdir(path.dirname(this.file), { recursive: true })
        await fs.writeFile(`${this.file}.tmp`, json)
        await fs.rename(`${this.file}.tmp`, this.file)
        this.lastSaved = json
      } catch (err) {
        console.warn(`Could not save ${this.file}:`, err)
      }
    })
    return this.queue
  }
}
