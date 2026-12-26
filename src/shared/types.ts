export type NetworkInterfaceKind = 'wifi' | 'ethernet' | 'usb' | 'vpn' | 'other'

export interface NetworkInterfaceInfo {
  id: string
  name: string
  description: string
  ip: string
  kind: NetworkInterfaceKind
  /** False when Windows has no internet route through this adapter; undefined when unknown */
  hasInternetRoute?: boolean
  enabled: boolean
  /** Fixed colour slot (1-8) of this adapter, 0 while it has never been used */
  slot: number
  /** Bytes per second, 0 for unlimited */
  limitBps: number
  currentSpeedBps: number
  /** Downloaded through this adapter since the start of the calendar month */
  monthBytes: number
}

export type DownloadStatus = 'queued' | 'downloading' | 'paused' | 'merging' | 'completed' | 'error'

export type MediaQuality = 'best' | '1080' | '720' | 'audio'

export interface ChunkInfo {
  index: number
  start: number
  end: number
  totalBytes: number
  downloadedBytes: number
  status: 'pending' | 'downloading' | 'completed'
  assignedInterfaceId?: string
  /** Name of the last adapter that delivered bytes for this chunk */
  adapter?: string
}

export interface DownloadTask {
  id: string
  /** Where the bytes come from, after redirects */
  url: string
  /** The link the user pasted; yields a fresh `url` when that one expires */
  sourceUrl?: string
  filename: string
  destinationPath: string
  totalBytes: number
  downloadedBytes: number
  status: DownloadStatus
  errorMessage?: string
  supportsRange: boolean
  etag?: string | null
  lastModified?: string | null
  chunks: ChunkInfo[]
  /** Bytes delivered by each adapter, by adapter name */
  adapterBytes?: Record<string, number>
  speedBps: number
  etaSeconds: number | null
  createdAt: number
  completedAt?: number
  isMediaPlatform?: boolean
  quality?: MediaQuality
  thumbnail?: string
}

/** One square of the chunk map */
export interface MapCell {
  /** 0 to 1 */
  fill: number
  active: boolean
  adapter?: string
}

/** What the UI needs of a task. Chunk lists of huge files are too big to send several times a second. */
export type DownloadView = Omit<DownloadTask, 'chunks' | 'etag' | 'lastModified'> & {
  map: MapCell[]
  /** Colour slots of the adapters involved, including ones that are unplugged now */
  slots: Record<string, number>
}

export interface ProbeResult {
  url: string
  filename: string
  totalBytes: number
  supportsRange: boolean
  etag: string | null
  lastModified: string | null
  contentType: string | null
  isWebPage?: boolean
  isMediaPlatform?: boolean
  thumbnail?: string
}

export interface NewDownload {
  url: string
  destinationDir?: string
  filename?: string
  quality?: MediaQuality
}

export interface Settings {
  downloadDir: string
  maxActiveDownloads: number
  notifyWhenDone: boolean
  resumeOnStart: boolean
  theme: 'system' | 'light' | 'dark'
}

/** Everything the UI can ask of the main process. Served over IPC, and over HTTP in development. */
export interface AppApi {
  getInterfaces(): Promise<NetworkInterfaceInfo[]>
  setInterfaceEnabled(id: string, enabled: boolean): Promise<void>
  setInterfaceLimit(id: string, limitBps: number): Promise<void>

  probeUrl(url: string): Promise<ProbeResult>
  startDownload(download: NewDownload): Promise<string>
  getDownloads(): Promise<DownloadView[]>
  pauseDownload(id: string): Promise<void>
  resumeDownload(id: string): Promise<void>
  removeDownload(id: string): Promise<void>
  pauseAll(): Promise<void>
  resumeAll(): Promise<void>
  clearFinished(): Promise<void>
  openFile(id: string): Promise<void>
  showInFolder(id: string): Promise<void>

  getSettings(): Promise<Settings>
  updateSettings(changes: Partial<Settings>): Promise<Settings>
  selectDirectory(): Promise<string | null>
  readClipboard(): Promise<string>
  writeClipboard(text: string): Promise<void>
  getVersions(): Promise<{ app: string; videoEngine: string }>
  updateVideoEngine(): Promise<string>
}

export const API_METHODS: readonly (keyof AppApi)[] = [
  'getInterfaces',
  'setInterfaceEnabled',
  'setInterfaceLimit',
  'probeUrl',
  'startDownload',
  'getDownloads',
  'pauseDownload',
  'resumeDownload',
  'removeDownload',
  'pauseAll',
  'resumeAll',
  'clearFinished',
  'openFile',
  'showInFolder',
  'getSettings',
  'updateSettings',
  'selectDirectory',
  'readClipboard',
  'writeClipboard',
  'getVersions',
  'updateVideoEngine'
]

export interface WindowApi extends AppApi {
  onDownloads(callback: (downloads: DownloadView[]) => void): () => void
  onInterfaces(callback: (interfaces: NetworkInterfaceInfo[]) => void): () => void
}
