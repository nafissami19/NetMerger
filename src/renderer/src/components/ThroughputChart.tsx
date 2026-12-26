import React, { useState } from 'react'
import type { NetworkInterfaceInfo } from '../../../shared/types'
import { formatSpeed, laneColor } from '../utils/format'

export const HISTORY_SECONDS = 60

/** Speed of every adapter in one second, by adapter id */
export type Sample = Record<string, number>

const W = 600
const H = 72

const total = (s: Sample) => Object.values(s).reduce((a, b) => a + b, 0)

/** The last minute of throughput, stacked by adapter. */
export function ThroughputChart({
  history,
  interfaces
}: {
  history: Sample[]
  interfaces: NetworkInterfaceInfo[]
}) {
  const [hovered, setHovered] = useState<number | null>(null)
  const lanes = interfaces.filter((i) => history.some((s) => s[i.id] > 0))
  const peak = Math.max(0, ...history.map(total))
  const scale = Math.max(peak, 100 * 1024) * 1.08

  // Newest sample at the right edge, so the line enters there and moves left
  const xOf = (i: number) => W - ((history.length - 1 - i) / (HISTORY_SECONDS - 1)) * W
  const yOf = (v: number) => H - (v / scale) * H

  const base = history.map(() => 0)
  const areas = lanes.map((lane) => {
    const lower = [...base]
    history.forEach((s, i) => (base[i] += s[lane.id] ?? 0))
    const top = base.map((v, i) => `${xOf(i)},${yOf(v)}`)
    const bottom = lower.map((v, i) => `${xOf(i)},${yOf(v)}`).reverse()
    return { lane, line: `M${top.join('L')}`, area: `M${top.join('L')}L${bottom.join('L')}Z` }
  })

  const sample = hovered === null ? undefined : history[hovered]
  const percent = hovered === null ? 0 : (xOf(hovered) / W) * 100

  return (
    <div>
      <div
        className="relative h-[72px] border-b border-control"
        onPointerMove={(e) => {
          const box = e.currentTarget.getBoundingClientRect()
          const fromRight = ((box.right - e.clientX) / box.width) * (HISTORY_SECONDS - 1)
          const index = history.length - 1 - Math.round(fromRight)
          setHovered(index >= 0 && index < history.length ? index : null)
        }}
        onPointerLeave={() => setHovered(null)}
      >
        <svg
          viewBox={`0 0 ${W} ${H}`}
          preserveAspectRatio="none"
          className="h-full w-full overflow-hidden"
          role="img"
          aria-label={`Speed over the last minute, peak ${formatSpeed(peak)}`}
        >
          {areas.map(({ lane, area }) => (
            <path key={lane.id} d={area} fill={laneColor(lane.slot)} fillOpacity={0.18} />
          ))}
          {areas.map(({ lane, line }) => (
            <path
              key={lane.id}
              d={line}
              fill="none"
              stroke={laneColor(lane.slot)}
              strokeWidth={2}
              strokeLinejoin="round"
              vectorEffect="non-scaling-stroke"
            />
          ))}
        </svg>

        {sample && (
          <>
            <div className="pointer-events-none absolute inset-y-0 w-px bg-ink" style={{ left: `${percent}%` }} />
            <div
              className="pointer-events-none absolute top-full z-30 mt-1 min-w-[150px] rounded-md border border-line bg-panel px-2.5 py-1.5 text-xs shadow-lg"
              style={percent > 50 ? { right: `${100 - percent}%` } : { left: `${percent}%` }}
            >
              <div className="text-muted">
                {history.length - 1 - hovered! === 0 ? 'Now' : `${history.length - 1 - hovered!} s ago`}
              </div>
              {lanes.map((lane) => (
                <div key={lane.id} className="flex items-center gap-1.5">
                  <span className="h-0.5 w-3" style={{ background: laneColor(lane.slot) }} />
                  <span className="font-semibold tabular-nums">{formatSpeed(sample[lane.id] ?? 0)}</span>
                  <span className="truncate text-muted">{lane.name}</span>
                </div>
              ))}
              {lanes.length !== 1 && (
                <div className="font-semibold tabular-nums">{formatSpeed(total(sample))} total</div>
              )}
            </div>
          </>
        )}
      </div>
      <div className="mt-1 flex justify-between text-xs text-muted">
        <span>Last minute</span>
        <span className="tabular-nums">Peak {formatSpeed(peak)}</span>
      </div>
    </div>
  )
}
