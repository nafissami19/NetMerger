import React, { useEffect, useRef, useState } from 'react'
import { AlertCircle, Loader2 } from 'lucide-react'
import type { MediaQuality, ProbeResult } from '../../../shared/types'
import { errorText, findLinks, formatBytes } from '../utils/format'
import { Dialog } from './ui'

const QUALITIES: [MediaQuality, string][] = [
  ['best', 'Best available'],
  ['1080', 'Up to 1080p'],
  ['720', 'Up to 720p'],
  ['audio', 'Audio only (MP3)']
]

interface Item {
  probe?: ProbeResult
  error?: string
  /** Set once the user has typed a name */
  filename?: string
}

interface Props {
  initialText: string
  defaultDir: string
  onClose: () => void
}

export function AddDialog({ initialText, defaultDir, onClose }: Props) {
  const [text, setText] = useState(initialText)
  const [items, setItems] = useState<Record<string, Item>>({})
  const [dir, setDir] = useState(defaultDir)
  const [quality, setQuality] = useState<MediaQuality>('best')
  const [starting, setStarting] = useState(false)
  const requested = useRef(new Set<string>())
  const links = findLinks(text)
  const linksKey = links.join('\n')

  const patch = (url: string, changes: Item) =>
    setItems((all) => ({ ...all, [url]: { ...all[url], ...changes } }))

  // Look links up as they are entered, once typing pauses
  useEffect(() => {
    const timer = setTimeout(() => {
      for (const url of links) {
        if (requested.current.has(url)) continue
        requested.current.add(url)
        window.api.probeUrl(url).then(
          (probe) => patch(url, { probe }),
          (err) => patch(url, { error: errorText(err) })
        )
      }
    }, 350)
    return () => clearTimeout(timer)
  }, [linksKey])

  const usable = links.filter((url) => !items[url]?.error)
  const hasMedia = links.some((url) => items[url]?.probe?.isMediaPlatform)

  const start = async () => {
    if (usable.length === 0 || starting) return
    setStarting(true)
    const results = await Promise.all(
      usable.map((url) =>
        window.api
          .startDownload({ url, destinationDir: dir, filename: items[url]?.filename, quality })
          .then(
            () => true,
            (err) => {
              patch(url, { error: errorText(err) })
              return false
            }
          )
      )
    )
    setStarting(false)
    // Keep only what failed, so it can be corrected without starting the others twice
    if (results.every(Boolean)) onClose()
    else setText(links.filter((url) => !usable.includes(url) || !results[usable.indexOf(url)]).join('\n'))
  }

  return (
    <Dialog
      title="Add downloads"
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn-plain" onClick={onClose}>
            Cancel
          </button>
          <button type="button" className="btn-primary" disabled={usable.length === 0 || starting} onClick={start}>
            {starting && <Loader2 size={14} className="animate-spin" />}
            {usable.length > 1 ? `Download ${usable.length} files` : 'Download'}
          </button>
        </>
      }
    >
      <label className="mb-1.5 block font-medium" htmlFor="links">
        Links
      </label>
      <textarea
        id="links"
        data-autofocus
        rows={Math.min(6, Math.max(2, text.split('\n').length))}
        value={text}
        spellCheck={false}
        placeholder="Paste one or more links to files or videos"
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.shiftKey && usable.length > 0) {
            e.preventDefault()
            void start()
          }
        }}
        className="field h-auto resize-none break-all py-1.5"
      />

      {links.length > 0 && (
        <ul className="mt-3 divide-y divide-line rounded-md border border-line">
          {links.map((url) => (
            <LinkItem
              key={url}
              url={url}
              item={items[url] ?? {}}
              quality={quality}
              onRename={(filename) => patch(url, { filename })}
            />
          ))}
        </ul>
      )}

      {hasMedia && (
        <div className="mt-4">
          <label className="mb-1.5 block font-medium" htmlFor="quality">
            Video quality
          </label>
          <select
            id="quality"
            className="field"
            value={quality}
            onChange={(e) => setQuality(e.target.value as MediaQuality)}
          >
            {QUALITIES.map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </div>
      )}

      <div className="mt-4">
        <span className="mb-1.5 block font-medium">Save to</span>
        <div className="flex gap-2">
          <input className="field text-muted" readOnly value={dir} title={dir} aria-label="Folder" />
          <button
            type="button"
            className="btn-outline"
            onClick={() => void window.api.selectDirectory().then((d) => d && setDir(d))}
          >
            Change
          </button>
        </div>
      </div>
    </Dialog>
  )
}

function LinkItem({
  url,
  item,
  quality,
  onRename
}: {
  url: string
  item: Item
  quality: MediaQuality
  onRename: (filename: string) => void
}) {
  const { probe, error } = item
  if (error) {
    return (
      <li className="px-3 py-2">
        <div className="truncate text-muted" title={url}>
          {url}
        </div>
        <div className="flex gap-1.5 text-critical">
          <AlertCircle size={14} className="mt-[3px] shrink-0" />
          <span className="min-w-0 select-text break-words">{error}</span>
        </div>
      </li>
    )
  }
  if (!probe) {
    return (
      <li className="flex items-center gap-2 px-3 py-2 text-muted">
        <Loader2 size={14} className="shrink-0 animate-spin" />
        <span className="truncate">Checking {url}</span>
      </li>
    )
  }
  const converted = probe.isMediaPlatform && quality !== 'best'
  const facts = [
    converted ? '' : probe.totalBytes > 0 ? formatBytes(probe.totalBytes) : 'Size unknown',
    probe.isMediaPlatform
      ? 'Video, uses one connection'
      : probe.supportsRange
        ? 'Can use all connections'
        : 'Uses one connection. This server can’t send a file in parts.'
  ]
  return (
    <li className="px-3 py-2">
      <input
        aria-label="File name"
        value={item.filename ?? probe.filename}
        onChange={(e) => onRename(e.target.value)}
        className="field -ml-1.5 h-7 border-transparent px-1.5 font-medium hover:border-line"
      />
      <div className="text-xs text-muted">{facts.filter(Boolean).join(' · ')}</div>
      {probe.isWebPage && (
        <div className="mt-0.5 flex gap-1.5 text-xs">
          <AlertCircle size={14} className="mt-[3px] shrink-0" />
          This link opens a web page, not a file. Only the page itself will be saved.
        </div>
      )}
    </li>
  )
}
