import React, { useEffect, useState } from 'react'
import { Loader2 } from 'lucide-react'
import type { Settings } from '../../../shared/types'
import { errorText } from '../utils/format'
import { Dialog, Switch } from './ui'

interface Props {
  settings: Settings
  onChange: (changes: Partial<Settings>) => void
  onClose: () => void
}

export function SettingsDialog({ settings, onChange, onClose }: Props) {
  const [versions, setVersions] = useState<{ app: string; videoEngine: string } | null>(null)
  const [updating, setUpdating] = useState(false)
  const [updateResult, setUpdateResult] = useState('')

  useEffect(() => {
    void window.api.getVersions().then(setVersions, () => {})
  }, [])

  const updateEngine = async () => {
    setUpdating(true)
    setUpdateResult('')
    try {
      const version = await window.api.updateVideoEngine()
      setUpdateResult(version === versions?.videoEngine ? 'Already up to date' : 'Updated')
      setVersions((v) => v && { ...v, videoEngine: version })
    } catch (err) {
      setUpdateResult(errorText(err))
    }
    setUpdating(false)
  }

  return (
    <Dialog
      title="Settings"
      onClose={onClose}
      footer={
        <>
          <span className="mr-auto text-xs text-muted">{versions && `NetMerger ${versions.app}`}</span>
          <button type="button" className="btn-primary" onClick={onClose}>
            Done
          </button>
        </>
      }
    >
      <div className="divide-y divide-line">
        <Row title="Save downloads to" detail={settings.downloadDir}>
          <button
            type="button"
            className="btn-outline"
            onClick={() => void window.api.selectDirectory().then((d) => d && onChange({ downloadDir: d }))}
          >
            Change
          </button>
        </Row>
        <Row title="Downloads at the same time" detail="The rest wait in line">
          <select
            aria-label="Downloads at the same time"
            className="field w-20"
            value={settings.maxActiveDownloads}
            onChange={(e) => onChange({ maxActiveDownloads: Number(e.target.value) })}
          >
            {Array.from({ length: 10 }, (_, i) => (
              <option key={i} value={i + 1}>
                {i + 1}
              </option>
            ))}
          </select>
        </Row>
        <Row title="Continue unfinished downloads at startup" detail="Off: they come back paused">
          <Switch
            label="Continue unfinished downloads at startup"
            checked={settings.resumeOnStart}
            onChange={(resumeOnStart) => onChange({ resumeOnStart })}
          />
        </Row>
        <Row title="Notify me when a download ends" detail="Only while another window is in front">
          <Switch
            label="Notify me when a download ends"
            checked={settings.notifyWhenDone}
            onChange={(notifyWhenDone) => onChange({ notifyWhenDone })}
          />
        </Row>
        <Row title="Appearance">
          <select
            aria-label="Appearance"
            className="field w-40"
            value={settings.theme}
            onChange={(e) => onChange({ theme: e.target.value as Settings['theme'] })}
          >
            <option value="system">Same as Windows</option>
            <option value="light">Light</option>
            <option value="dark">Dark</option>
          </select>
        </Row>
        <Row
          title="Video engine"
          detail={
            updateResult ||
            (versions ? `yt-dlp ${versions.videoEngine}. Update it if videos stop working.` : 'Checking version…')
          }
        >
          <button type="button" className="btn-outline" disabled={updating || !versions} onClick={updateEngine}>
            {updating && <Loader2 size={14} className="animate-spin" />}
            Update
          </button>
        </Row>
      </div>
    </Dialog>
  )
}

function Row({ title, detail, children }: { title: string; detail?: string; children: React.ReactNode }) {
  return (
    <div className="flex min-h-[60px] items-center justify-between gap-4 py-2.5">
      <div className="min-w-0">
        <div className="font-medium">{title}</div>
        {detail && (
          <div className="truncate text-xs text-muted" title={detail}>
            {detail}
          </div>
        )}
      </div>
      {children}
    </div>
  )
}
