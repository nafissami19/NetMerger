import React, { useState } from 'react'
import {
  AlertCircle,
  AppWindow,
  Archive,
  ChevronDown,
  Disc,
  File,
  FileText,
  Film,
  FolderOpen,
  Image,
  Link,
  Music,
  Pause,
  Play,
  RotateCw,
  Trash2
} from 'lucide-react'
import type { DownloadView } from '../../../shared/types'
import { formatBytes, formatDuration, formatSpeed, formatWhen, laneColor } from '../utils/format'
import { ChunkMap } from './ChunkMap'
import { IconButton } from './ui'

const FILE_ICONS: [RegExp, typeof File][] = [
  [/\.(zip|rar|7z|tar|gz|xz|bz2|zst)$/i, Archive],
  [/\.(iso|img|vhdx?)$/i, Disc],
  [/\.(exe|msi|msix|apk)$/i, AppWindow],
  [/\.(mp4|mkv|webm|mov|avi)$/i, Film],
  [/\.(mp3|m4a|opus|flac|wav|ogg)$/i, Music],
  [/\.(png|jpe?g|gif|webp|svg)$/i, Image],
  [/\.(pdf|docx?|xlsx?|pptx?|txt|md|csv|html?)$/i, FileText]
]

interface Props {
  task: DownloadView
  /** Runs an action and shows its error, if any */
  run: (action: Promise<unknown>) => void
}

export function DownloadRow({ task, run }: Props) {
  const [expanded, setExpanded] = useState(false)
  const [confirming, setConfirming] = useState(false)
  const [brokenThumbnail, setBrokenThumbnail] = useState(false)
  const api = window.api
  const done = task.status === 'completed'
  const Icon = FILE_ICONS.find(([pattern]) => pattern.test(task.filename))?.[1] ?? File
  const link = task.sourceUrl ?? task.url
  const shares = Object.entries(task.adapterBytes ?? {}).sort((a, b) => b[1] - a[1])

  const remove = () => {
    // Only unfinished work is lost; removing a finished download keeps the file
    if (!done && task.downloadedBytes > 0 && !confirming) setConfirming(true)
    else run(api.removeDownload(task.id))
  }

  return (
    <li className="group flex gap-3.5 px-5 py-3.5">
      <div className="flex h-10 w-10 shrink-0 items-center justify-center overflow-hidden rounded-md bg-hover text-muted">
        {task.thumbnail && !brokenThumbnail ? (
          <img
            src={task.thumbnail}
            alt=""
            className="h-full w-full object-cover"
            onError={() => setBrokenThumbnail(true)}
          />
        ) : (
          <Icon size={20} strokeWidth={1.75} />
        )}
      </div>

      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-3">
          <div className="min-w-0 flex-1">
            <div className="truncate font-semibold" title={task.filename}>
              {task.filename}
            </div>
            <StatusLine task={task} />
          </div>

          {confirming ? (
            <div className="flex items-center gap-1">
              <span className="mr-1">Discard {formatBytes(task.downloadedBytes)}?</span>
              <button type="button" className="btn-outline" autoFocus onClick={() => setConfirming(false)}>
                Keep
              </button>
              <button type="button" className="btn-plain text-critical" onClick={remove}>
                Discard
              </button>
            </div>
          ) : (
            <div className="flex items-center">
              {(task.status === 'downloading' || task.status === 'queued') && (
                <IconButton label="Pause" onClick={() => run(api.pauseDownload(task.id))}>
                  <Pause size={16} />
                </IconButton>
              )}
              {task.status === 'paused' && (
                <IconButton label="Resume" onClick={() => run(api.resumeDownload(task.id))}>
                  <Play size={16} />
                </IconButton>
              )}
              {task.status === 'error' && (
                <IconButton label="Try again" onClick={() => run(api.resumeDownload(task.id))}>
                  <RotateCw size={16} />
                </IconButton>
              )}
              {done && (
                <>
                  <button type="button" className="btn-plain" onClick={() => run(api.openFile(task.id))}>
                    Open
                  </button>
                  <IconButton label="Show in folder" onClick={() => run(api.showInFolder(task.id))}>
                    <FolderOpen size={16} />
                  </IconButton>
                </>
              )}
              <IconButton label="Copy link" onClick={() => run(api.writeClipboard(link))}>
                <Link size={16} />
              </IconButton>
              <IconButton
                label={done ? 'Remove from list (keeps the file)' : 'Cancel download'}
                onClick={remove}
              >
                <Trash2 size={16} />
              </IconButton>
              <IconButton
                label={expanded ? 'Hide details' : 'Show details'}
                aria-expanded={expanded}
                onClick={() => setExpanded(!expanded)}
              >
                <ChevronDown size={16} className={expanded ? 'rotate-180' : ''} />
              </IconButton>
            </div>
          )}
        </div>

        {!done && !(task.status === 'error' && task.downloadedBytes === 0) && (
          <div className="mt-2">
            {task.map.length > 0 ? (
              <ChunkMap cells={task.map} slots={task.slots} expanded={expanded} />
            ) : (
              <div className="h-2 overflow-hidden rounded bg-track">
                {task.status === 'downloading' && <div className="sweep h-full w-1/4 bg-control" />}
              </div>
            )}
          </div>
        )}

        {expanded && (
          <dl className="mt-3 grid grid-cols-[max-content_1fr] gap-x-4 gap-y-1 text-xs [&_dd]:min-w-0 [&_dd]:truncate [&_dd]:select-text [&_dt]:text-muted">
            {shares.length > 0 && (
              <>
                <dt>Downloaded over</dt>
                <dd className="flex flex-wrap gap-x-4">
                  {shares.map(([name, bytes]) => (
                    <span key={name} className="inline-flex items-center gap-1.5">
                      <span
                        className="h-2.5 w-2.5 rounded-sm"
                        style={{ background: laneColor(task.slots[name]) }}
                      />
                      {name} {formatBytes(bytes)}
                    </span>
                  ))}
                </dd>
              </>
            )}
            {!task.isMediaPlatform && !task.supportsRange && (
              <>
                <dt>Connections</dt>
                <dd>One only. This server can’t send a file in parts.</dd>
              </>
            )}
            <dt>Saved to</dt>
            <dd title={task.destinationPath}>{task.destinationPath}</dd>
            <dt>Link</dt>
            <dd title={link}>{link}</dd>
          </dl>
        )}
      </div>
    </li>
  )
}

function StatusLine({ task }: { task: DownloadView }) {
  if (task.status === 'error') {
    return (
      <div className="flex items-center gap-1.5 text-critical">
        <AlertCircle size={14} className="shrink-0" />
        <span className="truncate" title={task.errorMessage}>
          {task.errorMessage}
        </span>
      </div>
    )
  }
  const known = task.totalBytes > 0
  const progress = known
    ? `${formatBytes(task.downloadedBytes)} of ${formatBytes(task.totalBytes)}`
    : task.downloadedBytes > 0
      ? formatBytes(task.downloadedBytes)
      : ''
  const parts: Record<typeof task.status, string[]> = {
    queued: ['Waiting for another download to finish', task.downloadedBytes > 0 ? progress : ''],
    downloading:
      task.downloadedBytes > 0 || task.speedBps > 0
        ? [
            known ? `${Math.floor((task.downloadedBytes / task.totalBytes) * 100)}%` : '',
            progress,
            formatSpeed(task.speedBps),
            task.etaSeconds !== null ? `${formatDuration(task.etaSeconds)} left` : ''
          ]
        : ['Connecting…'],
    merging: ['Putting the file together…'],
    paused: ['Paused', progress],
    completed: [formatBytes(task.totalBytes), task.completedAt ? formatWhen(task.completedAt) : '']
  }
  return (
    <div className="truncate tabular-nums text-muted">{parts[task.status].filter(Boolean).join(' · ')}</div>
  )
}
