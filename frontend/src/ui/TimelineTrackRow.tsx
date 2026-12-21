import { memo, type CSSProperties, type MouseEvent, type RefObject } from 'react'
import { Link2, Plus, Trash2 } from 'lucide-react'
import type { ClipKeyframe, TimelineClip, TimelineTrack } from '../types/monokit'

export interface IndexedKeyframe {
  kf: ClipKeyframe
  pct: number
  absMs: number
  title: string
}

export interface IndexedTrackClip {
  clip: TimelineClip
  endMs: number
  maxEndPrefixMs: number
  sortedKfs: IndexedKeyframe[]
}

export interface TimelineTrackActions {
  onTrackClick: (trackId: string) => void
  onTrackContextMenu: (e: MouseEvent, trackId: string) => void
  onRenameDraftChange: (value: string) => void
  onCommitTrackRename: (trackId: string, rawName: string) => void
  onCancelTrackRename: () => void
  onStartRenameTrack: (trackId: string, curName: string) => void
  onSelectTrackTargets: (track: TimelineTrack) => void
  onBindSelectedToTrack: (trackId: string) => void
  onAddSceneClipToTrack: (trackId: string) => void
  onToggleTrackMute: (trackId: string) => void
  onDeleteTrack: (trackId: string) => void
  onLaneMouseDown: (e: MouseEvent<HTMLDivElement>, trackId: string) => void
  onLaneContextMenu: (e: MouseEvent<HTMLDivElement>, trackId: string) => void
}

interface TimelineTrackRowProps {
  track: TimelineTrack
  trackClips: readonly IndexedTrackClip[]
  selectedIds: readonly string[]
  hasSelectedTargets: boolean
  isActiveTrack: boolean
  isRenaming: boolean
  renameDraft: string
  timelineWidth: number
  pxPerSec: number
  viewStartPx: number
  viewEndPx: number
  actionsRef: RefObject<TimelineTrackActions>
}

export const TimelineTrackRow = memo(function TimelineTrackRow({
  track,
  trackClips,
  selectedIds,
  hasSelectedTargets,
  isActiveTrack,
  isRenaming,
  renameDraft,
  timelineWidth,
  pxPerSec,
  viewStartPx,
  viewEndPx,
  actionsRef,
}: TimelineTrackRowProps) {
  const boundCount = track.targetIds?.length ?? 0
  const n = trackClips.length
  const selSet = selectedIds.length > 0 ? new Set(selectedIds) : null

  const visibleItems: IndexedTrackClip[] = []
  if (n > 0) {
    const safePps = Math.max(1, pxPerSec)
    const viewStartMs = (viewStartPx / safePps) * 1000 - (4 / safePps) * 1000
    const viewEndMs = (viewEndPx / safePps) * 1000

    let lo = 0
    let hi = n
    while (lo < hi) {
      const mid = (lo + hi) >>> 1
      if (trackClips[mid].maxEndPrefixMs < viewStartMs) lo = mid + 1
      else hi = mid
    }
    const startIdx = lo

    lo = startIdx
    hi = n
    while (lo < hi) {
      const mid = (lo + hi) >>> 1
      if (trackClips[mid].clip.startMs <= viewEndMs) lo = mid + 1
      else hi = mid
    }
    const endIdx = lo

    const included = selSet ? new Set<string>() : null
    for (let i = startIdx; i < endIdx; i++) {
      const item = trackClips[i]
      const left = (item.clip.startMs / 1000) * pxPerSec
      const width = Math.max(3, (item.clip.durationMs / 1000) * pxPerSec)
      const clipRight = left + width
      if (clipRight >= viewStartPx && left <= viewEndPx) {
        visibleItems.push(item)
        if (included) included.add(item.clip.id)
      }
    }

    if (selSet && included && included.size < selSet.size) {
      for (let i = 0; i < n; i++) {
        const item = trackClips[i]
        if (selSet.has(item.clip.id) && !included.has(item.clip.id)) {
          visibleItems.push(item)
        }
      }
    }
  }

  return (
    <div className="mk-track-row" style={{ minWidth: timelineWidth + 216 }}>
      <div
        className={`mk-track-meta ${track.kind === 'pyro' ? 'mk-pyro-track' : ''} ${isActiveTrack ? 'active-track' : ''}`}
        onClick={() => actionsRef.current?.onTrackClick(track.id)}
        onContextMenu={(e) => actionsRef.current?.onTrackContextMenu(e, track.id)}
      >
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 4 }}>
          {isRenaming ? (
            <input
              className="mk-input"
              autoFocus
              value={renameDraft}
              onChange={(e) => actionsRef.current?.onRenameDraftChange(e.target.value)}
              onClick={(e) => e.stopPropagation()}
              onMouseDown={(e) => e.stopPropagation()}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault()
                  actionsRef.current?.onCommitTrackRename(track.id, renameDraft)
                } else if (e.key === 'Escape') {
                  e.preventDefault()
                  actionsRef.current?.onCancelTrackRename()
                }
              }}
              onBlur={() => actionsRef.current?.onCommitTrackRename(track.id, renameDraft)}
              style={{ flex: 1, minWidth: 0, height: 20, fontSize: 11, padding: '0 5px' }}
            />
          ) : (
            <span
              title="双击重命名"
              onDoubleClick={(e) => {
                e.stopPropagation()
                actionsRef.current?.onStartRenameTrack(track.id, track.name)
              }}
              style={{
                fontSize: 11.5,
                fontWeight: 500,
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                whiteSpace: 'nowrap',
                cursor: 'text',
              }}
            >
              {track.name}
            </span>
          )}
          {track.kind !== 'scene' && (
            <button
              type="button"
              className="mk-btn sm tabular"
              style={{ height: 18, padding: '0 5px', fontSize: 10 }}
              onClick={(e) => {
                e.stopPropagation()
                if (track.targetIds && track.targetIds.length > 0) {
                  actionsRef.current?.onSelectTrackTargets(track)
                }
              }}
            >
              {boundCount} {track.kind === 'pyro' ? '台' : '盏'}
            </button>
          )}
        </div>

        <div style={{ display: 'flex', gap: 4, alignItems: 'center' }}>
          {track.kind !== 'scene' ? (
            <button
              type="button"
              className="mk-btn sm"
              disabled={!hasSelectedTargets}
              onClick={(e) => {
                e.stopPropagation()
                actionsRef.current?.onBindSelectedToTrack(track.id)
              }}
            >
              <Link2 size={11} strokeWidth={1.5} />
              绑定已选
            </button>
          ) : (
            <button
              type="button"
              className="mk-btn sm"
              onClick={(e) => {
                e.stopPropagation()
                actionsRef.current?.onAddSceneClipToTrack(track.id)
              }}
            >
              <Plus size={11} strokeWidth={1.75} />
              快照
            </button>
          )}
          <button
            type="button"
            className={`mk-btn sm ${track.muted ? 'active' : ''}`}
            aria-pressed={track.muted}
            onClick={(e) => {
              e.stopPropagation()
              actionsRef.current?.onToggleTrackMute(track.id)
            }}
          >
            静音
          </button>
          <button
            type="button"
            className="mk-btn sm danger"
            title="删除轨道"
            style={{ padding: '0 6px', marginLeft: 'auto' }}
            onClick={(e) => {
              e.stopPropagation()
              actionsRef.current?.onDeleteTrack(track.id)
            }}
          >
            <Trash2 size={12} strokeWidth={1.5} />
          </button>
        </div>
      </div>

      <div
        className="mk-track-lane"
        data-track-lane-id={track.id}
        data-track-kind={track.kind}
        style={{ width: timelineWidth, backgroundSize: `${pxPerSec}px 100%` }}
        onMouseDown={(e) => actionsRef.current?.onLaneMouseDown(e, track.id)}
        onContextMenu={(e) => actionsRef.current?.onLaneContextMenu(e, track.id)}
      >
        {visibleItems.map(({ clip: c, sortedKfs }) => {
          const left = (c.startMs / 1000) * pxPerSec
          const width = Math.max(3, (c.durationMs / 1000) * pxPerSec)
          const isSelected = selSet ? selSet.has(c.id) : false
          const isCompact = width < 28
          const isMicro = width < 12
          const isLocked = c.kind === 'patch' && c.locked !== false
          const pyroTag = c.kind === 'pyro'
            ? `${c.pyroAction === 'hold' && c.durationMs > 0 ? 'HOLD' : 'FIRE'} · ${c.targetIds?.length || boundCount} 台`
            : ''
          return (
            <div
              key={c.id}
              data-clip-id={c.id}
              title={pyroTag ? `${pyroTag} · ${c.label}` : undefined}
              className={`mk-clip ${c.kind === 'scene' ? 'scene' : ''} ${
                isLocked ? 'locked' : ''
              } ${isSelected ? 'selected' : ''} ${sortedKfs.length > 0 ? 'has-kf' : ''} ${
                isCompact ? 'compact' : ''
              } ${isMicro ? 'micro' : ''}`}
              style={{
                left,
                width,
                '--mk-clip-color': pyroTag ? 'var(--mk-pyro-cue)' : c.kind === 'scene' ? 'var(--mk-ok)' : c.colorTag,
              } as CSSProperties}
            >
              <div className="mk-clip-handle-left" data-clip-handle="left" />
              <div className="mk-clip-body">
                {pyroTag && <span className="mk-pyro-tag tabular">{pyroTag}</span>}
                <span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>{c.label}</span>
              </div>
              {sortedKfs.map((kfItem) => (
                <span
                  key={kfItem.kf.id}
                  className="mk-kf-diamond"
                  data-kf-id={kfItem.kf.id}
                  data-kf-ms={kfItem.absMs}
                  style={{ left: `${kfItem.pct}%` }}
                  title={kfItem.title}
                />
              ))}
              <div className="mk-clip-handle" data-clip-handle="right" />
            </div>
          )
        })}
      </div>
    </div>
  )
})
