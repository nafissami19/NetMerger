import React, { useCallback, useEffect, useState } from 'react'
import { Plus, Settings as SettingsIcon } from 'lucide-react'
import type { DownloadView, NetworkInterfaceInfo, Settings } from '../../shared/types'
import icon from '../../../build/icon.png'
import { AddDialog } from './components/AddDialog'
import { DownloadRow } from './components/DownloadRow'
import { MergePanel } from './components/MergePanel'
import { SettingsDialog } from './components/SettingsDialog'
import { HISTORY_SECONDS, type Sample } from './components/ThroughputChart'
import { IconButton } from './components/ui'
import { errorText, findLinks } from './utils/format'

type Filter = 'all' | 'active' | 'completed'

const FILTERS: [Filter, string, string][] = [
  ['all', 'All', 'Paste a link anywhere in this window, or drop one here.'],
  ['active', 'In progress', 'Nothing is downloading right now.'],
  ['completed', 'Finished', 'Finished downloads will be listed here.']
]
const matches = (filter: Filter, d: DownloadView) =>
  filter === 'all' || (filter === 'completed') === (d.status === 'completed')

const isTyping = () => document.activeElement?.matches('input, textarea, select') ?? false

export default function App() {
  const [downloads, setDownloads] = useState<DownloadView[]>([])
  const [interfaces, setInterfaces] = useState<NetworkInterfaceInfo[]>([])
  const [history, setHistory] = useState<Sample[]>([])
  const [settings, setSettings] = useState<Settings | null>(null)
  const [filter, setFilter] = useState<Filter>('all')
  const [addText, setAddText] = useState<string | null>(null)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [notice, setNotice] = useState('')

  useEffect(() => {
    const { api } = window
    void api.getDownloads().then(setDownloads)
    void api.getInterfaces().then(setInterfaces)
    void api.getSettings().then(setSettings)
    const stopDownloads = api.onDownloads(setDownloads)
    const stopInterfaces = api.onInterfaces((list) => {
      setInterfaces(list)
      const sample = Object.fromEntries(list.map((i) => [i.id, i.enabled ? i.currentSpeedBps : 0]))
      setHistory((h) => [...h, sample].slice(-HISTORY_SECONDS))
    })
    return () => {
      stopDownloads()
      stopInterfaces()
    }
  }, [])

  const run = useCallback((action: Promise<unknown>) => {
    action.then(
      () => setNotice(''),
      (err) => setNotice(errorText(err))
    )
  }, [])

  useEffect(() => {
    if (!notice) return
    const timer = setTimeout(() => setNotice(''), 6000)
    return () => clearTimeout(timer)
  }, [notice])

  /** Opens the dialog, filled in when the clipboard holds nothing but links. */
  const openAdd = useCallback(async () => {
    const clip = (await window.api.readClipboard().catch(() => '')).trim()
    const onlyLinks = clip !== '' && clip.split(/\s+/).every((word) => /^https?:\/\/\S+$/i.test(word))
    setAddText(onlyLinks ? clip : '')
  }, [])

  const dialogOpen = addText !== null || settingsOpen
  useEffect(() => {
    const addFrom = (data: DataTransfer | null) => {
      const links = findLinks(data?.getData('text/uri-list') || data?.getData('text') || '')
      if (links.length > 0 && !dialogOpen) setAddText(links.join('\n'))
    }
    const onPaste = (e: ClipboardEvent) => {
      if (!isTyping()) addFrom(e.clipboardData)
    }
    const onDrop = (e: DragEvent) => {
      if (isTyping() && dialogOpen) return
      e.preventDefault()
      addFrom(e.dataTransfer)
    }
    const onDragOver = (e: DragEvent) => e.preventDefault()
    const onKey = (e: KeyboardEvent) => {
      if (e.ctrlKey && e.key.toLowerCase() === 'n' && !dialogOpen) {
        e.preventDefault()
        void openAdd()
      }
    }
    window.addEventListener('paste', onPaste)
    window.addEventListener('drop', onDrop)
    window.addEventListener('dragover', onDragOver)
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('paste', onPaste)
      window.removeEventListener('drop', onDrop)
      window.removeEventListener('dragover', onDragOver)
      window.removeEventListener('keydown', onKey)
    }
  }, [dialogOpen, openAdd])

  const shown = downloads.filter((d) => matches(filter, d)).sort((a, b) => b.createdAt - a.createdAt)
  const canPause = downloads.some((d) => d.status === 'downloading' || d.status === 'queued')
  const canResume = downloads.some((d) => d.status === 'paused')
  const canClear = downloads.some((d) => d.status === 'completed')

  return (
    <div className="flex h-full flex-col">
      {/* The right padding keeps clear of the native window buttons */}
      <header className="drag-region flex h-11 shrink-0 items-center gap-2 pl-5 pr-[146px]">
        <img src={icon} alt="" className="h-5 w-5" />
        <h1 className="font-semibold">NetMerger</h1>
        <div className="no-drag ml-auto">
          <IconButton label="Settings" onClick={() => setSettingsOpen(true)}>
            <SettingsIcon size={16} />
          </IconButton>
        </div>
      </header>

      <main className="min-h-0 flex-1 overflow-y-auto px-5 pb-5">
        <div className="mx-auto max-w-[1400px]">
          <MergePanel interfaces={interfaces} history={history} />

          <div className="sticky top-0 z-20 flex items-center gap-1 bg-bg py-3">
            <div role="tablist" aria-label="Show downloads" className="mr-auto flex gap-1">
              {FILTERS.map(([value, label]) => {
                const count = downloads.filter((d) => matches(value, d)).length
                return (
                  <button
                    key={value}
                    type="button"
                    role="tab"
                    aria-selected={filter === value}
                    onClick={() => setFilter(value)}
                    className={`btn ${filter === value ? 'bg-panel text-ink' : 'text-muted hover:text-ink'}`}
                  >
                    {label}
                    {count > 0 && <span className="tabular-nums text-muted">{count}</span>}
                  </button>
                )
              })}
            </div>
            {canClear && (
              <button type="button" className="btn text-muted hover:text-ink" onClick={() => run(window.api.clearFinished())}>
                Clear finished
              </button>
            )}
            {canResume && (
              <button type="button" className="btn text-muted hover:text-ink" onClick={() => run(window.api.resumeAll())}>
                Resume all
              </button>
            )}
            {canPause && (
              <button type="button" className="btn text-muted hover:text-ink" onClick={() => run(window.api.pauseAll())}>
                Pause all
              </button>
            )}
            <button type="button" className="btn-primary ml-2" title="Ctrl+N" onClick={() => void openAdd()}>
              <Plus size={16} />
              Add downloads
            </button>
          </div>

          {shown.length > 0 ? (
            <ul className="divide-y divide-line rounded-xl bg-panel">
              {shown.map((task) => (
                <DownloadRow key={task.id} task={task} run={run} />
              ))}
            </ul>
          ) : (
            <p className="rounded-xl border border-dashed border-control px-5 py-14 text-center text-muted">
              {FILTERS.find(([value]) => value === filter)![2]}
            </p>
          )}
        </div>
      </main>

      {notice && (
        <div role="alert" className="fixed bottom-5 left-1/2 z-30 max-w-lg -translate-x-1/2 rounded-md bg-ink px-4 py-2 text-on-ink shadow-lg">
          {notice}
        </div>
      )}

      {addText !== null && settings && (
        <AddDialog initialText={addText} defaultDir={settings.downloadDir} onClose={() => setAddText(null)} />
      )}
      {settingsOpen && settings && (
        <SettingsDialog
          settings={settings}
          onChange={(changes) =>
            void window.api.updateSettings(changes).then(setSettings, (err) => setNotice(errorText(err)))
          }
          onClose={() => setSettingsOpen(false)}
        />
      )}
    </div>
  )
}
