import path from 'node:path'
import type { Settings } from '../shared/types'
import { JsonFile } from './jsonFile'

export interface AdapterPrefs {
  /** Set once the user has switched the adapter on or off by hand */
  enabled?: boolean
  limitBps?: number
  slot?: number
}

interface Stored {
  settings: Partial<Settings>
  /** By adapter name, which survives a change of IP address */
  adapters: Record<string, AdapterPrefs>
  usage: { month: string; bytes: Record<string, number> }
}

const COLOR_SLOTS = 8

const currentMonth = () => {
  const now = new Date()
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`
}

export class SettingsStore {
  private readonly file: JsonFile<Stored>
  private readonly data: Stored

  constructor(
    storageDir: string,
    private readonly defaults: Settings
  ) {
    this.file = new JsonFile(path.join(storageDir, 'settings.json'))
    const stored = this.file.read()
    this.data = {
      settings: stored?.settings ?? {},
      adapters: stored?.adapters ?? {},
      usage: stored?.usage ?? { month: currentMonth(), bytes: {} }
    }
  }

  public get(): Settings {
    return { ...this.defaults, ...this.data.settings }
  }

  public update(changes: Partial<Settings>): Settings {
    const s = this.data.settings
    if (typeof changes.downloadDir === 'string' && path.isAbsolute(changes.downloadDir)) {
      s.downloadDir = changes.downloadDir
    }
    if (Number.isFinite(changes.maxActiveDownloads)) {
      s.maxActiveDownloads = Math.min(10, Math.max(1, Math.round(changes.maxActiveDownloads!)))
    }
    if (typeof changes.notifyWhenDone === 'boolean') s.notifyWhenDone = changes.notifyWhenDone
    if (typeof changes.resumeOnStart === 'boolean') s.resumeOnStart = changes.resumeOnStart
    if (changes.theme && ['system', 'light', 'dark'].includes(changes.theme)) s.theme = changes.theme
    void this.save()
    return this.get()
  }

  public adapter(name: string): AdapterPrefs {
    return this.data.adapters[name] ?? {}
  }

  public updateAdapter(name: string, changes: AdapterPrefs) {
    this.data.adapters[name] = { ...this.data.adapters[name], ...changes }
    void this.save()
  }

  /** The colour slot an adapter was given earlier, or 0 */
  public knownSlot = (name: string): number => this.adapter(name).slot ?? 0

  /**
   * The colour slot of an adapter. Once given it never changes, so an adapter keeps its colour
   * when others come and go. `present` are the adapters visible right now.
   */
  public slotFor(name: string, present: string[]): number {
    const own = this.adapter(name).slot
    if (own) return own
    const slotsOf = (names: string[]) => new Set(names.map((n) => this.adapter(n).slot))
    const free = (taken: Set<number | undefined>) => {
      for (let s = 1; s <= COLOR_SLOTS; s++) if (!taken.has(s)) return s
      return 0
    }
    const slot = free(slotsOf(Object.keys(this.data.adapters))) || free(slotsOf(present))
    if (slot) this.updateAdapter(name, { slot })
    return slot
  }

  public addUsage(name: string, bytes: number) {
    this.rollMonth()
    this.data.usage.bytes[name] = (this.data.usage.bytes[name] ?? 0) + bytes
  }

  public monthUsage(name: string): number {
    this.rollMonth()
    return this.data.usage.bytes[name] ?? 0
  }

  private rollMonth() {
    const month = currentMonth()
    if (this.data.usage.month !== month) this.data.usage = { month, bytes: {} }
  }

  public save(): Promise<void> {
    return this.file.save(this.data)
  }
}
