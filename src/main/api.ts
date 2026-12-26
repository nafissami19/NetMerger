import { app, BrowserWindow, clipboard, dialog, shell } from 'electron'
import type { AppApi, ProbeResult } from '../shared/types'
import type { DownloadManager } from './download/downloadManager'
import { getYtDlpVersion, updateYtDlp } from './download/mediaExtractor'
import { probeUrl } from './download/probe'
import { toView } from './download/view'
import type { NetworkManager } from './network/interfaces'
import type { SettingsStore } from './settings'

const PROBE_REUSE_MS = 5 * 60 * 1000

interface Deps {
  network: NetworkManager
  downloads: DownloadManager
  settings: SettingsStore
  onSettingsChanged: () => void
  onInterfacesChanged: () => Promise<void>
}

export function createApi(deps: Deps): AppApi {
  const { network, downloads, settings } = deps

  // The add dialog inspects a link moments before starting it; asking twice is slow for videos
  const probes = new Map<string, { at: number; result: Promise<ProbeResult> }>()
  const probe = (url: string): Promise<ProbeResult> => {
    for (const [key, p] of probes) if (Date.now() - p.at > PROBE_REUSE_MS) probes.delete(key)
    const known = probes.get(url)
    if (known) return known.result
    const result = probeUrl(url)
    probes.set(url, { at: Date.now(), result })
    result.catch(() => probes.delete(url))
    return result
  }

  const pathOf = (id: string) => {
    const task = downloads.getTask(id)
    if (!task || task.status !== 'completed') throw new Error('That download is not finished')
    return task.destinationPath
  }

  return {
    getInterfaces: () => network.refreshInterfaces(),
    setInterfaceEnabled: async (id, enabled) => {
      network.setEnabled(id, Boolean(enabled))
      await deps.onInterfacesChanged()
    },
    setInterfaceLimit: async (id, limitBps) => {
      network.setLimit(id, limitBps)
      await deps.onInterfacesChanged()
    },

    probeUrl: (url) => probe(String(url).trim()),
    startDownload: async ({ url, destinationDir, filename, quality }) => {
      const sourceUrl = String(url).trim()
      const result = await probe(sourceUrl)
      return downloads.createDownload({
        probe: result,
        sourceUrl,
        filename: filename?.trim() || result.filename,
        destinationDir: destinationDir || settings.get().downloadDir,
        quality: result.isMediaPlatform ? quality : undefined
      })
    },
    getDownloads: async () => downloads.getAllTasks().map((t) => toView(t, settings.knownSlot)),
    pauseDownload: (id) => downloads.pauseDownload(id),
    resumeDownload: (id) => downloads.resumeDownload(id),
    removeDownload: (id) => downloads.cancelDownload(id),
    pauseAll: () => downloads.pauseAll(),
    resumeAll: () => downloads.resumeAll(),
    clearFinished: () => downloads.clearFinished(),
    openFile: async (id) => {
      const problem = await shell.openPath(pathOf(id))
      if (problem) throw new Error('The file could not be opened. It may have been moved or deleted.')
    },
    showInFolder: async (id) => shell.showItemInFolder(pathOf(id)),

    getSettings: async () => settings.get(),
    updateSettings: async (changes) => {
      const updated = settings.update(changes)
      deps.onSettingsChanged()
      return updated
    },
    selectDirectory: async () => {
      const options = {
        defaultPath: settings.get().downloadDir,
        properties: ['openDirectory' as const, 'createDirectory' as const]
      }
      const window = BrowserWindow.getAllWindows()[0]
      const { canceled, filePaths } = window
        ? await dialog.showOpenDialog(window, options)
        : await dialog.showOpenDialog(options)
      return canceled ? null : filePaths[0]
    },
    readClipboard: async () => clipboard.readText(),
    writeClipboard: async (text) => clipboard.writeText(String(text)),
    getVersions: async () => ({
      app: app.getVersion(),
      videoEngine: await getYtDlpVersion().catch(() => 'unavailable')
    }),
    updateVideoEngine: () => updateYtDlp()
  }
}
