import React from 'react'
import type { MapCell } from '../../../shared/types'
import { laneColor } from '../utils/format'

/** The file as a grid of cells, each coloured by the connection that delivered it. */
export function ChunkMap({
  cells,
  slots,
  expanded
}: {
  cells: MapCell[]
  slots: Record<string, number>
  expanded: boolean
}) {
  return (
    <div
      aria-hidden="true"
      className="grid"
      style={
        expanded
          ? { gridTemplateColumns: 'repeat(40, minmax(0, 1fr))', gap: 3 }
          : { gridTemplateColumns: 'repeat(160, minmax(0, 1fr))', gap: 1 }
      }
    >
      {cells.map((cell, i) => {
        const color = laneColor(slots[cell.adapter ?? ''])
        return (
          <div
            key={i}
            title={expanded && cell.adapter ? cell.adapter : undefined}
            className={`relative overflow-hidden bg-track ${expanded ? 'h-3.5 rounded-[3px]' : 'h-2 first:rounded-l last:rounded-r'}`}
          >
            <div
              className="absolute inset-y-0 left-0"
              // A chunk that is being fetched shows a sliver even before a whole cell is filled
              style={{ width: `${Math.max(cell.fill, cell.active ? 0.25 : 0) * 100}%`, background: color }}
            />
          </div>
        )
      })}
    </div>
  )
}
