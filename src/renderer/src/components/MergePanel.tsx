import React, { useState } from 'react'
import { Cable, ChevronDown, Globe, Shield, Smartphone, Wifi } from 'lucide-react'
import type { NetworkInterfaceInfo, NetworkInterfaceKind } from '../../../shared/types'
import { formatBytes, formatSpeed, laneColor } from '../utils/format'
import { Switch } from './ui'
import { ThroughputChart, type Sample } from './ThroughputChart'

const ICONS: Record<NetworkInterfaceKind, typeof Wifi> = {
  wifi: Wifi,
  ethernet: Cable,
  usb: Smartphone,
  vpn: Shield,
  other: Globe
}

const KB = 1024
const LIMITS = [256 * KB, 512 * KB, 1024 * KB, 2048 * KB, 5120 * KB, 10240 * KB, 20480 * KB]
const ROW = 56
const STRAND = 12 // Average thickness of a strand that carries traffic

interface Props {
  interfaces: NetworkInterfaceInfo[]
  history: Sample[]
}

export function MergePanel({ interfaces, history }: Props) {
  const [showOffline, setShowOffline] = useState(false)
  const offline = interfaces.filter((i) => i.hasInternetRoute === false && !i.enabled)
  const usable = interfaces.filter((i) => !offline.includes(i))
  const rows = showOffline ? [...usable, ...offline] : usable
  const total = usable.reduce((sum, i) => sum + (i.enabled ? i.currentSpeedBps : 0), 0)

  const carrying = usable.filter((i) => i.enabled && i.currentSpeedBps > 0)
  const fastest = carrying.reduce<NetworkInterfaceInfo | null>(
    (best, i) => (best && best.currentSpeedBps >= i.currentSpeedBps ? best : i),
    null
  )
  const [value, unit] = formatSpeed(total).split(' ')

  return (
    <section
      aria-label="Connections"
      className="grid grid-cols-[minmax(320px,380px)_minmax(80px,1fr)_minmax(280px,360px)] rounded-xl bg-panel px-5 py-4"
    >
      <div>
        {rows.map((iface) => (
          <AdapterRow key={iface.id} iface={iface} />
        ))}
        {interfaces.length === 0 && (
          <p className="flex h-14 items-center text-muted">Looking for network connections…</p>
        )}
        {usable.length === 1 && (
          <p className="max-w-[330px] pt-2 text-xs text-muted">
            Add a second connection to combine speeds: turn on USB tethering on your phone, or join Wi-Fi
            while the cable is plugged in.
          </p>
        )}
        {offline.length > 0 && (
          <button
            type="button"
            aria-expanded={showOffline}
            onClick={() => setShowOffline(!showOffline)}
            className="mt-2 inline-flex items-center gap-1 rounded text-xs text-muted hover:text-ink"
          >
            <ChevronDown size={14} className={showOffline ? 'rotate-180' : ''} />
            {offline.length} without internet access
          </button>
        )}
      </div>

      <Strands rows={rows} total={total} />

      <div className="flex flex-col justify-center">
        <div className="text-muted">Total speed</div>
        <div className="flex items-baseline gap-2">
          <span className="text-5xl font-semibold leading-[56px] tracking-tight">{value}</span>
          <span className="text-lg font-medium text-muted">{unit}</span>
        </div>
        <div className="mb-3 h-5 text-muted">
          {carrying.length > 1 && fastest
            ? `${(total / fastest.currentSpeedBps).toFixed(1)}× ${fastest.name} alone`
            : ''}
        </div>
        <ThroughputChart history={history} interfaces={interfaces} />
      </div>
    </section>
  )
}

function AdapterRow({ iface }: { iface: NetworkInterfaceInfo }) {
  const Icon = ICONS[iface.kind]
  const limits =
    iface.limitBps && !LIMITS.includes(iface.limitBps) ? [iface.limitBps, ...LIMITS] : LIMITS
  return (
    <div className="flex items-center gap-3" style={{ height: ROW }}>
      <span
        className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-md ${iface.enabled ? 'text-panel' : 'bg-track text-muted'}`}
        style={iface.enabled ? { background: laneColor(iface.slot) } : undefined}
      >
        <Icon size={16} />
      </span>
      <div className="min-w-0 flex-1">
        <div className="flex items-baseline justify-between gap-2">
          <span className={`truncate font-semibold ${iface.enabled ? '' : 'text-muted'}`} title={`${iface.description}\n${iface.ip}`}>
            {iface.name}
          </span>
          <span className="shrink-0 tabular-nums">
            {!iface.enabled ? <span className="text-muted">Off</span> : formatSpeed(iface.currentSpeedBps)}
          </span>
        </div>
        <div className="flex items-center justify-between gap-2 text-xs text-muted">
          <span className="truncate">
            {iface.hasInternetRoute === false ? 'No internet access' : `${formatBytes(iface.monthBytes)} this month`}
          </span>
          <select
            aria-label={`Speed limit for ${iface.name}`}
            title="Speed limit"
            value={iface.limitBps}
            onChange={(e) => void window.api.setInterfaceLimit(iface.id, Number(e.target.value))}
            className="-mr-1 cursor-pointer rounded bg-transparent text-right hover:text-ink"
          >
            <option value={0}>No limit</option>
            {limits.map((l) => (
              <option key={l} value={l}>
                Max {l >= 1024 * KB ? `${l / (1024 * KB)} MB/s` : `${Math.round(l / KB)} KB/s`}
              </option>
            ))}
          </select>
        </div>
      </div>
      <Switch
        checked={iface.enabled}
        label={`Use ${iface.name} for downloads`}
        onChange={(enabled) => void window.api.setInterfaceEnabled(iface.id, enabled)}
      />
    </div>
  )
}

/** Each connection runs into one combined ribbon. Thickness is its share of the total speed. */
function Strands({ rows, total }: { rows: NetworkInterfaceInfo[]; total: number }) {
  const W = 200
  const height = Math.max(rows.length * ROW, 176)
  const active = rows
    .map((iface, index) => ({ iface, y: index * ROW + ROW / 2 }))
    .filter(({ iface }) => iface.enabled)
  const ribbon = STRAND * active.length
  const widths = active.map(({ iface }) =>
    total > 0 ? Math.max(2, (iface.currentSpeedBps / total) * ribbon) : 2
  )
  const gap = 2
  const stack = widths.reduce((a, b) => a + b, 0) + gap * Math.max(0, widths.length - 1)
  let offset = (rows.length * ROW - stack) / 2

  return (
    <svg
      viewBox={`0 0 ${W} ${height}`}
      preserveAspectRatio="none"
      className="w-full px-4"
      style={{ height }}
      aria-hidden="true"
    >
      {active.map(({ iface, y }, i) => {
        const end = offset + widths[i] / 2
        offset += widths[i] + gap
        const d = `M0,${y} C${W * 0.45},${y} ${W * 0.4},${end} ${W * 0.8},${end} L${W},${end}`
        const flowing = iface.currentSpeedBps > 0
        return (
          <g key={iface.id} fill="none" stroke={laneColor(iface.slot)}>
            <path
              d={d}
              strokeWidth={widths[i]}
              strokeOpacity={flowing ? 1 : 0.45}
              vectorEffect="non-scaling-stroke"
              style={{ transition: 'stroke-width 0.6s, d 0.6s' }}
            />
            {flowing && widths[i] >= 6 && (
              <path
                d={d}
                stroke="var(--panel)"
                strokeOpacity={0.7}
                strokeWidth={3}
                strokeDasharray="0.01 24"
                strokeLinecap="round"
                vectorEffect="non-scaling-stroke"
                className="strand-flow"
                style={{ transition: 'd 0.6s' }}
              />
            )}
          </g>
        )
      })}
    </svg>
  )
}
