import { app, shell, BrowserWindow, ipcMain, nativeTheme, Notification, powerSaveBlocker } from 'electron'
import { join } from 'path'
import { API_METHODS, type DownloadTask } from '../shared/types'
import { createApi } from './api'
import { startApiServer } from './apiServer'
import { DownloadManager } from './download/downloadManager'
import { toView } from './download/view'
import { NetworkManager } from './network/interfaces'
import { SettingsStore } from './settings'

const TITLE_BAR_HEIGHT = 44
const UI_UPDATE_MS = 250

let mainWindow: BrowserWindow | null = null

function sendToWindow(channel: string, payload: unknown) {
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send(channel, payload)
}

function focusWindow() {
  if (!mainWindow) return
  if (mainWindow.isMinimized()) mainWindow.restore()
  mainWindow.show()
  mainWindow.focus()
}

/** Keep in step with --bg and --muted in index.css */
const windowColors = () =>
  nativeTheme.shouldUseDarkColors
    ? { background: '#0f0f10', symbols: '#9c9c9c' }
    : { background: '#f1f2f3', symbols: '#666666' }

const titleBarOverlay = () => {
  const { background, symbols } = windowColors()
  return { color: background, symbolColor: symbols, height: TITLE_BAR_HEIGHT }
}

function createWindow(): void {
  mainWindow = new BrowserWindow({
    width: 1100,
    height: 760,
    minWidth: 860,
    minHeight: 560,
    show: false,
    autoHideMenuBar: true,
    title: 'NetMerger',
    icon: app.isPackaged ? undefined : join(import.meta.dirname, '../../build/icon.png'),
    backgroundColor: windowColors().background,
    titleBarStyle: 'hidden',
    titleBarOverlay: titleBarOverlay(),
    webPreferences: {
      preload: join(import.meta.dirname, '../preload/index.mjs'),
      sandbox: false,
      contextIsolation: true
    }
  })

  mainWindow.on('ready-to-show', () => mainWindow?.show())
  mainWindow.on('closed', () => {
    mainWindow = null
  })
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) shell.openExternal(url)
    return { action: 'deny' }
  })
  // A link dropped outside the page's own drop target must not replace the app
  mainWindow.webContents.on('will-navigate', (event) => event.preventDefault())

  const devUrl = process.env['ELECTRON_RENDERER_URL']
  if (!app.isPackaged && devUrl) mainWindow.loadURL(devUrl)
  else mainWindow.loadFile(join(import.meta.dirname, '../renderer/index.html'))
}

function main() {
  app.setAppUserModelId('com.netmerger.app') // Needed for notifications on Windows

  const storageDir = app.getPath('userData')
  const settings = new SettingsStore(storageDir, {
    downloadDir: app.getPath('downloads'),
    maxActiveDownloads: 3,
    notifyWhenDone: true,
    resumeOnStart: false,
    theme: 'system'
  })
  const network = new NetworkManager(settings)
  const downloads = new DownloadManager(network, {
    storageDir,
    maxActive: () => settings.get().maxActiveDownloads
  })

  const applySettings = () => {
    nativeTheme.themeSource = settings.get().theme
    downloads.startQueued()
  }
  const sendInterfaces = async () => sendToWindow('interfaces', await network.refreshInterfaces())

  let sleepBlocker: number | null = null
  const updateShell = (tasks: DownloadTask[]) => {
    const active = tasks.filter((t) => t.status === 'downloading' || t.status === 'merging')
    if (active.length > 0 && sleepBlocker === null) {
      sleepBlocker = powerSaveBlocker.start('prevent-app-suspension')
    } else if (active.length === 0 && sleepBlocker !== null) {
      powerSaveBlocker.stop(sleepBlocker)
      sleepBlocker = null
    }
    if (!mainWindow || mainWindow.isDestroyed()) return
    const total = active.reduce((sum, t) => sum + t.totalBytes, 0)
    const done = active.reduce((sum, t) => sum + t.downloadedBytes, 0)
    // -1 removes the taskbar bar, above 1 shows it as indeterminate
    mainWindow.setProgressBar(active.length === 0 ? -1 : total > 0 ? Math.min(1, done / total) : 2)
  }

  // Chunks report many times a second; the window needs far fewer updates
  let updatePending = false
  downloads.setOnUpdate(() => {
    if (updatePending) return
    updatePending = true
    setTimeout(() => {
      updatePending = false
      const tasks = downloads.getAllTasks()
      updateShell(tasks)
      sendToWindow(
        'downloads',
        tasks.map((t) => toView(t, settings.knownSlot))
      )
    }, UI_UPDATE_MS)
  })

  downloads.setOnFinished((task) => {
    if (!settings.get().notifyWhenDone || mainWindow?.isFocused() || !Notification.isSupported()) return
    const completed = task.status === 'completed'
    const notification = new Notification({
      title: completed ? 'Download finished' : 'Download failed',
      body: completed ? task.filename : `${task.filename}\n${task.errorMessage}`
    })
    notification.on('click', () => {
      if (completed) shell.showItemInFolder(task.destinationPath)
      else focusWindow()
    })
    notification.show()
  })

  const api = createApi({
    network,
    downloads,
    settings,
    onSettingsChanged: applySettings,
    onInterfacesChanged: sendInterfaces
  })
  for (const method of API_METHODS) {
    ipcMain.handle(`api:${method}`, (_event, ...args) =>
      (api[method] as (...a: unknown[]) => unknown)(...args)
    )
  }
  if (!app.isPackaged) startApiServer(api)

  applySettings()
  nativeTheme.on('updated', () => {
    mainWindow?.setTitleBarOverlay(titleBarOverlay())
    mainWindow?.setBackgroundColor(windowColors().background)
  })
  app.on('second-instance', focusWindow)
  app.on('window-all-closed', async () => {
    await settings.save()
    app.quit()
  })

  setInterval(() => {
    if (mainWindow) void sendInterfaces()
  }, 1000)
  createWindow()
  // The adapters must be known before anything can continue downloading
  void network.refreshInterfaces().then(() => downloads.restore(settings.get().resumeOnStart))
}

if (app.requestSingleInstanceLock()) void app.whenReady().then(main)
else app.quit()
